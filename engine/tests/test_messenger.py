"""메신저 채널(L4·L5)과 R1 제어 요청(E5~E9·E12·E15·E17, L6). 가짜 시계·모의 응답만 쓴다."""
import random
import unittest
from datetime import datetime, timedelta

import support
from companion_engine.ports import ResponderError, TextDelta
from companion_engine.runtime import Reply


class MessengerCase(support.CompanionTestCase):
    """2026-12-01 11:00 화요일: 서하는 가게 여는 중(busy 2)."""

    def setUp(self):
        super().setUp()
        self.clock.now = self.clock.now.replace(hour=11)

    def open(self, **options):
        options.setdefault("rng", random.Random(1))
        return super().open(**options)

    def send(self, text, message_id=None, **fields):
        response = self.app.handle({"v": 1, "type": "input.submit", "text": text,
                                    "message_id": message_id or f"m{self.app.engine.last_seq}",
                                    "channel": "messenger", **fields})
        self.assertEqual(response["type"], "input.receipt", response)
        return response["seq"]

    def events(self, kind=None):
        events = self.app.engine.events()
        return events if kind is None else [e for e in events if e["type"] == kind]

    def due(self):
        """마지막 예약 시각까지 시계를 옮긴다."""
        target = datetime.fromisoformat(self.events("turn.scheduled")[-1]["not_before"])
        self.clock.now = max(self.clock.now, target.astimezone(support.KST) + timedelta(seconds=1))


class PacedTurnTest(MessengerCase):
    def test_turn_waits_until_not_before_then_marks_read(self):
        sent_at = self.clock()
        self.send("점심 뭐 먹지")
        scheduled = self.events("turn.scheduled")[0]
        self.assertEqual(scheduled["turn_id"], "turn-1")
        read_at = datetime.fromisoformat(scheduled["read_at"])
        self.assertGreaterEqual(read_at - sent_at, timedelta(seconds=120))
        self.assertIsNone(self.app.process_next_turn())
        self.assertEqual(self.events("message.read"), [])
        self.due()
        self.assertEqual(self.turn()["outcome"], "completed")
        read = self.events("message.read")[0]
        self.assertEqual(datetime.fromisoformat(read["at"]), read_at)
        reply = self.events("reply.completed")[0]
        self.assertEqual(reply["channel"], "messenger")
        self.assertLess(read["seq"], reply["seq"])

    def test_messages_sent_before_reading_are_answered_together(self):
        self.send("하나", "a")
        self.send("둘", "b")
        self.assertEqual(len(self.events("turn.scheduled")), 1)
        self.due()
        self.turn()
        self.assertEqual(self.events("turn.started")[0]["reply_to"], ["a", "b"])
        self.assertEqual(self.events("message.read")[0]["message_ids"], ["a", "b"])

    def test_urgent_message_pulls_the_schedule_forward(self):
        self.send("나중에 얘기해")
        first = self.events("turn.scheduled")[-1]
        self.send("아니 급해")
        second = self.events("turn.scheduled")[-1]
        self.assertLess(second["not_before"], first["not_before"])
        self.clock.advance(seconds=21)
        self.assertIsNotNone(self.app.process_next_turn())

    def test_schedule_survives_restart(self):
        self.send("안녕")
        self.restart()
        self.assertIsNone(self.app.process_next_turn())
        self.due()
        self.assertEqual(self.turn()["outcome"], "completed")

    def test_direct_input_is_immediate_and_flushes_the_waiting_group(self):
        self.send("메신저 말", "a")
        self.say("바로 답해 줘", "b")
        self.turn()
        self.turn()
        self.assertEqual([e["reply_to"] for e in self.events("turn.started")], [["a"], ["b"]])
        self.assertNotIn("channel", self.events("reply.completed")[1])

    def test_direct_input_keeps_the_old_shape(self):
        self.say("안녕")
        self.assertIsNotNone(self.turn())
        self.assertEqual(self.events("turn.scheduled") + self.events("message.read"), [])
        self.assertNotIn("channel_instruction", self.responder.last)

    def test_fast_pace_answers_at_once(self):
        self.assertEqual(self.control("settings.update", changes={"world": {"reply_pace": "fast"}})
                         ["world"], {"reply_pace": "fast"})
        self.send("안녕")
        self.assertIsNotNone(self.app.process_next_turn())

    def test_context_carries_channel_and_current_activity(self):
        self.send("뭐 해")
        self.due()
        self.turn()
        context = self.responder.last
        self.assertEqual(context["channel"], "messenger")
        self.assertIn("가게 여는 중", context["channel_instruction"])

    def test_unknown_channel_and_oversized_context_are_rejected(self):
        base = {"v": 1, "type": "input.submit", "message_id": "x", "text": "안녕"}
        for extra in ({"channel": "fax"}, {"context": {"a": "b" * 3000}}, {"surprise": 1}):
            self.assertEqual(self.app.handle({**base, **extra})["code"], "invalid_request")


