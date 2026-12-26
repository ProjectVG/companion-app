"""프로필 이미지에 쓰는 캐릭터 설정(docs/desktop/design/portraits.md)."""
import json
import os
from datetime import datetime
from unittest import mock

from support import KST
from test_roster import PROFILE, RosterTestCase
from companion_engine.character import PERSONA_ENV
from companion_engine.persona_prompt import build_messages
from companion_engine.roster import templates


class PortraitSubjectTest(RosterTestCase):
    def setUp(self):
        # 시험용 캐릭터가 아니라 설치본의 원본을 본다.
        patcher = mock.patch.dict(os.environ)
        patcher.start()
        self.addCleanup(patcher.stop)
        os.environ.pop(PERSONA_ENV, None)
        super().setUp()

    def subject(self, character_id):
        response = self.ask("roster.portrait", id=character_id)
        self.assertEqual(response["type"], "roster.portrait", response)
        return response["subject"]

    def test_bundled_characters_have_an_appearance(self):
        self.ask("roster.add", template="jiwoo")
        for character_id in ("liria", "jiwoo"):
            subject = self.subject(character_id)
            self.assertEqual(subject["appearance"], templates()[character_id]["appearance"])
            self.assertEqual(set(subject), {"appearance", "outfit", "base", "age", "personality", "intro", "mood"})
            self.assertEqual((subject["outfit"], subject["base"]), (templates()[character_id]["outfit"], character_id))
            self.assertEqual(subject["mood"], templates()[character_id]["mood"])
            self.assertTrue(all(len(words) > 1 for words in subject["mood"].values()))

    def test_only_the_character_settings_are_given(self):
        """대화, 기억, 사용자 이름, 호칭은 나가지 않는다."""
        character_id = self.add(call_me="부르는이름표식")
        self.ask("shared.update", changes={"my_name": "내이름표식"})
        self.turn(character_id, "대화표식")
        self.control(character_id, "memory.add", text="기억표식", kind="fact")
        subject = self.subject(character_id)
        self.assertEqual((subject["appearance"], subject["age"]), ("", PROFILE["age"]))
        self.assertEqual((subject["outfit"], subject["base"]), ("", ""))
        self.assertTrue(subject["personality"])
        self.assertEqual(subject["mood"], {})
        self.assertNotIn("표식", json.dumps(subject, ensure_ascii=False))

    def test_appearance_does_not_reach_the_reply_prompt(self):
        persona = self.app().character["persona"]
        self.assertTrue(persona["appearance"])
        prompt = build_messages(persona, "", datetime(2026, 12, 25, 10, tzinfo=KST), [], "안녕")
        sent = "".join(message["content"] for message in prompt)
        self.assertNotIn(persona["appearance"], sent)
        self.assertNotIn(persona["outfit"], sent)
        for words in persona["mood"].values():
            self.assertFalse([word for word in words if word in sent])

    def test_unknown_character_is_refused(self):
        self.assertEqual(self.ask("roster.portrait", id="../x")["code"], "unknown_character")

    def test_removing_a_friend_removes_the_photo_and_resetting_keeps_it(self):
        self.ask("roster.add", template="jiwoo")
        photo = self.tmp / "characters" / "jiwoo" / "photo.jpg"
        photo.write_bytes(b"jpeg")
        self.control("jiwoo", "data.wipe", confirm="DELETE_ALL")
        self.assertTrue(photo.is_file())
        self.ask("roster.remove", id="jiwoo", confirm="DELETE")
        self.assertFalse(photo.parent.exists())

    def test_wiping_everything_removes_photos(self):
        photo = self.tmp / "characters" / "liria" / "photo.jpg"
        photo.write_bytes(b"jpeg")
        self.assertEqual(self.ask("shared.wipe", confirm="DELETE_ALL")["type"], "shared.wiped")
        self.assertFalse(photo.exists())
