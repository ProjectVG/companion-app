"""앱이 감춘 기능(feed, video)을 엔진도 하지 않는지. 가짜 시계·모의 응답만 쓴다."""
import random
from pathlib import Path

import support
from companion_engine.runtime import Companion

PACK = Path(__file__).resolve().parent / "fixtures" / "pack"


class PostingPlanner:
    """max_posts를 무시하고 글을 만드는 모델."""

    def __init__(self):
        self.briefs = []

    def plan(self, brief):
        self.briefs.append(brief)
        return {"days": [{
            "date": day["date"],
            "happenings": [{"at": "15:00", "text": "책장을 옮겼다", "people": []},
                           {"at": "16:00", "text": "차를 우렸다", "people": []}],
            "messages": [],
            "posts": [{"at": "15:30", "account": "shop", "caption": "옮긴 책장", "photo_tag": None}],
        } for day in brief["days"]]}


class DisabledFeaturesTest(support.CompanionTestCase):
    def open(self, **options):
        options.setdefault("rng", random.Random(1))
        options.setdefault("pack_dir", PACK)
        self.planner = PostingPlanner()
        return super().open(planner=self.planner, **options)

    def run_a_day(self):
        for _ in range(60):
            self.clock.advance(minutes=10)
            self.app.tick()

    def posts(self):
        return self.control("sns.list", account="shop", limit=30)["posts"]

    def test_without_the_feed_the_day_goes_on_but_nothing_is_posted(self):
        self.restart(disabled=("feed",))
        self.planner.briefs.clear()
        self.run_a_day()
        kinds = {e["type"] for e in self.app.engine.events()}
        self.assertIn("life.happened", kinds)
        self.assertFalse([kind for kind in kinds if kind.startswith("sns.")])
        self.assertTrue(self.planner.briefs)
        self.assertTrue(all(b["max_posts"] == b["max_posts_total"] == 0 for b in self.planner.briefs))
        self.assertFalse([p for p in self.posts() if not p["id"].startswith("seed-")])

    def test_the_feed_is_not_mentioned_in_the_reply_context(self):
        self.app.sns.context_note = lambda: "최근 SNS"
        context = {"channel_instruction": "메신저"}
        self.app._add_feed_note(context, {"channel": "messenger"})
        self.assertIn("최근 SNS", context["channel_instruction"])
        self.restart(disabled=("feed",))
        self.app.sns.context_note = lambda: "최근 SNS"
        context = {"channel_instruction": "메신저"}
        self.app._add_feed_note(context, {"channel": "messenger"})
        self.assertEqual(context["channel_instruction"], "메신저")

    def test_feed_kept_as_is_and_comes_back(self):
        before = len(self.posts())
        self.assertGreater(before, 0)
        self.restart(disabled=("feed",))
        self.assertEqual(len(self.posts()), before)
        self.restart()
        self.run_a_day()
        self.assertGreater(len(self.posts()), before)

    def test_calls_ring_as_voice_when_video_is_off(self):
        from companion_engine import runtime
        original = runtime.calls.should_ring
        self.addCleanup(setattr, runtime.calls, "should_ring", original)
        runtime.calls.should_ring = lambda *args, **kwargs: True
        self.restart(disabled=("video",))
        self.clock.advance(minutes=1)
        self.app.advance_calls()
        ringing = [e for e in self.app.engine.events() if e["type"] == "call.ringing"]
        self.assertEqual([e["video"] for e in ringing], [False])

    def test_unknown_names_are_refused(self):
        with self.assertRaises(ValueError):
            Companion(":memory:", clock=self.clock, disabled=("fed",))
