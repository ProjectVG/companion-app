"""대화 계약 v1 구현. 계약: engine/docs/conversation-contract.md

전송 계층과 모델을 포함하지 않는다. 모든 상태는 이벤트 로그에서 계산한다.
저장소는 주입한다(기본은 메모리, 영속은 store.SqliteEventStore).
호출은 한 번에 하나씩 처리된다고 가정한다(직렬화는 runtime의 잠금이 맡는다).
"""

from contextlib import nullcontext
from copy import deepcopy
from datetime import datetime, timezone

from .store import ListEventStore

VERSION = 1
MAX_ID_LENGTH = 128
FAILURE_CODES = frozenset(
    {"model_unavailable", "timeout", "interrupted", "internal_error"}
)
TRIGGER_KINDS = frozenset(
    {"promise", "check_in", "long_gap", "anniversary", "character_life"}
)
TEXT_EVENT_TYPES = frozenset({"input.accepted", "reply.completed", "proactive.sent"})
_REQUEST_FIELDS = {
    "input.submit": {"v", "type", "message_id", "text"},
    "turn.retry": {"v", "type", "turn_id", "failed_attempt"},
    "events.read": {"v", "type", "after_seq"},
}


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
        if set(request) != _REQUEST_FIELDS.get(request_type):
            return _rejected("invalid_request")
        if request_type == "input.submit":
            return self._submit(request["message_id"], request["text"])
        if request_type == "turn.retry":
            return self._retry(request["turn_id"], request["failed_attempt"])
        return self._read(request["after_seq"])

    def _submit(self, message_id, text):
        if not (_is_id(message_id) and _is_text(text)):
            return _rejected("invalid_request")
        for event in self._events:
            if event["type"] == "input.accepted" and event["message_id"] == message_id:
                # 사용자가 지운 원문은 비교할 수 없으므로 같은 ID면 중복으로 본다.
                if not event.get("redacted") and event["text"] != text:
                    return _rejected("idempotency_conflict")
                status = "duplicate"
                break
        else:
            event = self._append("input.accepted", message_id=message_id, text=text)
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

    def start_turn(self):
        """생성할 턴을 시작해 turn.started 이벤트를 돌려준다. 없으면 None."""
        turn = self._latest_turn()
        if turn and turn["state"] == "running":
            return None
        if turn and turn["state"] == "queued":
            turn_id, attempt = turn["turn_id"], turn["attempt"]
            reply_to = turn["reply_to"]
        else:
            reply_to = self._pending_inputs()
            if not reply_to:
                return None
            started = {
                e["turn_id"] for e in self._events if e["type"] == "turn.started"
            }
            turn_id, attempt = f"turn-{len(started) + 1}", 1
        event = self._append(
            "turn.started", turn_id=turn_id, attempt=attempt, reply_to=reply_to
        )
        return deepcopy(event)

    def complete_turn(self, turn_id, attempt, text, *, messages=None):
        """답변을 확정한다. 지난 시도의 늦은 결과는 버리고 False를 돌려준다."""
        if not _is_text(text):
            raise ValueError("reply text must not be empty")
        parts = list(messages) if messages is not None else [text]
        if not parts or not all(_is_text(message) for message in parts) or len(parts) > 4:
            raise ValueError("invalid reply messages")
        if not self.is_running(turn_id, attempt):
            return False
        reply_to = self._turn(turn_id)["reply_to"]
        self._append(
            "reply.completed",
            turn_id=turn_id,
            attempt=attempt,
            reply_to=reply_to,
            text=text,
            **({"messages": [{"message_id": f"{turn_id}:{attempt}:{index}",
                              "index": index, "text": message}
                             for index, message in enumerate(parts)]} if messages is not None else {}),
        )
        return True

    def fail_turn(self, turn_id, attempt, code, *, retryable=True):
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
        )
        return True

    def send_proactive(self, trigger_id, trigger_kind, text):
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
            trigger={"id": trigger_id, "kind": trigger_kind},
            text=text,
        )
        return deepcopy(event)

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
        redacted = {**deepcopy(target), "text": None, "redacted": True}
        if "messages" in redacted:
            redacted["messages"] = [{**message, "text": None} for message in redacted["messages"]]
        marker = self._make_event("history.redacted", target_seq=seq)
        transaction = getattr(self._store, "transaction", None)
        with transaction() if transaction else nullcontext():
            self._store.replace(redacted)
            self._store.append(marker)
        self._events[seq - 1] = redacted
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
            "carried_over": [deepcopy(inputs[m]) for m in carried],
            "reply_to": [deepcopy(inputs[m]) for m in turn["reply_to"]],
        }

    def transcript(self, *, before_seq=None):
        """지우지 않은 대화 원문 이벤트(입력·답변·먼저 온 메시지)를 순서대로."""
        return [
            deepcopy(e)
            for e in self._events
            if e["type"] in TEXT_EVENT_TYPES
            and not e.get("redacted")
            and (before_seq is None or e["seq"] < before_seq)
        ]

    def events(self):
        return deepcopy(self._events)

    @property
    def last_seq(self):
        return len(self._events)

    # 로그에서 상태 계산

    def _make_event(self, event_type, **fields):
        return {
            "seq": len(self._events) + 1,
            "type": event_type,
            "at": self._clock(),
            **deepcopy(fields),
        }

    def _append(self, event_type, **fields):
        event = self._make_event(event_type, **fields)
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
            if "turn_id" in event:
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
            if event["type"] == "proactive.sent":
                return True
        return False
