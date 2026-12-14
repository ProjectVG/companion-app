"""놀러 가기(engine-api L9): 열림·닫힘, 인사와 물건 반응, 장면 대화, 겹침 규칙. 가짜 모델·가짜 시계."""

import unittest
from pathlib import Path

from support import CompanionTestCase

from companion_engine.world.scene_pack import load_scenes
from companion_engine.world.sessions import in_session, plan_start

PACK = Path(__file__).resolve().parents[2] / "desktop" / "tests" / "fixtures" / "scene-pack"


class SessionRuleTest(unittest.TestCase):
    """겹침 규칙: call > visit > invite."""

    def open(self, *kinds):
        return [{"seq": i + 1, "type": f"{kind}.started", "session_id": kind, "at": "2026-12-01T00:00:00+00:00"}
                for i, kind in enumerate(kinds)]

    def ending(self, events, kind):
        planned = plan_start(events, kind)
        return None if planned is None else [session_id for session_id, _ in planned]

    def test_overlap_table(self):
        self.assertEqual(self.ending(self.open("invite"), "call"), [])
        self.assertEqual(self.ending(self.open("invite"), "visit"), ["invite"])
        self.assertEqual(self.ending(self.open("visit"), "call"), ["visit"])
        self.assertIsNone(self.ending(self.open("call"), "visit"))
        self.assertIsNone(self.ending(self.open("call"), "invite"))
        self.assertEqual(self.ending(self.open("visit"), "visit"), ["visit"])
        self.assertEqual(self.ending(self.open("visit"), "invite"), ["visit"])
        self.assertEqual(in_session(self.open("invite", "call")), "call")
        self.assertIsNone(in_session([]))


