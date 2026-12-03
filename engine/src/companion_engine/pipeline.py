"""대화 파이프라인 단계. 각 단계는 명시적인 입력만 받는 평범한 함수다.

Companion은 잠금·epoch 재확인과 단계 호출 순서만 맡는다. 단계를 추가할 때는 이 모듈의
함수 하나와 Companion.process_next_turn의 호출 한 줄만 바뀐다. Companion 객체를 넘기지
않으며, 필요한 의존성은 아래 dataclass의 필드로 드러낸다.

턴 단계: begin_turn → prepare_context → generate_reply → commit_turn → build_metrics
후처리 단계: claim_postprocess → run_postprocess(분석기 → consolidate → 상태 반영)

운영 로그 이름은 이동 전과 같은 companion_engine.runtime을 쓴다.
"""

import logging
import math
import time
from concurrent.futures import wait
from dataclasses import dataclass, field
from datetime import datetime, timezone

from . import affect as affect_model
from .affect import AffectRuleError
from .memory import MemoryRuleError
from .memory_errors import StaleMemoryWork
from .ports import RecallQuery, Reply, ResponderError, TextDelta
from .proactive import TRANSCRIPT_WINDOW, WEEKDAYS_KO, SettingsError
from .response import limit_messages
from .safety import CRISIS_REPLY, assess
from .scenes import SceneError

log = logging.getLogger("companion_engine.runtime")

MAX_ANALYSIS_RETRIES = 3


def utc_iso(moment):
    return moment.astimezone(timezone.utc).isoformat()


def needs_postprocess(analyzer, memory):
    """후처리 큐가 필요한가: 분석기가 있거나 백엔드가 스스로 추출할 때."""
    return analyzer is not None or memory.extracts


# ---------------------------------------------------------------- 턴 시작


@dataclass
class TurnStart:
    turn: dict
    epoch: str
    t0: float
    queue_ms: float
    analysis_active: bool
    revision: int = 0       # 생성 시작 시점의 기억 revision. 바뀌면 이 맥락은 옛 것이다.


def begin_turn(gate, engine, storage, now):
    """생성할 턴을 시작한다. 없으면 None. 후처리와 겹쳤는지도 남긴다(원문 없음)."""
    with gate.lock:
        turn = engine.start_turn()
        if turn is None:
            return None
        epoch, revision = gate.snapshot()
        t0 = time.perf_counter()
        inputs = engine.turn_inputs(turn["turn_id"])
        queued_at = min(e["at"] for e in inputs["reply_to"])
        if turn["attempt"] > 1:
            queued_at = next(e["at"] for e in reversed(engine.events())
                             if e["type"] == "turn.retry_accepted"
                             and e["turn_id"] == turn["turn_id"])
        queue_ms = max(0, (now() - datetime.fromisoformat(queued_at)).total_seconds() * 1000)
        return TurnStart(turn, epoch, t0, queue_ms, storage.jobs_any_running(), revision)


# ---------------------------------------------------------------- 맥락 준비


@dataclass(frozen=True)
class ContextDeps:
    gate: object
    engine: object
    memory: object          # MemoryBackend
    affect: object
    schedule: object
    character: dict
    now: object             # () -> datetime
    read_pool: object       # ThreadPoolExecutor


