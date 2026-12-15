"""피드(L8): 게시 일정, 잠금, 좋아요·댓글, 답 댓글 호출 수, 문맥·삭제. 가짜 시계·모의 응답만 쓴다."""
import random
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

import support
from companion_engine.ports import ResponderError
from companion_engine.response import default_prompt

PACK = Path(__file__).resolve().parent / "fixtures" / "pack"
TZ = support.KST


def fake_posts(**changes):
    """하루 계획의 posts를 흉내 낸 가짜 사건(world-model 4절의 모양)."""
    post = {"id": "p1", "at": "12:10", "account": "shop", "photo_tag": "new_books",
            "caption": "오늘 들어온 책", "npc_comments": [{"at": "12:40", "author": "지은", "text": "장부는?"}]}
    return [{**post, **changes}]


class FeedCase(support.CompanionTestCase):
    """2026-12-01 10:00 화요일 시작. 시험 팩의 첫 글 4개."""

    def open(self, **options):
        options.setdefault("rng", random.Random(1))
        options.setdefault("pack_dir", PACK)
        return super().open(**options)

    def control(self, kind, **fields):
        return self.app.control({"v": 1, "type": kind, **fields})

    def posts(self, account="shop", **fields):
        response = self.control("sns.list", account=account, limit=30, **fields)
        self.assertEqual(response["type"], "sns.list", response)
        return response["posts"]

    def events(self, kind):
        return [e for e in self.app.engine.events() if e["type"] == kind]

    def plan(self, posts=None, life_day="2026-12-01"):
        return self.app.sns.add_planned(life_day, posts or fake_posts(), TZ)

    def close_up(self):
        """개인 계정이 열릴 만큼 친해진 것으로 본다."""
        self.app.sns._closeness = lambda: 0.35

    def pace(self, value):
        self.control("settings.update", changes={"world": {"reply_pace": value}})

    def comment(self, text="먼지 귀엽다", post_id="seed-dust"):
        response = self.control("sns.comment", post_id=post_id, text=text)
        self.assertEqual(response["type"], "sns.comment", response)
        return response["comment_id"]

    def comments(self, post_id="seed-dust"):
        return next(p for p in self.posts() if p["id"] == post_id)["comments"]


class SeedAndAccountTest(FeedCase):
    def test_first_run_has_the_three_shop_posts_newest_first(self):
        posts = self.posts()
        self.assertEqual([p["id"] for p in posts], ["seed-shelf", "seed-dust", "seed-intro"])
        self.assertEqual(posts[0]["photo_ids"], ["book-01"])
        self.assertEqual(posts[0]["likes"], 12)
        self.assertEqual(self.responder.contexts, [])

    def test_restart_does_not_seed_twice_and_wipe_seeds_again(self):
        self.restart()
        self.assertEqual(len(self.posts()), 3)
        self.comment()
        self.control("data.wipe", confirm="DELETE_ALL")
        self.assertEqual(len(self.posts()), 3)
        self.assertEqual(self.comments(), [])

    def test_personal_account_is_locked_until_close_then_unlocks_once(self):
        response = self.control("sns.list", account="personal", limit=30)
        self.assertEqual((response["locked"], response["posts"]), (True, []))
        self.assertEqual(self.control("sns.like", post_id="seed-radio", liked=True)["code"], "unknown_post")
        self.close_up()
        self.app.tick()
        self.app.tick()
        self.assertEqual([e["account"] for e in self.events("sns.unlocked")], ["personal"])
        self.assertEqual([p["id"] for p in self.posts("personal")], ["seed-radio"])
        self.app.sns._closeness = lambda: 0.0
        self.assertEqual(len(self.posts("personal")), 1)   # 한 번 열리면 닫지 않는다.

    def test_pages_older_posts_with_before_id(self):
        first = self.control("sns.list", account="shop", limit=2)
        self.assertTrue(first["has_more"])
        rest = self.control("sns.list", account="shop", limit=2, before_id=first["posts"][-1]["id"])
        self.assertEqual([p["id"] for p in rest["posts"]], ["seed-intro"])
        self.assertFalse(rest["has_more"])

    def test_bad_requests_are_rejected(self):
        for request in (dict(account="other", limit=30), dict(account="shop", limit=31),
                        dict(account="shop", limit=30, extra=1), dict(account="shop")):
            self.assertEqual(self.control("sns.list", **request)["type"], "rejected", request)
        self.assertEqual(self.control("sns.comment", post_id="seed-dust", text="가" * 201)["type"], "rejected")
        self.assertEqual(self.control("sns.like", post_id="none", liked=True)["code"], "unknown_post")


