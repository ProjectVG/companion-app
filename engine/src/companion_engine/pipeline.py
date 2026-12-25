"""대화 파이프라인 단계. 각 단계는 명시적인 입력만 받는 평범한 함수다.

Companion은 잠금·epoch 재확인과 단계 호출 순서만 맡는다. 단계를 추가할 때는 이 모듈의
함수 하나와 Companion.process_next_turn의 호출 한 줄만 바뀐다. Companion 객체를 넘기지
않으며, 필요한 의존성은 아래 dataclass의 필드로 드러낸다.

턴 단계: begin_turn → prepare_context → [turn_stages] → generate_reply → [reply_stages]
        → commit_turn → build_metrics (대괄호는 호출자가 넣는 사용자 단계, lock 밖에서 실행)
후처리 단계: claim_postprocess → run_postprocess(분석기 → consolidate → 상태 반영)

운영 로그 이름은 이동 전과 같은 companion_engine.runtime을 쓴다.
"""

import errno
import logging
import math
import sqlite3
import time
from concurrent.futures import wait
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import datetime, timezone

from . import affect as affect_model
from . import images as photos
from .affect import AffectRuleError, DefaultEmotion, DefaultRelationship
from .memory import MemoryRuleError
from .memory_errors import StaleMemoryWork
from .ports import ExtensionError, RecallQuery, Reply, ResponderError, TextDelta
from .proactive import TRANSCRIPT_WINDOW, WEEKDAYS_KO, SettingsError
from .response import limit_messages, split_messages
from .safety import CRISIS_REPLY, assess
from .scenes import SceneError

log = logging.getLogger("companion_engine.runtime")

MAX_ANALYSIS_RETRIES = 3

# 공급자 실패 코드 → turn.failed.detail_code(engine-api E5·E14).
_DETAIL_CODES = {
    "auth_failed": "auth_failed", "chatgpt_login_required": "auth_failed",
    "missing_api_key": "missing_api_key", "rate_limited": "rate_limited",
    "quota_exceeded": "quota_exceeded", "subscription_limit_reached": "quota_exceeded",
    "evaluation_budget_exhausted": "quota_exceeded",
    "daily_call_limit_reached": "daily_call_limit_reached",
    "image_unsupported": "image_unsupported", "image_rejected": "image_rejected",
    "storage_full": "storage_full", "output_truncated": "output_truncated",
    "model_not_found": "model_not_found", "provider_unreachable": "network",
}
# 설정을 바꾸면 풀리는 실패는 다시 시도할 수 있다(E6).
_RESOLVABLE = frozenset({"auth_failed", "missing_api_key", "rate_limited", "quota_exceeded",
                         "daily_call_limit_reached", "model_not_found", "storage_full", "network"})
# 메신저에서 엔진이 스스로 다시 시도하는 일시 실패(L5).
TRANSIENT_DETAILS = frozenset({"network", "rate_limited"})


def detail_of(provider_failure):
    return _DETAIL_CODES.get(provider_failure)


def is_transient(code, detail):
    return code == "timeout" or detail in TRANSIENT_DETAILS


def _storage_full(error):
    if isinstance(error, sqlite3.OperationalError):
        return "full" in str(error)
    return isinstance(error, OSError) and error.errno == errno.ENOSPC


def utc_iso(moment):
    return moment.astimezone(timezone.utc).isoformat()


def needs_postprocess(analyzer, memory, describer=None):
    """후처리 큐가 필요한가: 분석기나 사진 설명이 있거나 백엔드가 스스로 추출할 때."""
    return analyzer is not None or describer is not None or memory.extracts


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
        turn = engine.start_turn(now())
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
        else:
            scheduled = engine.scheduled(turn["turn_id"])
            if scheduled:   # 사람 속도로 일부러 기다린 시간은 지연 지표에 넣지 않는다.
                queued_at = max(datetime.fromisoformat(queued_at),
                                datetime.fromisoformat(scheduled["not_before"])).isoformat()
        queue_ms = max(0, (now() - datetime.fromisoformat(queued_at)).total_seconds() * 1000)
        return TurnStart(turn, epoch, t0, queue_ms, storage.jobs_any_running(), revision)


# ---------------------------------------------------------------- 무효화된 원문