class LongestDelay:
    """분포의 가장 긴 값을 뽑는다. 읽음·쓰기 범위의 위 끝이 그대로 드러난다."""

    def lognormvariate(self, mu, sigma):
        return float("inf")


class FirstMeetingPaceTest(MessengerCase):
    """첫 만남 30분. 11:00은 busy 2라 평소에는 읽기 900초, 쓰기 60초까지 걸린다."""

    def meet(self, day=1, hour=11, minute=0):
        self.clock.now = self.clock.now.replace(day=day, hour=hour, minute=minute)
        self.restart(first_meeting=True, rng=LongestDelay())
        return self.events("proactive.sent")[0]["text"]

    def delays(self, text="점심 뭐 먹지"):
        """방금 보낸 말의 (읽기까지, 읽은 뒤 쓰기까지) 초."""
        sent_at = self.clock()
        self.send(text)
        scheduled = self.events("turn.scheduled")[-1]
        read_at = datetime.fromisoformat(scheduled["read_at"])
        return ((read_at - sent_at).total_seconds(),
                (datetime.fromisoformat(scheduled["not_before"]) - read_at).total_seconds())

    def test_only_the_read_delay_is_capped(self):
        self.meet()
        self.assertEqual(self.delays(), (40, 60))

    def test_the_cap_lasts_until_thirty_minutes_across_a_restart(self):
        self.meet()
        self.clock.advance(minutes=29, seconds=59)
        self.restart(first_meeting=True, rng=LongestDelay())
        self.assertEqual(self.delays(), (40, 60))

    def test_the_cap_ends_at_thirty_minutes(self):
        self.meet()
        self.clock.advance(minutes=30)
        self.assertEqual(self.delays(), (900, 60))

    def test_without_a_first_meeting_nothing_is_capped(self):
        self.restart(rng=LongestDelay())
        self.assertEqual(self.delays(), (900, 60))

    def test_meeting_while_asleep_is_not_capped_and_greets_as_woken(self):
        self.assertIn("자다 깼", self.meet(hour=3))
        self.assertGreaterEqual(self.delays()[0], 5 * 3600)    # 08:00에 일어난 뒤 읽는다.

    def test_meeting_while_sleeping_in_also_greets_as_woken(self):
        self.assertIn("자다 깼", self.meet(day=7, hour=9))     # 월요일 늦잠

    def test_meeting_while_asleep_stays_uncapped_after_she_wakes(self):
        self.meet(hour=7, minute=50)
        self.clock.advance(minutes=15)                        # 아침 준비 중(busy 1)
        self.assertEqual(self.delays()[0], 180)

    def test_falling_asleep_inside_the_window_is_not_capped(self):
        self.meet(hour=23, minute=20)
        self.clock.advance(minutes=11)
        self.assertGreater(self.delays()[0], 8 * 3600)

    def test_urgent_message_is_not_slowed_by_the_cap(self):
        self.meet()
        self.assertEqual(self.delays("급해"), (20, 0))

    def test_urgent_message_pulls_a_capped_schedule_forward(self):
        self.meet()
        self.send("있잖아")
        self.assertEqual(self.delays("급해"), (20, 0))
        self.clock.advance(seconds=21)
        self.assertIsNotNone(self.app.process_next_turn())

    def test_urgent_message_still_wakes_her_after_a_sleeping_meeting(self):
        self.meet(hour=3)
        self.assertEqual(self.delays("급해"), (20, 0))
        self.assertTrue(self.events("turn.scheduled")[-1]["woke"])


