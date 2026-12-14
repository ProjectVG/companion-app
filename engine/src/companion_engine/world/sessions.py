"""함께 있는 세션(통화·방문·초대)의 열림 상태와 겹침 규칙(engine-api L9). 순수 함수다.

열림 여부는 따로 저장하지 않고 이벤트 로그에서 계산한다. `<kind>.started`가 있고 같은
session_id의 끝 이벤트가 없으면 열린 세션이다. 그래서 재시작·전체 삭제·내보내기가 따로 필요 없다.
"""

from datetime import datetime

KINDS = ("call", "visit", "invite")
# presence.in_session 우선순위(앞이 높다).
PRIORITY = ("call", "visit", "invite")
ENDINGS = {"call": ("call.ended", "call.missed", "call.declined"),
           "visit": ("visit.ended",), "invite": ("invite.ended",)}
# (열린 세션, 새로 시작) → "end": 열린 것을 끝낸다, "keep": 둘 다 둔다, "reject": 거부한다.
_OVERLAP = {("invite", "call"): "keep", ("invite", "visit"): "end", ("visit", "call"): "end",
            ("call", "visit"): "reject", ("call", "invite"): "reject",
            ("visit", "invite"): "end"}


def open_sessions(events):
    """{session_id: started 이벤트}를 시작한 순서로."""
    found = {}
    for event in events:
        kind, _, what = event["type"].partition(".")
        if kind not in KINDS:
            continue
        if what == "started":
            found[event["session_id"]] = event
        elif event["type"] in ENDINGS[kind]:
            found.pop(event.get("session_id"), None)
    return found


def kind_of(started):
    return started["type"].partition(".")[0]


def plan_start(events, kind):
    """새 kind 세션을 시작할 때 끝낼 세션의 (session_id, started) 목록. 거부면 None.

    같은 kind는 앞 것을 끝내고 새로 연다.
    """
    ending = []
    for session_id, started in open_sessions(events).items():
        current = kind_of(started)
        action = "end" if current == kind else _OVERLAP[(current, kind)]
        if action == "reject":
            return None
        if action == "end":
            ending.append((session_id, started))
    return ending


def in_session(events):
    kinds = {kind_of(started) for started in open_sessions(events).values()}
    return next((kind for kind in PRIORITY if kind in kinds), None)


def last_activity(events, session_id):
    """세션의 마지막 활동 시각. 세션 사건과 세션이 열린 동안 그 채널의 말을 본다."""
    started = open_sessions(events).get(session_id)
    if started is None:
        return None
    kind = kind_of(started)
    latest = datetime.fromisoformat(started["at"])
    for event in events[started["seq"]:]:
        if event.get("session_id") == session_id or event.get("channel") == kind:
            latest = max(latest, datetime.fromisoformat(event["at"]))
    return latest
