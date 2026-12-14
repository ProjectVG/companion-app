"""먼저 말 걸기 정책(INIT-01~03·06)과 계기 일정.

정책은 '보내도 되는가'와 '어떤 계기로'만 정한다. 문장은 응답 생성기가 만든다.
계약상의 1건 제한(INIT-06)과 대기 중 턴 검사는 ConversationEngine.send_proactive가
한 번 더 지킨다.
"""

import json
from copy import deepcopy
from datetime import datetime, time, timedelta

from .conversation import TRIGGER_KINDS
from .store import dumps

DEFAULT_SETTINGS = {
    "enabled": True,  # INIT-01 기본값 켜짐
    "quiet_start": "23:00",  # 이 시각부터
    "quiet_end": "08:00",  # 이 시각 전까지 보내지 않는다(로컬 시각)
    "max_per_day": 2,
    "min_interval_minutes": 180,
    "long_gap_hours": 48,
    "check_in": True,  # 가벼운 안부·오랜 공백 계기 허용
}
SCHEDULE_KINDS = frozenset({"promise", "character_life", "anniversary"})


class SettingsError(ValueError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def _parse_hhmm(value):
    if not isinstance(value, str) or len(value) != 5 or value[2] != ":":
        raise SettingsError("invalid_time")
    try:
        return time(int(value[:2]), int(value[3:]))
    except ValueError:
        raise SettingsError("invalid_time") from None


def validate_settings(current, changes):
    """바꿀 키만 받아 검증하고 새 설정을 돌려준다."""
    if not isinstance(changes, dict) or not changes:
        raise SettingsError("invalid_settings")
    merged = {**current}
    for key, value in changes.items():
        if key not in DEFAULT_SETTINGS:
            raise SettingsError("unknown_setting")
        if key in ("enabled", "check_in"):
            if type(value) is not bool:
                raise SettingsError("invalid_value")
        elif key in ("quiet_start", "quiet_end"):
            _parse_hhmm(value)
        elif key == "max_per_day":
            if type(value) is not int or not 0 <= value <= 24:
                raise SettingsError("invalid_value")
        elif type(value) is not int or value < 0:
            raise SettingsError("invalid_value")
        merged[key] = value
    return merged


def in_quiet_hours(local_now, settings):
    start = _parse_hhmm(settings["quiet_start"])
    end = _parse_hhmm(settings["quiet_end"])
    now = local_now.time()
    if start == end:
        return False
    if start < end:
        return start <= now < end
    return now >= start or now < end  # 자정을 넘는 구간


def guard(local_now, settings, events):
    """고정 안전 경계. 보내면 안 되는 이유 코드를 돌려주고, 통과하면 None.

    꺼짐·방해 금지 시간·하루 한도·최소 간격·답장 대기(INIT-06)는 교체할 수 없다.
    """
    if not settings["enabled"]:
        return "disabled"
    if in_quiet_hours(local_now, settings):
        return "quiet_hours"
    # 첫 만남 인사는 하루 횟수와 최소 간격에 세지 않는다(engine-api L2).
    sent = [e for e in events if e["type"] == "proactive.sent"
            and e.get("trigger", {}).get("kind") != "first_meeting"
            and e.get("channel") != "visit"]     # 방문 중 주고받은 말은 먼저 연락이 아니다.
    today = local_now.date()
    sent_today = [
        e for e in sent
        if datetime.fromisoformat(e["at"]).astimezone(local_now.tzinfo).date() == today
    ]
    if len(sent_today) >= settings["max_per_day"]:
        return "daily_limit"
    if sent:
        last_sent = datetime.fromisoformat(sent[-1]["at"])
        if local_now - last_sent < timedelta(minutes=settings["min_interval_minutes"]):
            return "min_interval"
    for event in reversed(events):
        if event["type"] == "input.accepted":
            break
        if event["type"] == "proactive.sent" and event.get("channel") != "visit":
            return "awaiting_reply"  # INIT-06
    return None


class DefaultPolicy:
    """기본 계기 선택: 기한이 된 일정 → 오랜 공백 안부. 순수 함수다."""

    def select(self, local_now, settings, events, schedule):
        due = sorted(
            (item for item in schedule
             if item["status"] == "pending"
             and datetime.fromisoformat(item["due_at"]) <= local_now),
            key=lambda item: (item["kind"] != "promise", item["due_at"], item["id"]),
        )
        if due:
            item = due[0]
            return {"id": f"{item['kind']}:{item['id']}", "kind": item["kind"],
                    "schedule_id": item["id"]}, "due"
        if settings["check_in"]:
            text_events = [e for e in events
                           if e["type"] in ("input.accepted", "reply.completed",
                                            "proactive.sent")]
            if text_events:
                last = text_events[-1]
                gap = local_now - datetime.fromisoformat(last["at"])
                if gap >= timedelta(hours=settings["long_gap_hours"]):
                    # 같은 침묵 구간에서는 한 번만(마지막 발화 seq로 회차를 구분).
                    return {"id": f"long_gap:{last['seq']}", "kind": "long_gap",
                            "schedule_id": None}, "long_gap"
        return None, "no_trigger"


def _valid_trigger(trigger, schedule, local_now):
    """생성 전에 trigger를 거른다. 모양·kind·id뿐 아니라 일정 항목과의 일치도 본다.

    일정 항목을 가리키면 항목이 있고(kind 일치), 대기(pending) 상태이며 이미 기한이 지났고,
    id가 f"{kind}:{schedule_id}"여야 한다. 아니면 생성 비용을 쓰기 전에 거부한다.
    """
    if not (isinstance(trigger, dict) and set(trigger) == {"id", "kind", "schedule_id"}):
        return False
    trigger_id, kind = trigger["id"], trigger["kind"]
    if not (isinstance(trigger_id, str) and trigger_id.strip() and len(trigger_id) <= 128
            and isinstance(kind, str) and kind in TRIGGER_KINDS):
        return False
    schedule_id = trigger["schedule_id"]
    if schedule_id is None:
        return True
    if not isinstance(schedule_id, str):
        return False
    item = next((i for i in schedule if i["id"] == schedule_id), None)
    return (item is not None and item["kind"] == kind and item["status"] == "pending"
            and trigger_id == f"{kind}:{schedule_id}"
            and datetime.fromisoformat(item["due_at"]) <= local_now)


def decide(local_now, settings, *, events, schedule, policy=None):
    """보낼 계기를 고른다. (trigger, reason) — trigger가 None이면 reason이 이유다.

    local_now는 시간대가 있는 datetime이다. events는 대화 로그 전체다. 먼저 고정 guard를
    통과해야 하며, 그 뒤에만 policy.select(기본 DefaultPolicy)가 계기를 고른다. 교체된 정책이
    예외를 내거나 모양이 틀린 결과를 주면 (None, "policy_error")다.
    """
    blocked = guard(local_now, settings, events)
    if blocked is not None:
        return None, blocked
    if policy is None or type(policy) is DefaultPolicy:
        return (policy or DEFAULT_POLICY).select(local_now, settings, events, schedule)
    try:
        # 교체된 정책이 호출자의 로그·일정·설정을 바꾸지 못하게 사본을 준다.
        result = policy.select(local_now, deepcopy(settings), deepcopy(events),
                               deepcopy(schedule))
        trigger, reason = result
        if not isinstance(reason, str) or not reason:
            return None, "policy_error"
        if trigger is None:
            return None, reason
        if not _valid_trigger(trigger, schedule, local_now):
            return None, "policy_error"
        return {"id": trigger["id"], "kind": trigger["kind"],
                "schedule_id": trigger["schedule_id"]}, reason
    except Exception:  # noqa: BLE001 - 정책 원문을 남기지 않는다.
        return None, "policy_error"


DEFAULT_POLICY = DefaultPolicy()


class Schedule:
    """약속·캐릭터 일상 같은 계기. 원문 대신 응답 생성기용 짧은 주제(topic)를 둔다."""

    def __init__(self, db, clock):
        self.db = db
        self._clock = clock

    def add(self, kind, due_at, source_seq, topic, events):
        if kind not in SCHEDULE_KINDS:
            raise SettingsError("unknown_kind")
        try:
            due = datetime.fromisoformat(due_at)
        except (TypeError, ValueError):
            raise SettingsError("invalid_due_at") from None
        if due.tzinfo is None:
            raise SettingsError("invalid_due_at")
        if kind == "promise":
            # 약속은 사용자 발화를 근거로만 만든다(INIT-02 계기 기록).
            if not any(e["seq"] == source_seq and e["type"] == "input.accepted"
                       for e in events):
                raise SettingsError("invalid_source")
        if not (isinstance(topic, str) and topic.strip()):
            raise SettingsError("empty_topic")
        with self.db.transaction() as conn:
            used = [int(row[0].split("-")[1]) for row in conn.execute("SELECT id FROM schedule")]
            item = {
                "id": f"sch-{max(used, default=0) + 1}",
                "kind": kind,
                "due_at": due.isoformat(),
                "source_seq": source_seq,
                "topic": topic,
                "status": "pending",
                "created_at": self._clock(),
            }
            conn.execute("INSERT INTO schedule (id, body) VALUES (?, ?)",
                         (item["id"], dumps(item)))
        return deepcopy(item)

    def list(self):
        items = [json.loads(b) for (b,) in self.db.execute("SELECT body FROM schedule")]
        return sorted(items, key=lambda i: int(i["id"].split("-")[1]))

    def get(self, item_id):
        rows = self.db.execute("SELECT body FROM schedule WHERE id=?", (item_id,))
        return json.loads(rows[0][0]) if rows else None

    def forget_sources(self, seqs):
        """지운 대화에서 나온 일정(주제에 원문 요약이 있다)을 없앤다."""
        for item in self.list():
            if item["source_seq"] in seqs:
                with self.db.transaction() as conn:
                    conn.execute("DELETE FROM schedule WHERE id=?", (item["id"],))

    def set_status(self, item_id, status):
        item = self.get(item_id)
        if item is None:
            raise SettingsError("unknown_schedule")
        item["status"] = status
        with self.db.transaction() as conn:
            conn.execute("UPDATE schedule SET body=? WHERE id=?",
                         (dumps(item), item_id))
        return item


# 먼저 말 걸기 실행 규칙. 실행은 대화 작업자에서 하고(별도 스레드 없음), 이 모듈은 생성 입력과
# 생성 뒤 재검사 규칙만 순수 함수로 둔다.

WEEKDAYS_KO = ("월요일", "화요일", "수요일", "목요일", "금요일", "토요일", "일요일")
TRANSCRIPT_WINDOW = 40


def build_proactive_context(*, now, session_epoch, character, trigger, item,
                            transcript, affect_state):
    """먼저 말 걸기용 생성 맥락. 기억·원문 조회는 호출자가 이미 끝낸 값으로 받는다."""
    return {
        "mode": "proactive",
        "session_epoch": session_epoch,
        "character": character,
        "trigger": {"id": trigger["id"], "kind": trigger["kind"],
                    "topic": item["topic"] if item else None,
                    "source_seq": item["source_seq"] if item else None},
        "time": {"now": now.isoformat(), "date": now.date().isoformat(),
                 "weekday": WEEKDAYS_KO[now.weekday()],
                 "local_time": now.strftime("%H:%M")},
        "transcript": transcript[-TRANSCRIPT_WINDOW:],
        "affect": {k: v for k, v in affect_state.items()
                   if k in ("character_mood", "relationship")},
        "instructions": ["do_not_invent_outcomes", "no_pressure_to_reply"],
    }


class PlannedProactive:
    """생성을 시작할 때 고정한 계획. 생성이 끝난 뒤 still_valid로 다시 대조한다."""

    def __init__(self, *, epoch, settings, config, revision, item, trigger):
        self.epoch = epoch
        self.settings = settings
        self.config = config
        self.revision = revision
        self.item = item
        self.trigger = trigger


class ProactiveNow:
    """생성이 끝난 시점의 상태 스냅샷. 호출자가 lock 안에서 채운다."""

    def __init__(self, *, epoch, settings, config, revision, current_item,
                 current_trigger):
        self.epoch = epoch
        self.settings = settings
        self.config = config
        self.revision = revision
        self.current_item = current_item          # 일정 행의 현재 값. 기억 후보는 None
        self.current_trigger = current_trigger    # decide를 다시 돌린 결과(없으면 None)


def still_valid(planned, now):
    """늦은 먼저 말 걸기를 보내도 되는가. 거부 이유 코드를 돌려주고, 유효하면 None.

    규칙 순서: 세션 → 정책·구성 → (기억 후보는 revision, 일정은 대기 상태) → 다시 판정.
    여섯째 규칙인 계약(send_proactive의 불변 조건)은 엔진이 마지막에 지킨다.
    """
    if planned.epoch != now.epoch:
        return "stale_session"
    if now.settings != planned.settings or now.config != planned.config:
        return "policy_changed"
    item = planned.item
    if item and item["id"].startswith("memory:"):
        if now.revision != planned.revision:
            return "stale_candidate"
    elif item:
        if now.current_item is None or now.current_item["status"] != "pending":
            return "stale_candidate"
    if now.current_trigger is None or now.current_trigger["id"] != planned.trigger["id"]:
        return "policy_changed"
    return None
