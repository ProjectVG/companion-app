"""지금 상태(world-model 6절). 일과와 시각, 감정만으로 계산한 값이며 로그에 넣지 않는다.

weather는 그날 하루 계획의 값이다(계획이 없으면 None).
"""

from .routine import BUSY_ASLEEP


def presence_at(routine, moment, *, mood=None, weather=None, in_session=None):
    """routine이 없으면 None(세계 기능 꺼짐)."""
    if routine is None:
        return None
    row = routine.slot(moment)
    activity = row["activity"]
    info = routine.activities.get(activity) or {}
    busy = int(row.get("busy", 1))
    return {
        "activity": activity,
        "label": info.get("label", activity),
        "place": row.get("place"),
        "outfit": row.get("outfit"),
        "busy": busy,
        "awake": busy < BUSY_ASLEEP,
        "props": list(info.get("props") or []),
        "pose": info.get("pose"),
        "mood": dict(mood or {}),
        "weather": weather,
        "in_session": in_session,
    }
