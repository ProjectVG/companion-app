"""고정 버전 memlab의 앱 연결. 검색·추출·삭제 규칙은 원본 부품에 위임한다."""

import json
import logging
import math
import re
import sys
import time
from contextlib import nullcontext
from datetime import date, datetime, timedelta
from datetime import time as day_time
from pathlib import Path
from typing import Protocol

from .memory import MemoryRuleError
from .ports import RecallResult

VENDOR = Path(__file__).resolve().parents[2] / "vendor" / "memlab"
sys.path.insert(0, str(VENDOR))

from memlab.engine import Config, MemoryEngine
from memlab.store import Store


from .memory_errors import StaleMemoryWork  # noqa: E402  (기존 import 경로 유지)


class ModelBridge:
    """원문 캐시를 추가하지 않고 앱의 공통 API 예산을 사용한다."""

    cache = None

    def __init__(self, responder):
        self.responder = responder
        self.last_error = None
        self.external_call = nullcontext

    def call_json(self, *, purpose, prompt_version, system, payload,
                  schema=None, message_ids=None, **options):
        from memlab.llm import LLMUnavailable
        try:
            with self.external_call():
                result = self.responder.request(
                    json.dumps(payload, ensure_ascii=False),
                    system + "\nJSON 객체만 반환한다. 응답 스키마:\n" + json.dumps(schema, ensure_ascii=False))
            text = result.text.strip()
            if text.startswith("```"):
                text = "".join(text.splitlines(keepends=True)[1:-1]).strip()
            parsed = json.loads(text)
            if not isinstance(parsed, dict):
                raise ValueError("invalid result")
            return parsed
        except StaleMemoryWork:
            raise
        except Exception as error:
            self.last_error = getattr(error, "code", type(error).__name__)
            raise LLMUnavailable("model_unavailable") from None


log = logging.getLogger("companion_engine.memlab")


class SearchSubstitute(Protocol):
    """memlab의 검색 한 단계만 대신하는 구현의 계약.

    수명·동기화·추출·정정·삭제·장면·가시성 판정은 모두 memlab이 그대로 맡는다. memlab은
    보관·대체·후보·장면 범위·삭제 억제를 적용해 '볼 수 있는 문서 ID 집합(allowed)'을 만든 뒤에
    검색을 부른다. 대체 구현은 그 안에서 순위만 정한다.

    - upsert/remove/drop_user: memlab 색인이 바뀔 때마다 같은 내용으로 불린다(정정·삭제·
      초기화 포함). 대체 구현은 이것으로 자기 자료를 유지한다. 구성 시 기존 데이터도 같은
      경로로 다시 채워진다.
    - search는 allowed에 있는 ID만 점수 내림차순으로 최대 k개 돌려준다. 어긋난 ID는 어댑터가
      버리고 경고를 남기므로 숨겨진 기억이 노출되지 않는다.
    - 점수는 어휘 점수로 취급되어 memlab의 bm25 하한과 비교된다(밀집 점수는 없다). 척도는
      대체 구현이 책임진다. 재정렬기가 있으면 그대로 그 위에서 동작한다.
    """

    def upsert(self, user_id: str, doc_id: str, text: str) -> None: ...
    def remove(self, user_id: str, doc_id: str) -> None: ...
    def drop_user(self, user_id: str) -> None: ...
    def search(self, user_id: str, query: str, allowed: frozenset,
               k: int) -> list: ...


