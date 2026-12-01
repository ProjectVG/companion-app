"""먼저 말 걸기 정책(INIT-01~03·06)과 계기 일정.

정책은 '보내도 되는가'와 '어떤 계기로'만 정한다. 문장은 응답 생성기가 만든다.
계약상의 1건 제한(INIT-06)과 대기 중 턴 검사는 ConversationEngine.send_proactive가
한 번 더 지킨다.
"""

import json
from copy import deepcopy
from datetime import datetime, time, timedelta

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


def decide(local_now, settings, *, events, schedule):
    """보낼 계기를 고른다. (trigger, reason) — trigger가 None이면 reason이 이유다.

    local_now는 시간대가 있는 datetime이다. events는 대화 로그 전체다.
    """
    if not settings["enabled"]:
        return None, "disabled"
    if in_quiet_hours(local_now, settings):
        return None, "quiet_hours"
    sent = [e for e in events if e["type"] == "proactive.sent"]
    today = local_now.date()
    sent_today = [
        e for e in sent
        if datetime.fromisoformat(e["at"]).astimezone(local_now.tzinfo).date() == today
    ]
    if len(sent_today) >= settings["max_per_day"]:
        return None, "daily_limit"
    if sent:
        last_sent = datetime.fromisoformat(sent[-1]["at"])
        if local_now - last_sent < timedelta(minutes=settings["min_interval_minutes"]):
            return None, "min_interval"
    for event in reversed(events):
        if event["type"] == "input.accepted":
            break
        if event["type"] == "proactive.sent":
            return None, "awaiting_reply"  # INIT-06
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
            count = conn.execute("SELECT COUNT(*) FROM schedule").fetchone()[0]
            item = {
                "id": f"sch-{count + 1}",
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

    def set_status(self, item_id, status):
        item = self.get(item_id)
        if item is None:
            raise SettingsError("unknown_schedule")
        item["status"] = status
        with self.db.transaction() as conn:
            conn.execute("UPDATE schedule SET body=? WHERE id=?",
                         (dumps(item), item_id))
        return item
