"""일과·지금 상태·사람 속도 계산(L1·L3·L5). 가짜 시각과 고정 난수만 쓴다."""
import json
import random
import unittest
from datetime import datetime, timedelta
from pathlib import Path

from support import KST

from companion_engine.character import default_character
from companion_engine.world import Pacer, Routine, is_urgent, presence_at

SEOHA = default_character()


def at(day, hour, minute=0):
    """2026-12-14가 월요일이다."""
    return datetime(2026, 12, day, hour, minute, tzinfo=KST)


class RoutineTest(unittest.TestCase):
    def setUp(self):
        self.routine = Routine.from_character(SEOHA)

    def activity(self, moment):
        return self.routine.slot(moment)["activity"]

    def test_week_has_no_gaps_and_every_activity_has_a_label(self):
        self.assertEqual(self.routine.gaps(), 0)
        used = {row["activity"] for row in self.routine.rows}
        self.assertLessEqual(used, set(self.routine.activities))

    def test_narrower_day_row_wins(self):
        self.assertEqual(self.activity(at(15, 11)), "open_shop")    # 화
        self.assertEqual(self.activity(at(14, 11)), "day_off")      # 월
        self.assertEqual(self.activity(at(14, 9)), "sleep_in")

    def test_row_crossing_midnight_belongs_to_the_day_it_started(self):
        self.assertEqual(self.activity(at(15, 2)), "sleep")
        self.assertEqual(self.activity(at(14, 23, 45)), "sleep")
        self.assertEqual(self.activity(at(14, 20)), "evening")

    def test_next_awake_is_the_morning(self):
        self.assertEqual(self.routine.next_awake(at(15, 2)), at(15, 8))
        self.assertEqual(self.routine.next_awake(at(13, 23, 40)), at(14, 10))   # 월요일 늦잠

    def test_gap_continues_the_previous_row(self):
        life = {"weekly": [{"days": "*", "from": "09:00", "to": "10:00", "activity": "a",
                            "place": "home", "outfit": "home", "busy": 1}]}
        routine = Routine(life)
        self.assertGreater(routine.gaps(), 0)
        self.assertEqual(routine.slot(at(15, 14))["activity"], "a")

    def test_character_without_life_turns_the_world_off(self):
        self.assertIsNone(Routine.from_character({"persona": {"format": 2}}))
        self.assertIsNone(presence_at(None, at(15, 11)))

    def test_presence_shape(self):
        state = presence_at(self.routine, at(15, 15), mood={"joy": 0.3})
        self.assertEqual(state["label"], "가게 보는 중")
        self.assertEqual((state["place"], state["outfit"], state["busy"], state["awake"]),
                         ("shop", "shop", 1, True))
        self.assertIsNone(state["weather"])
        self.assertFalse(presence_at(self.routine, at(15, 3))["awake"])

    def test_persona_file_is_format_3(self):
        path = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "characters" / "seoha.json"
        self.assertEqual(json.loads(path.read_text(encoding="utf-8-sig"))["format"], 3)


class PacingTest(unittest.TestCase):
    def setUp(self):
        self.routine = Routine.from_character(SEOHA)

    def delays(self, moment, count=300, **options):
        pacer = Pacer(self.routine, rng=random.Random(7))
        plans = [pacer.schedule(moment, **options) for _ in range(count)]
        return ([(p.read_at - moment).total_seconds() for p in plans],
                [(p.not_before - p.read_at).total_seconds() for p in plans], plans)

    def assert_within(self, values, low, high):
        self.assertGreaterEqual(min(values), low)
        self.assertLessEqual(max(values), high)

    def test_delay_ranges_follow_busyness(self):
        for moment, read, write in ((at(15, 22), (2, 20), (0, 0)),        # 한가
                                    (at(15, 15), (10, 180), (0, 20)),     # 보통
                                    (at(15, 11), (120, 900), (0, 60))):   # 바쁨
            reads, writes, _ = self.delays(moment)
            self.assert_within(reads, *read)
            self.assert_within(writes, *write)
            self.assertGreater(len({round(v) for v in reads}), 10)  # 같은 간격이 반복되지 않는다

    def test_urgent_reads_within_twenty_seconds(self):
        reads, writes, plans = self.delays(at(15, 11), urgent=True)
        self.assert_within(reads, 2, 20)
        self.assert_within(writes, 0, 0)
        self.assertFalse(plans[0].woke)

    def test_asleep_reads_after_waking(self):
        moment = at(15, 2)
        _, _, plans = self.delays(moment)
        for plan in plans:
            self.assertGreaterEqual(plan.read_at, at(15, 8) + timedelta(seconds=60))
            self.assertLessEqual(plan.read_at, at(15, 8) + timedelta(seconds=600))
            self.assertGreaterEqual(plan.not_before, plan.read_at)

    def test_urgent_wakes_only_when_allowed(self):
        _, _, woke = self.delays(at(15, 2), urgent=True)
        self.assertTrue(woke[0].woke)
        self.assertLess(woke[0].read_at, at(15, 2, 1))
        _, _, asleep = self.delays(at(15, 2), urgent=True, can_wake=False)
        self.assertGreaterEqual(asleep[0].read_at, at(15, 8))

    def test_fast_has_no_delay(self):
        reads, writes, _ = self.delays(at(15, 2), pace="fast")
        self.assertEqual((set(reads), set(writes)), ({0.0}, {0.0}))

    def test_urgent_words(self):
        self.assertTrue(is_urgent("나 지금 급해"))
        self.assertFalse(is_urgent("오늘 점심 뭐 먹지"))


if __name__ == "__main__":
    unittest.main()