# 정정·삭제한 기억의 원문은 로그에는 남고, 모델에 보내는 사본에서만 뺀다.
CORRECTED_NOTE = "(이 발화의 일부 내용은 사용자가 나중에 정정했다)"
DELETED_NOTE = "(사용자가 삭제한 내용)"


def answered_inputs(events):
    """{reply.completed의 seq: 그 답변이 받은 입력 seq 집합}.

    실패한 턴에서 넘어온 입력(carried_over)도 다음 답변이 받은 것으로 본다(turn_inputs와 같은 규칙).
    """
    seq_of = {e["message_id"]: e["seq"] for e in events if e["type"] == "input.accepted"}
    reply_to, carried, result = {}, {}, {}
    for event in events:
        kind = event["type"]
        if kind == "turn.started":
            reply_to[event["turn_id"]] = event["reply_to"]
        elif kind == "turn.failed":
            carried[event["turn_id"]] = reply_to.get(event["turn_id"], [])
        elif kind == "reply.completed":
            ids = [i for turn, items in carried.items() if turn != event["turn_id"] for i in items]
            ids += event.get("reply_to") or []
            result[event["seq"]] = {seq_of[i] for i in ids if i in seq_of}
            carried = {}
    return result


def invalidated_events(invalidated, events):
    """무효화 출처에 더해, 그 발화에 바로 답한 캐릭터 답변도 같은 사유로 넣는다."""
    result = dict(invalidated)
    if not invalidated:
        return result
    for reply_seq, inputs in answered_inputs(events).items():
        reasons = {invalidated[seq] for seq in inputs if seq in invalidated}
        if reasons and result.get(reply_seq) != "deleted":
            result[reply_seq] = "deleted" if "deleted" in reasons else "corrected"
    return result


def derived_seqs(events, sources, schedule, removed_memory_ids):
    """삭제 원문에서 파생된 캐릭터 발화. 문자열 비교 없이 응답 관계와 계기로만 판정한다.

    sources에 답한 reply.completed와, 계기가 그 기억(또는 그 원문의 일정)인 proactive.sent다.
    """
    sources = set(sources)
    derived = {seq for seq, inputs in answered_inputs(events).items() if inputs & sources}
    triggers = {f"{item['kind']}:{item['id']}" for item in schedule
                if item["source_seq"] in sources}
    for event in events:
        if event["type"] != "proactive.sent":
            continue
        trigger = event["trigger"]["id"]
        if trigger in triggers or (":memory:" in trigger
                                   and trigger.rsplit(":", 1)[1] in removed_memory_ids):
            derived.add(event["seq"])
    return derived


def mask_transcript(transcript, reasons):
    """삭제 출처는 빼고 정정 출처는 주석으로 바꾼 새 목록. 입력은 바꾸지 않는다."""
    result = []
    for event in transcript:
        reason = reasons.get(event["seq"])
        if reason is None:
            result.append(event)
        elif reason == "corrected":
            masked = {k: v for k, v in event.items() if k not in ("messages", "images")}
            result.append({**masked, "text": CORRECTED_NOTE})
    return result


def _mask_inputs(inputs, reasons):
    """답해야 할 입력은 목록에서 빼지 않고 원문만 바꾼다."""
    notes = {"corrected": CORRECTED_NOTE, "deleted": DELETED_NOTE}
    return {name: [{**{k: v for k, v in e.items() if k != "images"}, "text": notes[reasons[e["seq"]]]}
                   if e["seq"] in reasons and (e.get("text") or e.get("images")) else e for e in items]
            for name, items in inputs.items()}


def _current_cards(cards, reasons):
    """무효화된 원문을 그대로 담는 evidence 카드는 버린다. 기억 카드는 백엔드가 거른다."""
    stale = {f"event-{seq}" for seq in reasons}
    return [card for card in cards
            if card.get("type") != "evidence" or not stale.intersection(card.get("sources", ()))]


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
    proactive_settings: object = None   # () -> 먼저 말 걸기 설정 dict
    photos: object = None               # images.PhotoFiles


@dataclass(frozen=True)
class ContextFacts:
    """맥락 조립기가 받는 고정된 사실. 스냅샷·조회·안전 검사는 이미 끝난 값이다."""
    now: datetime
    character: dict
    turn: dict
    inputs: dict
    transcript: list
    memories: list
    scene: dict | None
    resumable_scene: dict | None
    affect: dict
    recent_affect_changes: list
    open_promises: list
    safety: dict
    instructions: list
    seconds_since_previous: float | None
    capabilities: dict = field(default_factory=dict)
    photos: dict = field(default_factory=dict)      # 이번 답에 넣을 사진 {id: 파일 경로}


