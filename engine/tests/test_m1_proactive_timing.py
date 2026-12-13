"""M1 마무리 C1: 일정 전에 결과를 묻지 않는가(m1-closeout-design 검증 표). memlab(bm25 구성)."""
import unittest
from datetime import time

from support import CompanionTestCase
from companion_engine.proactive import in_quiet_hours
from test_m1_memory_reappearance import HAS_MEMLAB, needs_memlab

if HAS_MEMLAB:
    from companion_engine.memlab_adapter import MemlabMemory, parse_event_time
    from memlab.engine import Config


@needs_memlab
class ParseEventTimeTest(unittest.TestCase):
    CASES = [
        ("내일 오후 5시 면접", time(17, 0)), ("오전 9시 30분 회의", time(9, 30)),
        ("오후 3시 반에 만나", time(15, 30)), ("9시 반 출발", time(9, 30)),
        ("17:45 기차", time(17, 45)), ("저녁 7시 약속", time(19, 0)),
        ("아침 8시 수업", time(8, 0)), ("오전 12시", time(0, 0)), ("오후 12시", time(12, 0)),
        ("점심 1시에", time(13, 0)), ("11시 면접", time(11, 0)),
        ("내일 아침에 면접", time(9, 0)), ("점심 약속", time(12, 0)),
        ("저녁에 봐", time(18, 0)), ("밤에 발표", time(21, 0)),
        ("밤 11시에 출발", time(23, 0)), ("밤 12시", time(0, 0)), ("밤 1시 비행기", None),
        ("3시 면접", None), ("3시 반", None), ("6시에", None), ("3:30", None),
        ("3시간 뒤에", None), ("내일 면접", None), ("25시", None),
    ]

    def test_c1_4_table(self):
        for text, expected in self.CASES:
            self.assertEqual(parse_event_time(text), expected, text)


@needs_memlab
class DueTimeTest(CompanionTestCase):
    def setUp(self):
        super().setUp()
        self.app.close()
        config = Config(search_mode="bm25", tokenizer="char2", rerank=False)
        path = self.tmp / "memory.sqlite3"
        self.app = self.open(memory_factory=lambda clock: MemlabMemory(
            path, clock, "default", responder=None, config=config))

    def plan(self, utterance, *, day="2026-12-02", pending=True):
        """12-01 10:00에 말한 일정을 추출된 claim으로 넣는다."""
        seq = self.say(utterance)
        self.turn_only()
        memory = self.app.memory
        memory.prepare(self.app.engine.events())
        message = memory.store.message(f"event-{seq}")
        record = {"user_id": memory.user_id, "character_id": memory.character_id,
                  "scope": "relationship", "subject": "user", "kind": "plan",
                  "evidence": "stated", "text": "사용자는 면접이 있다", "quote": utterance,
                  "source_msg": message["id"], "q_start": 0, "q_end": len(utterance),
                  "created_ts": self.clock().timestamp(), "created_by": "extractor",
                  "event_date": day, "status": "active", "pending_outcome": int(pending)}
        claim = memory.store.insert_claim(record, [(message["id"], 0, len(utterance))])
        memory.engine._index_claim(memory.store.claim(claim))
        return claim

    def turn_only(self):
        self.app.process_next_turn()

    def due(self, kind):
        settings = self.app.control({"v": 1, "type": "settings.get"})["proactive"]
        found = [c for c in self.app.memory.schedule_candidates(
            self.clock(), quiet_end=settings["quiet_end"]) if f":{kind}:" in c["id"]]
        return found[0]["due_at"][:16] if found else None

    def tick_kind(self):
        result = self.app.tick()
        return result["event"]["trigger"]["id"].split(":")[2] if result["sent"] else None

    def test_c1_1_outcome_is_not_asked_before_the_event(self):
        self.plan("내일 오후 5시에 면접이야")
        self.clock.set(2026, 12, 2, 16, 0)
        self.assertEqual(self.due("pending_outcome"), "2026-12-02T19:00")
        self.assertEqual(self.tick_kind(), "upcoming")      # 일정 전 응원만 간다
        self.say("고마워")
        self.turn_only()
        self.clock.set(2026, 12, 2, 18, 59)
        self.assertIsNone(self.tick_kind())
        self.clock.set(2026, 12, 2, 19, 5)
        self.assertEqual(self.tick_kind(), "pending_outcome")
        self.say("잘 봤어")
        self.turn_only()
        self.clock.advance(hours=4)
        self.assertIsNone(self.tick_kind())                 # 한 번만

    def test_c1_2_unknown_time_waits_until_the_next_day(self):
        self.control("settings.update", changes={"proactive": {"quiet_end": "09:30"}})
        self.plan("내일 면접이야")
        self.clock.set(2026, 12, 2, 20, 0)
        self.assertEqual(self.due("upcoming"), "2026-12-02T09:30")
        self.assertEqual(self.due("pending_outcome"), "2026-12-03T09:30")
        self.clock.set(2026, 12, 3, 9, 29)
        self.assertNotEqual(self.tick_kind(), "pending_outcome")

    def test_c1_2_outcome_is_sent_the_next_day(self):
        self.plan("내일 면접이야")
        self.clock.set(2026, 12, 3, 9, 0)
        self.assertEqual(self.tick_kind(), "pending_outcome")

    def test_c1_3_upcoming_window_closes_at_the_event(self):
        self.plan("내일 오후 5시에 면접이야", pending=False)
        self.clock.set(2026, 12, 2, 13, 59)
        self.assertEqual(self.due("upcoming"), "2026-12-02T14:00")
        self.assertIsNone(self.tick_kind())
        self.clock.set(2026, 12, 2, 17, 0)
        self.assertIsNone(self.due("upcoming"))
        self.clock.set(2026, 12, 2, 16, 59)
        self.assertFalse(in_quiet_hours(self.clock(), {"quiet_start": "23:00", "quiet_end": "08:00"}))
        self.assertEqual(self.tick_kind(), "upcoming")

    def test_c1_3_event_before_quiet_end_has_no_upcoming_slot(self):
        self.plan("내일 아침 7시 비행기야", pending=False)
        self.clock.set(2026, 12, 1, 22, 0)
        self.assertIsNone(self.due("upcoming"))


if __name__ == "__main__":
    unittest.main()
