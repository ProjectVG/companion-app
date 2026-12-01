"""엔진 실행 단위: 저장소·대화·기억·감정·장면·먼저 말 걸기·관측을 한데 묶는다.

모델은 포함하지 않는다. 두 자리에 꽂는다.
- Responder.generate(context) -> Reply | str : 답변·먼저 건 말의 문장
- Analyzer.analyze(context, reply_text) -> dict : 기억 후보, 평가 사건, 약속 일정, 장면 갱신
모델이 정해지지 않은 기본 상태(UnconfiguredResponder)에서는 턴이 model_unavailable로
실패하고 입력은 보존된다. EchoResponder는 배선 확인용 모의 응답이며 품질 증거가 아니다.

모든 공개 메서드는 하나의 잠금으로 직렬화한다. 답변 생성은 잠금 밖에서 하므로
생성 중에도 새 입력을 받는다(CONV-02).
"""

import json
import logging
import os
import threading
import time
import uuid
from dataclasses import dataclass, field
from decimal import Decimal
from datetime import datetime, timezone
from pathlib import Path

from . import affect as affect_model
from .affect import AffectRuleError, AffectStore
from .character import default_character
from .conversation import ConversationEngine, _rejected, _response
from .memory import MemoryRuleError, MemoryStore
from .proactive import (DEFAULT_SETTINGS, Schedule, SettingsError, decide,
                        validate_settings)
from .safety import CRISIS_REPLY, assess
from .scenes import SceneError, Scenes
from .store import Database, SqliteEventStore, dumps
from .telemetry import RATING_LABELS, Telemetry

APP_VERSION = "0.1.0-dev"
WEEKDAYS_KO = ("월요일", "화요일", "수요일", "목요일", "금요일", "토요일", "일요일")
TRANSCRIPT_WINDOW = 40
log = logging.getLogger("companion_engine.runtime")


class ResponderError(Exception):
    def __init__(self, code, retryable=True):
        super().__init__(code)
        self.code = code
        self.retryable = retryable


@dataclass
class Reply:
    text: str
    usage: dict = field(default_factory=dict)  # 비용·토큰 등(NFR-05). 원문 금지.


class UnconfiguredResponder:
    """모델 미정 상태. 항상 재시도 가능한 model_unavailable로 실패한다."""

    name = "unconfigured"

    def generate(self, context):
        raise ResponderError("model_unavailable", retryable=True)


class EchoResponder:
    """배선 확인용 모의 응답. 대화 품질 평가에 쓰지 않는다."""

    name = "mock-echo"

    def generate(self, context):
        if context["mode"] == "proactive":
            return Reply(f"[모의 응답] 먼저 말 걸기 계기: {context['trigger']['kind']}")
        texts = [e["text"] for e in context["inputs"]["carried_over"]
                 + context["inputs"]["reply_to"]]
        return Reply("[모의 응답] 받은 말: " + " / ".join(texts), {"cost": 0})


def _local_now():
    return datetime.now().astimezone()


