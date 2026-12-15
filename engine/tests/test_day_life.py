"""서하의 하루(L2·L7): 하루 계획, 지난 일, 먼저 보내는 말, 따라잡기, 사진.

가짜 시계와 가짜 계획 생성기만 쓴다. 2026-12-01은 화요일이다.
"""
import json
import random
import shutil
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path

from support import KST, FakeClock, ScriptedResponder

from companion_engine.character import default_character
from companion_engine.runtime import Companion
from companion_engine.world import dayplan
from companion_engine.world.photos import PackError, Photos, load_photos

PACK = Path(__file__).resolve().parent / "fixtures" / "pack"
CHARACTER = default_character()


def at(day, hour, minute=0):
    return datetime(2026, 12, day, hour, minute, tzinfo=KST)


class FakePlanner:
    """모델 대신 요청받은 날마다 일 2개와 점심 사진 말 1개를 낸다."""

    def __init__(self, answer=None):
        self.briefs = []
        self.answer = answer

    def plan(self, brief):
        self.briefs.append(brief)
        if isinstance(self.answer, BaseException):
            raise self.answer
        if self.answer is not None:
            return self.answer
        number = len(self.briefs)
        return {"days": [{
            "date": day["date"],
            "happenings": [{"at": "11:00", "text": f"{int(day['date'][-2:])}일 오전 일 {number}", "people": []},
                           {"at": "15:00", "text": f"{int(day['date'][-2:])}일 오후 일 {number}", "people": []}],
            "messages": [{"at": "13:00", "text": "점심 이거", "photo_tag": "lunch", "min_closeness": 0}],
        } for day in brief["days"]]}


class Base(unittest.TestCase):
    def setUp(self):
        self.folder = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.folder, ignore_errors=True)
        self.clock = FakeClock(at(1, 8, 0))      # 기상 시각: 서하의 하루가 바뀐다.

    def open(self, **options):
        options.setdefault("responder", ScriptedResponder())
        options.setdefault("rng", random.Random(1))
        companion = Companion(self.folder / "companion.sqlite3", clock=self.clock, **options)
        self.addCleanup(companion.close)
        return companion

    def run_until(self, companion, end, step=10):
        while self.clock.now < end:
            self.clock.advance(minutes=step)
            companion.tick()

    def events(self, companion, kind):
        return [e for e in companion.engine.events() if e["type"] == kind]

    def submit(self, companion, message_id, text):
        return companion.handle({"v": 1, "type": "input.submit", "message_id": message_id,
                                 "text": text, "channel": "messenger"})

    def reply_to(self, companion, message_id, text):
        self.submit(companion, message_id, text)
        for _ in range(30):
            if companion.process_next_turn() is not None:
                return
            self.clock.advance(minutes=1)
        self.fail("no reply")


