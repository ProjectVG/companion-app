"""통화(L6·L9): 서하가 거는 전화의 조건과 30초 시한, 받기·거절, 말 없는 통화 끝내기. 가짜 시계만 쓴다."""
import unittest
from datetime import timedelta

import support


class CallTest(support.CompanionTestCase):
    READY = {"dnd": False, "locked": False, "fullscreen": False, "voice_ready": True}

    def events(self, prefix="call."):
        return [e for e in self.app.engine.events() if e["type"].startswith(prefix)]

    def allow(self, **availability):
        """지금이 허용 시간대의 끝 무렵이 되게 맞춘다(그날의 거는 시각은 앞 80% 안에 있다)."""
        now = self.app._now()
        window = {"from": f"{(now - timedelta(minutes=55)):%H:%M}", "to": f"{(now + timedelta(minutes=5)):%H:%M}"}
        reply = self.control("settings.update", changes={"calls": {"enabled": True, **window}})
        self.assertNotEqual(reply["type"], "rejected", reply)
        self.control("availability.set", **{**self.READY, **availability})
        self.app.sns._closeness = lambda: 0.5

    def ring(self):
        self.allow()
        self.app.advance_calls()
        return self.events("call.ringing")[0]["session_id"]

    def test_rings_once_a_day_and_times_out_as_missed(self):
        session_id = self.ring()
        self.assertIsNone(self.control("presence.get")["presence"]["in_session"])
        self.clock.advance(seconds=31)
        self.app.advance_calls()
        self.app.advance_calls()
        self.assertEqual([e["type"] for e in self.events()], ["call.ringing", "call.missed"])
        self.assertEqual(self.control("call.answer", session_id=session_id, accept=True)["code"], "call_expired")

    def test_never_rings_when_not_allowed(self):
        for blocked in ({"voice_ready": False}, {"dnd": True}, {"locked": True}, {"fullscreen": True}):
            self.allow(**blocked)
            self.app.advance_calls()
        self.allow()
        self.app.sns._closeness = lambda: 0.2
        self.app.advance_calls()
        self.control("settings.update", changes={"calls": {"enabled": False}})
        self.app.sns._closeness = lambda: 0.9
        self.app.advance_calls()
        self.assertEqual(self.events(), [])

    def test_accept_opens_a_session_and_decline_does_not(self):
        session_id = self.ring()
        self.assertEqual(self.control("call.answer", session_id=session_id, accept=True)["type"], "call.ack")
        self.assertEqual(self.control("presence.get")["presence"]["in_session"], "call")
        self.clock.advance(minutes=2)
        self.control("session.end", session_id=session_id)
        self.assertEqual(self.events("call.ended")[0]["duration_s"], 120)

    def test_decline(self):
        session_id = self.ring()
        self.control("call.answer", session_id=session_id, accept=False)
        self.assertEqual([e["type"] for e in self.events()], ["call.ringing", "call.declined"])
        self.assertEqual(self.app.engine.open_sessions(), {})

    def test_silent_call_ends_after_ten_minutes(self):
        session_id = self.control("session.start", kind="call")["session_id"]
        self.clock.advance(minutes=8)
        receipt = self.app.handle({"v": 1, "type": "input.submit", "message_id": "m-1", "text": "듣고 있어?",
                                   "channel": "call", "context": {"session_id": session_id}})
        self.assertEqual(receipt["type"], "input.receipt", receipt)
        self.turn()
        self.clock.advance(minutes=8)
        self.app.advance_calls()
        self.assertIn(session_id, self.app.engine.open_sessions())
        self.clock.advance(minutes=3)
        self.app.advance_calls()
        self.assertEqual(self.app.engine.open_sessions(), {})

    def test_history_page_and_days_include_calls(self):
        session_id = self.control("session.start", kind="call")["session_id"]
        self.control("session.end", session_id=session_id)
        page = self.app.handle({"v": 1, "type": "history.page", "limit": 50})
        self.assertIn("call.ended", [e["type"] for e in page["events"]])
        self.assertEqual(self.control("history.days")["days"][0]["calls"], 1)

    def proactive(self):
        return [e for e in self.app.engine.events() if e["type"] == "proactive.sent"
                and e["trigger"]["id"].startswith("call:")]

    def test_declined_call_is_followed_by_one_message_later(self):
        session_id = self.ring()
        self.control("call.answer", session_id=session_id, accept=False)
        self.app.advance_calls()
        self.assertEqual(self.proactive(), [])
        self.clock.advance(seconds=181)
        self.app.advance_calls()
        self.app.advance_calls()
        self.assertEqual([e["trigger"]["id"] for e in self.proactive()], [f"call:{session_id}"])

    def test_no_message_when_the_user_spoke_first_or_the_app_was_off(self):
        session_id = self.ring()
        self.control("call.answer", session_id=session_id, accept=False)
        self.app.handle({"v": 1, "type": "input.submit", "message_id": "m-2", "text": "미안", "channel": "messenger"})
        self.turn()
        self.clock.advance(seconds=181)
        self.app.advance_calls()
        self.assertEqual(self.proactive(), [])

    def test_list_tells_who_called_and_where_the_talk_is(self):
        missed = self.ring()
        self.clock.advance(seconds=31)
        self.app.advance_calls()
        made = self.control("session.start", kind="call", video=True)["session_id"]
        self.app.handle({"v": 1, "type": "input.submit", "message_id": "m-3", "text": "여보세요",
                         "channel": "call", "context": {"session_id": made}})
        self.turn()
        self.control("session.end", session_id=made)
        calls = self.control("call.list", limit=10)["calls"]
        self.assertEqual([(c["session_id"], c["status"], c["direction"], c["video"]) for c in calls],
                         [(made, "ended", "out", True), (missed, "missed", "in", False)])
        self.assertIsNotNone(calls[0]["first_seq"])
        self.assertIsNone(calls[1]["first_seq"])

    def test_restart_marks_ringing_call_missed(self):
        self.ring()
        self.restart()
        self.assertEqual(self.events()[-1]["type"], "call.missed")


if __name__ == "__main__":
    unittest.main()
