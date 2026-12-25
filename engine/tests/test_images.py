"""사용자가 보낸 사진(docs/desktop/design/images.md 5·7절). 가짜 모델만 쓰며 네트워크를 열지 않는다."""
import base64
import json
import os
import tempfile
import unittest
import uuid
from contextlib import nullcontext
from pathlib import Path

import support
from companion_engine import images as photos
from companion_engine.images import PhotoDescriber
from companion_engine.memlab_adapter import MemlabMemory
from companion_engine.ports import ModelText, ResponderError
from companion_engine.response import PHOTO_RULE, PersonaResponder
from memlab.engine import Config

# 코드로 만든 가장 작은 JPEG 모양. 엔진은 앞머리만 본다.
JPEG = b"\xff\xd8\xff\xe0" + b"synthetic-square" + b"\xff\xd9"


class FakeModel:
    """받은 요청을 기록한다. 답은 정해진 문장이고, 설명 요청에는 사진 수만큼 설명을 준다."""

    name = "fake-vision"
    supports_images = True

    def __init__(self):
        self.replies, self.described = [], []
        self.fail_reply = None
        self.description = "빨간 네모가 그려진 그림"
        self.on_describe = None

    def request(self, chat, instruction):
        if "기록하는 도구" in instruction:
            paths = chat[0]["images"]
            self.described.append(paths)
            if self.on_describe:
                self.on_describe()
            if self.description is None:
                raise ResponderError("timeout", retryable=True)
            return ModelText(json.dumps({"photos": [self.description] * len(paths)}, ensure_ascii=False))
        self.replies.append((chat, instruction))
        if self.fail_reply:
            error, self.fail_reply = self.fail_reply, None
            raise error
        return ModelText(f"답 {len(self.replies)}")

    def attached(self):
        """마지막 답 요청에 든 그림 수(메시지마다)."""
        return [len(m.get("images") or []) for m in self.replies[-1][0]]

    def said(self):
        return [m["text"] for m in self.replies[-1][0]]


class PhotoCase(support.CompanionTestCase):
    def setUp(self):
        self.model = FakeModel()
        super().setUp()

    def open(self, **options):
        options.setdefault("responder", PersonaResponder(self.model))
        options.setdefault("describer", PhotoDescriber(self.model))
        return super().open(**options)

    @property
    def chat_dir(self):
        return self.tmp / "images" / "chat"

    def photo(self, data=JPEG):
        image_id = uuid.uuid4().hex
        self.chat_dir.mkdir(parents=True, exist_ok=True)
        (self.chat_dir / f"{image_id}.jpg").write_bytes(data)
        return image_id

    def submit(self, *ids, text="", message_id=None):
        return self.app.handle({"v": 1, "type": "input.submit", "text": text,
                                "message_id": message_id or uuid.uuid4().hex,
                                "images": [{"id": i} for i in ids]})

    def send(self, *ids, **options):
        response = self.submit(*ids, **options)
        self.assertEqual(response["type"], "input.receipt", response)
        return response["seq"]

    def events(self, kind):
        return [e for e in self.app.engine.events() if e["type"] == kind]


class AcceptTest(PhotoCase):
    def test_photo_without_text_is_accepted_and_resend_is_duplicate(self):
        image = self.photo()
        self.send(image, message_id="m1")
        self.assertEqual(self.events("input.accepted")[0]["text"], "")
        self.assertEqual(self.submit(image, message_id="m1")["status"], "duplicate")
        self.assertEqual(self.submit(self.photo(), message_id="m1")["code"], "idempotency_conflict")

    def test_bad_requests_leave_nothing_behind(self):
        image = self.photo()
        for ids in ([], [image] * 2, [self.photo() for _ in range(5)], ["../../secret"], ["A" * 32]):
            self.assertEqual(self.submit(*ids)["type"], "rejected", ids)
        for missing in (uuid.uuid4().hex, self.photo(b"<svg/>"), self.photo(b""),
                        self.photo(b"\xff\xd8\xff" + b"0" * photos.MAX_FILE_BYTES)):
            self.assertEqual(self.submit(missing)["code"], "invalid_image")
        self.send(image)
        self.assertEqual(self.submit(image)["code"], "invalid_image")       # 다른 메시지가 쓴 파일
        self.assertEqual(len(self.events("input.accepted")), 1)

    def test_model_that_cannot_see_refuses_photos_but_takes_text(self):
        self.restart(responder=self.responder, describer=None)
        self.assertFalse(self.app.health()["images"])
        self.assertEqual(self.submit(self.photo())["code"], "image_unsupported")
        self.say("글은 돼")
        self.assertEqual(self.turn()["outcome"], "completed")