class DefaultAssembler:
    """기본 맥락 조립. 모델에 넘기는 dict의 모양을 정한다(순수 함수)."""

    def assemble(self, facts):
        now = facts.now
        return {"mode": "reply", "character": facts.character,
                "time": {"now": now.isoformat(), "date": now.date().isoformat(),
                         "weekday": WEEKDAYS_KO[now.weekday()],
                         "local_time": now.strftime("%H:%M"),
                         "seconds_since_previous_message": facts.seconds_since_previous},
                "turn": facts.turn,
                "inputs": facts.inputs, "transcript": facts.transcript,
                "memories": facts.memories,
                "affect": facts.affect,
                "recent_affect_changes": facts.recent_affect_changes,
                "scene": facts.scene, "resumable_scene": facts.resumable_scene,
                "open_promises": facts.open_promises, "safety": facts.safety,
                "instructions": facts.instructions, "capabilities": facts.capabilities,
                **({"photos": facts.photos} if facts.photos else {})}


@dataclass(frozen=True)
class Algorithms:
    """교체 가능한 알고리즘 묶음. 기본값이 지금의 동작이다."""
    emotion: object = field(default_factory=DefaultEmotion)
    relationship: object = field(default_factory=DefaultRelationship)
    assembler: object = field(default_factory=DefaultAssembler)


DEFAULT_ALGORITHMS = Algorithms()

# 사용자 단계가 바꿀 수 없는 필드. 단계가 끝나면 원래 값으로 덮어쓴다.
GUARDED_FIELDS = ("safety", "mode", "turn", "session_epoch", "capabilities", "photos")


def pin_snapshot(context):
    """안전 관련 값의 깊은 사본. 중첩 dict를 제자리에서 바꿔도 이 사본은 영향을 받지 않는다."""
    pinned = {name: deepcopy(context[name]) for name in GUARDED_FIELDS if name in context}
    pinned["instructions"] = [i for i in context.get("instructions", []) if isinstance(i, str)]
    return pinned


def apply_pin(context, pinned):
    """pin_snapshot 값을 되돌리고, 안전이 요구한 instructions를 다시 합친다."""
    for name in GUARDED_FIELDS:
        if name in pinned:
            context[name] = deepcopy(pinned[name])
    merged = list(pinned["instructions"])
    extra = context.get("instructions")
    if isinstance(extra, list):
        merged += [i for i in extra if isinstance(i, str) and i not in merged]
    context["instructions"] = merged
    return context


def _stage_name(stage):
    return getattr(stage, "__name__", None) or type(stage).__name__


stage_name = _stage_name   # 민감값 없는 식별자. config_version과 로그에 쓴다.


def run_turn_stages(stages, context, pinned):
    """사용자 단계를 순서대로 실행하고 안전 값을 다시 고정한다. lock 밖에서 부른다.

    단계는 context의 사본을 받으므로 공유 객체(character 등)를 바꿀 수 없다. 예외나
    dict가 아닌 반환은 ExtensionError(단계 이름만)다.
    """
    current = deepcopy(context)
    for stage in stages:
        try:
            result = stage(current)
        except Exception:  # noqa: BLE001 - 원문·예외 본문을 남기지 않는다.
            raise ExtensionError(_stage_name(stage)) from None
        if not isinstance(result, dict):
            raise ExtensionError(_stage_name(stage))
        current = result
    return apply_pin(current, pinned)


