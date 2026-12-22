"""메신저의 사람 속도(world-model 5절): 언제 읽고 언제 답을 쓰기 시작하는가.

시간은 치우친(로그 정규) 분포에서 뽑아 범위로 자른다. 같은 간격이 반복되지 않게 한다.
"""

import math
import random
from dataclasses import dataclass
from datetime import timedelta

from .routine import BUSY_ASLEEP

URGENT_WORDS = ("급해", "급한", "급하", "빨리", "도와줘", "도와 줘", "큰일", "응급")
# busy 단계 → (읽기까지 초 범위, 읽은 뒤 쓰기 시작까지 초 범위)
RANGES = {0: ((2, 20), (0, 0)), 1: ((10, 180), (0, 20)), 2: ((120, 900), (0, 60))}
WAKE_READ = (60, 600)       # 일어난 뒤 읽기까지
WAKE_WRITE = (0, 60)
FIRST_MEETING_READ = (10, 40)         # 첫 만남에는 읽기까지를 이 범위로 묶는다
FIRST_MEETING_WINDOW = timedelta(minutes=30)


def is_urgent(text):
    return any(word in (text or "") for word in URGENT_WORDS)


@dataclass(frozen=True)
class Schedule:
    read_at: object       # datetime
    not_before: object    # datetime
    woke: bool = False    # 급한 말에 깼다


class Pacer:
    def __init__(self, routine, *, rng=None):
        self.routine = routine
        self.rng = rng or random.Random()

    def _draw(self, low, high):
        """범위 안에 주로 낮은 쪽이 나오는 값. 양 끝은 자른다."""
        if high <= low:
            return float(low)
        floor = max(low, 0.5)
        median = math.sqrt(floor * high)
        sigma = math.log(high / median) / 2 or 0.1
        return min(high, max(low, self.rng.lognormvariate(math.log(median), sigma)))

    def schedule(self, now, *, urgent=False, pace="realistic", can_wake=True, met_at=None):
        """now에 접수한 말의 읽음 시각과 쓰기 시작 시각.

        met_at은 첫 만남 시각이다. 그때 서하가 깨어 있었으면 30분 동안 읽음만 짧게 묶는다.
        """
        if pace == "fast":
            return Schedule(now, now)
        busy = self.routine.busy(now) if self.routine else 0
        woke = False
        if busy >= BUSY_ASLEEP:
            if not (urgent and can_wake):
                awake = self.routine.next_awake(now)
                read = awake + timedelta(seconds=self._draw(*WAKE_READ))
                return Schedule(read, read + timedelta(seconds=self._draw(*WAKE_WRITE)))
            busy, woke = 0, True
        elif urgent:
            busy = 0
        read_range, write_range = RANGES[busy]
        if not urgent and self._just_met(now, met_at):
            read_range = FIRST_MEETING_READ
        read = now + timedelta(seconds=self._draw(*read_range))
        return Schedule(read, read + timedelta(seconds=self._draw(*write_range)), woke)

    def _just_met(self, now, met_at):
        return (met_at is not None and self.routine is not None
                and now - met_at < FIRST_MEETING_WINDOW
                and self.routine.busy(met_at.astimezone(now.tzinfo)) < BUSY_ASLEEP)