def prepare_context(deps, turn, *, details=None):
    """입력 스냅샷 뒤 기억 회상과 상태 계산을 병렬 실행한다.

    details는 단계별 소요 시간을 채우는 출력 인자다. 실패해도 그때까지의 값이 남는다.
    """
    details = details if details is not None else {}
    gate = deps.gate
    start = time.perf_counter()
    with gate.lock:
        now, epoch = deps.now(), gate.epoch
        inputs = deps.engine.turn_inputs(turn["turn_id"])
        current = inputs["carried_over"] + inputs["reply_to"]
        earlier = deps.engine.transcript(before_seq=min(e["seq"] for e in current))
        events, appraisals = deps.engine.events(), deps.affect.list()
        promises = [i for i in deps.schedule.list() if i["status"] == "pending"]
    details["snapshot"] = round((time.perf_counter() - start) * 1000, 3)
    query = " ".join(e["text"] for e in current if e.get("text"))
    now_utc = utc_iso(now)
    recall_query = RecallQuery(text=query, now_utc=now_utc, events=events)

    def timed(name, function):
        before = time.perf_counter()
        value = function()
        details[name] = round((time.perf_counter() - before) * 1000, 3)
        return value

    def recall():
        waiting = time.perf_counter()
        with gate.memory_lock:
            details["memory_wait"] = round((time.perf_counter() - waiting) * 1000, 3)
            if epoch != gate.epoch:
                raise RuntimeError("stale context")
            result = deps.memory.recall(recall_query)
            details.update(result.timings)
            return result

    recall_future = deps.read_pool.submit(recall)
    affect_future = deps.read_pool.submit(
        timed, "affect",
        lambda: affect_model.compute(appraisals, now_utc, deps.character))
    safety = timed("safety", lambda: assess(query))
    try:
        recalled = recall_future.result()
        state = affect_future.result()
    finally:
        # 실패해도 다른 작업이 다음 저장소 생명주기로 넘어가지 않는다.
        wait((recall_future, affect_future))
    instructions = []
    if safety["ai_question"]:
        instructions.append("must_disclose_ai_if_asked_seriously")
    if state["user_mood"] and not state["user_mood"]["assert_allowed"]:
        instructions.append("confirm_user_mood_before_asserting")
    gap = ((now - datetime.fromisoformat(earlier[-1]["at"])).total_seconds()
           if earlier else None)
    return {"mode": "reply", "character": deps.character,
            "time": {"now": now.isoformat(), "date": now.date().isoformat(),
                     "weekday": WEEKDAYS_KO[now.weekday()],
                     "local_time": now.strftime("%H:%M"),
                     "seconds_since_previous_message": gap},
            "turn": {"turn_id": turn["turn_id"], "attempt": turn["attempt"]},
            "inputs": inputs, "transcript": earlier[-TRANSCRIPT_WINDOW:],
            "memories": recalled.cards,
            "affect": {k: state[k] for k in ("character_mood", "relationship", "user_mood")},
            "recent_affect_changes": state["history"][-5:],
            "scene": recalled.scene, "resumable_scene": recalled.resumable_scene,
            "open_promises": promises, "safety": safety, "instructions": instructions}


# ---------------------------------------------------------------- 답변 생성


@dataclass
class Generation:
    reply: Reply | None = None
    failure: tuple | None = None          # (code, retryable)
    provider_failure: str | None = None
    usage: dict = field(default_factory=dict)
    first_delta: float | None = None
    discarded: bool = False


def failure_of(error, *, context_ready):
    """예외를 ((코드, 재시도 가능), 공급자 코드, 사용량)으로 옮긴다."""
    if isinstance(error, ResponderError):
        code = (error.code if error.code in ("model_unavailable", "timeout",
                                             "interrupted", "internal_error")
                else "internal_error")
        return (code, error.retryable), error.code, dict(error.usage)
    if isinstance(error, TimeoutError):
        return ("timeout", True), None, {}
    log.warning("turn preparation or generation failed")
    return ("internal_error" if context_ready else "model_unavailable", True), None, {}


