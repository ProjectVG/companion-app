"""경계 교체 검증용 대역. 실제 구현과 완전히 다른 재료로 같은 계약을 채운다.

- InMemoryStorage: CompanionStorage 계약을 dict로 구현한다. 저장 엔진·SQL·파일이 없다.
  atomic()은 deepcopy 스냅샷을 떠 두고 예외가 나면 복원한다. 같은 경로(path)로 다시 열면
  같은 '디스크'(volumes)를 이어받고, destroy()가 그 경로를 비운다.
- KeywordMemory: MemoryBackend 계약을 dict와 부분 문자열 검색으로 구현한다. memlab도,
  기존 MemoryStore도, 2-gram 검색도 쓰지 않는다.

이 대역은 계약 검증용이며 제품 품질의 증거가 아니다.
"""

import sys
import threading
from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from unittest.mock import patch  # noqa: E402

from support import CompanionTestCase  # noqa: E402
from companion_engine import affect as affect_model  # noqa: E402
from companion_engine.affect import AffectRuleError  # noqa: E402
from companion_engine.memory import MemoryRuleError  # noqa: E402
from companion_engine.ports import RecallResult  # noqa: E402
from companion_engine.proactive import SCHEDULE_KINDS, SettingsError  # noqa: E402
from companion_engine.scenes import SceneError  # noqa: E402
from companion_engine.telemetry import EVENT_NAMES  # noqa: E402


def _fresh_state():
    return {"events": [], "settings": {}, "jobs": {}, "metrics": {}, "affect": [],
            "schedule": {}, "scenes": {}, "telemetry": {}}


def _number(identifier):
    return int(identifier.split("-")[1])


class _Events:
    """ConversationEngine이 쓰는 이벤트 저장소 어댑터. 항상 storage 상태를 직접 본다."""

    def __init__(self, storage):
        self._storage = storage

    def load(self):
        self._storage._check("events.load")
        return deepcopy(self._storage._state["events"])

    def append(self, event):
        self._storage._check("events.append")
        with self._storage._lock:
            events = self._storage._state["events"]
            if event["seq"] != len(events) + 1:
                raise RuntimeError("seq gap")
            events.append(deepcopy(event))

    def replace(self, event):
        self._storage._check("events.replace")
        with self._storage._lock:
            self._storage._state["events"][event["seq"] - 1] = deepcopy(event)

    def transaction(self):
        return self._storage.atomic()


class _Affect:
    def __init__(self, storage, clock):
        self._s, self._clock = storage, clock

    def add(self, kind, source_seq, events, *, label=None, confidence=None):
        source = next((e for e in events if e["seq"] == source_seq), None)
        if source is None or source["type"] != "input.accepted":
            raise AffectRuleError("invalid_source")
        if kind not in affect_model.APPRAISAL_KINDS:
            raise AffectRuleError("unknown_kind")
        with self._s.atomic():
            rows = self._s._state["affect"]
            record = {"kind": kind, "source_seq": source_seq, "at": self._clock(),
                      "id": f"appr-{len(rows) + 1}"}
            rows.append(record)
        return deepcopy(record)

    def list(self):
        self._s._check("affect.list")
        return deepcopy(self._s._state["affect"])


class _Schedule:
    def __init__(self, storage, clock):
        self._s, self._clock = storage, clock

    def add(self, kind, due_at, source_seq, topic, events):
        if kind not in SCHEDULE_KINDS:
            raise SettingsError("unknown_kind")
        try:
            due = datetime.fromisoformat(due_at)
        except (TypeError, ValueError):
            raise SettingsError("invalid_due_at") from None
        if due.tzinfo is None:
            raise SettingsError("invalid_due_at")
        if not (isinstance(topic, str) and topic.strip()):
            raise SettingsError("empty_topic")
        with self._s.atomic():
            rows = self._s._state["schedule"]
            item = {"id": f"sch-{len(rows) + 1}", "kind": kind, "due_at": due.isoformat(),
                    "source_seq": source_seq, "topic": topic, "status": "pending",
                    "created_at": self._clock()}
            rows[item["id"]] = item
        return deepcopy(item)

    def list(self):
        return sorted(deepcopy(list(self._s._state["schedule"].values())),
                      key=lambda i: _number(i["id"]))

    def get(self, item_id):
        return deepcopy(self._s._state["schedule"].get(item_id))

    def set_status(self, item_id, status):
        with self._s.atomic():
            item = self._s._state["schedule"].get(item_id)
            if item is None:
                raise SettingsError("unknown_schedule")
            item["status"] = status
        return deepcopy(item)