class DayTest(Base):
    def test_a_fast_day_plans_once_and_things_happen_only_when_their_time_comes(self):
        planner = FakePlanner()
        companion = self.open(planner=planner, pack_dir=PACK)
        self.run_until(companion, at(1, 10))
        self.assertEqual(len(planner.briefs), 1)
        self.assertEqual(self.events(companion, "life.happened"), [])
        self.assertEqual(companion.day_life.today()["happened"], [])
        self.assertIsNotNone(companion.presence()["weather"])

        self.run_until(companion, at(1, 23, 50))
        self.assertEqual(len(planner.briefs), 1)
        self.assertEqual(len(self.events(companion, "life.day_planned")), 1)
        happened = self.events(companion, "life.happened")
        self.assertEqual([datetime.fromisoformat(e["at"]).astimezone(KST).hour for e in happened], [11, 15])
        self.assertFalse(any(e.get("backfilled") for e in happened))
        sent = self.events(companion, "proactive.sent")
        self.assertEqual([e["text"] for e in sent], ["점심 이거"])
        self.assertEqual(sent[0]["attachments"], [{"type": "photo", "photo_id": "lunch-01"}])
        memories = [m["text"] for m in companion.memory.list()]
        self.assertIn("1일 오전 일 1", memories)
        state = companion.control({"v": 1, "type": "state.get"})
        self.assertEqual(len(state["world"]["happened"]), 2)

    def test_the_day_turns_at_wake_time_not_midnight(self):
        companion = self.open(planner=FakePlanner())
        self.run_until(companion, at(1, 16))
        self.clock.set(2026, 12, 2, 1, 0)
        companion.tick()
        self.assertEqual(companion.day_life.today()["life_day"], "2026-12-01")
        self.clock.set(2026, 12, 2, 8, 0)
        companion.tick()
        self.assertEqual(companion.day_life.today()["life_day"], "2026-12-02")

    def test_a_week_of_templates_never_happens_or_speaks_while_she_sleeps(self):
        companion = self.open(pack_dir=PACK)    # 모델 없음: 캐릭터의 문장 목록
        self.run_until(companion, at(8, 7, 0), step=20)
        happened = self.events(companion, "life.happened")
        self.assertGreaterEqual(len(happened), 12)
        for event in happened + self.events(companion, "proactive.sent"):
            moment = datetime.fromisoformat(event["at"]).astimezone(KST)
            self.assertLess(companion.routine.busy(moment), 3, event)
        for event in self.events(companion, "proactive.sent"):
            self.assertFalse(event.get("backfilled"))
        texts = [e["text"] for e in happened]
        self.assertFalse(any("너" in t.split() for t in texts))

    def test_replies_get_todays_events_and_the_weather(self):
        responder = ScriptedResponder()
        companion = self.open(planner=FakePlanner(), responder=responder)
        self.run_until(companion, at(1, 16))
        self.reply_to(companion, "m1", "오늘 뭐 했어?")
        instruction = responder.contexts[-1]["channel_instruction"]
        self.assertIn("1일 오전 일 1", instruction)
        self.assertIn("1일 오후 일 1", instruction)
        self.assertIn("오늘 날씨", instruction)

    def test_wipe_starts_the_world_again(self):
        planner = FakePlanner()
        companion = self.open(planner=planner)
        self.run_until(companion, at(1, 16))
        self.assertEqual(companion.control({"v": 1, "type": "data.wipe", "confirm": "DELETE_ALL"})["type"],
                         "data.wiped")
        companion.tick()
        self.assertEqual(len(planner.briefs), 2)
        self.assertEqual(len(self.events(companion, "life.day_planned")), 1)


class CatchUpTest(Base):
    def first_day(self, **options):
        companion = self.open(**options)
        self.run_until(companion, at(1, 10, 30))
        companion.close()

    def test_three_missed_days_take_one_extra_call_and_one_message(self):
        planner = FakePlanner()
        self.first_day(planner=planner, pack_dir=PACK)
        self.clock.set(2026, 12, 4, 16, 0)      # 2·3일을 건너뛰었다.
        companion = self.open(planner=planner, pack_dir=PACK)
        companion.tick()
        self.assertEqual([len(b["days"]) for b in planner.briefs], [1, 2, 1])
        planned = self.events(companion, "life.day_planned")
        self.assertEqual(planned[-1]["backfilled_days"], 2)
        happened = self.events(companion, "life.happened")
        days = {datetime.fromisoformat(e["at"]).astimezone(KST).day for e in happened}
        self.assertEqual(days, {1, 2, 3, 4})
        self.assertTrue(all(datetime.fromisoformat(e["at"]) <= self.clock.now for e in happened))
        sent = self.events(companion, "proactive.sent")
        self.assertEqual(len(sent), 1)
        self.assertTrue(sent[0]["backfilled"])
        self.assertLess(datetime.fromisoformat(sent[0]["at"]), self.clock.now)
        page = companion.handle({"v": 1, "type": "history.page", "limit": 50})["events"]
        self.assertEqual([e["at"] for e in page], sorted(e["at"] for e in page))
        companion.tick()
        self.assertEqual(len(planner.briefs), 3)
        self.assertEqual(len(self.events(companion, "proactive.sent")), 1)

    def test_long_absence_makes_at_most_a_week_and_one_hello(self):
        self.first_day(planner=FakePlanner())     # 점심 말(13:00) 전에 껐다.
        self.clock.set(2026, 12, 15, 16, 0)
        companion = self.open()
        companion.tick()
        self.assertEqual(self.events(companion, "life.day_planned")[-1]["backfilled_days"], 7)
        sent = self.events(companion, "proactive.sent")
        self.assertEqual([e["text"] for e in sent], [dayplan.absent_message(CHARACTER)])

    def test_the_first_run_has_nothing_to_catch_up(self):
        planner = FakePlanner()
        self.clock.set(2026, 12, 4, 16, 0)
        companion = self.open(planner=planner)
        companion.tick()
        self.assertEqual([len(b["days"]) for b in planner.briefs], [1])
        self.assertEqual(self.events(companion, "proactive.sent"), [])

    def test_no_second_message_while_one_is_unanswered(self):
        companion = self.open(pack_dir=PACK, planner=FakePlanner(), first_meeting=True)
        self.run_until(companion, at(1, 10, 30))
        companion.close()
        self.clock.set(2026, 12, 3, 16, 0)
        companion = self.open(pack_dir=PACK, planner=FakePlanner(), first_meeting=True)
        companion.tick()
        self.assertEqual([e["trigger"]["kind"] for e in self.events(companion, "proactive.sent")],
                         ["first_meeting"])

    def test_a_reply_missed_while_closed_is_dated_when_it_was_due(self):
        companion = self.open(planner=FakePlanner())
        self.run_until(companion, at(1, 10, 30))
        self.submit(companion, "m1", "점심 먹었어?")
        due = self.events(companion, "turn.scheduled")[-1]["not_before"]
        companion.close()
        self.clock.set(2026, 12, 1, 18, 0)
        companion = self.open(planner=FakePlanner())
        companion.advance_world(catch_up=False)
        self.assertIsNotNone(companion.process_next_turn())
        reply = self.events(companion, "reply.completed")[-1]
        self.assertEqual(datetime.fromisoformat(reply["at"]), datetime.fromisoformat(due))
        self.assertTrue(reply["backfilled"])
        read = self.events(companion, "message.read")[-1]
        self.assertLessEqual(datetime.fromisoformat(read["at"]), datetime.fromisoformat(due))