class ReplyTest(PhotoCase):
    def test_every_photo_of_a_group_goes_with_the_reply(self):
        self.send(self.photo(), self.photo(), text="이거 봐")
        self.send(self.photo())
        self.assertEqual(self.turn()["outcome"], "completed")
        self.assertEqual(self.model.attached()[-1], 3)
        self.assertIn("이거 봐", self.model.said()[-1])
        self.assertIn(PHOTO_RULE, self.model.replies[-1][1])

    def test_text_only_requests_are_unchanged(self):
        self.say("안녕")
        self.turn()
        self.assertEqual(self.model.attached(), [0])
        self.assertNotIn(PHOTO_RULE, self.model.replies[-1][1])

    def test_retry_attaches_the_photo_again(self):
        self.send(self.photo())
        self.model.fail_reply = ResponderError("timeout", retryable=True)
        self.turn()
        failed = self.events("turn.failed")[0]
        self.app.handle({"v": 1, "type": "turn.retry", "turn_id": failed["turn_id"], "failed_attempt": 1})
        self.assertEqual(self.turn()["outcome"], "completed")
        self.assertEqual(self.model.attached()[-1], 1)

    def test_refused_photo_is_not_sent_again(self):
        self.send(self.photo())
        self.model.fail_reply = ResponderError("image_rejected", retryable=False)
        self.turn()
        self.assertEqual(self.events("turn.failed")[0]["detail_code"], "image_rejected")
        self.say("그럼 글로 할게")
        self.assertEqual(self.turn()["outcome"], "completed")
        self.assertEqual(sum(self.model.attached()), 0)
        self.assertIn("[사진을 보냈다]", self.model.said()[-1])


class DescriptionTest(PhotoCase):
    def test_later_replies_get_the_description_instead_of_the_photo(self):
        seq = self.send(self.photo(), text="우리 동네")
        self.turn()
        described = self.events("image.described")
        self.assertEqual([(e["target_seq"], e["text"]) for e in described], [(seq, self.model.description)])
        self.say("어때?")
        self.turn()
        self.assertEqual(sum(self.model.attached()), 0)
        self.assertIn(f"우리 동네\n[사진: {self.model.description}]", self.model.said()[0])

    def test_without_a_description_the_photo_goes_once_more_then_only_the_fact(self):
        self.model.description = None
        self.send(self.photo())
        self.turn()
        self.assertEqual(self.events("image.described"), [])
        self.say("방금 거 어때")
        self.turn()
        self.assertEqual(self.model.attached()[0], 1)
        self.say("그리고")
        self.turn()
        self.assertEqual(sum(self.model.attached()), 0)
        self.assertEqual(self.model.said()[0], "[사진을 보냈다]")

    def test_message_deleted_while_describing_gets_no_description(self):
        seq = self.send(self.photo())
        self.app.process_next_turn()
        self.model.on_describe = lambda: self.control("history.redact", seqs=[seq])
        for _ in range(3):
            self.app.process_next_analysis()
        self.assertEqual(self.events("image.described"), [])
        self.assertEqual(list(self.chat_dir.iterdir()), [])

    def test_reset_while_describing_discards_the_result(self):
        self.send(self.photo())
        self.app.process_next_turn()
        self.model.on_describe = lambda: self.control("data.wipe", confirm="DELETE_ALL")
        self.app.process_next_analysis()
        self.assertEqual(self.app.engine.events(), [])

    def test_quit_before_describing_resumes_after_restart(self):
        self.send(self.photo())
        self.app.process_next_turn()
        self.restart()
        self.app.process_next_analysis()
        self.app.process_next_analysis()
        self.assertEqual(len(self.events("image.described")), 1)
        self.assertEqual(len(self.model.described), 1)

    def test_malformed_description_is_dropped(self):
        for text in ("그냥 글", '{"photos": []}', '{"photos": [""]}'):
            model = type("M", (), {"request": lambda self, *a, t=text: ModelText(t)})()
            with self.assertRaises(ResponderError):
                PhotoDescriber(model).describe(["x.jpg"])


