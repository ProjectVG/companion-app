"""앱에서 새로 추가한 상태·선제 대화 연결을 검증한다."""
from support import CompanionTestCase
from unittest.mock import Mock
from concurrent.futures import ThreadPoolExecutor
import threading


class RuntimeIntegrationTest(CompanionTestCase):
    def test_emotion_and_trust_survive_restart_and_change_at_different_rates(self):
        source = self.say("어제 약속을 못 지켜서 미안해.")
        self.app.affect.add("promise_broken", source, self.app.engine.events())
        hurt = self.control("state.get")["affect"]
        self.app.affect.add("apology", source, self.app.engine.events())
        forgiven = self.control("state.get")["affect"]
        self.assertLess(forgiven["character_mood"]["hurt"]["intensity"],
                        hurt["character_mood"]["hurt"]["intensity"])
        self.assertLess(forgiven["relationship"]["trust"], 0.2)
        self.restart()
        restored = self.control("state.get")["affect"]
        self.assertEqual(restored["relationship"], forgiven["relationship"])
        self.clock.advance(hours=72)
        later = self.control("state.get")["affect"]
        self.assertEqual(later["relationship"], restored["relationship"])
        self.assertLess(later["character_mood"].get("hurt", {}).get("intensity", 0),
                        restored["character_mood"]["hurt"]["intensity"])

    def prepare_promise(self):
        source = self.say("발표 끝나면 물어봐 줘.")
        self.turn()
        self.app.schedule.add("promise", self.clock().isoformat(), source,
                              "발표가 어땠는지 묻기", self.app.engine.events())

    def test_proactive_message_waits_for_reply_across_restart(self):
        self.prepare_promise()
        self.assertTrue(self.app.tick()["sent"])
        self.restart()
        self.clock.advance(days=1)
        self.assertFalse(self.app.tick()["sent"])
        sent = [event for event in self.app.engine.events()
                if event["type"] == "proactive.sent"]
        self.assertEqual(len(sent), 1)

    def test_quiet_hours_and_disabled_setting_prevent_generation(self):
        self.prepare_promise()
        self.clock.set(2026, 12, 1, 23, 30)
        calls = len(self.responder.contexts)
        self.assertFalse(self.app.tick()["sent"])
        self.clock.set(2026, 12, 2, 10, 0)
        self.control("settings.update", changes={"proactive": {"enabled": False}})
        self.assertFalse(self.app.tick()["sent"])
        self.assertEqual(len(self.responder.contexts), calls)


    def test_memory_trigger_is_sent_once_without_native_schedule_row(self):
        self.say("안녕")
        self.turn()
        self.app.memory_factory = Mock()
        self.app.memory = Mock()
        self.app.memory.active_scene.return_value = None
        self.app.memory.latest_resumable_scene.return_value = None
        self.app.memory.retrieve.return_value = []
        self.app.memory.schedule_candidates.return_value = [{
            "id": "memory:pending_outcome:test", "kind": "promise",
            "due_at": self.clock().isoformat(), "source_seq": 1,
            "topic": "발표 결과", "status": "pending"}]
        self.assertTrue(self.app.tick()["sent"])
        self.say("잘 끝났어")
        self.turn()
        self.clock.advance(days=1)
        self.assertFalse(self.app.tick()["sent"])


    def test_telemetry_opt_in_delete_and_failure_do_not_stop_dialogue(self):
        self.say("안녕")
        self.turn()
        self.assertEqual(self.app.telemetry.summary(), [])
        self.control("settings.update", changes={"telemetry": {"enabled": True}})
        self.say("오늘은 어때?")
        self.turn()
        self.assertTrue(self.app.telemetry.summary())
        self.control("telemetry.delete")
        self.assertEqual(self.app.telemetry.summary(), [])
        database = self.app.telemetry.db
        self.app.telemetry.db = Mock()
        self.app.telemetry.db.transaction.side_effect = OSError("synthetic disk failure")
        try:
            self.say("이어서 이야기하자.")
            with self.assertLogs("companion_engine.telemetry", level="WARNING"):
                self.assertEqual(self.turn()["outcome"], "completed")
            self.assertGreater(self.app.telemetry.dropped, 0)
        finally:
            self.app.telemetry.db = database


    def test_data_wipe_discards_inflight_reply(self):
        entered, release = threading.Event(), threading.Event()
        def generate(context):
            entered.set()
            if not release.wait(5):
                raise TimeoutError()
            return "이전 대화의 답"
        self.responder.generate = generate
        self.say("초기화 전 입력")
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(self.app.process_next_turn)
            try:
                self.assertTrue(entered.wait(2))
                self.control("data.wipe", confirm="DELETE_ALL")
                self.say("초기화 후 입력")
            finally:
                release.set()
            self.assertEqual(future.result(timeout=3)["outcome"], "discarded")
        self.assertFalse(any(event["type"] == "reply.completed"
                             for event in self.app.engine.events()))

    def test_analysis_does_not_block_delivering_completed_reply(self):
        entered, release = threading.Event(), threading.Event()
        def analyze(context, text):
            entered.set()
            if not release.wait(5):
                raise TimeoutError()
            return {}
        self.analyzer.analyze = analyze
        self.say("안녕")
        with ThreadPoolExecutor(max_workers=2) as pool:
            future = pool.submit(self.app.process_next_turn)
            try:
                self.assertTrue(entered.wait(2))
                read = pool.submit(self.app.handle,
                                   {"v": 1, "type": "events.read", "after_seq": 0})
                events = read.result(timeout=1)["events"]
                self.assertTrue(any(event["type"] == "reply.completed" for event in events))
            finally:
                release.set()
            self.assertEqual(future.result(timeout=3)["outcome"], "completed")


    def test_memory_failure_marks_turn_retryable_without_losing_input(self):
        self.say("기억 검색 오류가 나도 이 말은 남아야 해.")
        original = self.app.memory.retrieve
        self.app.memory.retrieve = Mock(side_effect=OSError("synthetic memory failure"))
        try:
            with self.assertLogs("companion_engine.runtime", level="WARNING"):
                failed = self.turn()
        finally:
            self.app.memory.retrieve = original
        self.assertEqual(failed["outcome"], "failed")
        receipt = self.app.handle({"v": 1, "type": "turn.retry",
                                   "turn_id": failed["turn_id"], "failed_attempt": 1})
        self.assertEqual(receipt["type"], "retry.receipt")
        self.assertEqual(self.turn()["outcome"], "completed")