def generate_reply(responder, context, on_delta):
    """위기 템플릿 또는 모델 응답을 검증된 Reply로 만든다.

    on_delta(partial_text) -> bool 은 초안을 게시한다. False를 돌려주면 세션이 바뀐 것이므로
    생성을 멈추고 discarded로 돌려준다.
    """
    out = Generation()
    reply = None
    try:
        if context["safety"]["crisis"]:
            reply = Reply(CRISIS_REPLY, {"kind": "safety_template"})
        else:
            stream = getattr(responder, "stream", None)
            events = stream(context) if callable(stream) else [responder.generate(context)]
            partial = ""
            for event in events:
                if isinstance(event, TextDelta):
                    if not event.text:
                        continue
                    out.first_delta = out.first_delta or time.perf_counter()
                    partial += event.text
                    if not on_delta(partial):
                        out.discarded = True
                        return out
                else:
                    reply = Reply(event) if isinstance(event, str) else event
        if (not isinstance(reply, Reply) or not isinstance(reply.text, str)
                or not reply.text.strip()):
            raise ResponderError("internal_error", retryable=True)
        if reply.messages:
            if any(not isinstance(m, str) or not m.strip() for m in reply.messages):
                raise ResponderError("invalid_reply_messages", retryable=True)
            reply.messages = limit_messages(reply.messages)
        out.usage = dict(reply.usage)
        out.reply = reply
    except Exception as error:  # noqa: BLE001 - 코드로 옮겨 턴 실패로 확정한다.
        out.failure, out.provider_failure, out.usage = failure_of(error, context_ready=True)
    return out


# ---------------------------------------------------------------- 확정


def commit_turn(storage, engine, turn, outcome, *, postprocess):
    """답변(또는 실패)을 확정하고 후처리 작업을 같은 원자 구간에서 등록한다.

    확정 이벤트와 작업 등록 중 하나라도 실패하면 둘 다 취소된다. 이때 이 엔진의 인메모리
    로그도 저장소 기준으로 되돌려, 롤백된 이벤트가 공개 조회에 남지 않게 한다.
    롤백 뒤 쓰기가 가능하면 이 시도를 재시도 가능한 internal_error로 따로 확정해, 프로세스를
    다시 시작하지 않아도 사용자가 재시도할 수 있게 한다. 이때 outcome은 실패로 바뀌고 답변은
    버려진다(호출자의 결과·지표가 실패를 표시한다). 실패 확정까지 저장하지 못하면 원래 예외를
    그대로 올리며, 시도는 다음 시작 때의 복구(interrupted)에 맡긴다.
    호출자는 lock 안에서 부른다. 현재 시도에 반영됐으면 True.
    """
    try:
        with storage.atomic():
            if outcome.failure:
                applied = engine.fail_turn(turn["turn_id"], turn["attempt"],
                                           outcome.failure[0], retryable=outcome.failure[1])
            else:
                reply = outcome.reply
                applied = engine.complete_turn(turn["turn_id"], turn["attempt"], reply.text,
                                               messages=reply.messages or [reply.text])
                if applied and postprocess:
                    storage.jobs_enqueue(turn["turn_id"], turn["attempt"], engine.last_seq)
    except BaseException as error:
        _reload_quietly(engine)
        if not isinstance(error, Exception):
            raise
        failure = outcome.failure or ("internal_error", True)
        try:
            with storage.atomic():
                applied = engine.fail_turn(turn["turn_id"], turn["attempt"], failure[0],
                                           retryable=failure[1])
        except Exception:  # noqa: BLE001 - 원래 예외를 유지한다.
            _reload_quietly(engine)
            raise error from None
        log.warning("turn commit failed; attempt recorded as retryable failure")
        outcome.reply, outcome.failure = None, failure
        return applied
    return applied


def _reload_quietly(engine):
    try:
        engine.reload()
    except Exception:  # noqa: BLE001
        log.warning("event log reload failed after rollback")


# ---------------------------------------------------------------- 지표


def model_timings(usage):
    """연결 준비와 준비 후 첫 출력을 구분한다. 공급자가 준 값만 쓴다."""
    raw = usage.get("timings_ms") if isinstance(usage.get("timings_ms"), dict) else {}
    ready, first = raw.get("setup"), raw.get("first_delta")
    result = {}
    if isinstance(ready, (int, float)):
        result["connect_ready"] = ready
    if isinstance(first, (int, float)):
        result["first_delta"] = first
        if isinstance(ready, (int, float)) and first >= ready:
            result["first_output_after_ready"] = round(first - ready, 3)
    return result