def prepare_context(deps, turn, *, details=None, algorithms=None):
    """입력 스냅샷 뒤 기억 회상과 상태 계산을 병렬 실행한다.

    details는 단계별 소요 시간을 채우는 출력 인자다. 실패해도 그때까지의 값이 남는다.
    algorithms는 교체 가능한 감정·관계·조립기다(없으면 기본 구현).
    """
    algorithms = algorithms or DEFAULT_ALGORITHMS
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
        capabilities = {}
        if deps.proactive_settings is not None:
            settings = deps.proactive_settings()
            capabilities["proactive"] = {
                key: settings[key] for key in ("enabled", "quiet_start", "quiet_end")}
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
            # 회상(동기화 포함) 뒤에 읽어야 방금 반영한 redaction도 들어간다.
            return result, timed("invalidated", deps.memory.invalidated_sources)

    recall_future = deps.read_pool.submit(recall)
    affect_future = deps.read_pool.submit(
        timed, "affect",
        lambda: affect_model.compute_state(algorithms.emotion, algorithms.relationship,
                                           appraisals, now_utc, deps.character))
    safety = timed("safety", lambda: assess(query))
    try:
        recalled, invalidated = recall_future.result()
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
    reasons = invalidated_events(invalidated, events)
    attached = {}
    if deps.photos is not None:
        kept = [e for e in events if e["seq"] not in reasons]
        for image_id in photos.attachable(kept, inputs, turn["turn_id"]):
            path = deps.photos.path(image_id)
            if path is not None:
                attached[image_id] = str(path)
    facts = ContextFacts(
        now=now, character=deps.character,
        turn={"turn_id": turn["turn_id"], "attempt": turn["attempt"]},
        inputs=_mask_inputs(inputs, reasons),
        transcript=mask_transcript(earlier, reasons)[-TRANSCRIPT_WINDOW:],
        memories=_current_cards(recalled.cards, reasons),
        scene=recalled.scene, resumable_scene=recalled.resumable_scene,
        affect={k: state[k] for k in ("character_mood", "relationship", "user_mood")},
        recent_affect_changes=state["history"][-5:], open_promises=promises,
        safety=safety, instructions=instructions, seconds_since_previous=gap,
        capabilities=capabilities, photos=attached)
    assembler = algorithms.assembler
    if type(assembler) is DefaultAssembler:
        return assembler.assemble(facts)
    # 교체된 조립기: 사본을 주고, 결과가 안전 값을 바꾸거나 지우지 못하게 다시 고정한다.
    pinned = {"safety": deepcopy(safety), "mode": "reply", "turn": dict(facts.turn),
              "capabilities": deepcopy(capabilities), "instructions": list(instructions),
              **({"photos": dict(attached)} if attached else {})}
    try:
        assembled = assembler.assemble(deepcopy(facts))
    except Exception:  # noqa: BLE001 - 원문·예외 본문을 남기지 않는다.
        raise ExtensionError("context_assembler") from None
    if not isinstance(assembled, dict):
        raise ExtensionError("context_assembler")
    return apply_pin(assembled, pinned)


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
    if isinstance(error, ExtensionError):
        log.warning("extension failed: %s", error.name)   # 이름만 남긴다.
        return ("internal_error", True), None, {}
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
        validate_reply(reply)
        out.usage = dict(reply.usage)
        out.reply = reply
    except Exception as error:  # noqa: BLE001 - 코드로 옮겨 턴 실패로 확정한다.
        out.failure, out.provider_failure, out.usage = failure_of(error, context_ready=True)
    return out


def validate_reply(reply):
    """확정 가능한 Reply인지 검사하고 메시지 수를 제한한다. 아니면 ResponderError."""
    if (not isinstance(reply, Reply) or not isinstance(reply.text, str)
            or not reply.text.strip()):
        raise ResponderError("internal_error", retryable=True)
    if reply.messages:
        if (not isinstance(reply.messages, (list, tuple))
                or any(not isinstance(m, str) or not m.strip() for m in reply.messages)):
            raise ResponderError("invalid_reply_messages", retryable=True)
        reply.messages = limit_messages(reply.messages)
    if not isinstance(reply.usage, dict):
        raise ResponderError("internal_error", retryable=True)
    return reply


def _reconcile(before_text, before_messages, after, name):
    """text와 messages가 항상 같은 내용을 가리키게 한다(text == "\\n\\n".join(messages)).

    before_*는 단계를 부르기 전에 떠 둔 값이다(단계가 사본을 제자리에서 바꿔 돌려줘도 비교된다).
    - messages가 빈 리스트면 '지정 안 함'이다: 본문이 우선이며 text에서 나눈다.
    - text만 바뀌었으면 text에서 다시 나눈다(태그는 본문에서 사라진다).
    - messages만 바뀌었거나 둘 다 그대로면 messages가 기준이다.
    - 둘 다 바뀌었는데 어긋나면, 또는 나눈 결과가 비면(태그만 있는 본문) ExtensionError다.
    """
    if not after.messages:
        parts = split_messages(after.text)
    else:
        parts = None
        text_changed = after.text != before_text
        messages_changed = tuple(after.messages) != before_messages
        if text_changed and not messages_changed:
            parts = split_messages(after.text)
        elif text_changed and messages_changed and after.text != "\n\n".join(after.messages):
            raise ExtensionError(name)
        if parts is None:
            parts = list(after.messages)
    if not parts:
        raise ExtensionError(name)
    after.messages, after.text = parts, "\n\n".join(parts)
    return after