class PlannedPostTest(FeedCase):
    def test_post_and_npc_comment_appear_at_their_times_without_model_calls(self):
        self.assertEqual(self.plan(), ["plan-2026-12-01-p1"])
        self.app.tick()
        self.assertEqual(len(self.posts()), 3)
        self.clock.set(2026, 12, 1, 12, 15)
        self.app.advance_feed()
        post = self.posts()[0]
        self.assertEqual((post["id"], post["comments"]), ("plan-2026-12-01-p1", []))
        self.assertEqual(post["photo_ids"], [])   # 그 태그의 사진은 첫 글이 이미 썼다(30일 규칙).
        self.clock.set(2026, 12, 1, 12, 41)
        self.app.advance_feed()
        self.assertEqual([(c["author"], c["text"]) for c in self.posts()[0]["comments"]], [("지은", "장부는?")])
        self.assertEqual([e["post_id"] for e in self.events("sns.posted")], ["plan-2026-12-01-p1"])
        self.assertEqual([e["author"] for e in self.events("sns.commented")], ["지은"])
        self.assertNotIn("장부", str(self.app.engine.events()))   # 원문은 표에만.
        self.assertEqual(self.responder.contexts, [])

    def test_photo_is_picked_by_tag(self):
        self.plan(fake_posts(photo_tag="coffee"))
        self.clock.set(2026, 12, 1, 12, 15)
        self.app.advance_feed()
        self.assertEqual(self.posts()[0]["photo_ids"], ["coffee-01"])

    def test_plan_rules_sleep_time_unknown_people_daily_limit_and_repeat(self):
        self.assertEqual(self.plan(fake_posts(at="02:00")), [])
        self.assertEqual(self.plan(fake_posts(account="work")), [])
        posts = [fake_posts(id=str(i), at=f"1{i + 2}:00")[0] for i in range(3)]
        self.assertEqual(len(self.plan(posts)), 2)
        self.assertEqual(self.plan(posts), [])
        self.clock.set(2026, 12, 2, 12, 0)
        self.plan(fake_posts(npc_comments=[{"at": "12:40", "author": "모르는 사람", "text": "?"}]),
                  life_day="2026-12-02")
        self.clock.set(2026, 12, 2, 13, 0)
        self.app.advance_feed()
        self.assertEqual(self.posts()[0]["comments"], [])

    def test_missed_posts_arrive_with_their_past_time(self):
        self.plan()
        self.clock.set(2026, 12, 3, 9, 0)
        self.restart()
        self.app.advance_feed()
        post = self.posts()[0]
        self.assertEqual(datetime.fromisoformat(post["at"]), datetime(2026, 12, 1, 12, 10, tzinfo=TZ))
        self.assertEqual(len(post["comments"]), 1)

    def test_posts_in_a_stored_day_plan_are_picked_up(self):
        """R2의 하루 계획 표(world())에 posts가 있으면 읽어 온다."""
        self.app.tick()
        store = self.app._storage.world()
        store.put("2026-12-01", {**store.get("2026-12-01"), "posts": fake_posts()})
        self.app.tick()
        self.app.tick()
        self.clock.set(2026, 12, 1, 12, 15)
        self.app.advance_feed()
        self.assertEqual(self.posts()[0]["id"], "plan-2026-12-01-p1")
        self.assertEqual(len(self.events("sns.posted")), 1)

    def test_locked_personal_posts_make_no_events(self):
        self.plan(fake_posts(account="personal"))
        self.clock.set(2026, 12, 1, 13, 0)
        self.app.advance_feed()
        self.assertEqual(self.events("sns.posted") + self.events("sns.commented"), [])
        self.close_up()
        self.assertEqual(self.posts("personal")[0]["comments"][0]["author"], "지은")