def build_metrics(start, outcome, details, *, t1, t2, t3, config_version, postprocess):
    failure = outcome.failure
    return {
        "outcome": "failed" if failure else "completed",
        "failure_code": failure[0] if failure else None,
        "provider_failure_code": outcome.provider_failure,
        "stages_ms": {"queue": round(start.queue_ms, 3),
                      "context": round((t1 - start.t0) * 1000, 3),
                      "generate": round((t2 - t1) * 1000, 3),
                      "persist": round((t3 - t2) * 1000, 3),
                      "response_total": round((t3 - start.t0) * 1000 + start.queue_ms, 3)},
        "context_ms": details,
        "ttft_ms": (round((outcome.first_delta - start.t0) * 1000 + start.queue_ms, 3)
                    if outcome.first_delta else None),
        "model_timings_ms": model_timings(outcome.usage),
        "analysis_active_at_start": start.analysis_active,
        "usage": outcome.usage, "usage_scope": "reply", "config_version": config_version,
        "analysis_status": "pending" if not failure and postprocess else "not_required",
    }


def summarize_metrics(rows, config_version):
    """최근 지표 행에서 단계별 백분위를 계산한다. 원문·프롬프트는 포함하지 않는다."""
    summary = {}
    current = [row for row in rows if row.get("config_version") == config_version]
    names = {name for row in current for name in row.get("stages_ms", {})} | {"ttft"}

    def percentiles(values):
        values = sorted(values)
        return {"n": len(values), "p50_ms": values[math.ceil(len(values) * 0.5) - 1],
                "p95_ms": values[math.ceil(len(values) * 0.95) - 1]}

    for name in names:
        values = [value for row in current if row.get("outcome") == "completed"
                  and (value := (row.get("ttft_ms") if name == "ttft"
                                 else row.get("stages_ms", {}).get(name))) is not None]
        if values:
            summary[name] = percentiles(values)
    # 연결 준비와 준비 후 첫 출력은 따로 집계한다. 실패 요청의 도달 구간도 포함한다.
    for name in ("connect_ready", "first_output_after_ready"):
        values = [row["model_timings_ms"][name] for row in current
                  if name in (row.get("model_timings_ms") or {})]
        if values:
            summary["model_" + name] = percentiles(values)
    return {"sample_count": len(rows), "summary_config_version": config_version,
            "summary": summary, "recent": rows}


# ---------------------------------------------------------------- 후처리


@dataclass(frozen=True)
class PostprocessDeps:
    gate: object
    storage: object
    engine: object
    memory: object          # MemoryBackend
    analyzer: object | None
    affect: object
    schedule: object
    scenes: object
    telemetry: object
    character: dict
    now: object             # () -> datetime


class PostprocessState:
    """프로세스 메모리에만 두는 후처리 보조 상태. 초기화(wipe) 때 비운다."""

    def __init__(self):
        self.contexts = {}   # (turn_id, attempt) -> 턴 시작 때의 맥락 일부
        self.retries = {}    # (turn_id, attempt) -> StaleMemoryWork 재대기 횟수

    def clear(self):
        self.contexts.clear()
        self.retries.clear()


@dataclass
class PostprocessJob:
    turn_id: str
    attempt: int
    seq: int
    epoch: str
    revision: int
    reply_text: str | None
    queued_ms: float
    context: dict

    @property
    def key(self):
        return (self.turn_id, self.attempt)


