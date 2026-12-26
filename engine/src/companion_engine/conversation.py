"""대화 계약 v1 구현. 계약: engine/docs/conversation-contract.md

전송 계층과 모델을 포함하지 않는다. 모든 상태는 이벤트 로그에서 계산한다.
저장소는 주입한다(기본은 메모리, 영속은 store.SqliteEventStore).
호출은 한 번에 하나씩 처리된다고 가정한다(직렬화는 runtime의 잠금이 맡는다).
"""

from contextlib import nullcontext
from copy import deepcopy
from datetime import datetime, timezone

from . import images as photos
from .store import ListEventStore
from .world import sessions
from .world.channels import valid_channel, valid_context

VERSION = 1
MAX_ID_LENGTH = 128
FAILURE_CODES = frozenset(
    {"model_unavailable", "timeout", "interrupted", "internal_error"}
)
TRIGGER_KINDS = frozenset(
    {"promise", "check_in", "long_gap", "anniversary", "character_life"}
)
TEXT_EVENT_TYPES = frozenset({"input.accepted", "reply.completed", "proactive.sent"})
# (필수, 선택). 필수 ⊆ 요청 ⊆ 필수+선택이어야 하고 모르는 필드는 거부한다(engine-api 2절).
_REQUEST_FIELDS = {
    "input.submit": ({"v", "type", "message_id", "text"}, {"channel", "context", "images"}),
    "turn.retry": ({"v", "type", "turn_id", "failed_attempt"}, set()),
    "events.read": ({"v", "type", "after_seq"}, set()),
}
PACED_CHANNELS = frozenset({"messenger"})   # 사람 속도로 읽고 답하는 채널(L5)


def _channel_fields(channel):
    """응답 이벤트의 channel. direct(기본)면 생략한다(engine-api L4)."""
    return {"channel": channel} if channel and channel != "direct" else {}


def truncate_messages(messages, message_index, chars):
    """message_index번째 메시지의 앞 chars글자까지만 남긴 본문 목록. 남는 게 없으면 []."""
    kept = [m for m in messages[:message_index]]
    if 0 <= message_index < len(messages):
        head = messages[message_index][:chars]
        if head.strip():
            kept.append(head)
    return kept


def _utc_now():
    return datetime.now(timezone.utc).isoformat()


def _is_text(value):
    return isinstance(value, str) and bool(value.strip())


def _is_id(value):
    return _is_text(value) and len(value) <= MAX_ID_LENGTH


def _is_int(value, minimum):
    return type(value) is int and value >= minimum


def _response(response_type, **fields):
    return {"v": VERSION, "type": response_type, **fields}


def _rejected(code):
    return _response("rejected", code=code)