class SubstitutedIndex:
    """memlab SearchIndex를 감싼다. 쓰기는 양쪽에 전달하고 검색만 대체 구현이 한다."""

    def __init__(self, inner, substitute):
        self._inner = inner
        self._substitute = substitute
        # 쓰기 전달에 한 번이라도 실패하면 대체 색인은 원본과 어긋났을 수 있으므로 더 쓰지 않는다.
        self.degraded = False

    @property
    def users(self):
        return self._inner.users

    def _forward(self, operation, *args):
        """원본 색인은 이미 바뀌었다. 대체 색인 실패가 기억 수명 작업을 중단시키지 않게 한다."""
        if self.degraded:
            return
        try:
            getattr(self._substitute, operation)(*args)
        except Exception as error:  # noqa: BLE001 - 원문·예외 본문은 남기지 않는다.
            self.degraded = True
            log.warning("search substitute %s failed (%s); falling back to default search",
                        operation, type(error).__name__)

    def upsert(self, user_id, doc_id, text):
        self._inner.upsert(user_id, doc_id, text)
        self._forward("upsert", user_id, doc_id, text)

    def remove(self, user_id, doc_id):
        self._inner.remove(user_id, doc_id)
        self._forward("remove", user_id, doc_id)

    def drop_user(self, user_id):
        self._inner.drop_user(user_id)
        self._forward("drop_user", user_id)

    def _default_search(self, user_id, query, allowed, k, rrf_k, mode):
        return self._inner.search(user_id, query, allowed, k=k, rrf_k=rrf_k, mode=mode)

    def search(self, user_id, query, allowed, k=50, rrf_k=60, mode="hybrid"):
        if self.degraded:
            return self._default_search(user_id, query, allowed, k, rrf_k, mode)
        try:
            hits = self._substitute.search(user_id, query, frozenset(allowed), k)
            ranked, seen, outside = [], set(), 0
            for doc_id, score in hits:
                if not isinstance(doc_id, str) or isinstance(score, bool):
                    raise ValueError("invalid hit")
                score = float(score)
                if not math.isfinite(score):
                    raise ValueError("non-finite score")
                if doc_id not in allowed:
                    outside += 1
                elif doc_id not in seen:
                    seen.add(doc_id)
                    ranked.append((doc_id, score))
        except Exception as error:  # noqa: BLE001 - 이번 검색만 기본 검색으로 대체한다.
            log.warning("search substitute search failed (%s); using default search",
                        type(error).__name__)
            return self._default_search(user_id, query, allowed, k, rrf_k, mode)
        if outside:
            log.warning("search substitute returned %d document(s) outside the allowed set",
                        outside)
        ranked = sorted(ranked, key=lambda item: (-item[1], item[0]))[:k]
        return ranked, dict(ranked), None

    def __getattr__(self, name):
        return getattr(self._inner, name)


# 일정 시각 표현. 앞의 때 낱말은 오전·오후를 정하고, "3시간"은 시각이 아니다.
_CLOCK_TIME = re.compile(
    r"(?:(?P<half>오전|오후|새벽|아침|점심|낮|저녁|밤)\s*)?"
    r"(?<![0-9])(?:(?P<h>[0-9]{1,2}):(?P<m>[0-5][0-9])(?![0-9])"
    r"|(?P<hour>[0-9]{1,2})\s*시(?![간즌])(?:\s*(?:(?P<half_past>반)|(?P<minute>[0-9]{1,2})\s*분))?)")
# 숫자 없이 때만 말한 경우의 대략값.
_ROUGH_TIMES = {"아침": 9, "점심": 12, "저녁": 18, "밤": 21}


def parse_event_time(text):
    """발화에서 첫 시각 표현을 읽는다. 오전·오후를 알 수 없는 1~6시는 None."""
    match = _CLOCK_TIME.search(text)
    if match is None:
        found = [(text.find(word), hour) for word, hour in _ROUGH_TIMES.items() if word in text]
        return day_time(min(found)[1]) if found else None
    part = match["half"]
    hour = int(match["h"] or match["hour"])
    minute = 30 if match["half_past"] else int(match["m"] or match["minute"] or 0)
    if part is None:
        if 1 <= hour <= 6:
            return None
    elif part in ("오전", "새벽", "아침"):
        hour = 0 if hour == 12 else hour
    elif part in ("점심", "낮"):
        hour = hour + 12 if 1 <= hour <= 6 else hour
    elif part == "밤" and hour == 12:
        hour = 0
    elif part == "밤" and hour <= 5:
        return None             # 자정을 넘긴 시각은 어느 날인지 알 수 없다.
    elif hour < 12:             # 오후·저녁·밤
        hour += 12
    if hour > 23 or minute > 59:
        return None
    return day_time(hour, minute)