def claim_postprocess(deps, state):
    """대기 중인 작업 하나를 running으로 바꾸고 입력 스냅샷과 함께 돌려준다. 없으면 None."""
    with deps.gate.lock:
        claimed = deps.storage.jobs_claim_next()
        if claimed is None:
            return None
        turn_id, attempt, seq = claimed
        key = (turn_id, attempt)
        try:
            epoch, revision = deps.gate.snapshot()
            event = deps.engine.events()[seq - 1]
            queued_ms = max(0, (deps.now() - datetime.fromisoformat(event["at"]))
                            .total_seconds() * 1000)
            context = state.contexts.pop(key, None)
            if context is None:
                context = {"scene": None, "session_epoch": epoch,
                           "turn": {"turn_id": turn_id, "attempt": attempt}}
            # 정정·삭제 후 큐에 남은 원문 사본을 다시 사용하지 않는다.
            inputs = deps.engine.turn_inputs(turn_id)
            context["inputs"] = {name: [e for e in values if e.get("text")]
                                 for name, values in inputs.items()}
        except BaseException:
            deps.storage.jobs_requeue(key)
            raise
        return PostprocessJob(turn_id, attempt, seq, epoch, revision, event["text"],
                              queued_ms, context)


def run_postprocess(job, deps, state):
    """분석기 → 기억 정리 → 상태 반영을 실행하고 작업 상태를 확정한다."""
    started = time.perf_counter()
    key = job.key
    try:
        analysis = apply_analysis(deps, job.context, job.reply_text,
                                  revision=job.revision, through_seq=job.seq)
        status = "failed" if analysis.get("rejected") else "completed"
    except StaleMemoryWork:
        # 진행 중 기억 변경과 겹쳤다. 아무것도 반영하지 않았으므로 같은 작업을 다시 대기시킨다.
        with deps.gate.lock:
            if job.epoch != deps.gate.epoch:
                return {"status": "discarded"}
            tries = state.retries.get(key, 0)
            if tries < MAX_ANALYSIS_RETRIES:
                state.retries[key] = tries + 1
                state.contexts[key] = job.context
                deps.storage.jobs_requeue(key)
                return {"status": "retry", "retries": tries + 1,
                        "analysis": {"applied": 0, "rejected": []}}
        analysis, status = {"applied": 0, "rejected": ["stale_memory_revision"]}, "failed"
    except Exception:  # noqa: BLE001
        log.warning("background analysis failed")
        analysis, status = {"applied": 0, "rejected": ["postprocess_error"]}, "failed"
    with deps.gate.lock:
        if job.epoch != deps.gate.epoch:
            return {"status": "discarded"}
        state.retries.pop(key, None)
        deps.storage.jobs_finish(key, status)
        metrics = deps.storage.metrics_get(key)
        if metrics:
            metrics["analysis_status"] = status
            metrics["stages_ms"]["analysis_queue"] = round(job.queued_ms, 3)
            metrics["stages_ms"]["postprocess"] = round(
                (time.perf_counter() - started) * 1000, 3)
            metrics["postprocess_ms"] = analysis.pop("stages_ms", {})
            deps.storage.metrics_save(key, metrics)
        return {"status": status, "analysis": analysis}


