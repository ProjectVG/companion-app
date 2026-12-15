"""서하가 거는 전화(engine-api L6)와 통화의 무활동 종료(L9).

울리는 중인 전화는 따로 저장하지 않고 이벤트 로그의 call.ringing에서 읽는다. 받기 전에는
열린 세션이 아니라서 presence.in_session에 들지 않는다. 30초 시한은 엔진만 잰다.
호출자는 gate.lock을 쥐고 부른다.
"""

import random
from datetime import datetime, timedelta

from . import sessions

RING_SECONDS = 30
IDLE_MINUTES = 10
CLOSENESS = 0.4
_ANSWERS = ("call.started", "call.declined", "call.missed")


def ringing(events):
    """아직 받지도 놓치지도 않은 call.ringing. 없으면 None."""
    for event in reversed(events):
        if event["type"] == "call.ringing":
            session_id = event["session_id"]
            answered = any(e["type"] in _ANSWERS and e.get("session_id") == session_id
                           for e in events if e["seq"] > event["seq"])
            return None if answered else event
    return None


def last_activity(events, started_at):
    """통화가 시작된 뒤 마지막으로 말이 오간 시각."""
    latest = datetime.fromisoformat(started_at)
    for event in events:
        if event.get("channel") == "call":
            latest = max(latest, datetime.fromisoformat(event["at"]))
    return latest


def _window(now, settings):
    """오늘의 허용 시간대. 끝이 시작보다 이르면 자정을 넘긴 것으로 본다."""
    def clock(text):
        hour, minute = map(int, text.split(":"))
        return now.replace(hour=hour, minute=minute, second=0, microsecond=0)

    start, end = clock(settings["from"]), clock(settings["to"])
    if end <= start:
        if now < end:
            start -= timedelta(days=1)
        else:
            end += timedelta(days=1)
    return start, end


def should_ring(now, settings, *, events, availability, routine, closeness):
    """지금 전화를 걸지. 걸면 영상 여부(bool), 아니면 None."""
    if not settings["enabled"] or routine is None:
        return None
    if not availability["voice_ready"] or any(availability[k] for k in ("dnd", "locked", "fullscreen")):
        return None
    if routine.busy(now) >= 2 or sessions.open_sessions(events) or ringing(events):
        return None
    start, end = _window(now, settings)
    if not start <= now < end:
        return None
    if any(e["type"] == "call.ringing" and datetime.fromisoformat(e["at"]) >= start for e in events):
        return None                 # 하루 한 번
    # 날마다 다른 시각에 건다. 같은 날에는 같은 값이라 몇 번 물어도 흔들리지 않는다.
    target = start + (end - start) * (random.Random(f"call:{start.date()}").random() * 0.8)
    if now < target or closeness() < CLOSENESS:
        return None
    return bool(settings["video"]) and routine.slot(now)["activity"] == "evening"
