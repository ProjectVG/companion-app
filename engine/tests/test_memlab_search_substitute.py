"""memlab 구성에서 검색만 대체하는 경계(MemlabMemory(search=...))를 검증한다.

대체 검색은 부분 문자열 대역이며 memlab의 색인·임베딩·재정렬기를 쓰지 않는다. 기억 수명·동기화·
정정·삭제·장면은 그대로 memlab 저장소에 반영되어야 하고, 대체 검색은 memlab이 허용한 문서만
돌려줄 수 있어야 한다. 기본 검색 설정(bm25 기준 검사 구성)과 모델·vendor는 바꾸지 않는다.
"""
import tempfile
import unittest
from pathlib import Path

from support import CompanionTestCase
from companion_engine.memory import MemoryRuleError
from companion_engine.ports import ModelText, RecallQuery

try:  # vendor/memlab은 numpy가 필요하다. 없으면 이 파일의 검사를 건너뛴다.
    from companion_engine.memlab_adapter import MemlabMemory
    from memlab.engine import Config
    HAS_MEMLAB = True
except ImportError:
    HAS_MEMLAB = False

needs_memlab = unittest.skipUnless(HAS_MEMLAB, "numpy가 없어 vendor/memlab을 불러올 수 없음")
CONFIG = dict(search_mode="bm25", tokenizer="char2", rerank=False)
CLOCK = "2026-12-02T10:00:30+09:00"
NOW_UTC = "2026-12-02T01:01:00+00:00"
STRONG = 1000.0   # bm25 하한을 확실히 넘는 어휘 점수


class SubstringSearch:
    """SearchSubstitute 구현. 자기 자료를 upsert/remove로만 유지한다."""

    def __init__(self):
        self.docs = {}
        self.calls = []
        self.extra = []      # allowed 밖의 ID를 일부러 돌려주는 결함 주입

    def upsert(self, user_id, doc_id, text):
        self.docs[(user_id, doc_id)] = text

    def remove(self, user_id, doc_id):
        self.docs.pop((user_id, doc_id), None)

    def drop_user(self, user_id):
        for key in [key for key in self.docs if key[0] == user_id]:
            del self.docs[key]

    def search(self, user_id, query, allowed, k):
        self.calls.append(frozenset(allowed))
        words = [w for w in query.split() if len(w) >= 2]
        hits = [(doc_id, STRONG * sum(1 for w in words if w in text))
                for (user, doc_id), text in self.docs.items()
                if user == user_id and doc_id in allowed]
        hits = [hit for hit in hits if hit[1] > 0]
        return sorted(hits, key=lambda hit: -hit[1])[:k] + [(i, STRONG) for i in self.extra]

    def has(self, text):
        # memlab은 문서를 `기억 문장 + " " + 근거 인용`으로 색인한다.
        return any(text in doc for doc in self.docs.values())


def event(seq, text):
    return {"seq": seq, "type": "input.accepted",
            "at": "2026-12-02T10:00:%02d+09:00" % seq, "text": text}


class StubModel:
    def request(self, text, instruction):
        return ModelText('{"memories": [], "frames": [], "requests": []}')