class Companion:
    def __init__(self, db_path, *, responder=None, analyzer=None, character=None,
                 clock=_local_now, app_version=APP_VERSION, memory_factory=None):
        self.memory_factory = memory_factory
        self.db_path = db_path
        self.responder = responder or UnconfiguredResponder()
        self.analyzer = analyzer
        self.character = character or default_character()
        self._now = clock
        self.app_version = app_version
        self.lock = threading.RLock()
        self.memory_lock = threading.RLock()
        self._open()

    # 구성

    def _utc(self):
        return self._now().astimezone(timezone.utc).isoformat()

    def _open(self):
        self._epoch = uuid.uuid4().hex
        self.db = Database(self.db_path)
        self.memory = (self.memory_factory(self._utc) if self.memory_factory
                       else MemoryStore(self.db, self._utc))
        self.affect = AffectStore(self.db, self._utc)
        self.schedule = Schedule(self.db, self._utc)
        self.scenes = Scenes(self.db, self._utc)
        self.telemetry = Telemetry(
            self.db, lambda: self._settings("telemetry")["enabled"],
            app_version=self.app_version, config_version=self.config_version)
        # 재시작 시 실행 중이던 턴은 여기서 interrupted로 확정된다.
        self.engine = ConversationEngine(
            store=SqliteEventStore(self.db), clock=self._utc,
            proactive_enabled=self._settings("proactive")["enabled"])

    @property
    def config_version(self):
        responder = getattr(self.responder, "name", type(self.responder).__name__)
        return (f"{responder}+{affect_model.PARAMS['version']}"
                f"+{self.character['version']}")

    def close(self):
        with self.lock:
            self._epoch = None
            if self.memory_factory:
                with self.memory_lock:
                    self.memory.close()
            self.db.close()

    def _settings(self, key):
        rows = self.db.execute("SELECT value FROM settings WHERE key=?", (key,))
        stored = json.loads(rows[0][0]) if rows else {}
        defaults = DEFAULT_SETTINGS if key == "proactive" else {"enabled": False}
        return {**defaults, **stored}

    def _save_settings(self, key, value):
        with self.db.transaction() as conn:
            conn.execute("INSERT OR REPLACE INTO settings VALUES (?, ?)",
                         (key, dumps(value)))

    def _day(self):
        return self._now().date().isoformat()

    # 대화 계약 경계

    def handle(self, request):
        with self.lock:
            last_text = next((e for e in reversed(self.engine.events())
                              if e["type"] in ("input.accepted", "proactive.sent",
                                               "reply.completed")), None)
            response = self.engine.handle(request)
            if response.get("type") == "input.receipt" and response["status"] == "accepted":
                if last_text and last_text["type"] == "proactive.sent":
                    self.telemetry.record("proactive.replied", day=self._day())
            if response.get("type") == "retry.receipt" and response["status"] == "accepted":
                self.telemetry.record("turn.retried", day=self._day())
            return response

    # 턴 처리

    def process_next_turn(self):
        """대기 중인 턴 하나를 생성해 확정한다. 할 일이 없으면 None."""
        with self.lock:
            turn = self.engine.start_turn()
            if turn is None:
                return None
            t0 = time.perf_counter()
            budget = getattr(self.responder, "budget", None)
            budget_before = budget.summary() if budget is not None else None
            try:
                context = self.build_context(turn)
            except Exception:
                log.warning("context preparation failed")
                self.engine.fail_turn(turn["turn_id"], turn["attempt"],
                                      "model_unavailable", retryable=True)
                return {"turn_id": turn["turn_id"], "outcome": "failed",
                        "failure_code": "model_unavailable"}
            context["session_epoch"] = self._epoch
            t1 = time.perf_counter()
        usage, outcome = {}, "completed"
        try:
            if context["safety"]["crisis"]:
                reply = Reply(CRISIS_REPLY, {"kind": "safety_template"})
            else:
                reply = self.responder.generate(context)
                if isinstance(reply, str):
                    reply = Reply(reply)
                if not (isinstance(reply.text, str) and reply.text.strip()):
                    raise ResponderError("internal_error", retryable=True)
            usage = dict(reply.usage)
            failure = None
        except ResponderError as error:
            failure = (error.code if error.code in ("model_unavailable", "timeout",
                                                    "interrupted", "internal_error")
                       else "internal_error", error.retryable)
        except TimeoutError:
            failure = ("timeout", True)
        except Exception:  # noqa: BLE001 - 생성기 오류는 턴 실패로 확정한다.
            log.warning("responder raised")  # 원문을 남기지 않는다.
            failure = ("internal_error", True)
        t2 = time.perf_counter()
        with self.lock:
            if context["session_epoch"] != self._epoch:
                return {"turn_id": turn["turn_id"], "outcome": "discarded"}
            if failure:
                outcome = "failed"
                applied = self.engine.fail_turn(turn["turn_id"], turn["attempt"],
                                                failure[0], retryable=failure[1])
            else:
                applied = self.engine.complete_turn(turn["turn_id"], turn["attempt"],
                                                    reply.text)
            t3 = time.perf_counter()
            if not applied:
                return {"turn_id": turn["turn_id"], "outcome": "discarded"}
        analysis = {}
        if not failure and self.analyzer is not None:
            analysis = self._apply_analysis(context, reply.text)
        with self.lock:
            if context["session_epoch"] != self._epoch:
                return {"turn_id": turn["turn_id"], "outcome": "discarded"}
            if budget_before is not None:
                budget_after = budget.summary()
                usage["api_calls"] = budget_after["reserved_calls"] - budget_before["reserved_calls"]
                usage["all_stages_known_cost_usd"] = str(
                    Decimal(budget_after["known_cost_usd"]) - Decimal(budget_before["known_cost_usd"]))
                usage["unknown_cost_calls"] = (budget_after["unknown_cost_calls"]
                                               - budget_before["unknown_cost_calls"])
            metrics = {
                "outcome": outcome,
                "failure_code": failure[0] if failure else None,
                "stages_ms": {"context": round((t1 - t0) * 1000, 3),
                              "generate": round((t2 - t1) * 1000, 3),
                              "persist": round((t3 - t2) * 1000, 3)},
                "usage": usage,
                "config_version": self.config_version,
            }
            with self.db.transaction() as conn:
                conn.execute("INSERT OR REPLACE INTO turn_metrics VALUES (?, ?, ?)",
                             (turn["turn_id"], turn["attempt"], dumps(metrics)))
            self.telemetry.record("turn.failed" if failure else "turn.completed",
                                  day=self._day(), ms=(t3 - t0) * 1000)
            return {"turn_id": turn["turn_id"], "attempt": turn["attempt"],
                    "outcome": outcome, "analysis": analysis, "metrics": metrics}

    def build_context(self, turn):
        """응답 생성기에 넘길 맥락. 지운 원문은 들어가지 않는다."""
        now = self._now()
        if self.memory_factory:
            with self.memory_lock:
                self.memory.sync(self.engine.events())
        inputs = self.engine.turn_inputs(turn["turn_id"])
        current = inputs["carried_over"] + inputs["reply_to"]
        first_seq = min(e["seq"] for e in current)
        earlier = self.engine.transcript(before_seq=first_seq)
        gap = None
        if earlier:
            gap = (now - datetime.fromisoformat(earlier[-1]["at"])).total_seconds()
        query = " ".join(e["text"] for e in current if e.get("text"))
        scene = (self.memory.active_scene() if self.memory_factory
                 else self.scenes.active())
        resumable = None if scene else (
            self.memory.latest_resumable_scene() if self.memory_factory
            else self.scenes.latest_resumable())
        state = affect_model.compute(self.affect.list(), self._utc(), self.character)
        safety = assess(query)
        instructions = []
        if safety["ai_question"]:
            instructions.append("must_disclose_ai_if_asked_seriously")
        if state["user_mood"] and not state["user_mood"]["assert_allowed"]:
            instructions.append("confirm_user_mood_before_asserting")
        return {
            "mode": "reply",
            "character": self.character,
            "time": {
                "now": now.isoformat(),
                "date": now.date().isoformat(),
                "weekday": WEEKDAYS_KO[now.weekday()],
                "local_time": now.strftime("%H:%M"),
                "seconds_since_previous_message": gap,
            },
            "turn": {"turn_id": turn["turn_id"], "attempt": turn["attempt"]},
            "inputs": inputs,
            "transcript": [e for e in earlier if e["seq"] not in
                           {c["seq"] for c in current}][-TRANSCRIPT_WINDOW:],
            "memories": self.memory.retrieve(
                query, now=self._utc(),
                active_scene_id=scene["id"] if scene else None),
            "affect": {k: state[k] for k in
                       ("character_mood", "relationship", "user_mood")},
            "recent_affect_changes": state["history"][-5:],
            "scene": scene,
            "resumable_scene": resumable,
            "open_promises": [i for i in self.schedule.list()
                              if i["status"] == "pending"],
            "safety": safety,
            "instructions": instructions,
        }

    def _apply_analysis(self, context, reply_text):
        """분석기 결과를 규칙 검사 후 반영한다. 어긴 항목은 버리고 코드만 남긴다."""
        try:
            analysis = self.analyzer.analyze(context, reply_text) or {}
        except Exception:  # noqa: BLE001
            log.warning("analyzer raised")
            return {"applied": 0, "rejected": ["analyzer_error"]}
        with self.memory_lock:
            if context["session_epoch"] != self._epoch:
                return {"applied": 0, "rejected": ["stale_session"]}
            if self.memory_factory:
                self.memory.sync(self.engine.events())
                self.memory.process_pending()
                analysis.pop("memories", None)
                analysis.pop("corrections", None)
        with self.lock:
            if context["session_epoch"] != self._epoch:
                return {"applied": 0, "rejected": ["stale_session"]}
            events = self.engine.events()
            applied, rejected = 0, []
            before = affect_model.compute(self.affect.list(), self._utc(), self.character)
            operations = (
                [("memory", m) for m in analysis.get("memories", [])]
                + [("correction", c) for c in analysis.get("corrections", [])]
                + [("appraisal", a) for a in analysis.get("appraisals", [])]
                + [("schedule", s) for s in analysis.get("schedule", [])]
                + [("scene", s) for s in analysis.get("scenes", [])]
            )
            for kind, item in operations:
                try:
                    if kind == "memory":
                        self.memory.add(events=events, **item)
                    elif kind == "correction":
                        self.memory.correct(item["memory_id"], item["text"],
                                            source_seqs=item.get("source_seqs", ()),
                                            events=events)
                        self.telemetry.record("memory.corrected", day=self._day())
                    elif kind == "appraisal":
                        self.affect.add(item["kind"], item["source_seq"], events,
                                        label=item.get("label"),
                                        confidence=item.get("confidence"))
                    elif kind == "schedule":
                        self.schedule.add(item["kind"], item["due_at"], item["source_seq"],
                                          item["topic"], events)
                    elif kind == "scene":
                        if item.get("action") == "start":
                            self.scenes.start(item["title"], item["place"],
                                              item["source_seq"], events)
                        else:
                            self.scenes.update(item["scene_id"], item["source_seq"], events,
                                               place=item.get("place"),
                                               last_event=item.get("last_event"),
                                               status=item.get("status"))
                    applied += 1
                except (MemoryRuleError, AffectRuleError, SettingsError, SceneError) as error:
                    rejected.append(error.code)
                except (KeyError, TypeError):
                    rejected.append("malformed")
            after = affect_model.compute(self.affect.list(), self._utc(), self.character)
            if after["relationship"] != before["relationship"]:
                self.telemetry.record("relationship.changed", day=self._day())
            if after["character_mood"].keys() != before["character_mood"].keys() or any(
                    abs(after["character_mood"][k]["intensity"]
                        - before["character_mood"][k]["intensity"]) > 0.05
                    for k in after["character_mood"] if k in before["character_mood"]):
                self.telemetry.record("emotion.changed", day=self._day())
            return {"applied": applied, "rejected": rejected}

    # 먼저 말 걸기

    def tick(self):
        """정책이 허용하면 먼저 말을 건다. 결과와 이유 코드를 돌려준다."""
        with self.lock:
            settings = self._settings("proactive")
            self.engine.proactive_enabled = settings["enabled"]
            candidates = self.schedule.list()
            if self.memory_factory:
                candidates += self.memory.schedule_candidates(self._now())
            used_triggers = {event.get("trigger", {}).get("id") for event in self.engine.events()
                             if event["type"] == "proactive.sent"}
            candidates = [item for item in candidates
                          if f"{item['kind']}:{item['id']}" not in used_triggers]
            trigger, reason = decide(self._now(), settings,
                                     events=self.engine.events(), schedule=candidates)
            if trigger is None:
                return {"sent": False, "reason": reason}
            item = next((item for item in candidates
                         if item["id"] == trigger["schedule_id"]), None)
            now = self._now()
            context = {
                "mode": "proactive",
                "session_epoch": self._epoch,
                "character": self.character,
                "trigger": {"id": trigger["id"], "kind": trigger["kind"],
                            "topic": item["topic"] if item else None,
                            "source_seq": item["source_seq"] if item else None},
                "time": {"now": now.isoformat(), "date": now.date().isoformat(),
                         "weekday": WEEKDAYS_KO[now.weekday()],
                         "local_time": now.strftime("%H:%M")},
                "transcript": self.engine.transcript()[-TRANSCRIPT_WINDOW:],
                "affect": {k: v for k, v in affect_model.compute(
                    self.affect.list(), self._utc(), self.character).items()
                    if k in ("character_mood", "relationship")},
                "instructions": ["do_not_invent_outcomes", "no_pressure_to_reply"],
            }
        try:
            reply = self.responder.generate(context)
            text = reply if isinstance(reply, str) else reply.text
        except Exception:  # noqa: BLE001 - 다음 tick에 다시 시도한다.
            return {"sent": False, "reason": "generation_failed"}
        with self.lock:
            if context["session_epoch"] != self._epoch:
                return {"sent": False, "reason": "stale_session"}
            current_trigger, _ = decide(
                self._now(), self._settings("proactive"),
                events=self.engine.events(), schedule=candidates)
            if current_trigger is None or current_trigger["id"] != trigger["id"]:
                return {"sent": False, "reason": "policy_changed"}
            sent = self.engine.send_proactive(trigger["id"], trigger["kind"], text)
            if sent is None:
                return {"sent": False, "reason": "blocked_by_contract"}
            if item and self.schedule.get(item["id"]) is not None:
                self.schedule.set_status(item["id"], "sent")
            self.telemetry.record("proactive.sent", day=self._day())
            return {"sent": True, "reason": reason, "event": sent}

    # 제어 API (설정·기억 통제·데이터 관리·관측)

    _CONTROL_FIELDS = {
        "settings.get": set(),
        "settings.update": {"changes"},
        "memory.list": set(),
        "memory.correct": {"memory_id", "text"},
        "memory.archive": {"memory_id"},
        "memory.restore": {"memory_id"},
        "memory.delete": {"memory_id", "redact_sources"},
        "state.get": set(),
        "feedback.rate": {"seq", "label"},
        "telemetry.get": set(),
        "telemetry.delete": set(),
        "data.export": set(),
        "data.wipe": {"confirm"},
    }

    def control(self, request):
        if not isinstance(request, dict):
            return _rejected("invalid_request")
        if type(request.get("v")) is not int or request["v"] != 1:
            return _rejected("unsupported_version")
        request_type = request.get("type")
        expected = self._CONTROL_FIELDS.get(request_type) if isinstance(
            request_type, str) else None
        if expected is None or set(request) != expected | {"v", "type"}:
            return _rejected("invalid_request")
        with self.lock:
            try:
                if self.memory_factory and request_type.startswith(("memory.", "data.")):
                    with self.memory_lock:
                        return getattr(self, "_c_" + request_type.replace(".", "_"))(request)
                return getattr(self, "_c_" + request_type.replace(".", "_"))(request)
            except (MemoryRuleError, SettingsError) as error:
                return _rejected(error.code)

    def _c_settings_get(self, _):
        return _response("settings.state", proactive=self._settings("proactive"),
                         telemetry=self._settings("telemetry"))

    def _c_settings_update(self, request):
        changes = request["changes"]
        if not isinstance(changes, dict) or not changes or not set(changes) <= {
                "proactive", "telemetry"}:
            return _rejected("invalid_request")
        new = {}
        if "proactive" in changes:
            new["proactive"] = validate_settings(self._settings("proactive"),
                                                 changes["proactive"])
        if "telemetry" in changes:
            t = changes["telemetry"]
            if not isinstance(t, dict) or set(t) != {"enabled"} or type(
                    t["enabled"]) is not bool:
                return _rejected("invalid_value")
            new["telemetry"] = t
        with self.db.transaction():
            for key, value in new.items():
                self._save_settings(key, value)
        self.engine.proactive_enabled = self._settings("proactive")["enabled"]
        return self._c_settings_get(request)

    def _c_memory_list(self, _):
        return _response("memory.list", memories=self.memory.list(),
                         deleted_count=len(self.memory.tombstones()))

    def _c_memory_correct(self, request):
        new = self.memory.correct(request["memory_id"], request["text"])
        self.telemetry.record("memory.corrected", day=self._day())
        return _response("memory.updated", memory=new)

    def _c_memory_archive(self, request):
        return _response("memory.updated",
                         memory=self.memory.set_archived(request["memory_id"], True))

    def _c_memory_restore(self, request):
        return _response("memory.updated",
                         memory=self.memory.set_archived(request["memory_id"], False))

    def _c_memory_delete(self, request):
        if type(request["redact_sources"]) is not bool:
            return _rejected("invalid_request")
        with self.db.transaction():
            sources = self.memory.delete(request["memory_id"])
            redacted = []
            if request["redact_sources"]:
                for seq in sources:
                    if self.engine.redact(seq):
                        redacted.append(seq)
        self.db.compact()
        self.telemetry.record("memory.deleted", day=self._day())
        return _response("memory.deleted", memory_id=request["memory_id"],
                         redacted_seqs=redacted)

    def _c_state_get(self, _):
        state = affect_model.compute(self.affect.list(), self._utc(), self.character)
        return _response("state", affect=state, scenes=self.scenes.list(),
                         schedule=self.schedule.list(),
                         character={"id": self.character["id"],
                                    "version": self.character["version"]},
                         config_version=self.config_version)

    def _c_feedback_rate(self, request):
        seq, label = request["seq"], request["label"]
        if label not in RATING_LABELS or type(seq) is not int:
            return _rejected("invalid_request")
        events = self.engine.events()
        if not (1 <= seq <= len(events)) or events[seq - 1]["type"] not in (
                "reply.completed", "proactive.sent"):
            return _rejected("invalid_request")
        recorded = self.telemetry.record("rating." + label, day=self._day())
        return _response("feedback.receipt", recorded=recorded)

    def _c_telemetry_get(self, _):
        return _response("telemetry.summary", enabled=self._settings(
            "telemetry")["enabled"], rows=self.telemetry.summary(),
            dropped=self.telemetry.dropped)

    def _c_telemetry_delete(self, _):
        self.telemetry.delete_all()
        return _response("telemetry.deleted")

    def _c_data_export(self, _):
        """CTRL-07: 사용자 데이터 전부. 관측 집계와 운영 지표도 포함한다."""
        def rows(table):
            return [json.loads(r[0]) for r in self.db.execute(
                f"SELECT body FROM {table}")]
        return _response(
            "data.export",
            exported_at=self._utc(),
            app_version=self.app_version,
            events=self.engine.events(),
            memories=self.memory.list(),
            memory_tombstones=self.memory.tombstones(),
            memory_component=self.memory.export() if self.memory_factory else None,
            appraisals=self.affect.list(),
            schedule=self.schedule.list(),
            scenes=self.scenes.list(),
            settings={"proactive": self._settings("proactive"),
                      "telemetry": self._settings("telemetry")},
            api_budget=(self.responder.budget.summary()
                        if getattr(self.responder, "budget", None) is not None else None),
            turn_metrics=rows("turn_metrics"),
            telemetry=self.telemetry.summary(),
        )

    def _c_data_wipe(self, request):
        """CTRL-07: 전부 지운다. 파일 자체를 삭제하고 빈 저장소로 다시 연다."""
        if request["confirm"] != "DELETE_ALL":
            return _rejected("confirmation_required")
        if self.memory_factory:
            self.memory.wipe()
            self.memory.close()
        self.db.close()
        if self.db_path != ":memory:":
            path = Path(self.db_path)
            for candidate in (path, Path(str(path) + "-journal"),
                              Path(str(path) + "-wal"), Path(str(path) + "-shm")):
                if candidate.exists():
                    os.remove(candidate)
        self._open()
        return _response("data.wiped")