class PlanCostTest(Base):
    def test_a_failing_model_is_asked_once_and_templates_fill_the_day(self):
        planner = FakePlanner(RuntimeError("offline"))
        companion = self.open(planner=planner)
        self.run_until(companion, at(1, 20))
        self.assertEqual(len(planner.briefs), 1)
        self.assertEqual(len(self.events(companion, "life.happened")), 2)

    def test_a_rejected_answer_falls_back_to_templates(self):
        bad = {"days": [{"date": "2026-12-01", "happenings": [
            {"at": "15:00", "text": "네가 어제 말한 책이 들어왔다"},
            {"at": "16:00", "text": "손님이 왔다", "people": []}]}]}
        companion = self.open(planner=FakePlanner(bad))
        self.run_until(companion, at(1, 20))
        texts = [e["text"] for e in self.events(companion, "life.happened")]
        self.assertEqual(len(texts), 2)
        self.assertNotIn("손님이 왔다", texts)

    def test_quitting_during_the_call_does_not_call_again(self):
        planner = FakePlanner(KeyboardInterrupt())
        companion = self.open(planner=planner)
        with self.assertRaises(KeyboardInterrupt):
            companion.day_life.advance()
        companion.close()
        planner.answer = None
        companion = self.open(planner=planner)
        companion.tick()
        self.assertEqual(len(planner.briefs), 1)
        self.assertIsNotNone(companion.day_life.today())

    def test_validation_rejects_new_people_years_and_night_times(self):
        routine = Companion(":memory:", clock=self.clock).routine
        people = dayplan.people_names(CHARACTER)
        self.assertIn("지은", people)
        good = {"at": "15:00", "text": "지은이 들렀다", "people": ["지은"]}

        def check(item):
            dayplan.validate_day({"happenings": [good, item]}, routine, at(1, 9).date(), KST,
                                 people=people, tags=set())

        check(good)
        for item in ({**good, "people": ["철수"]}, {**good, "text": "2019년에 산 책을 팔았다"},
                     {**good, "at": "03:00"}, {**good, "text": "x" * 81}):
            with self.assertRaises(ValueError):
                check(item)


class PhotoTest(unittest.TestCase):
    def setUp(self):
        self.folder = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.folder, ignore_errors=True)
        shutil.copytree(PACK, self.folder / "pack")

    def rewrite(self, name, change):
        path = self.folder / "pack" / name
        data = json.loads(path.read_text(encoding="utf-8"))
        change(data)
        path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")

    def error(self):
        with self.assertRaises(PackError) as caught:
            load_photos(self.folder / "pack", CHARACTER["id"])
        return str(caught.exception)

    def test_the_example_pack_is_valid(self):
        self.assertEqual(len(load_photos(PACK, CHARACTER["id"])), 7)

    def test_errors_use_the_shared_codes(self):
        self.rewrite("pack.json", lambda d: d.update(character_id="someone"))
        self.assertEqual(self.error(), "character_mismatch")
        self.rewrite("pack.json", lambda d: d.update(character_id=CHARACTER["id"]))
        self.rewrite("photos/photos.json", lambda d: d[0].update(file="../pack.json"))
        self.assertEqual(self.error(), "path_escape")
        self.rewrite("photos/photos.json", lambda d: d[0].update(file="none.png"))
        self.assertEqual(self.error(), "file_missing:photos/none.png")
        self.assertEqual(Photos.from_pack(self.folder / "pack", CHARACTER["id"]).items, [])

    def test_a_photo_is_not_reused_for_thirty_days(self):
        photos = Photos.from_pack(PACK, CHARACTER["id"])
        now = at(1, 13)
        self.assertEqual(photos.pick("lunch", now, "clear", []), "lunch-01")
        sent = {"type": "proactive.sent", "at": now.isoformat(),
                "attachments": [{"type": "photo", "photo_id": "lunch-01"}]}
        self.assertIsNone(photos.pick("lunch", now + timedelta(days=29), "clear", [sent]))
        self.assertEqual(photos.pick("lunch", now + timedelta(days=31), "clear", [sent]), "lunch-01")
        self.assertIsNone(photos.pick("nothing", now, "clear", []))


