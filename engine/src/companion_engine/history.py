"""대화 이력 읽기(engine-api E12·E15). 로그에서 계산하는 순수 함수다.

정렬은 대화상 시각(at) 기준이다. 따라잡기처럼 과거 시각으로 들어온 말은 seq 순서와 다를 수 있다.
"""

from datetime import datetime

PAGE_TYPES = frozenset({"input.accepted", "reply.completed", "proactive.sent"})
MAX_PAGE = 200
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
    return sorted(chosen + reads, key=_key), start > 0


def search(events, query, *, limit=50):
    """지우지 않은 말에서 낱말을 찾는다. 최근 것부터."""
    needle = query.casefold()
    hits = []
    for event in sorted((e for e in events if e["type"] in PAGE_TYPES), key=_key, reverse=True):
        text = event.get("text")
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
    """사용자 PC의 날짜별 말 수와 방문 수. 통화는 R4에서 센다."""
    counts, visits = {}, {}
    for event in events:
        if event["type"] == "visit.started":
            day = datetime.fromisoformat(event["at"]).astimezone(tz).date().isoformat()
            visits[day] = visits.get(day, 0) + 1
        if event["type"] not in PAGE_TYPES or event.get("redacted"):
            continue
        day = datetime.fromisoformat(event["at"]).astimezone(tz).date().isoformat()
        counts[day] = counts.get(day, 0) + 1
    return [{"date": day, "messages": counts.get(day, 0), "calls": 0, "visits": visits.get(day, 0)}
            for day in sorted(counts.keys() | visits.keys(), reverse=True)]
