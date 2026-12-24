"""기본 캐릭터 리리아(docs/desktop/design/miyou.md). 다른 시험은 시험용 캐릭터(support.py)로 돈다."""
import json
import os
import unittest
from datetime import datetime, timedelta
from unittest import mock

from support import KST, CompanionTestCase
from companion_engine.character import PERSONA_ENV, PERSONA_PATH, default_character
from companion_engine.persona_prompt import build_messages
from companion_engine.world.dayplan import people_names, template_day
from companion_engine.world.routine import Routine


def liria():
    with mock.patch.dict(os.environ):
        os.environ.pop(PERSONA_ENV, None)
        return default_character()


class DefaultCharacterTest(unittest.TestCase):
    def setUp(self):
        self.character = liria()
        self.persona = self.character["persona"]

    def test_is_liria_and_ships_alone(self):
        self.assertEqual((self.persona["id"], self.character["name"]), ("liria", "리리아"))
        shipped = {p.name for p in PERSONA_PATH.parent.glob("*.json")} - {"SOURCE.json"}
        self.assertEqual(shipped, {"liria.json"})

    def test_routine_covers_the_week(self):
        routine = Routine.from_character(self.character)
        self.assertEqual(routine.gaps(), 0)
        self.assertEqual({row["activity"] for row in routine.rows}, set(self.persona["life"]["activities"]))

    def test_every_day_has_a_plan(self):
        routine = Routine.from_character(self.character)
        start = datetime(2026, 12, 1, tzinfo=KST).date()
        for index in range(14):
            plan = template_day(self.character, routine, start + timedelta(days=index), KST, message=True)
            self.assertEqual(len(plan["happenings"]), 2)
            self.assertEqual(len(plan["messages"]), 1)
            self.assertEqual(plan["posts"], [])

    def test_can_place_calls_in_the_evening(self):
        """calls.py는 활동이 evening일 때만 먼저 전화를 건다."""
        self.assertIn("evening", self.persona["life"]["activities"])

    def test_people(self):
        self.assertEqual(people_names(self.character), {"마르타", "발터"})

    def test_prompt_keeps_miyou_voice(self):
        prompt = build_messages(self.persona, "", datetime(2026, 12, 1, 10, tzinfo=KST), [], "안녕")[0]["content"]
        for expected in ("주인님", "공손한 존댓말", "이세계", "리리아라는 한 사람", "성인"):
            self.assertIn(expected, prompt)
        self.assertNotIn("서하", json.dumps(self.persona, ensure_ascii=False))

    def test_spoken_lines_are_polite(self):
        life = self.persona["life"]
        spoken = [v for k, v in self.persona["lines"].items() if k.startswith("call_")]
        spoken += [a["greeting"] for a in life["activities"].values()]
        spoken += [m["text"] for m in life["templates"]["messages"]] + [life["templates"]["absent"]]
        for line in spoken:
            with self.subTest(line=line):
                self.assertRegex(line, r"[요죠](, 주인님)?[.?!]")


class DefaultPaceTest(CompanionTestCase):
    def test_answers_right_away_unless_changed(self):
        self.restart(character=liria())
        self.assertEqual(self.app._settings("world"), {"reply_pace": "fast"})
        self.control("settings.update", changes={"world": {"reply_pace": "realistic"}})
        self.assertEqual(self.app._settings("world"), {"reply_pace": "realistic"})
