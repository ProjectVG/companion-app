"""세션(engine-api L9): 통화·방문·같이 있기. 서하는 한 곳에만 있다.

따로 표를 두지 않고 이벤트 로그(<kind>.started / <kind>.ended)에서 열린 세션을 읽는다.
"""

KINDS = ("call", "visit", "invite")          # 앞일수록 우선(presence.in_session)
ACTIVITIES = ("focus", "rest", "idle")
PLACES = ("shop", "home")
MAX_MINUTES = 240


class SessionError(ValueError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def open_sessions(events):
    """{session_id: {"kind", "started_at", "last_at"}} 시작한 순서."""
    opened = {}
    for event in events:
        kind, _, what = event["type"].partition(".")
        if kind not in KINDS or "session_id" not in event:
            continue
        session_id = event["session_id"]
        if what == "started":
            opened[session_id] = {"kind": kind, "started_at": event["at"], "last_at": event["at"]}
        elif what == "ended":
            opened.pop(session_id, None)
        elif session_id in opened:
            opened[session_id]["last_at"] = event["at"]
    return opened


def current(opened):
    """presence.in_session: 열린 것 중 call > visit > invite."""
    kinds = {session["kind"] for session in opened.values()}
    return next((kind for kind in KINDS if kind in kinds), None)


def to_end(opened, kind):
    """kind를 새로 시작할 때 먼저 끝낼 세션 id들. 통화 중에는 거부한다."""
    if kind not in KINDS:
        raise SessionError("invalid_request")
    if kind != "call" and any(s["kind"] == "call" for s in opened.values()):
        raise SessionError("session_busy")
    ending = {kind}
    if kind == "visit":
        ending.add("invite")        # 오버레이의 서하가 가게로 간다
    elif kind == "call":
        ending.add("visit")         # 같이 있기는 유지한다
    elif kind == "invite":
        ending.add("visit")         # 가게의 서하가 따라 나온다
    return [sid for sid, session in opened.items() if session["kind"] in ending]