def apply_analysis(deps, context, reply_text, *, revision, through_seq):
    """분석기 결과를 규칙 검사 후 반영한다. 어긴 항목은 버리고 코드만 남긴다."""
    gate, memory = deps.gate, deps.memory
    started = time.perf_counter()
    analysis_errors = []
    # 근거 원문이 모두 지워졌으면 분석기를 부르지 않는다(삭제 후 재추출 방지).
    has_text = any(e.get("text") for values in context["inputs"].values() for e in values)
    try:
        analysis = ((deps.analyzer.analyze(context, reply_text) or {})
                    if deps.analyzer and has_text else {})
    except Exception:  # noqa: BLE001
        log.warning("analyzer raised")
        analysis = {}
        analysis_errors.append("analyzer_error")
    stages = {"analyzer": round((time.perf_counter() - started) * 1000, 3)}
    with gate.lock:
        events_snapshot = deps.engine.events()[:through_seq]
    started = time.perf_counter()
    with gate.memory_lock:
        if context["session_epoch"] != gate.epoch:
            return {"applied": 0, "rejected": ["stale_session"]}
        if revision != gate.revision:
            raise StaleMemoryWork()
        if memory.extracts:
            epoch = context["session_epoch"]
            analysis_errors += memory.consolidate(
                events_snapshot, lambda: gate.model_wait(epoch, revision))
            analysis.pop("memories", None)
            analysis.pop("corrections", None)
    stages["memory"] = round((time.perf_counter() - started) * 1000, 3)
    with gate.lock:
        if context["session_epoch"] != gate.epoch:
            return {"applied": 0, "rejected": ["stale_session"]}
        if revision != gate.revision:
            raise StaleMemoryWork()
        with deps.storage.atomic():
            events = deps.engine.events()
            applied, rejected = 0, analysis_errors
            known = {(a["kind"], a["source_seq"]) for a in deps.affect.list()}
            before = affect_model.compute(deps.affect.list(), utc_iso(deps.now()),
                                          deps.character)
            operations = (
                [("memory", m) for m in analysis.get("memories", [])]
                + [("correction", c) for c in analysis.get("corrections", [])]
                + [("appraisal", a) for a in analysis.get("appraisals", [])]
                + [("schedule", s) for s in analysis.get("schedule", [])]
                + [("scene", s) for s in analysis.get("scenes", [])]
            )
            day = deps.now().date().isoformat()
            for kind, item in operations:
                try:
                    source = item.get("source_seq") if isinstance(item, dict) else None
                    if (type(source) is int and 1 <= source <= len(events)
                            and events[source - 1].get("redacted")):
                        rejected.append("source_redacted")
                        continue
                    if kind == "appraisal":
                        if (item["kind"], item["source_seq"]) in known:
                            continue  # 같은 근거의 같은 사건은 한 번만 적용한다.
                        known.add((item["kind"], item["source_seq"]))
                    if kind == "memory":
                        memory.add(events=events, **item)
                    elif kind == "correction":
                        memory.correct(item["memory_id"], item["text"],
                                       source_seqs=item.get("source_seqs", ()),
                                       events=events)
                        deps.telemetry.record("memory.corrected", day=day)
                    elif kind == "appraisal":
                        deps.affect.add(item["kind"], item["source_seq"], events,
                                        label=item.get("label"),
                                        confidence=item.get("confidence"))
                    elif kind == "schedule":
                        deps.schedule.add(item["kind"], item["due_at"], item["source_seq"],
                                          item["topic"], events)
                    elif kind == "scene":
                        if item.get("action") == "start":
                            deps.scenes.start(item["title"], item["place"],
                                              item["source_seq"], events)
                        else:
                            deps.scenes.update(item["scene_id"], item["source_seq"], events,
                                               place=item.get("place"),
                                               last_event=item.get("last_event"),
                                               status=item.get("status"))
                    applied += 1
                except (MemoryRuleError, AffectRuleError, SettingsError, SceneError) as error:
                    rejected.append(error.code)
                except (KeyError, TypeError):
                    rejected.append("malformed")
            after = affect_model.compute(deps.affect.list(), utc_iso(deps.now()),
                                         deps.character)
            if after["relationship"] != before["relationship"]:
                deps.telemetry.record("relationship.changed", day=day)
            if after["character_mood"].keys() != before["character_mood"].keys() or any(
                    abs(after["character_mood"][k]["intensity"]
                        - before["character_mood"][k]["intensity"]) > 0.05
                    for k in after["character_mood"] if k in before["character_mood"]):
                deps.telemetry.record("emotion.changed", day=day)
            turn = context["turn"]
            deps.storage.jobs_finish((turn["turn_id"], turn["attempt"]),
                                     "failed" if rejected else "completed")
            return {"applied": applied, "rejected": rejected, "stages_ms": stages}