class LikeAndCommentTest(FeedCase):
    def test_like_toggles(self):
        first = self.control("sns.like", post_id="seed-dust", liked=True)
        again = self.control("sns.like", post_id="seed-dust", liked=True)
        self.assertEqual((first["likes"], again["likes"], again["liked_by_user"]), (32, 32, True))
        self.assertEqual(self.control("sns.like", post_id="seed-dust", liked=False)["likes"], 31)

    def test_reply_waits_for_human_pace_and_batches_comments_into_one_call(self):
        self.comment("먼지 귀엽다")
        self.comment("몇 살이야?")
        self.app.advance_feed()
        self.assertEqual(self.responder.contexts, [])      # 가게 여는 중(busy 2)이라 바로 읽지 않는다.
        self.clock.advance(minutes=20)
        self.app.advance_feed()
        self.app.advance_feed()
        self.assertEqual(len(self.responder.contexts), 1)
        comments = self.comments()
        self.assertEqual([c["author"] for c in comments], ["user", "user", "seoha"])
        self.assertEqual(comments[-1]["reply_to"], comments[1]["id"])
        self.assertEqual([e["author"] for e in self.events("sns.commented")], ["user", "user", "seoha"])
        chat, instruction = default_prompt(self.responder.last)
        self.assertIn("몇 살이야?", chat[-1]["text"])
        self.assertIn("계산대는 원래 먼지 자리입니다", instruction)

    def test_fast_pace_replies_at_once_and_no_reply_while_asleep(self):
        self.pace("fast")
        self.comment()
        self.app.advance_feed()
        self.assertEqual(self.comments()[-1]["author"], "seoha")
        self.pace("realistic")
        self.clock.set(2026, 12, 2, 2, 0)
        self.comment("자?")
        self.clock.set(2026, 12, 2, 7, 0)
        self.app.advance_feed()
        self.assertEqual(len(self.responder.contexts), 1)
        self.clock.set(2026, 12, 2, 9, 0)
        self.app.advance_feed()
        self.assertEqual(len(self.responder.contexts), 2)

    def test_failures_stop_after_three_calls(self):
        self.pace("fast")
        self.responder.fail_with = ResponderError("timeout", retryable=True)
        self.comment()
        for _ in range(10):
            self.app.advance_feed()
            self.clock.advance(minutes=30)
        self.assertEqual(len(self.responder.contexts), 3)
        self.assertEqual([c["author"] for c in self.comments()], ["user"])

    def test_unavailable_model_keeps_the_comment_waiting_for_a_day(self):
        self.pace("fast")
        self.responder.fail_with = ResponderError("model_unavailable", retryable=True)
        self.comment()
        for _ in range(5):
            self.app.advance_feed()
            self.clock.advance(minutes=20)
        self.responder.fail_with = None
        self.app.advance_feed()
        self.assertEqual(self.comments()[-1]["author"], "seoha")

    def test_crisis_comment_gets_the_safety_text_without_a_model_call(self):
        self.pace("fast")
        self.comment("죽고 싶어")
        self.app.advance_feed()
        self.assertIn("109", self.comments()[-1]["text"])
        self.assertEqual(self.responder.contexts, [])


class ContextAndDataTest(FeedCase):
    def test_like_and_comment_reach_the_next_messenger_turn_only(self):
        self.pace("fast")
        self.control("sns.like", post_id="seed-shelf", liked=True)
        self.comment()
        self.app.advance_feed()
        self.app.handle({"v": 1, "type": "input.submit", "message_id": "a", "text": "뭐 해",
                         "channel": "messenger"})
        self.app.process_next_turn()
        note = self.responder.last["channel_instruction"]
        self.assertIn("좋아요를 눌렀다", note)
        self.assertIn("먼지 귀엽다", note)
        self.say("바로", "b")
        self.turn()
        self.assertNotIn("channel_instruction", self.responder.last)

    def test_redacting_a_comment_removes_it_and_the_reply(self):
        self.pace("fast")
        self.comment("비밀 이야기")
        self.app.advance_feed()
        seq = self.comments()[0]["seq"]
        response = self.control("history.redact", seqs=[seq])
        self.assertEqual(response["redacted_seqs"], [seq])
        self.assertEqual(self.comments(), [])
        self.assertNotIn("비밀", str(self.control("data.export")))

    def test_export_includes_comments(self):
        self.comment("내보내기 확인")
        self.assertIn("내보내기 확인", str(self.control("data.export")["sns"]))


class NoPackTest(support.CompanionTestCase):
    def test_feed_is_empty_without_a_pack(self):
        response = self.app.control({"v": 1, "type": "sns.list", "account": "shop", "limit": 30})
        self.assertEqual((response["locked"], response["posts"]), (False, []))


if __name__ == "__main__":
    unittest.main()