class MemlabMemory:
    # 대화에서 기억을 스스로 추출한다. 분석기의 memories/corrections는 쓰지 않는다.
    extracts = True

    def __init__(self, path, clock, character_id, *, responder, embedder=None,
                 reranker=None, config=None, persona=None, search=None):
        self.clock = clock
        self.user_id = "local-user"
        self.character_id = character_id
        self.store = Store(path)
        self.engine = MemoryEngine(self.store, ModelBridge(responder), embedder,
                                   config or Config(), reranker=reranker)
        if persona:
            self.set_persona(persona)
        if search is not None:
            # 검색만 대체한다. 기존 데이터를 대체 구현에도 채우려고 색인을 한 번 다시 만든다.
            self.engine.index = SubstitutedIndex(self.engine.index, search)
            self.engine.rebuild_index()

    def set_persona(self, persona):
        """설정 대조(MW-19)에 쓰는 캐릭터 설정. 시작할 때와 이름을 바꾼 뒤에 다시 부른다."""
        from .persona_prompt import persona_facts
        self.engine.set_persona(self.character_id, {
            "name": persona["name"], "facts": persona_facts(persona)})

    # MemoryBackend 계약

    def prepare(self, events):
        self.sync(events)

    def recall(self, query):
        """동기화·장면·재개 가능한 장면·검색을 한 번에 처리한다. 세부 시간은 timings에 담는다."""
        timings = {}

        def timed(name, function):
            before = time.perf_counter()
            value = function()
            timings[name] = round((time.perf_counter() - before) * 1000, 3)
            return value

        timed("memory_sync", lambda: self.prepare(query.events))
        scene = timed("scene", self.active_scene)
        resumable = None if scene else timed("resumable_scene", self.latest_resumable_scene)
        cards = timed("memory_retrieve", lambda: self.retrieve(
            query.text, now=query.now_utc,
            active_scene_id=scene["id"] if scene else None))
        timings.update({"recall_" + key.removesuffix("_ms"): round(value, 3)
                        for key, value in getattr(self, "last_recall_timings", {}).items()})
        return RecallResult(scene, resumable, cards, timings)

    def consolidate(self, events, model_wait):
        """보류 중인 추출을 처리하고 오류 코드를 돌려준다.

        model_wait는 외부 모델을 기다리는 동안 호출자의 잠금을 양보하는 컨텍스트 팩토리다.
        StaleMemoryWork는 그대로 전파한다(아무것도 반영하지 않은 상태).
        """
        self.sync(events)
        self.engine.llm.external_call = model_wait
        try:
            failures = self.engine.metrics["extract_fail"]
            self.process_pending()
            if self.engine.metrics["extract_fail"] > failures:
                return ["memory_extraction_error"]
            return []
        finally:
            self.engine.llm.external_call = nullcontext

    def sync(self, events):
        # 이벤트 로그가 기준이다. 원본 ingest는 중복 검사 전에 장면 상태를 바꾸므로
        # 이미 기록한 메시지는 다시 넘기지 않는다. 잘린 로그를 다시 sync해도 최신 장면이
        # 유지되고, 이미 지워진 원문도 되살아나지 않는다. 전체 스캔은 정합성을 위해 유지한다.
        for event in events:
            if event["type"] not in ("input.accepted", "reply.completed", "proactive.sent",
                                     "image.described"):
                continue
            message_id = f"event-{event['seq']}"
            existing = self.store.message(message_id)
            if existing is not None:
                self._reconcile(existing, event)
                continue
            if not event.get("text"):
                continue
            self.engine.ingest({
                "id": message_id, "user_id": self.user_id,
                "character_id": self.character_id, "ts": event["at"],
                "speaker": "user" if event["type"] == "input.accepted" else "character",
                "text": event["text"],
                # 사진 설명은 누구의 말도 아니다(vendor/memlab/PATCHES.md).
                **({"device": "photo"} if event["type"] == "image.described" else {}),
            })

    @staticmethod
    def _is_erased(message):
        return not message["text"].replace("␡", "").strip()

    def _reconcile(self, message, event):
        """이미 기록한 메시지에 redaction만 반영한다. 원문을 다시 쓰지 않는다."""
        if not event.get("text") and not self._is_erased(message):
            self.engine.delete_message_evidence(message["id"])
            message = self.store.message(message["id"])
        # 지워진 원문은 추출 대기열에 남겨 재추출하지 않는다.
        if self._is_erased(message) and not message["processed"]:
            self.store.mark_processed([message["id"]], True)

    def _event_time(self, source_seq):
        """출처 발화의 시각. 원문이 지워졌으면 모르는 것으로 본다."""
        message = self.store.message(f"event-{source_seq}") if source_seq is not None else None
        if message is None or message["redacted"]:
            return None
        return parse_event_time(message["text"])

    def schedule_candidates(self, now, *, quiet_end="08:00"):
        """quiet_end는 사용자 설정의 방해 금지 종료 시각이다. 그 시각이 하루의 첫 발송 시각이다."""
        opens = day_time.fromisoformat(quiet_end)
        result = []
        for candidate in self.engine.triggers(self.user_id, self.character_id, now.isoformat()):
            kind = {"upcoming": "promise", "pending_outcome": "promise",
                    "anniversary": "anniversary", "char_life": "character_life"}.get(candidate["type"])
            if kind is None:
                continue
            memory = self.engine.lookup(candidate["memory_id"])
            if memory.get("deleted") or not memory.get("text"):
                continue
            evidence = candidate.get("evidence", [])
            source = next((int(ref.removeprefix("event-")) for ref in evidence
                           if ref.startswith("event-")), None)
            day = date.fromisoformat(candidate.get("due", now.date().isoformat()))
            due = datetime.combine(day, opens, now.tzinfo)
            if candidate["type"] in ("upcoming", "pending_outcome"):
                at = self._event_time(source)
                event_at = datetime.combine(day, at, now.tzinfo) if at else None
                if candidate["type"] == "upcoming":
                    if event_at:
                        due = max(event_at - timedelta(hours=3), due)
                        if due >= event_at or now >= event_at:
                            continue        # 일정 전에 보낼 수 있는 시각이 없다.
                else:
                    # 결과는 일정 뒤에만 묻는다. 시각을 모르면 다음 날이다.
                    due = event_at + timedelta(hours=2) if event_at else due + timedelta(days=1)
            result.append({
                "id": "memory:" + candidate["type"] + ":" + candidate["memory_id"],
                "kind": kind, "due_at": due.isoformat(),
                "source_seq": source, "topic": memory["text"], "status": "pending"})
        return result

    def active_scene(self):
        frame = self.store.frame(self.user_id, self.character_id)
        return {"id": frame["scene_id"], "source": "memlab"} if frame["scene_id"] else None

    def latest_resumable_scene(self):
        scenes = self.store.scenes(self.user_id, self.character_id)
        return {"id": scenes[-1]["scene_id"], "source": "memlab"} if scenes else None

    def process_pending(self):
        return self.engine.process_pending(user_id=self.user_id)

    def retrieve(self, query, *, now, active_scene_id=None):
        result = self.engine.recall({
            "user_id": self.user_id, "character_id": self.character_id,
            "text": query, "now": now, "scene": active_scene_id, "budget_tokens": 700,
        })
        self.last_recall_timings = dict(result.get("timings", {}))
        return result["cards"]

    @staticmethod
    def _mapped(memory):
        result = dict(memory)
        result["source_seqs"] = [
            int(source["message_id"].removeprefix("event-"))
            for source in memory.get("sources", [])
            if source["message_id"].startswith("event-")]
        return result

    def list(self):
        return [self._mapped(memory) for memory in
                self.engine.list_memories(self.user_id, self.character_id)]

    def _find(self, memory_id):
        found = next((memory for memory in self.list() if memory["id"] == memory_id), None)
        if found is None:
            raise MemoryRuleError("unknown_memory")
        return found

    def correct(self, memory_id, new_text, **options):
        self._find(memory_id)
        if not isinstance(new_text, str) or not new_text.strip():
            raise MemoryRuleError("empty_text")
        new_id = self.engine.edit(memory_id, new_text, ts=self.clock())
        return self._find(new_id)

    def set_archived(self, memory_id, archived):
        self._find(memory_id)
        operation = self.engine.archive if archived else self.engine.restore
        operation(memory_id, ts=self.clock())
        return self._find(memory_id)

    def delete(self, memory_id):
        memory = self._find(memory_id)
        self.engine.delete(memory_id, ts=self.clock())
        return memory["source_seqs"]

    def tombstones(self):
        # 비가역 삭제의 원문·주장은 반환하지 않는다.
        return []

    def invalidated_sources(self):
        """정정된 기억의 근거 seq와, memlab이 원문을 지운(삭제) 메시지의 seq. 원문은 읽지 않는다.

        삭제 로그(ops)에는 기억 ID만 남고 근거 메시지는 남지 않으므로, 삭제 때 memlab이
        남기는 메시지의 redacted 표시를 쓴다.
        """
        # list()는 기억마다 출처를 조회하므로 매 턴 쓰지 않고 한 번에 읽는다. 판정은 list와 같다.
        sources = self.store.all_sources(self.user_id)
        result = {int(source.removeprefix("event-")): "corrected"
                  for claim_id in self.engine._superseded_set(self.user_id)
                  for source in sources.get(claim_id, ()) if source.startswith("event-")}
        rows = self.store.conn.execute(
            "SELECT id FROM messages WHERE user_id=? AND redacted>0", (self.user_id,))
        result.update({int(row[0].removeprefix("event-")): "deleted"
                       for row in rows if row[0].startswith("event-")})
        return result

    def add_self(self, *, key, text, at, events):
        """서하 자신에게 있었던 일(L2)을 캐릭터 자기 기억(char_self)으로 넣는다. key로 한 번만.

        추출기를 거치지 않는다. 대화 이벤트가 아니라서 출처 메시지를 따로 만들고 처리 완료로 둔다.
        """
        if self.store.message(key) is not None:
            return
        moment = datetime.fromisoformat(at)
        ts = moment.timestamp()
        self.store.insert_message({
            "id": key, "user_id": self.user_id, "character_id": self.character_id, "ts": ts,
            "ts_iso": at, "speaker": "character", "text": text, "device": None, "room_id": None,
            "scene_id": None, "in_scene": False, "frame_source": "none"})
        self.store.mark_processed([key], True)
        claim_id = self.store.insert_claim({
            "user_id": self.user_id, "character_id": self.character_id, "scope": "relationship",
            "subject": "character", "kind": "event", "evidence": "char_self", "text": text,
            "quote": text, "source_msg": key, "q_start": 0, "q_end": len(text),
            "event_date": moment.astimezone().date().isoformat(), "importance": 1.0,
            "status": "active", "created_ts": ts, "created_by": "world"}, [(key, 0, len(text))])
        self.engine._index_claim(self.store.claim(claim_id))

    def add_manual(self, text, kind):
        """서랍에서 직접 적은 기억. 추출기를 거치지 않고 근거 말이 없다. 고친 값(user_edit)처럼 먼저 믿는다."""
        moment = datetime.fromisoformat(self.clock())
        claim_id = self.store.insert_claim({
            "user_id": self.user_id, "character_id": self.character_id, "scope": "relationship",
            "subject": "user", "kind": kind, "evidence": "user_edit", "text": text, "quote": text,
            "source_msg": "manual", "q_start": 0, "q_end": len(text), "importance": 2.0,
            "status": "active", "user_edited": 1, "created_ts": moment.timestamp(),
            "created_by": "user_add"}, [])
        self.engine._index_claim(self.store.claim(claim_id))
        return self._find(claim_id)

    def add(self, **options):
        raise MemoryRuleError("use_memlab_extraction")

    def export(self):
        return self.engine.export(self.user_id)

    def wipe(self):
        self.engine.delete_user(self.user_id)
        self.store.conn.commit()
        self.store.conn.execute("VACUUM")
        self._wipe_vector_cache()

    def _wipe_vector_cache(self):
        """검색 벡터 캐시(memlab-cache)는 원문에서 만든 값이라 전체 삭제 때 함께 지운다."""
        embedder = getattr(self.engine, "embedder", None)
        disk, path = getattr(embedder, "_disk", None), getattr(embedder, "path", None)
        if disk is None or path is None:
            return
        disk.clear()
        embedder._dirty = False
        Path(path).unlink(missing_ok=True)

    def close(self):
        self.store.conn.close()