class _Scenes:
    def __init__(self, storage, clock):
        self._s, self._clock = storage, clock

    @staticmethod
    def _check_source(source_seq, events):
        if not any(e["seq"] == source_seq and e["type"] in ("input.accepted", "reply.completed")
                   for e in events):
            raise SceneError("invalid_source")

    def list(self):
        return sorted(deepcopy(list(self._s._state["scenes"].values())),
                      key=lambda s: _number(s["id"]))

    def get(self, scene_id):
        return deepcopy(self._s._state["scenes"].get(scene_id))

    def active(self):
        return next((s for s in self.list() if s["status"] == "active"), None)

    def latest_resumable(self):
        paused = [s for s in self.list() if s["status"] in ("active", "paused")]
        return max(paused, key=lambda s: s["updated_at"], default=None)

    def start(self, title, place, source_seq, events):
        self._check_source(source_seq, events)
        if not all(isinstance(v, str) and v.strip() for v in (title, place)):
            raise SceneError("empty_field")
        with self._s.atomic():
            rows = self._s._state["scenes"]
            for scene in rows.values():
                if scene["status"] == "active":
                    scene["status"] = "paused"
            scene = {"id": f"scene-{len(rows) + 1}", "title": title, "place": place,
                     "last_event": None, "status": "active", "source_seqs": [source_seq],
                     "updated_at": self._clock()}
            rows[scene["id"]] = scene
        return deepcopy(scene)

    def update(self, scene_id, source_seq, events, *, place=None, last_event=None,
               status=None):
        self._check_source(source_seq, events)
        with self._s.atomic():
            rows = self._s._state["scenes"]
            scene = rows.get(scene_id)
            if scene is None:
                raise SceneError("unknown_scene")
            if status == "active":
                for other in rows.values():
                    if other["status"] == "active" and other["id"] != scene_id:
                        other["status"] = "paused"
            for key, value in (("place", place), ("last_event", last_event),
                               ("status", status)):
                if value is not None:
                    scene[key] = value
            scene["source_seqs"] = sorted(set(scene["source_seqs"]) | {source_seq})
            scene["updated_at"] = self._clock()
        return deepcopy(scene)


class _Telemetry:
    def __init__(self, storage, is_enabled, app_version, config_version):
        self._s, self._is_enabled = storage, is_enabled
        self.app_version, self.config_version = app_version, config_version
        self.dropped = 0

    def record(self, name, *, day, ms=0.0):
        if name not in EVENT_NAMES:
            raise ValueError("unknown telemetry event")
        if not self._is_enabled():
            return False
        bucket = f"{self.app_version}|{self.config_version}|{day}"
        with self._s.atomic():
            row = self._s._state["telemetry"].setdefault((bucket, name), [0, 0.0])
            row[0] += 1
            row[1] += float(ms)
        return True

    def summary(self):
        result = []
        for (bucket, name), (count, total) in sorted(self._s._state["telemetry"].items()):
            app, config, day = bucket.split("|")
            result.append({"app_version": app, "config_version": config, "day": day,
                           "name": name, "count": count,
                           "avg_ms": round(total / count, 2) if count else 0})
        return result

    def delete_all(self):
        with self._s.atomic():
            self._s._state["telemetry"].clear()


