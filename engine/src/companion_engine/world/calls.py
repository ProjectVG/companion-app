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
# 캐릭터의 전화를 거절하거나 놓치면 조금 뒤에 보내는 말(screens.md 3절, world-model.md 8절).
# 캐릭터 파일의 lines에 같은 말이 있으면 그것을 쓴다(call_declined, call_missed).
FOLLOW_UP = {"call.declined": "바쁘구나. 나중에 얘기하자.", "call.missed": "바쁜가 보네. 시간 나면 말해 줘."}
FOLLOW_UP_LIMIT = timedelta(minutes=30)     # 이보다 늦었으면 보내지 않는다(PC를 꺼 둔 경우).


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


def follow_up(now, events, lines=None):
    """지금 보낼 거절·부재중 뒤의 말 (session_id, 글). 없으면 None."""
    last = next((e for e in reversed(events) if e["type"] in FOLLOW_UP), None)
    if last is None:
        return None
    session_id = last["session_id"]
    at = datetime.fromisoformat(last["at"])
    delay = timedelta(seconds=60 + random.Random(f"follow:{session_id}").random() * 120)
    if not at + delay <= now < at + FOLLOW_UP_LIMIT:
        return None
    for event in events:
        if event["seq"] <= last["seq"]:
            continue
        if event["type"] in ("input.accepted", "call.started"):     # 이미 다시 이야기했다.
            return None
        if event["type"] == "proactive.sent" and event["trigger"]["id"] == f"call:{session_id}":
            return None
    text = (lines or {}).get(last["type"].replace(".", "_")) or FOLLOW_UP[last["type"]]
    return session_id, text


def records(events, limit):
    """통화 탭의 목록(최근 것부터). first_seq는 그 통화에서 처음 오간 말이다."""
    found, open_id = {}, None
    for event in events:
        kind, session_id = event["type"], event.get("session_id")
        if kind == "call.ringing":
            found[session_id] = {"session_id": session_id, "at": event["at"], "status": "ringing",
                                 "video": event["video"], "direction": "in", "duration_s": 0, "first_seq": None}
        elif kind == "call.started":
            record = found.setdefault(session_id, {"session_id": session_id, "direction": "out",
                                                   "duration_s": 0, "first_seq": None})
            record.update(at=event["at"], status="active", video=event.get("video", False))
            open_id = session_id
        elif kind in ("call.ended", "call.missed", "call.declined") and session_id in found:
            found[session_id]["status"] = kind.partition(".")[2]
            if kind == "call.ended":
                found[session_id]["duration_s"] = event.get("duration_s", 0)
                open_id = None
        elif (open_id and event.get("channel") == "call" and found[open_id]["first_seq"] is None
              and kind in ("input.accepted", "reply.completed", "proactive.sent")):
            found[open_id].update(first_seq=event["seq"], first_at=event["at"])
    done = [record for record in found.values() if record["status"] != "ringing"]
    return done[::-1][:limit]
