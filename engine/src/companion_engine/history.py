"""대화 이력 읽기(engine-api E12·E15). 로그에서 계산하는 순수 함수다.

정렬은 대화상 시각(at) 기준이다. 따라잡기처럼 과거 시각으로 들어온 말은 seq 순서와 다를 수 있다.
"""

from datetime import datetime

from . import images as photos

PAGE_TYPES = frozenset({"input.accepted", "reply.completed", "proactive.sent"})
MAX_PAGE = 200
CALL_TYPES = frozenset({"call.started", "call.ended", "call.missed", "call.declined"})
SNIPPET_PADDING = 30


def _key(event):
    return datetime.fromisoformat(event["at"]), event["seq"]


def page(events, *, before_at=None, limit=100):
    """before_at보다 앞선 말 중 최근 limit개와, 그 말들의 읽음(message.read). (events, has_more)."""
    messages = sorted((e for e in events if e["type"] in PAGE_TYPES), key=_key)
    if before_at is not None:
        cut = datetime.fromisoformat(before_at)
        messages = [e for e in messages if datetime.fromisoformat(e["at"]) < cut]
    start = max(0, len(messages) - limit)
    # 같은 시각의 말이 경계에서 갈리면 다음 쪽(before_at 미만)에서 빠지므로 함께 담는다.
    while start > 0 and messages[start - 1]["at"] == messages[start]["at"]:
        start -= 1
    chosen = messages[start:]
    ids = {e["message_id"] for e in chosen if e["type"] == "input.accepted"}
    reads = [e for e in events if e["type"] == "message.read" and ids.intersection(e["message_ids"])]
    described = [e for e in events if e["type"] == "image.described" and e["message_id"] in ids]
    # 같은 구간의 통화 기록. 앱이 통화 중의 말을 한 묶음으로 접는다.
    first = _key(chosen[0]) if start > 0 else None
    calls = [e for e in events if e["type"] in CALL_TYPES and (first is None or _key(e) >= first)
             and (before_at is None or datetime.fromisoformat(e["at"]) < cut)]
    return sorted(chosen + reads + calls + described, key=_key), start > 0


def search(events, query, *, limit=50):
    """지우지 않은 말에서 낱말을 찾는다. 최근 것부터."""
    needle = query.casefold()
    hits = []
    said = photos.described_copy(events, [dict(e) for e in events if e["type"] in PAGE_TYPES])
    for event in sorted(said, key=_key, reverse=True):
        # 사진은 설명으로 찾는다.
        described = [item["description"] for item in event.get("images") or [] if item.get("description")]
        text = "\n".join([part for part in (event.get("text"), *described) if part])
        if not text:
            continue
        position = text.casefold().find(needle)
        if position < 0:
            continue
        start = max(0, position - SNIPPET_PADDING)
        end = min(len(text), position + len(query) + SNIPPET_PADDING)
        snippet = ("…" if start else "") + text[start:end] + ("…" if end < len(text) else "")
        hits.append({"seq": event["seq"], "at": event["at"], "snippet": snippet,
                     "channel": event.get("channel", "direct")})
        if len(hits) >= limit:
            break
    return hits


def days(events, tz):
    """사용자 PC의 날짜별 말 수, 통화 수, 방문 수."""
    counts, calls, visits = {}, {}, {}
    for event in events:
        if event["type"] in ("call.started", "visit.started"):
            day = datetime.fromisoformat(event["at"]).astimezone(tz).date().isoformat()
            started = calls if event["type"] == "call.started" else visits
            started[day] = started.get(day, 0) + 1
            continue
        if event["type"] not in PAGE_TYPES or event.get("redacted"):
            continue
        day = datetime.fromisoformat(event["at"]).astimezone(tz).date().isoformat()
        counts[day] = counts.get(day, 0) + 1
    return [{"date": day, "messages": counts.get(day, 0), "calls": calls.get(day, 0), "visits": visits.get(day, 0)}
            for day in sorted(counts.keys() | calls.keys() | visits.keys(), reverse=True)]