class FeedPlanTest(Base):
    """하루 계획의 posts가 피드에 올라간다(world-model 4·10절). 모델 호출은 늘지 않는다."""

    def planner(self, count=2):
        class Posting(FakePlanner):
            def plan(inner, brief):
                answer = super().plan(brief)
                for day in answer["days"]:
                    number = int(day["date"][-2:])
                    day["posts"] = [{"at": f"{12 + i}:00", "account": "shop", "photo_tag": "coffee",
                                     "caption": f"{number}일 새 책 {i}",
                                     "npc_comments": [{"at": f"{12 + i}:30", "author": "지은", "text": "장부는?"}]}
                                    for i in range(count)]
                return answer
        return Posting()

    def feed(self, companion):
        return companion.control({"v": 1, "type": "sns.list", "account": "shop", "limit": 30})["posts"]

    def test_planned_posts_appear_at_their_time_with_one_model_call(self):
        planner = self.planner(count=3)
        companion = self.open(planner=planner, pack_dir=PACK)
        before = len(self.feed(companion))      # 팩의 첫 글
        self.run_until(companion, at(1, 11, 50))
        self.assertEqual(len(self.feed(companion)), before)
        self.run_until(companion, at(1, 23, 0))
        new = [p for p in self.feed(companion) if p["id"].startswith("plan-")]
        self.assertEqual([p["caption"] for p in new], ["1일 새 책 1", "1일 새 책 0"])     # 하루 2개까지
        self.assertEqual(new[-1]["photo_ids"], ["coffee-01"])
        self.assertEqual([c["author"] for c in new[0]["comments"]], ["지은"])
        self.assertEqual(self.events(companion, "life.day_planned")[0]["post_count"], 2)
        self.assertEqual(len(planner.briefs), 1)

    def test_catch_up_keeps_at_most_three_posts_and_tells_the_next_plan(self):
        planner = self.planner()
        companion = self.open(planner=planner, pack_dir=PACK)
        companion.tick()
        self.clock.now = at(5, 10, 0)
        companion.tick()
        plans = companion._storage.world().days(since="2026-12-02")
        self.assertEqual([len(p["posts"]) for p in plans], [0, 1, 2, 2])      # 지난 3일 합쳐 3개 + 오늘
        self.assertEqual(len(planner.briefs), 3)
        self.assertEqual((planner.briefs[1]["max_posts_total"], planner.briefs[2]["max_posts_total"]), (3, 2))
        self.assertIn("4일 새 책 0", planner.briefs[2]["recent"])

    def test_bad_posts_reject_the_day_and_templates_fill_in(self):
        routine = self.open().routine
        happening = {"at": "15:00", "text": "일", "people": []}
        base = {"happenings": [happening, happening], "messages": []}
        good = {"at": "12:10", "account": "shop", "caption": "새 책"}
        check = lambda post: dayplan.validate_day({**base, "posts": [post]}, routine, at(1, 8).date(), KST,
                                                  people={"지은"}, tags=set())
        self.assertEqual(check(good)["posts"][0]["id"], "p1")
        for bad in ({**good, "account": "other"}, {**good, "at": "03:00"}, {**good, "caption": "너는 뭐 해"},
                    {**good, "npc_comments": [{"at": "12:40", "author": "모르는 사람", "text": "안녕"}]}):
            with self.assertRaises(ValueError):
                check(bad)
        template = dayplan.template_day(CHARACTER, routine, at(1, 8).date(), KST, post=True)
        self.assertEqual(len(template["posts"]), 1)


if __name__ == "__main__":
    unittest.main()
