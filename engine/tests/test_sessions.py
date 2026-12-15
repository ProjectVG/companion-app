"""세션(L9): 같이 있기 시작·활동·끝, 겹침 규칙, 앱이 죽은 세션 닫기. 가짜 시계만 쓴다."""
import unittest
from datetime import timedelta

import support


class SessionTest(support.CompanionTestCase):
    def events(self, prefix=""):
        return [e for e in self.app.engine.events() if e["type"].startswith(prefix)]

    def start(self, kind, **fields):
        return self.control("session.start", kind=kind, **fields)

    def test_invite_lifecycle_shows_in_presence(self):
        started = self.start("invite")
        self.assertEqual(started["type"], "session.started", started)
        self.assertEqual(self.control("presence.get")["presence"]["in_session"], "invite")
        session_id = started["session_id"]
        ack = self.control("session.activity", session_id=session_id, kind="focus", minutes=25)
        self.assertEqual(ack["type"], "session.ack", ack)
        self.assertEqual(self.control("session.end", session_id=session_id)["type"], "session.ack")
        self.assertIsNone(self.control("presence.get")["presence"]["in_session"])
        self.assertEqual([e["type"] for e in self.events("invite.")],
                         ["invite.started", "invite.activity", "invite.ended"])

    def test_overlap_rules(self):
        self.clock.set(2026, 12, 1, 14, 0)      # 가게가 열린 시각이어야 방문할 수 있다
        invite = self.start("invite")["session_id"]
        visit = self.start("visit", place="shop")
        self.assertEqual(visit["ended_session_id"], invite)      # 서하는 가게로 간다
        call = self.start("call")
        self.assertEqual(call["ended_session_id"], visit["session_id"])
        self.assertEqual(self.start("invite")["code"], "session_busy")
        self.assertEqual(self.start("visit", place="home")["code"], "session_busy")

    def test_invite_during_visit_ends_the_visit(self):
        self.clock.set(2026, 12, 1, 14, 0)      # 가게가 열린 시각
        visit = self.start("visit", place="shop")["session_id"]
        invite = self.start("invite")
        self.assertEqual(invite["ended_session_id"], visit)
        self.assertEqual(self.control("presence.get")["presence"]["in_session"], "invite")
        self.assertEqual([e["type"] for e in self.events("visit.ended")], ["visit.ended"])
        self.assertEqual(len(self.app.engine.open_sessions()), 1)

    def test_same_kind_replaces_and_call_keeps_invite(self):
        first = self.start("invite")["session_id"]
        second = self.start("invite")
        self.assertEqual(second["ended_session_id"], first)
        self.start("call")
        self.assertEqual(self.control("presence.get")["presence"]["in_session"], "call")
        self.assertEqual(len(self.app.engine.open_sessions()), 2)

    def test_invalid_requests(self):
        self.assertEqual(self.start("visit")["code"], "invalid_request")
        self.assertEqual(self.start("invite", place="shop")["code"], "invalid_request")
        self.assertEqual(self.start("party")["code"], "invalid_request")
        self.assertEqual(self.control("session.end", session_id="s-9")["code"], "unknown_session")
        session_id = self.start("invite")["session_id"]
        self.assertEqual(self.control("session.activity", session_id=session_id, kind="focus",
                                      minutes=999)["code"], "invalid_request")

    def test_restart_closes_open_session_at_last_activity(self):
        session_id = self.start("invite")["session_id"]
        self.clock.advance(minutes=5)
        self.control("session.activity", session_id=session_id, kind="rest", minutes=5)
        active_at = self.events("invite.activity")[0]["at"]
        self.clock.advance(hours=3)
        self.restart()
        ended = self.events("invite.ended")[0]
        self.assertEqual(ended["at"], active_at)
        self.assertEqual(self.app.engine.open_sessions(), {})

    def test_wipe_is_refused_while_a_session_is_open(self):
        session_id = self.start("invite")["session_id"]
        self.assertEqual(self.control("data.wipe", confirm="DELETE_ALL")["code"], "session_active")
        self.control("session.end", session_id=session_id)
        self.assertEqual(self.control("data.wipe", confirm="DELETE_ALL")["type"], "data.wiped")


if __name__ == "__main__":
    unittest.main()