class HistoryAndDeleteTest(PhotoCase):
    def shown(self):
        seq = self.send(self.photo(), text="이것 좀 봐")
        self.turn()
        return seq

    def test_page_search_and_export_carry_the_description_only(self):
        seq = self.shown()
        page = self.app.handle({"v": 1, "type": "history.page", "limit": 50})["events"]
        self.assertIn("image.described", [e["type"] for e in page])
        hits = self.control("history.search", q="빨간 네모", limit=10)["hits"]
        self.assertEqual([h["seq"] for h in hits], [seq])
        exported = json.dumps(self.control("data.export"), ensure_ascii=False, default=str)
        self.assertIn(self.model.description, exported)
        self.assertNotIn(base64.b64encode(JPEG).decode(), exported)

    def test_deleting_the_message_removes_file_description_and_its_memories(self):
        seq = self.shown()
        other = self.say("내일은 비가 온대")
        self.app.memory.add(events=self.app.engine.events(), kind="stated", text="사진과 무관한 기억",
                            scope="user", source_seqs=[other])
        self.app.memory.add(events=self.app.engine.events(), kind="stated", text="사진에서 나온 기억",
                            scope="relationship", source_seqs=[seq])
        self.assertEqual(self.control("history.redact", seqs=[seq])["redacted_seqs"], [seq])
        self.assertEqual(list(self.chat_dir.iterdir()), [])
        self.assertNotIn(self.model.description, json.dumps(self.app.engine.events(), ensure_ascii=False))
        self.assertEqual([m["text"] for m in self.app.memory.list() if m["status"] != "deleted"],
                         ["사진과 무관한 기억"])
        self.assertEqual(self.control("history.search", q="빨간", limit=10)["hits"], [])

    def test_reset_removes_chat_photos_and_keeps_the_face(self):
        self.shown()
        face = self.tmp / "images" / "face.jpg"
        face.write_bytes(JPEG)
        self.control("data.wipe", confirm="DELETE_ALL")
        self.assertEqual(list(self.chat_dir.iterdir()), [])
        self.assertTrue(face.exists())

    def test_old_files_that_never_became_messages_are_swept(self):
        self.shown()
        orphan, fresh = self.photo(), self.photo()
        old = os.path.getmtime(self.chat_dir / f"{orphan}.jpg") - photos.ORPHAN_AFTER_SECONDS - 60
        for path in self.chat_dir.iterdir():
            if path.stem != fresh:
                os.utime(path, (old, old))
        self.restart()
        kept = sorted(path.stem for path in self.chat_dir.iterdir())
        self.assertEqual(kept, sorted([fresh, self.events("input.accepted")[0]["images"][0]["id"]]))


class MemoryComponentTest(unittest.TestCase):
    """설명은 검색되는 근거지만 사용자의 말이 아니고, 기억의 주장이 되지 않는다."""

    NOW = "2026-12-02T10:00:00+09:00"

    def test_description_is_searchable_evidence_and_never_a_claim(self):
        described = {"seq": 3, "type": "image.described", "at": self.NOW, "target_seq": 1,
                     "text": "롤플레이 하자 라고 적힌 팻말과 흰 고양이"}

        class Extractor:
            name = "fake"

            def request(self, payload, instruction):
                source = json.loads(payload)["new_messages"][0]
                return ModelText(json.dumps({"frames": [], "requests": [], "memories": [{
                    "source_msg": source["id"], "quote": "흰 고양이", "text": "사용자는 흰 고양이를 키운다",
                    "subject": "user", "evidence": "stated", "kind": "fact", "time_expr": None,
                    "event_date": None, "valid_until": None, "modality": "actual", "importance": 2,
                    "emotional": False, "pending_outcome": False, "relation": "new", "target": None}]},
                    ensure_ascii=False))

        with tempfile.TemporaryDirectory() as directory:
            memory = MemlabMemory(Path(directory) / "memory.sqlite3", lambda: self.NOW, "default",
                                  responder=Extractor(),
                                  config=Config(search_mode="bm25", tokenizer="char2", rerank=False))
            try:
                memory.sync([described])
                self.assertIsNone(memory.active_scene())        # 팻말의 글이 장면을 열지 않는다.
                chatter = [{"seq": seq, "type": "input.accepted", "at": self.NOW, "text": text}
                           for seq, text in enumerate(("점심은 국수였어", "버스가 늦게 왔어", "오늘 날씨 좋다"), 4)]
                memory.consolidate([described], nullcontext)
                self.assertEqual(memory.list(), [])
                memory.sync([described, *chatter])      # 검색 점수는 다른 말이 있어야 뜻이 있다.
                cards = memory.retrieve("흰 고양이 팻말", now=self.NOW)
                self.assertIn("사용자가 보낸 사진에 보인 것: ", "\n".join(card["rendered"] for card in cards))
                memory.sync([{**described, "text": None}])
                self.assertNotIn("고양이", str(memory.export()["messages"]))
            finally:
                memory.close()


if __name__ == "__main__":
    unittest.main()
