"""일과표(world-model 3절). 캐릭터 파일의 life 절을 읽어 '지금 어느 줄인가'만 계산한다.

줄 고르기
- 자정을 넘는 줄(23:30~08:00)은 시작 시각의 요일로 판정한다.
- 여러 줄이 겹치면 요일이 더 좁게 적힌 줄이 이긴다(mon > tue-sun > *).
- 어느 줄에도 안 걸리는 빈 시간은 직전 줄을 이어 쓴다.
"""

import logging
from datetime import datetime, time, timedelta

log = logging.getLogger("companion_engine.world")

_DAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
BUSY_ASLEEP = 3


def _minutes(value):
    hour, minute = str(value).split(":")
    parsed = time(int(hour), int(minute))
    return parsed.hour * 60 + parsed.minute


def _day_set(spec):
    """"*" | "mon" | "tue-sun" | "mon,wed" → 요일 번호 집합."""
    if spec == "*":
        return frozenset(range(7))
    result = set()
    for part in str(spec).split(","):
        first, _, last = part.strip().partition("-")
        start = _DAYS.index(first)
        end = _DAYS.index(last) if last else start
        day = start
        while True:
            result.add(day)
            if day == end:
                break
            day = (day + 1) % 7
    return frozenset(result)


class Routine:
    def __init__(self, life):
        self.wake = _minutes(life.get("wake", "08:00"))
        self.activities = dict(life.get("activities") or {})
        self.rows = []
        for row in life["weekly"]:
            start, end = _minutes(row["from"]), _minutes(row["to"])
            self.rows.append({**row, "_days": _day_set(row["days"]), "_from": start, "_to": end})
        if not self.rows:
            raise ValueError("empty routine")

    @classmethod
    def from_character(cls, character):
        """character["persona"]["life"]가 있으면 Routine, 없거나 깨졌으면 None."""
        persona = (character or {}).get("persona")
        life = persona.get("life") if isinstance(persona, dict) else None
        if not life:
            return None
        try:
            routine = cls(life)
        except (KeyError, TypeError, ValueError):
            log.warning("character routine is invalid; world features are off")
            return None
        if routine.gaps():
            log.warning("character routine has gaps; the previous row is carried over")
        return routine

    def _matches(self, moment):
        """moment에 걸리는 (좁기, 시작 시각) 순 후보들."""
        minute = moment.hour * 60 + moment.minute
        today = moment.weekday()
        yesterday = (today - 1) % 7
        found = []
        for row in self.rows:
            start, end = row["_from"], row["_to"]
            if start < end:
                if today in row["_days"] and start <= minute < end:
                    found.append(row)
            elif (today in row["_days"] and minute >= start) or (
                    yesterday in row["_days"] and minute < end):
                found.append(row)
        return sorted(found, key=lambda r: (len(r["_days"]), -r["_from"]))

    def gaps(self):
        """일주일(10분 단위)에서 어느 줄에도 안 걸리는 시각 수."""
        monday = datetime(2026, 1, 5)
        return sum(1 for step in range(7 * 24 * 6)
                   if not self._matches(monday + timedelta(minutes=10 * step)))

    def slot(self, moment):
        """moment의 일과 줄(dict: activity, place, outfit, busy)."""
        probe = moment
        for _ in range(7 * 24 * 6):
            found = self._matches(probe)
            if found:
                return found[0]
            probe -= timedelta(minutes=10)
        raise ValueError("routine has no rows")

    def busy(self, moment):
        return int(self.slot(moment).get("busy", 1))

    def next_awake(self, moment):
        """moment 이후 처음으로 자지 않는 시각(분 단위). 일주일 안에 없으면 moment."""
        probe = moment.replace(second=0, microsecond=0)
        for _ in range(7 * 24 * 60):
            probe += timedelta(minutes=1)
            if self.busy(probe) < BUSY_ASLEEP:
                return probe
        return moment