@needs_memlab
class MemlabSearchSubstituteTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.search = SubstringSearch()
        self.memory = MemlabMemory(Path(self.tmp.name) / "memory.sqlite3", lambda: CLOCK,
                                   "default", responder=StubModel(),
                                   config=Config(**CONFIG), search=self.search)
        self.addCleanup(self.memory.close)
        self.events = [event(1, "나는 보리차를 좋아해")]
        self.memory.sync(self.events)
        self.memory.engine.control_by_message("edit", "event-1", ts=CLOCK,
                                              new_text="보리차를 좋아한다")
        self.query = RecallQuery(text="보리차 마실래?", now_utc=NOW_UTC, events=self.events)

    def card_text(self, result):
        return str(result.cards)

    def test_substitute_serves_the_normal_recall_path(self):
        result = self.memory.recall(self.query)
        self.assertTrue(self.search.calls)
        self.assertIn("보리차를 좋아한다", self.card_text(result))
        self.assertIn("memory_retrieve", result.timings)
        # 대체 검색은 memlab이 가시성 판정으로 만든 허용 집합과 함께 불렸다.
        current = next(m for m in self.memory.list() if m["text"] == "보리차를 좋아한다")
        self.assertIn(current["id"], self.search.calls[-1])

    def test_substitute_cannot_surface_documents_outside_the_allowed_set(self):
        self.search.extra = ["ghost-claim"]
        with self.assertLogs("companion_engine.memlab", level="WARNING"):
            result = self.memory.recall(self.query)
        self.assertNotIn("ghost-claim", self.card_text(result))
        self.assertIn("보리차를 좋아한다", self.card_text(result))

    def test_archive_hides_memory_from_substitute_without_touching_the_substitute(self):
        current = next(m for m in self.memory.list() if m["text"] == "보리차를 좋아한다")
        self.memory.set_archived(current["id"], True)
        result = self.memory.recall(self.query)
        self.assertNotIn("보리차를 좋아한다", self.card_text(result))   # memlab의 가시성 판정
        self.memory.set_archived(current["id"], False)
        self.assertIn("보리차를 좋아한다", self.card_text(self.memory.recall(self.query)))

    def test_correction_and_deletion_reach_the_same_memlab_store(self):
        old = next(m for m in self.memory.list() if m["text"] == "보리차를 좋아한다")
        corrected = self.memory.correct(old["id"], "보리차를 싫어한다")
        self.assertIn("보리차를 싫어한다", [m["text"] for m in self.memory.list()])
        self.assertTrue(self.search.has("보리차를 싫어한다"))        # 색인 변경이 전달됐다
        cards = self.card_text(self.memory.recall(self.query))
        self.assertIn("보리차를 싫어한다", cards)
        self.assertNotIn("보리차를 좋아한다", cards)                  # 대체된 판은 가시성에서 빠진다
        sources = self.memory.delete(corrected["id"])
        self.assertEqual(sources, [1])
        self.assertNotIn(corrected["id"], [m["id"] for m in self.memory.list()])
        self.assertFalse(self.search.has("보리차를 싫어한다"))
        self.assertNotIn("보리차를 싫어한다", self.card_text(self.memory.recall(self.query)))
        with self.assertRaises(MemoryRuleError):
            self.memory.delete(corrected["id"])

    def test_sync_and_scene_state_are_unchanged_by_substitution(self):
        events = self.events + [event(2, "롤플레이 하자. 나는 승무원이야.")]
        self.memory.sync(events)
        self.memory.sync(events[:1])                 # 잘린 로그를 다시 sync해도 장면이 유지된다
        scene = self.memory.active_scene()
        self.assertEqual(scene["id"], "auto-event-2")
        result = self.memory.recall(RecallQuery("보리차", NOW_UTC, events))
        self.assertEqual(result.scene, scene)
        self.assertEqual(len(self.memory.export()["messages"]), 2)

    def test_wipe_clears_the_substitute_too(self):
        self.assertTrue(self.search.docs)
        self.memory.wipe()
        self.assertEqual(self.search.docs, {})
        self.assertEqual(self.memory.export()["messages"], [])

    def test_existing_data_is_loaded_into_the_substitute_on_construction(self):
        path = Path(self.tmp.name) / "reopen.sqlite3"
        first = MemlabMemory(path, lambda: CLOCK, "default", responder=StubModel(),
                             config=Config(**CONFIG))
        first.sync(self.events)
        first.engine.control_by_message("edit", "event-1", ts=CLOCK, new_text="보리차를 좋아한다")
        first.close()
        search = SubstringSearch()
        second = MemlabMemory(path, lambda: CLOCK, "default", responder=StubModel(),
                              config=Config(**CONFIG), search=search)
        try:
            self.assertTrue(search.has("보리차를 좋아한다"))
            self.assertIn("보리차를 좋아한다",
                          str(second.recall(self.query).cards))
        finally:
            second.close()


@needs_memlab
class CompanionWithSubstitutedMemlabSearchTest(CompanionTestCase):
    def setUp(self):
        super().setUp()
        self.search = SubstringSearch()
        self.app.close()
        self.app = self.open(memory_factory=lambda clock: MemlabMemory(
            self.tmp / "memory.sqlite3", clock, "default", responder=StubModel(),
            config=Config(**CONFIG), search=self.search))

    def test_turn_uses_substitute_and_controls_reach_memlab(self):
        self.say("나는 보리차를 좋아해")
        self.app.memory.prepare(self.app.engine.events())
        self.app.memory.engine.control_by_message(
            "edit", "event-1", ts=self.clock().isoformat(), new_text="보리차를 좋아한다")
        self.say("보리차 마실래?")
        self.assertEqual(self.app.process_next_turn()["outcome"], "completed")
        self.assertTrue(self.search.calls)                        # 정상 경로에서 호출됐다
        self.assertIn("보리차를 좋아한다", str(self.responder.last["memories"]))
        memory_id = next(m["id"] for m in self.control("memory.list")["memories"]
                         if m["text"] == "보리차를 좋아한다")
        self.assertEqual(self.control("memory.correct", memory_id=memory_id,
                                      text="보리차를 싫어한다")["type"], "memory.updated")
        self.assertTrue(self.search.has("보리차를 싫어한다"))
        new_id = next(m["id"] for m in self.app.memory.list() if m["text"] == "보리차를 싫어한다")
        deleted = self.control("memory.delete", memory_id=new_id, redact_sources=False)
        self.assertEqual(deleted["type"], "memory.deleted")
        self.assertFalse(self.search.has("보리차를 싫어한다"))
        self.assertNotIn(new_id, [m["id"] for m in self.control("memory.list")["memories"]])


if __name__ == "__main__":
    unittest.main()