class FailureTest(MessengerCase):
    def fail(self, code, retryable=True):
        self.responder.fail_with = ResponderError(code, retryable=retryable)
        self.send("안녕")
        self.due()
        self.turn()
        return self.events("turn.failed")[-1]

    def test_failure_leaves_no_read_mark_and_names_the_cause(self):
        failed = self.fail("auth_failed", retryable=False)
        self.assertEqual((failed["detail_code"], failed["retryable"]), ("auth_failed", True))
        self.assertEqual(self.events("message.read"), [])
        self.assertFalse(any(e.get("auto_retry") for e in self.events("turn.scheduled")))

    def test_transient_failure_is_retried_without_the_user(self):
        failed = self.fail("provider_unreachable")
        self.assertEqual(failed["detail_code"], "network")
        retry = self.events("turn.scheduled")[-1]
        self.assertTrue(retry["auto_retry"])
        self.assertIsNone(self.app.process_next_turn())
        self.responder.fail_with = None
        self.clock.advance(seconds=61)
        self.assertEqual(self.turn()["attempt"], 2)
        self.assertEqual(len(self.events("message.read")), 1)

    def test_network_restored_retries_at_once(self):
        self.fail("provider_unreachable")
        self.responder.fail_with = None
        self.assertIsNone(self.app.process_next_turn())
        restored = {"v": 1, "type": "network.restored"}
        self.assertTrue(self.app.control(restored)["retried"])
        self.assertEqual(self.turn()["attempt"], 2)
        self.assertFalse(self.app.control(restored)["retried"])

    def test_network_restored_keeps_rate_limit_wait(self):
        self.fail("rate_limited")
        self.assertFalse(self.app.control({"v": 1, "type": "network.restored"})["retried"])

    def test_retry_delay_grows(self):
        self.fail("timeout")
        delays = []
        for _ in range(3):
            scheduled = self.events("turn.scheduled")[-1]
            delays.append(round((datetime.fromisoformat(scheduled["not_before"])
                                 - self.clock()).total_seconds()))
            self.due()
            self.turn()
        self.assertEqual(delays, [60, 300, 900])


class GreetingAndProactiveTest(MessengerCase):
    def test_first_meeting_greets_once_without_a_model_call(self):
        self.restart(first_meeting=True)
        greeting = self.events("proactive.sent")[0]
        self.assertEqual(greeting["trigger"]["kind"], "first_meeting")
        self.assertEqual(greeting["channel"], "messenger")
        self.assertIn("가게 문 여는 중", greeting["text"])
        self.assertEqual(self.responder.contexts, [])
        self.restart(first_meeting=True)
        self.assertEqual(len(self.events("proactive.sent")), 1)
        self.control("data.wipe", confirm="DELETE_ALL")
        self.assertEqual(len(self.events("proactive.sent")), 1)

    def test_proactive_message_uses_the_messenger_channel_and_not_while_asleep(self):
        self.control("settings.update", changes={"proactive": {"long_gap_hours": 1,
                                                              "quiet_start": "00:00",
                                                              "quiet_end": "00:00"}})
        self.app.day_life.send_due = lambda: None          # 하루 계획의 말은 test_day_life에서 본다.
        self.app.day_life._send_late = lambda: None
        self.say("안녕")
        self.turn()
        self.clock.set(2026, 12, 2, 2, 0)
        self.assertEqual(self.app.tick()["reason"], "asleep")
        self.clock.set(2026, 12, 2, 15, 0)
        sent = self.app.tick()
        self.assertTrue(sent["sent"], sent)
        self.assertEqual(sent["event"]["channel"], "messenger")

    def test_presence_is_published_when_the_activity_changes(self):
        stream = self.app.open_stream()
        self.addCleanup(stream.close)
        def presences():
            """지금까지 온 presence 프레임(대화 이벤트는 건너뛴다)."""
            found = []
            while (frame := stream.next(timeout=0.1)) is not None:
                if frame[0] == "presence":
                    found.append(frame[1])
            return found

        self.app.tick()
        first = presences()
        self.assertEqual([p["activity"] for p in first], ["open_shop"])
        self.assertIsNotNone(first[0]["weather"])
        self.app.tick()
        self.assertEqual(presences(), [])
        self.clock.set(2026, 12, 1, 13, 10)
        self.app.tick()
        self.assertEqual([p["activity"] for p in presences()], ["lunch"])
        self.assertEqual(self.control("presence.get")["presence"]["label"], "점심 먹는 중")