class InMemoryStorage:
    """CompanionStorage의 dict 구현. `Companion(path, storage_factory=InMemoryStorage)`."""

    volumes = {}  # path -> 상태. 파일 시스템 대신 '디스크' 역할을 한다.

    def __init__(self, path):
        self.path = path
        self._state = self.volumes.setdefault(path, _fresh_state())
        self._lock = threading.RLock()
        self._depth = 0
        self.closed = False
        self.faults = {}       # 연산 이름 -> 다음 호출에서 일으킬 예외(한 번)
        self.events = _Events(self)

    # 내부

    def _check(self, operation):
        if self.closed:
            raise RuntimeError("storage closed")
        fault = self.faults.pop(operation, None)
        if fault is not None:
            raise fault

    @contextmanager
    def atomic(self):
        with self._lock:
            outer = self._depth == 0
            snapshot = deepcopy(self._state) if outer else None
            self._depth += 1
            try:
                yield
            except BaseException:
                self._depth -= 1
                if outer:
                    self._state.clear()
                    self._state.update(snapshot)
                raise
            else:
                self._depth -= 1

    # 설정

    def settings_get(self, key):
        self._check("settings_get")
        return deepcopy(self._state["settings"].get(key))

    def settings_put(self, items):
        self._check("settings_put")
        with self.atomic():
            for key, value in items.items():
                self._state["settings"][key] = deepcopy(value)

    # 후처리 작업

    def jobs_recover(self):
        self._check("jobs_recover")
        with self._lock:
            for job in self._state["jobs"].values():
                if job["status"] == "running":
                    job["status"] = "pending"

    def jobs_enqueue(self, turn_id, attempt, reply_seq):
        self._check("jobs_enqueue")
        with self._lock:
            self._state["jobs"].setdefault((turn_id, attempt),
                                           {"seq": reply_seq, "status": "pending"})

    def jobs_claim_next(self):
        self._check("jobs_claim_next")
        with self._lock:
            pending = sorted((job["seq"], key) for key, job in self._state["jobs"].items()
                             if job["status"] == "pending")
            if not pending:
                return None
            seq, key = pending[0]
            self._state["jobs"][key]["status"] = "running"
            return key[0], key[1], seq

    def jobs_requeue(self, key):
        self.jobs_finish(key, "pending")

    def jobs_finish(self, key, status):
        self._check("jobs_finish")
        with self._lock:
            if key in self._state["jobs"]:
                self._state["jobs"][key]["status"] = status

    def jobs_any_running(self):
        self._check("jobs_any_running")
        return any(job["status"] == "running" for job in self._state["jobs"].values())

    def job_statuses(self):
        """검사용: (turn_id, attempt) -> 상태."""
        return {key: job["status"] for key, job in self._state["jobs"].items()}

    # 지표

    def metrics_save(self, key, body):
        self._check("metrics_save")
        with self.atomic():
            self._state["metrics"][key] = deepcopy(body)  # 기존 키는 순서를 유지한다.

    def metrics_get(self, key):
        self._check("metrics_get")
        return deepcopy(self._state["metrics"].get(key))

    def metrics_recent(self, limit=100):
        self._check("metrics_recent")
        return deepcopy(list(reversed(list(self._state["metrics"].values())))[:limit])

    # 데이터 관리

    def export_rows(self):
        self._check("export_rows")
        return {"turn_metrics": deepcopy(list(self._state["metrics"].values()))}

    def compact(self):
        self._check("compact")

    def close(self):
        self.closed = True

    def destroy(self):
        """같은 경로의 디스크를 비운다. close() 뒤에만 부른다."""
        if not self.closed:
            raise RuntimeError("destroy before close")
        self.volumes.pop(self.path, None)
        self._state.clear()
        self._state.update(_fresh_state())

    # 도메인 저장소

    def affect(self, clock):
        return _Affect(self, clock)

    def schedule(self, clock):
        return _Schedule(self, clock)

    def scenes(self, clock):
        return _Scenes(self, clock)

    def telemetry(self, is_enabled, *, app_version, config_version):
        return _Telemetry(self, is_enabled, app_version, config_version)

    def native_memory(self, clock):
        return KeywordMemory(clock=clock)


class InMemoryCase(CompanionTestCase):
    """SQLite 없이 Companion을 만드는 테스트 베이스.

    sqlite3.connect를 막아, 어디서든 SQLite가 열리면 즉시 실패한다. 기억은 KeywordMemory이며
    extracts 클래스 속성으로 추출형 여부를 고른다. self.memory는 재시작해도 같은 객체다
    (자체 저장소를 가진 백엔드를 다시 여는 것에 해당).
    """

    extracts = False

    def setUp(self):
        InMemoryStorage.volumes.clear()
        self.addCleanup(InMemoryStorage.volumes.clear)
        patcher = patch("sqlite3.connect",
                        side_effect=AssertionError("SQLite must not be used"))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.memory = KeywordMemory(extracts=self.extracts)
        self.storages = []
        super().setUp()

    def _storage_factory(self, path):
        storage = InMemoryStorage(path)
        self.storages.append(storage)
        return storage

    @property
    def storage(self):
        """가장 최근에 연 저장소(재시작·초기화 뒤에는 새 객체)."""
        return self.storages[-1]

    def open(self, **options):
        options.setdefault("storage_factory", self._storage_factory)
        options.setdefault("memory_factory", lambda clock: self.memory)
        return super().open(**options)