def apply_reply_stages(out, stages, context):
    """검증된 답변에 사용자 단계를 순서대로 적용한다. lock 밖에서 부른다.

    단계는 (Reply, context) -> Reply이며 답변 사본을 받는다. 결과는 매번 validate_reply로
    다시 검증하고 text·messages를 일치시킨다. 실패하면 out을 internal_error(재시도 가능)로
    바꾸고 답변은 버린다. 사용량과 첫 델타 시각은 유지한다. 단계는 신뢰하는 동기 확장이며
    BaseException(SystemExit 등)은 잡지 않는다.
    """
    reply = out.reply
    try:
        for stage in stages:
            name = _stage_name(stage)
            before_text, before_messages = reply.text, tuple(reply.messages or ())
            copy = Reply(reply.text, dict(reply.usage), list(before_messages))
            try:
                result = stage(copy, context)
            except Exception:  # noqa: BLE001 - 원문·예외 본문을 남기지 않는다.
                raise ExtensionError(name) from None
            try:
                if not isinstance(result, Reply) or not isinstance(
                        result.messages, (list, tuple)):   # None 등 잘못된 타입
                    raise ExtensionError(name)
                validate_reply(result)
                reply = _reconcile(before_text, before_messages, result, name)
            except ExtensionError:
                raise
            except Exception:  # noqa: BLE001 - 모양이 틀린 결과도 단계 실패다.
                raise ExtensionError(name) from None
    except ExtensionError as error:
        out.failure, out.provider_failure, _ = failure_of(error, context_ready=True)
        out.reply = None
        return out
    out.usage = dict(reply.usage) or out.usage
    out.reply = reply
    return out


# ---------------------------------------------------------------- 확정


def commit_turn(storage, engine, turn, outcome, *, postprocess, truncated=False, at=None):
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
                detail = detail_of(outcome.provider_failure)
                applied = engine.fail_turn(
                    turn["turn_id"], turn["attempt"], outcome.failure[0],
                    retryable=outcome.failure[1] or detail in _RESOLVABLE, detail_code=detail)
            else:
                reply = outcome.reply
                applied = engine.complete_turn(turn["turn_id"], turn["attempt"], reply.text,
                                               messages=reply.messages or [reply.text],
                                               truncated=truncated, at=at)
                if applied and postprocess:
                    storage.jobs_enqueue(turn["turn_id"], turn["attempt"], engine.last_seq)
    except BaseException as error:
        _reload_quietly(engine)
        if not isinstance(error, Exception):
            raise
        failure = outcome.failure or ("internal_error", True)
        detail = "storage_full" if _storage_full(error) else detail_of(outcome.provider_failure)
        try:
            with storage.atomic():
                applied = engine.fail_turn(turn["turn_id"], turn["attempt"], failure[0],
                                           retryable=failure[1], detail_code=detail)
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
    describer: object | None = None     # images.PhotoDescriber
    photos: object = None               # images.PhotoFiles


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
            context["inputs"] = {name: [e for e in values if e.get("text") or e.get("images")]
                                 for name, values in inputs.items()}
        except BaseException:
            deps.storage.jobs_requeue(key)
            raise
        return PostprocessJob(turn_id, attempt, seq, epoch, revision, event["text"],
                              queued_ms, context)


def run_postprocess(job, deps, state, algorithms=None):
    """분석기 → 기억 정리 → 상태 반영을 실행하고 작업 상태를 확정한다."""
    started = time.perf_counter()
    key = job.key
    describe_photos(job, deps)          # 기억 추출이 설명을 읽을 수 있게 먼저 한다.
    try:
        analysis = apply_analysis(deps, job.context, job.reply_text,
                                  revision=job.revision, through_seq=job.seq,
                                  algorithms=algorithms)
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