class HistoryControlTest(MessengerCase):
    def converse(self, *texts):
        for index, text in enumerate(texts):
            self.say(text, f"h{index}")
            self.turn()

    def test_history_page_is_ordered_and_paged_by_time(self):
        self.send("첫 말", "p1")
        self.due()
        self.turn()
        self.clock.advance(minutes=5)
        self.converse("둘째", "셋째")
        page = self.app.handle({"v": 1, "type": "history.page", "limit": 3})
        self.assertTrue(page["has_more"])
        texts = [e.get("text") for e in page["events"] if e["type"] != "message.read"]
        self.assertEqual(texts[-1], "모의 답변 3")
        older = self.app.handle({"v": 1, "type": "history.page", "limit": 100,
                                 "before_at": page["events"][0]["at"]})
        self.assertFalse(older["has_more"])
        self.assertIn("message.read", [e["type"] for e in older["events"]])
        self.assertEqual(self.app.handle({"v": 1, "type": "history.page", "limit": 201})["code"],
                         "invalid_request")

    def test_search_and_days(self):
        self.converse("망원동 김밥 맛있더라")
        hits = self.control("history.search", q="김밥", limit=10)["hits"]
        self.assertEqual((len(hits), hits[0]["channel"]), (1, "direct"))
        self.assertIn("김밥", hits[0]["snippet"])
        days = self.control("history.days")["days"]
        self.assertEqual(days, [{"date": "2026-12-01", "messages": 2, "calls": 0, "visits": 0}])

    def test_delete_preview_treats_every_correction_as_the_same_memory(self):
        self.analyzer.push(lambda context: {"memories": [{
            "text": "김밥을 좋아한다", "kind": "stated", "scope": "user",
            "source_seqs": [context["inputs"]["reply_to"][0]["seq"]]}]})
        self.converse("나 김밥 좋아해")
        first = self.control("memory.list")["memories"][0]
        second = self.control("memory.correct", memory_id=first["id"], text="라면을 좋아한다")["memory"]
        third = self.control("memory.correct", memory_id=second["id"], text="김밥을 좋아한다")["memory"]
        preview = self.control("memory.delete_preview", memory_id=third["id"])
        self.assertEqual(preview["sibling_memory_ids"], [])

    def test_redact_removes_text_and_the_memory_that_came_from_it(self):
        self.analyzer.push(lambda context: {"memories": [{
            "text": "김밥을 좋아한다", "kind": "stated", "scope": "user",
            "source_seqs": [context["inputs"]["reply_to"][0]["seq"]]}]})
        self.converse("나 김밥 좋아해")
        memory = self.control("memory.list")["memories"][0]
        preview = self.control("memory.delete_preview", memory_id=memory["id"])
        self.assertEqual(preview["source_seqs"], [1])
        self.assertEqual(len(preview["derived_reply_seqs"]), 1)
        result = self.control("history.redact", seqs=[1])
        self.assertEqual(result["redacted_seqs"], [1])
        self.assertIsNone(self.events()[0]["text"])
        self.assertEqual(self.control("memory.list")["memories"], [])
        self.assertEqual(self.control("history.redact", seqs=[2])["code"], "invalid_request")

    def test_availability_and_settings_validation(self):
        state = {"dnd": True, "locked": False, "fullscreen": False, "voice_ready": False}
        self.assertTrue(self.control("availability.set", **state)["ok"])
        self.assertEqual(self.app.availability, state)
        self.assertEqual(self.control("availability.set", **{**state, "dnd": 1})["code"],
                         "invalid_request")
        for changes in ({"world": {"reply_pace": "slow"}}, {"usage": {"daily_call_limit": -1}},
                        {"calls": {"from": "25:00"}}, {"usage": {}}):
            self.assertEqual(self.control("settings.update", changes=changes)["code"],
                             "invalid_value", changes)
        updated = self.control("settings.update", changes={"calls": {"enabled": True}})
        self.assertEqual(updated["calls"]["from"], "20:00")
        self.assertTrue(updated["calls"]["enabled"])


class CancelTest(MessengerCase):
    def test_cancel_while_generating_keeps_only_what_was_spoken(self):
        app_holder = {}

        class Interrupted:
            name = "interrupted-mock"

            def stream(self, context):
                yield TextDelta("첫 문장이야.\n<message-break>\n둘째 문장이야.")
                app_holder["receipt"] = app_holder["app"].handle(
                    {"v": 1, "type": "turn.cancel", "turn_id": "turn-1", "attempt": 1,
                     "spoken": {"message_index": 1, "chars": 2}})
                yield TextDelta("더 나오면 안 됨")
                yield Reply("끝까지 온 답")

        self.restart(responder=Interrupted())
        app_holder["app"] = self.app
        self.say("말해 봐")
        self.assertEqual(self.app.process_next_turn()["outcome"], "discarded")
        self.assertEqual(app_holder["receipt"]["status"], "cancelled")
        reply = self.events("reply.completed")[0]
        self.assertTrue(reply["truncated"])
        self.assertEqual([m["text"] for m in reply["messages"]], ["첫 문장이야.", "둘째"])
        self.assertEqual(len(self.events("reply.completed")), 1)

    def test_cancel_after_completion_truncates_in_place(self):
        self.say("안녕")
        self.turn()
        receipt = self.app.handle({"v": 1, "type": "turn.cancel", "turn_id": "turn-1", "attempt": 1,
                                   "spoken": {"message_index": 0, "chars": 2}})
        self.assertEqual(receipt["status"], "already_done")
        self.assertEqual(self.events("reply.completed")[0]["text"], "모의")
        self.assertEqual(self.events()[-1]["type"], "reply.truncated")
        self.assertEqual(self.app.handle({"v": 1, "type": "turn.cancel", "turn_id": "turn-9",
                                          "attempt": 1, "spoken": {"message_index": 0, "chars": 0}})
                         ["code"], "unknown_turn")


if __name__ == "__main__":
    unittest.main()