class VisitTest(CompanionTestCase):
    def open(self, **options):
        options.setdefault("pack_dir", PACK)
        return super().open(**options)

    def places(self):
        return {item["place"]: item for item in self.control("visit.places")["places"]}

    def enter(self, place="shop"):
        return self.control("session.start", kind="visit", place=place)

    def act(self, session, object_id="shelf_poetry", verb="look"):
        return self.control("session.action", session_id=session, object=object_id, verb=verb)

    def leave(self, session):
        return self.control("session.end", session_id=session)

    def submit(self, text, message_id):
        return self.app.handle({"v": 1, "type": "input.submit", "message_id": message_id, "text": text,
                                "channel": "visit", "context": {"place": "shop"}})

    def events(self, *types):
        return [e for e in self.app.engine.events() if e["type"] in types]

    def befriend(self, closeness=0.6):
        self.app._closeness = lambda: closeness

    # 열림·닫힘

    def test_shop_follows_opening_hours(self):
        expected = {(2026, 12, 1, 9, 59): False, (2026, 12, 1, 10, 0): True, (2026, 12, 1, 19, 59): True,
                    (2026, 12, 1, 20, 0): False, (2026, 12, 2, 1, 0): False,
                    (2026, 12, 7, 14, 0): False}       # 월요일 휴무
        for moment, is_open in expected.items():
            self.clock.set(*moment)
            shop = self.places()["shop"]
            self.assertEqual(shop["open"], is_open, moment)
            self.assertEqual(shop["present"], is_open, moment)
            if not is_open:
                self.assertEqual(shop["light"], "night", moment)
                self.assertEqual(self.enter()["code"], "place_closed", moment)

    def test_light_follows_time_of_day(self):
        for hour, light, morning in ((10, "day", False), (15, "day", False), (16, "late", False),
                                     (19, "evening", False)):
            self.clock.set(2026, 12, 1, hour, 0)
            shop = self.places()["shop"]
            self.assertEqual((shop["light"], shop["morning"]), (light, morning), hour)
        self.clock.set(2026, 12, 1, 8, 30)
        self.assertEqual(self.places()["home"]["morning"], True)
        self.clock.set(2026, 12, 2, 0, 0)
        self.assertEqual(self.places()["home"]["light"], "night")

    def test_home_needs_closeness(self):
        self.clock.set(2026, 12, 1, 21, 0)
        self.assertTrue(self.places()["home"]["locked"])
        self.assertEqual(self.enter("home")["code"], "place_locked")
        self.befriend()
        self.assertFalse(self.places()["home"]["locked"])
        self.assertEqual(self.enter("home")["type"], "session.started")

    def test_she_is_only_in_one_place(self):
        self.befriend()
        places = self.places()      # 화요일 10시: 가게
        self.assertTrue(places["shop"]["present"])
        self.assertFalse(places["home"]["present"])
        receipt = self.enter("home")
        self.assertFalse(receipt["greeting"])
        self.assertFalse(self.act(receipt["session_id"], "mug")["reacts"])
        self.assertIsNone(self.app.process_visit())
        self.assertIsNone(self.leave(receipt["session_id"])["farewell"])

    # 인사·물건·배웅

    def test_greeting_then_object_reactions_then_farewell(self):
        receipt = self.enter()
        self.assertTrue(receipt["greeting"])
        session = receipt["session_id"]
        self.assertEqual(self.app.presence()["in_session"], "visit")
        self.assertEqual(self.responder.contexts, [])       # 요청 안에서는 모델을 부르지 않는다.

        greeting = self.app.process_visit()
        self.assertEqual((greeting["channel"], greeting["trigger"]["kind"]), ("visit", "visit_greeting"))
        self.assertIn("가게 여는 중", self.responder.last["channel_instruction"])

        self.assertTrue(self.act(session)["reacts"])
        self.app.process_visit()
        instruction = self.responder.last["channel_instruction"]
        self.assertIn("시집 책장", instruction)
        self.assertIn("좋아하는 시인", instruction)
        self.assertNotIn("훨씬 짧게", instruction)
        self.act(session)
        self.app.process_visit()
        self.assertIn("훨씬 짧게", self.responder.last["channel_instruction"])
        self.assertIsNone(self.app.process_visit())

        ended = self.leave(session)
        self.assertEqual(ended["farewell"], "또 와")
        self.assertEqual(self.events("proactive.sent")[-1]["text"], "또 와")
        self.assertIsNone(self.app.presence()["in_session"])
        self.assertEqual(self.leave(session)["code"], "unknown_session")

    def test_rapid_clicks_make_one_reaction(self):
        session = self.enter()["session_id"]
        self.app.process_visit()
        calls = len(self.responder.contexts)
        for object_id in ("shelf_poetry", "counter", "coffee"):
            self.act(session, object_id)
        self.app.process_visit()
        self.app.process_visit()
        self.assertEqual(len(self.responder.contexts), calls + 1)
        self.assertIn("커피 머신", self.responder.last["channel_instruction"])

    def test_unknown_object_or_verb_is_rejected(self):
        session = self.enter()["session_id"]
        self.assertEqual(self.act(session, "piano")["code"], "unknown_object")
        self.assertEqual(self.act(session, "counter", "pet")["code"], "unknown_object")
        self.assertEqual(self.act(session, "counter", "kick")["code"], "invalid_request")
        self.assertEqual(self.act(session, "dust", "pet")["type"], "session.ack")

    def test_user_speaking_first_drops_the_greeting(self):
        self.enter()
        self.submit("안녕", "m-1")
        self.turn()
        self.assertIsNone(self.app.process_visit())
        self.assertEqual(self.events("proactive.sent"), [])

    def test_reentry_within_ten_minutes_skips_greeting(self):
        self.leave(self.enter()["session_id"])
        self.clock.advance(minutes=9)
        again = self.enter()
        self.assertFalse(again["greeting"])
        self.leave(again["session_id"])
        self.clock.advance(minutes=10)
        self.assertTrue(self.enter()["greeting"])

    def test_failed_reaction_is_silent(self):
        self.enter()
        self.responder.fail_with = RuntimeError("boom")
        self.assertIsNone(self.app.process_visit())
        self.assertEqual(self.events("proactive.sent"), [])

    # 장면 안 대화

    def test_scene_talk_is_immediate_and_knows_the_scene(self):
        session = self.enter()["session_id"]
        self.app.process_visit()
        self.act(session)
        self.submit("이거 무슨 책이야?", "m-1")
        self.assertEqual(self.events("turn.scheduled"), [])
        self.turn()
        context = self.responder.last
        self.assertEqual(context["channel"], "visit")
        self.assertIn("느린 서가", context["channel_instruction"])
        self.assertIn("시집 책장", context["channel_instruction"])
        self.assertEqual(self.events("reply.completed")[-1]["channel"], "visit")

    def test_asleep_at_home_wakes_once_then_sends_you_off(self):
        self.befriend()
        self.clock.set(2026, 12, 2, 1, 0)
        receipt = self.enter("home")
        self.assertFalse(receipt["greeting"])
        self.assertFalse(self.act(receipt["session_id"], "mug")["reacts"])
        self.submit("자?", "m-1")
        self.turn()
        self.assertIn("음… 뭐야", self.responder.last["channel_instruction"])
        self.submit("일어나 봐", "m-2")
        self.turn()
        self.assertIn("내일 얘기하자", self.responder.last["channel_instruction"])

    def test_visit_is_remembered_by_the_next_messenger_turn(self):
        """DESK-15: 방문 중 행동이 다음 메신저 대화의 문맥에 들어간다."""
        session = self.enter()["session_id"]
        self.act(session)
        self.leave(session)
        self.clock.advance(hours=2)
        self.control("settings.update", changes={"world": {"reply_pace": "fast"}})
        self.app.handle({"v": 1, "type": "input.submit", "message_id": "m-9", "text": "아까 좋았어",
                         "channel": "messenger"})
        self.turn()
        instruction = self.responder.last["channel_instruction"]
        self.assertIn("놀러 왔다 갔다", instruction)
        self.assertIn("시집 책장", instruction)

    # 겹침·수명

    def test_visit_ends_invite_and_is_refused_during_call(self):
        invite = self.control("session.start", kind="invite")["session_id"]
        self.assertEqual(self.enter()["ended_session_id"], invite)
        self.control("session.start", kind="call")
        self.assertEqual(self.enter()["code"], "session_busy")

    def test_idle_visit_closes_at_last_activity(self):
        session = self.enter()["session_id"]
        started = self.clock.now
        self.clock.advance(minutes=3)
        self.act(session)
        self.clock.advance(minutes=9)
        self.app.tick()
        self.assertEqual(self.events("visit.ended"), [])
        self.clock.advance(minutes=2)
        self.app.tick()
        ended = self.events("visit.ended")[0]
        self.assertEqual(ended["duration_s"], 180)
        self.assertGreater(self.clock.now, started)
        self.assertEqual(self.act(session)["code"], "unknown_session")

    def test_restart_closes_the_session_left_open(self):
        self.enter()
        self.clock.advance(hours=3)
        self.restart()
        self.assertEqual(len(self.events("visit.ended")), 1)
        self.assertIsNone(self.app.presence()["in_session"])

    def test_no_proactive_message_while_visiting(self):
        self.enter()
        self.assertEqual(self.app.tick()["reason"], "in_session")

    def test_visit_lines_do_not_count_as_reaching_out(self):
        session = self.enter()["session_id"]
        self.app.process_visit()
        self.leave(session)
        self.clock.advance(hours=1)
        self.assertNotIn(self.app.tick()["reason"], ("awaiting_reply", "min_interval", "daily_limit"))

    def test_wipe_waits_for_the_session_to_end(self):
        session = self.enter()["session_id"]
        self.assertEqual(self.control("data.wipe", confirm="DELETE_ALL")["code"], "session_active")
        self.leave(session)
        self.assertEqual(self.control("data.wipe", confirm="DELETE_ALL")["type"], "data.wiped")

    def test_history_days_counts_visits(self):
        self.leave(self.enter()["session_id"])
        self.assertEqual(self.control("history.days")["days"][0]["visits"], 1)

    def test_no_routine_means_no_places(self):
        from companion_engine.character import DEFAULT_CHARACTER

        self.restart(character=dict(DEFAULT_CHARACTER))
        self.assertEqual(self.control("visit.places")["places"], [])
        self.assertEqual(self.enter()["code"], "world_off")


class ScenePackTest(unittest.TestCase):
    def test_fixture_pack(self):
        scenes = load_scenes(PACK, "default")
        self.assertEqual(sorted(scenes), ["home", "shop"])
        self.assertEqual(scenes["shop"]["objects"]["dust"]["verbs"], ["pet", "look"])

    def test_wrong_character_or_missing_pack(self):
        self.assertEqual(load_scenes(PACK, "someone-else"), {})
        self.assertEqual(load_scenes(PACK / "none", "default"), {})
        self.assertEqual(load_scenes(None, "default"), {})


if __name__ == "__main__":
    unittest.main()