class KeywordMemory:
    """dict와 부분 문자열 검색만 쓰는 MemoryBackend.

    extracts=True면 사용자 입력 원문을 그대로 기억으로 만든다(분석기 없이 후처리가 의미를 갖도록).
    block은 (entered, release) 이벤트 쌍의 목록이며, consolidate가 외부 모델 호출을
    기다리는 것처럼 model_wait 안에서 release를 기다린다(한 쌍을 한 번씩 소모).
    """

    def __init__(self, *, extracts=False, clock=None):
        self.extracts = extracts
        self._clock = clock or (lambda: "1970-01-01T00:00:00+00:00")
        self.records = []
        self._deleted = []
        self._deleted_seqs = set()
        self._seen = set()
        self.candidates = []
        self.block = []
        self.fail_extract = False
        self.consolidate_calls = 0
        self.recall_queries = []

    # 회상

    def prepare(self, events):
        return None

    def recall(self, query):
        self.recall_queries.append(query)
        words = [w for w in query.text.split() if len(w) >= 2]
        scored = []
        for record in self.records:
            if record["status"] != "active":
                continue
            score = sum(1 for word in words if word in record["text"])
            if score:
                scored.append((score, record))
        scored.sort(key=lambda item: (-item[0], _number(item[1]["id"])))
        return RecallResult(None, None, [deepcopy(r) for _, r in scored[:8]],
                            {"memory_retrieve": 0.0})

    # 후처리

    def consolidate(self, events, model_wait):
        self.consolidate_calls += 1
        hook = self.block.pop(0) if self.block else None
        if hook is not None:
            entered, release = hook
            with model_wait():
                entered.set()
                if not release.wait(3):
                    raise TimeoutError()
        errors = ["memory_extraction_error"] if self.fail_extract else []
        for event in events:
            if (event["type"] != "input.accepted" or not event.get("text")
                    or event["seq"] in self._seen):
                continue
            self._seen.add(event["seq"])
            self._append(event["text"], [event["seq"]])
        return errors

    def schedule_candidates(self, now, *, quiet_end="08:00"):
        return deepcopy(self.candidates)

    # 수명·갱신

    def _append(self, text, source_seqs, **extra):
        record = {"id": f"kw-{len(self.records) + len(self._deleted) + 1}", "text": text,
                  "source_seqs": sorted(source_seqs), "status": "active",
                  "created_at": self._clock(), **extra}
        self.records.append(record)
        return record

    def add(self, *, events, **fields):
        text = fields.get("text")
        if not (isinstance(text, str) and text.strip()):
            raise MemoryRuleError("empty_text")
        return deepcopy(self._append(text, fields.get("source_seqs", ())))

    def _find(self, memory_id):
        record = next((r for r in self.records if r["id"] == memory_id), None)
        if record is None:
            raise MemoryRuleError("unknown_memory")
        return record

    def correct(self, memory_id, new_text, *, source_seqs=(), events=None):
        old = self._find(memory_id)
        if not (isinstance(new_text, str) and new_text.strip()):
            raise MemoryRuleError("empty_text")
        old["status"] = "superseded"
        return deepcopy(self._append(new_text, set(old["source_seqs"]) | set(source_seqs),
                                     supersedes=memory_id))

    def list(self):
        return deepcopy(self.records)

    def set_archived(self, memory_id, archived):
        record = self._find(memory_id)
        record["status"] = "archived" if archived else "active"
        return deepcopy(record)

    def delete(self, memory_id):
        record = self._find(memory_id)
        self.records.remove(record)
        self._deleted.append(memory_id)
        self._deleted_seqs.update(record["source_seqs"])
        return list(record["source_seqs"])

    def tombstones(self):
        return list(self._deleted)

    def invalidated_sources(self):
        result = {seq: "corrected" for r in self.records if r["status"] == "superseded"
                  for seq in r["source_seqs"]}
        result.update({seq: "deleted" for seq in self._deleted_seqs})
        return result

    def export(self):
        return {"memories": deepcopy(self.records)}

    def wipe(self):
        self.records.clear()
        self._deleted.clear()
        self._deleted_seqs.clear()
        self._seen.clear()

    def close(self):
        return None