class ConversationEngine:
    def __init__(
        self, events=(), *, store=None, proactive_enabled=True, clock=_utc_now
    ):
        """events나 store에 이전 로그가 있으면 재시작한 엔진이 된다."""
        if store is not None and events:
            raise ValueError("pass events or store, not both")
        self._store = store if store is not None else ListEventStore(events)
        self._events = self._store.load()
        self._clock = clock
        self.proactive_enabled = proactive_enabled
        turn = self._latest_turn()
        if turn and turn["state"] == "running":
            self.fail_turn(turn["turn_id"], turn["attempt"], "interrupted")

    # 클라이언트 경계

    def handle(self, request):
        """JSON으로 옮길 수 있는 요청 하나를 받아 응답 하나를 돌려준다."""
        if not isinstance(request, dict):
            return _rejected("invalid_request")
        if type(request.get("v")) is not int or request["v"] != VERSION:
            return _rejected("unsupported_version")
        request_type = request.get("type")
        if not isinstance(request_type, str):
            return _rejected("invalid_request")
        fields = _REQUEST_FIELDS.get(request_type)
        if fields is None or not fields[0] <= set(request) <= fields[0] | fields[1]:
            return _rejected("invalid_request")
        if request_type == "input.submit":
            channel = request.get("channel", "direct")
            context = request.get("context")
            if not valid_channel(channel) or (context is not None and not valid_context(context)):
                return _rejected("invalid_request")
            images = request.get("images")
            if images is not None and not photos.valid_ids(images):
                return _rejected("invalid_request")
            return self._submit(request["message_id"], request["text"], channel, context, images)
        if request_type == "turn.retry":
            return self._retry(request["turn_id"], request["failed_attempt"])
        return self._read(request["after_seq"])

    def _submit(self, message_id, text, channel="direct", context=None, images=None):
        # 사진이 있으면 글 없이도 된다(빈 문자열로 둔다).
        if images and isinstance(text, str) and not text.strip():
            text = ""
        elif not _is_text(text):
            return _rejected("invalid_request")
        if not _is_id(message_id):
            return _rejected("invalid_request")
        for event in self._events:
            if event["type"] == "input.accepted" and event["message_id"] == message_id:
                # 사용자가 지운 원문은 비교할 수 없으므로 같은 ID면 중복으로 본다.
                if not event.get("redacted") and (
                        event["text"] != text or photos.ids_of(event) != [i["id"] for i in images or []]):
                    return _rejected("idempotency_conflict")
                status = "duplicate"
                break
        else:
            event = self._append("input.accepted", message_id=message_id, text=text,
                                 **_channel_fields(channel),
                                 **({"context": context} if context else {}),
                                 **({"images": images} if images else {}))
            status = "accepted"
        return _response(
            "input.receipt", message_id=message_id, status=status, seq=event["seq"]
        )

    def _retry(self, turn_id, failed_attempt):
        if not (_is_id(turn_id) and _is_int(failed_attempt, 1)):
            return _rejected("invalid_request")
        turn = self._turn(turn_id)
        if turn is None:
            return _rejected("unknown_turn")
        if failed_attempt > turn["attempt"]:
            return _rejected("invalid_request")
        if failed_attempt < turn["attempt"]:
            status = "duplicate"
        elif turn["state"] != "failed":
            return _rejected("not_failed")
        elif not turn["retryable"]:
            return _rejected("not_retryable")
        elif self._latest_turn()["turn_id"] != turn_id:
            return _rejected("superseded")
        else:
            self._append(
                "turn.retry_accepted", turn_id=turn_id, attempt=failed_attempt + 1
            )
            status = "accepted"
        return _response(
            "retry.receipt",
            turn_id=turn_id,
            status=status,
            attempt=failed_attempt + 1,
        )

    def _read(self, after_seq):
        if not _is_int(after_seq, 0):
            return _rejected("invalid_request")
        last_seq = len(self._events)
        if after_seq > last_seq:
            return _rejected("cursor_ahead")
        return _response(
            "events.page",
            events=deepcopy(self._events[after_seq:]),
            last_seq=last_seq,
        )

    # 엔진 내부: 응답 생성기와 선제 대화 정책이 호출한다.

    def start_turn(self, now=None):
        """생성할 턴을 시작해 turn.started 이벤트를 돌려준다. 없으면 None.

        now(datetime)를 주면 사람 속도 채널의 not_before와 자동 재예약 시각을 지킨다.
        """
        turn = self._latest_turn()
        if turn and turn["state"] == "running":
            return None
        if turn and turn["state"] == "queued":
            turn_id, attempt = turn["turn_id"], turn["attempt"]
            reply_to, channel = turn["reply_to"], turn["channel"]
        else:
            group = self.pending_group()
            if not group:
                if now is None or not self._due_auto_retry(turn, now):
                    return None
                self._append("turn.retry_accepted", turn_id=turn["turn_id"],
                             attempt=turn["attempt"] + 1)
                return self.start_turn(now)
            channel = group[0].get("channel")
            turn_id, attempt = self.next_turn_id(), 1
            if now is not None and self._waiting(turn_id, group, now):
                return None
            reply_to = [e["message_id"] for e in group]
        event = self._append("turn.started", turn_id=turn_id, attempt=attempt,
                             reply_to=reply_to, **_channel_fields(channel))
        return deepcopy(event)

    def _waiting(self, turn_id, group, now):
        """사람 속도 대기 중인가. 뒤에 바로 답해야 할 다른 채널의 말이 쌓이면 더 기다리지 않는다."""
        if group[0].get("channel") not in PACED_CHANNELS:
            return False
        if len(self._pending_inputs()) > len(group):
            return False
        scheduled = self.scheduled(turn_id)
        return bool(scheduled) and now < datetime.fromisoformat(scheduled["not_before"])

    def _due_auto_retry(self, turn, now):
        if not turn or turn["state"] != "failed" or not turn["retryable"]:
            return False
        scheduled = self.scheduled(turn["turn_id"])
        return bool(scheduled and scheduled.get("auto_retry")
                    and scheduled.get("attempt") == turn["attempt"] + 1
                    and now >= datetime.fromisoformat(scheduled["not_before"]))

    def hurry_auto_retry(self, now):
        """자동 재예약을 기다리는 턴을 지금으로 당긴다. 호출 제한(rate_limited)은 그대로 둔다."""
        turn = self._latest_turn()
        if not turn or turn["state"] != "failed" or not turn["retryable"]:
            return False
        scheduled = self.scheduled(turn["turn_id"])
        if not (scheduled and scheduled.get("auto_retry")
                and scheduled.get("attempt") == turn["attempt"] + 1
                and datetime.fromisoformat(scheduled["not_before"]) > now):
            return False
        failed = next(e for e in reversed(self._events) if e["type"] == "turn.failed")
        if failed.get("detail_code") == "rate_limited":
            return False
        kept = {key: scheduled[key] for key in ("read_at", "channel", "auto_retry", "attempt")}
        self.schedule_turn(turn["turn_id"], not_before=now.isoformat(), **kept)
        return True

    def next_turn_id(self):
        started = {e["turn_id"] for e in self._events if e["type"] == "turn.started"}
        return f"turn-{len(started) + 1}"

    def pending_group(self):
        """아직 턴에 들지 않은 입력 중 맨 앞부터 채널이 같은 묶음(input.accepted 목록)."""
        pending = set(self._pending_inputs())
        group = []
        for event in self._events:
            if event["type"] != "input.accepted" or event["message_id"] not in pending:
                continue
            if group and event.get("channel") != group[0].get("channel"):
                break
            group.append(event)
        return group

    def scheduled(self, turn_id):
        """turn_id의 마지막 turn.scheduled 이벤트. 없으면 None."""
        for event in reversed(self._events):
            if event["type"] == "turn.scheduled" and event["turn_id"] == turn_id:
                return event
        return None

    def schedule_turn(self, turn_id, *, read_at, not_before, **extra):
        return deepcopy(self._append("turn.scheduled", turn_id=turn_id,
                                     read_at=read_at, not_before=not_before, **extra))

    # 세션(L9). 대화 턴과 무관한 사실만 남긴다.

    def open_sessions(self):
        return sessions.open_sessions(self._events)

    def record(self, event_type, *, at=None, **fields):
        extra = {} if at is None else {"at": at}
        return deepcopy(self._append(event_type, **fields, **extra))

    def complete_turn(self, turn_id, attempt, text, *, messages=None, truncated=False, at=None):
        """답변을 확정한다. 지난 시도의 늦은 결과는 버리고 False를 돌려준다."""
        if not _is_text(text):
            raise ValueError("reply text must not be empty")
        parts = list(messages) if messages is not None else [text]
        if not parts or not all(_is_text(message) for message in parts) or len(parts) > 4:
            raise ValueError("invalid reply messages")
        if not self.is_running(turn_id, attempt):
            return False
        turn = self._turn(turn_id)
        reply_to = turn["reply_to"]
        if turn["channel"] in PACED_CHANNELS:
            self._mark_read(turn_id)
        self._append(
            "reply.completed",
            at=at,          # 꺼져 있던 동안 답했어야 할 말은 그 시각으로 남긴다(따라잡기).
            **({"backfilled": True} if at else {}),
            turn_id=turn_id,
            attempt=attempt,
            reply_to=reply_to,
            text=text,
            **_channel_fields(turn["channel"]),
            **({"truncated": True} if truncated else {}),
            **({"messages": [{"message_id": f"{turn_id}:{attempt}:{index}",
                              "index": index, "text": message}
                             for index, message in enumerate(parts)]} if messages is not None else {}),
        )
        return True

    def _mark_read(self, turn_id):
        """답이 성공했을 때만 읽음을 확정한다(L5). at은 읽었어야 할 시각(과거)이다."""
        inputs = self.turn_inputs(turn_id)
        read = {m for e in self._events if e["type"] == "message.read" for m in e["message_ids"]}
        unread = [e for e in inputs["carried_over"] + inputs["reply_to"]
                  if e.get("channel") in PACED_CHANNELS and e["message_id"] not in read]
        if not unread:
            return
        now = datetime.fromisoformat(self._clock())
        scheduled = self.scheduled(turn_id)
        at = datetime.fromisoformat(scheduled["read_at"]) if scheduled else now
        latest = max(datetime.fromisoformat(e["at"]) for e in unread)
        at = min(max(at, latest), now)
        self._append("message.read", message_ids=[e["message_id"] for e in unread],
                     at=at.astimezone(timezone.utc).isoformat())

    def fail_turn(self, turn_id, attempt, code, *, retryable=True, detail_code=None):
        """시도를 실패로 확정한다. 지난 시도의 늦은 결과는 버린다."""
        if code not in FAILURE_CODES:
            raise ValueError("unknown failure code")
        if not self.is_running(turn_id, attempt):
            return False
        self._append(
            "turn.failed",
            turn_id=turn_id,
            attempt=attempt,
            code=code,
            retryable=retryable,
            **({"detail_code": detail_code} if detail_code else {}),
            **_channel_fields(self._turn(turn_id)["channel"]),
        )
        return True

    def truncate_reply(self, seq, message_index, chars):
        """이미 확정한 답을 말한 곳까지만 남긴다(E17). redact처럼 제자리에서 고친다."""
        target = self._events[seq - 1]
        parts = [m["text"] for m in target.get("messages") or []] or [target["text"]]
        kept = truncate_messages(parts, message_index, chars)
        if not kept or kept == parts:
            return False
        changed = {**deepcopy(target), "text": "\n\n".join(kept), "truncated": True}
        if "messages" in changed:
            changed["messages"] = [{**message, "text": text}
                                   for message, text in zip(changed["messages"], kept)]
        marker = self._make_event("reply.truncated", target_seq=seq,
                                  message_index=message_index, chars=chars)
        transaction = getattr(self._store, "transaction", None)
        with transaction() if transaction else nullcontext():
            self._store.replace(changed)
            self._store.append(marker)
        self._events[seq - 1] = changed
        self._events.append(marker)
        return True

    def record_life(self, event_type, /, *, at=None, **fields):
        """서하의 하루 사건(life.*). 대화가 아니라서 text가 있어도 대화 이력에 들지 않는다."""
        if event_type not in ("life.day_planned", "life.happened"):
            raise ValueError("unknown life event")
        return deepcopy(self._append(event_type, at=at, **fields))

    def send_proactive(self, trigger_id, trigger_kind, text, *, channel=None, at=None,
                       backfilled=False, attachments=None):
        """계약의 불변 조건을 지킬 수 있을 때만 먼저 말을 건다. 아니면 None.

        허용 시간·빈도 판단(INIT-03)은 호출자인 정책의 책임이다.
        """
        if not (_is_id(trigger_id) and trigger_kind in TRIGGER_KINDS and _is_text(text)):
            raise ValueError("invalid proactive message")
        if not self.proactive_enabled or self._pending_inputs():
            return None
        turn = self._latest_turn()
        if turn and turn["state"] in ("queued", "running"):
            return None
        if self._awaiting_user():
            return None
        if any(
            e["type"] == "proactive.sent" and e["trigger"]["id"] == trigger_id
            for e in self._events
        ):
            return None
        event = self._append(
            "proactive.sent",
            at=at,
            trigger={"id": trigger_id, "kind": trigger_kind},
            text=text,
            **_channel_fields(channel),
            **({"attachments": attachments} if attachments else {}),
            **({"backfilled": True} if backfilled else {}),
        )
        return deepcopy(event)

    def record_sns(self, event_type, /, **fields):
        """SNS 사건(sns.*)과 댓글 삭제 표식. 원문은 넣지 않는다(engine-api L8)."""
        if event_type not in ("sns.posted", "sns.commented", "sns.unlocked", "history.redacted"):
            raise ValueError("unknown sns event")
        return deepcopy(self._append(event_type, **fields))

    def send_greeting(self, text, *, channel="messenger"):
        """첫 만남 인사. 대화가 아직 없을 때만 남긴다(모델 호출 없음, 하루 횟수에 세지 않는다)."""
        if any(e["type"] in TEXT_EVENT_TYPES for e in self._events) or not _is_text(text):
            return None
        return deepcopy(self._append(
            "proactive.sent", trigger={"id": "first_meeting", "kind": "first_meeting"},
            text=text, **_channel_fields(channel)))

    def say_in_session(self, trigger_kind, trigger_id, text, *, channel, **extra):
        """세션 안에서 서하가 한 말(인사·물건 반응·배웅). 먼저 말 걸기의 횟수·답장 대기와 무관하다."""
        if not _is_text(text):
            return None
        return deepcopy(self._append(
            "proactive.sent", trigger={"id": trigger_id, "kind": trigger_kind},
            text=text, **_channel_fields(channel), **extra))

    def describe_images(self, seq, images):
        """받은 사진의 설명을 덧붙인다(images.md 5절). 원래 사건은 고치지 않는다."""
        target = self._events[seq - 1]
        if target["type"] != "input.accepted" or target.get("redacted") or any(
                e["type"] == "image.described" and e["target_seq"] == seq for e in self._events):
            return False
        self._append("image.described", target_seq=seq, message_id=target["message_id"], images=images,
                     text="\n".join(item["description"] for item in images))
        return True

    def redact(self, seq):
        """사용자가 요청한 원문 삭제(CTRL-04·07). 계약의 유일한 로그 변경 예외다.

        대상 이벤트의 text를 지우고 history.redacted를 덧붙여 클라이언트 사본에 알린다.
        이미 지웠으면 False.
        """
        if not _is_int(seq, 1) or seq > len(self._events):
            raise ValueError("unknown seq")
        target = self._events[seq - 1]
        if target["type"] not in TEXT_EVENT_TYPES:
            raise ValueError("event has no text")
        if target.get("redacted"):
            return False
        changed = [{**deepcopy(target), "text": None, "redacted": True}]
        if "messages" in changed[0]:
            changed[0]["messages"] = [{**message, "text": None} for message in changed[0]["messages"]]
        if "images" in changed[0]:          # 사진의 id와 설명도 함께 지운다.
            changed[0]["images"] = []
            changed += [{**deepcopy(e), "text": None, "images": [], "redacted": True} for e in self._events
                        if e["type"] == "image.described" and e["target_seq"] == seq]
        marker = self._make_event("history.redacted", target_seq=seq)
        transaction = getattr(self._store, "transaction", None)
        with transaction() if transaction else nullcontext():
            for event in changed:
                self._store.replace(event)
            self._store.append(marker)
        for event in changed:
            self._events[event["seq"] - 1] = event
        self._events.append(marker)
        return True

    # 응답 생성기에 넘길 맥락

    def turn_inputs(self, turn_id):
        """턴이 답해야 할 입력. 실패한 채 밀려난 턴의 입력도 carried_over로 넘긴다.

        계약 4장: 실패한 턴 대신 새 턴이 시작되면 이전 입력은 이력으로만 남으므로
        엔진이 다음 답변의 맥락에 포함한다. 완료된 턴이 나오면 그 전까지 밀린 입력은
        그 턴이 받았으므로 다시 넘기지 않는다.
        """
        # 턴마다 _turn을 부르면 로그 길이의 제곱이 걸리므로 한 번에 계산한다.
        turns = self._turns()
        turn = turns.get(turn_id)
        if turn is None:
            raise ValueError("unknown turn")
        inputs = {
            e["message_id"]: e for e in self._events if e["type"] == "input.accepted"
        }
        carried = []
        for other_id, other in turns.items():
            if other_id == turn_id:
                break
            if other["state"] == "completed":
                carried = []
            elif other["state"] == "failed":
                carried.extend(other["reply_to"])
        return {
            "carried_over": photos.described_copy(self._events, [deepcopy(inputs[m]) for m in carried]),
            "reply_to": photos.described_copy(self._events, [deepcopy(inputs[m]) for m in turn["reply_to"]]),
        }

    def transcript(self, *, before_seq=None):
        """지우지 않은 대화 원문 이벤트(입력·답변·먼저 온 메시지)를 순서대로. 사진에는 설명을 붙인다."""
        return photos.described_copy(self._events, [
            deepcopy(e)
            for e in self._events
            if e["type"] in TEXT_EVENT_TYPES
            and not e.get("redacted")
            and (before_seq is None or e["seq"] < before_seq)
        ])

    def events(self):
        return deepcopy(self._events)

    def view(self):
        """읽기만 하는 곳이 쓰는 목록. 사건은 복사하지 않으므로 고치면 안 된다.

        캐릭터마다 작업자가 자주 도는 곳에서 events()를 쓰면 쉬는 동안에도 CPU를 쓴다.
        """
        return list(self._events)

    @property
    def last_seq(self):
        return len(self._events)

    # 로그에서 상태 계산

    def _make_event(self, event_type, /, *, at=None, **fields):
        return {
            "seq": len(self._events) + 1,
            "type": event_type,
            "at": at or self._clock(),
            **deepcopy(fields),
        }

    def _append(self, event_type, /, *, at=None, **fields):
        event = self._make_event(event_type, at=at, **fields)
        self._store.append(event)  # 저장이 실패하면 메모리 상태도 바꾸지 않는다.
        self._events.append(event)
        return event

    def _turn(self, turn_id):
        return self._turns(turn_id).get(turn_id)

    def _turns(self, only=None):
        """로그를 한 번 훑어 {turn_id: 현재 상태}를 처음 시작한 순서로 만든다."""
        turns = {}
        for event in self._events:
            turn_id = event.get("turn_id")
            if turn_id is None or (only is not None and turn_id != only):
                continue
            if event["type"] == "turn.started":
                turns[turn_id] = {
                    "channel": event.get("channel"),
                    "turn_id": turn_id,
                    "attempt": event["attempt"],
                    "reply_to": list(event["reply_to"]),
                    "state": "running",
                    "retryable": False,
                }
            elif event["type"] == "turn.retry_accepted":
                turns[turn_id].update(attempt=event["attempt"], state="queued")
            elif event["type"] == "turn.failed":
                turns[turn_id].update(state="failed", retryable=event["retryable"])
            elif event["type"] == "reply.completed":
                turns[turn_id].update(state="completed")
        return turns

    def _latest_turn(self):
        # 재시도는 최신 턴에만 허용되므로 마지막 턴 이벤트가 최신 턴의 것이다.
        for event in reversed(self._events):
            # turn.scheduled는 아직 시작하지 않은 턴을 가리킬 수 있다.
            if "turn_id" in event and event["type"] != "turn.scheduled":
                return self._turn(event["turn_id"])
        return None

    def is_running(self, turn_id, attempt):
        """해당 시도가 아직 진행 중인가. 지난 시도나 확정된 턴이면 False."""
        turn = self._turn(turn_id)
        return bool(turn) and turn["state"] == "running" and turn["attempt"] == attempt

    _is_running = is_running  # 기존 이름 별칭

    def reload(self):
        """저장소 기준으로 인메모리 로그를 다시 읽는다.

        바깥 원자 구간이 롤백됐을 때 호출한다. 롤백된 이벤트가 이 엔진의 공개 조회에
        남지 않게 한다.
        """
        self._events = self._store.load()

    def _pending_inputs(self):
        assigned = {
            message_id
            for e in self._events
            if e["type"] == "turn.started"
            for message_id in e["reply_to"]
        }
        return [
            e["message_id"]
            for e in self._events
            if e["type"] == "input.accepted" and e["message_id"] not in assigned
        ]

    def _awaiting_user(self):
        """마지막 선제 메시지 뒤에 사용자 입력이 없으면 True."""
        for event in reversed(self._events):
            if event["type"] == "input.accepted":
                return False
            if event["type"] == "proactive.sent" and event.get("channel") != "visit":
                return True
        return False
