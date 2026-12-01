"""앱의 이벤트 ID와 원본 기억 부품 사이의 연결만 확인한다."""
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from companion_engine.memlab_adapter import MemlabMemory
from memlab.engine import Config


class MemoryIntegrationTest(unittest.TestCase):
    def test_event_replay_is_idempotent_and_survives_reopen(self):
        now = "2026-12-02T10:00:00+09:00"
        event = {"seq": 1, "type": "input.accepted", "at": now,
                 "text": "내가 좋아하는 음료는 보리차야."}
        config = Config(search_mode="bm25", tokenizer="char2", rerank=False)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "memory.sqlite3"
            memory = MemlabMemory(path, lambda: now, "default",
                                  responder=None, config=config)
            try:
                memory.sync([event])
                memory.sync([event])
                self.assertEqual(len(memory.export()["messages"]), 1)
            finally:
                memory.close()
            memory = MemlabMemory(path, lambda: now, "default",
                                  responder=None, config=config)
            try:
                self.assertEqual(len(memory.export()["messages"]), 1)
                memory.sync([{**event, "text": None}])
                self.assertNotIn("보리차", str(memory.export()["messages"]))
                memory.wipe()
                self.assertEqual(memory.export()["messages"], [])
            finally:
                memory.close()


    def test_upstream_scene_state_is_exposed_to_app(self):
        now = "2026-12-02T10:00:00+09:00"
        with tempfile.TemporaryDirectory() as directory:
            memory = MemlabMemory(Path(directory) / "memory.sqlite3", lambda: now,
                                  "default", responder=None,
                                  config=Config(search_mode="bm25", tokenizer="char2", rerank=False))
            try:
                memory.sync([{"seq": 1, "type": "input.accepted", "at": now,
                              "text": "롤플레이 하자. 나는 우주선 승무원이야."}])
                self.assertIsNotNone(memory.active_scene())
                self.assertEqual(memory.active_scene()["id"],
                                 memory.latest_resumable_scene()["id"])
            finally:
                memory.close()