def describe_photos(job, deps):
    """이 턴이 받은 사진에 설명을 붙인다. 실패하면 설명 없이 둔다(다음 답에 사진을 한 번 더 넣는다)."""
    if deps.describer is None or deps.photos is None:
        return
    try:
        with deps.gate.lock:
            if job.epoch != deps.gate.epoch:
                return
            inputs = deps.engine.turn_inputs(job.turn_id)
            targets = []
            for event in inputs["carried_over"] + inputs["reply_to"]:
                found = [(item["id"], deps.photos.path(item["id"])) for item in event.get("images") or []
                         if not item.get("description")]
                found = [(image_id, path) for image_id, path in found if path is not None]
                if found:
                    targets.append((event["seq"], found))
        for seq, found in targets:
            descriptions = deps.describer.describe([path for _, path in found])
            with deps.gate.lock:
                if job.epoch != deps.gate.epoch:
                    return
                deps.engine.describe_images(seq, [{"id": image_id, "description": text}
                                                  for (image_id, _), text in zip(found, descriptions)])
    except Exception as error:  # noqa: BLE001 - 원문·예외 본문은 남기지 않는다.
        log.warning("photo description failed (%s)", type(error).__name__)


def _affect_changes(before, after):
    """관측용: 관계·감정이 눈에 띄게 바뀐 항목 이름. 모양이 틀리면 KeyError/TypeError."""
    changes = []
    if after["relationship"] != before["relationship"]:
        changes.append("relationship")
    if after["character_mood"].keys() != before["character_mood"].keys() or any(
            abs(after["character_mood"][k]["intensity"]
                - before["character_mood"][k]["intensity"]) > 0.05
            for k in after["character_mood"] if k in before["character_mood"]):
        changes.append("emotion")
    return changes


def apply_analysis(deps, context, reply_text, *, revision, through_seq, algorithms=None):
    """분석기 결과를 규칙 검사 후 반영한다. 어긴 항목은 버리고 코드만 남긴다."""
    algorithms = algorithms or DEFAULT_ALGORITHMS
    gate, memory = deps.gate, deps.memory
    started = time.perf_counter()
    analysis_errors = []
    # 근거 원문이 모두 지워졌으면 분석기를 부르지 않는다(삭제 후 재추출 방지).
    has_text = any(e.get("text") for values in context["inputs"].values() for e in values)
    try:
        # 분석기는 사용자의 말만 본다. 사진의 id와 설명은 주지 않는다.
        said = {**context, "inputs": {name: [{k: v for k, v in e.items() if k != "images"}
                                             for e in values if e.get("text")]
                                      for name, values in context["inputs"].items()}}
        analysis = ((deps.analyzer.analyze(said, reply_text) or {})
                    if deps.analyzer and has_text else {})
    except Exception:  # noqa: BLE001
        log.warning("analyzer raised")
        analysis = {}
        analysis_errors.append("analyzer_error")
    stages = {"analyzer": round((time.perf_counter() - started) * 1000, 3)}
    with gate.lock:
        events = deps.engine.events()
        inputs = {e["seq"] for values in context["inputs"].values() for e in values if "seq" in e}
        events_snapshot = events[:through_seq] + [
            e for e in events[through_seq:] if e["type"] == "image.described" and e["target_seq"] in inputs]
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
            # 감정 계산은 관측(텔레메트리)에만 쓰인다. 교체한 모델이 실패해도 기억·일정 등
            # 반영(이 atomic 구간)은 롤백하지 않고 관측만 건너뛴다.
            try:
                before = affect_model.compute_state(
                    algorithms.emotion, algorithms.relationship, deps.affect.list(),
                    utc_iso(deps.now()), deps.character)
            except ExtensionError as error:
                log.warning("affect observation skipped: %s", error.name)
                before = None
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
            changes = ()
            if before is not None:
                try:
                    after = affect_model.compute_state(
                        algorithms.emotion, algorithms.relationship, deps.affect.list(),
                        utc_iso(deps.now()), deps.character)
                    changes = _affect_changes(before, after)
                except (ExtensionError, KeyError, TypeError, AttributeError) as error:
                    log.warning("affect observation skipped: %s",
                                getattr(error, "name", type(error).__name__))
            if "relationship" in changes:
                deps.telemetry.record("relationship.changed", day=day)
            if "emotion" in changes:
                deps.telemetry.record("emotion.changed", day=day)
            turn = context["turn"]
            deps.storage.jobs_finish((turn["turn_id"], turn["attempt"]),
                                     "failed" if rejected else "completed")
            return {"applied": applied, "rejected": rejected, "stages_ms": stages}
