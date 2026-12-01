"""디스크 영속성과 장애 시 원자성(CONV-04·05, NFR-06)."""

import json
import shutil
import tempfile
import unittest
from pathlib import Path

import support  # noqa: F401  (sys.path 설정)
from companion_engine.conversation import ConversationEngine
from companion_engine.store import Database, SqliteEventStore

SECRET = "아주 사적인 문장 7f3a"


class FlakyStore(SqliteEventStore):
    """다음 append를 저장 실패로 만든다."""

    fail_next = False

    def append(self, event):
        if self.fail_next:
            self.fail_next = False
            raise OSError("disk full")
        super().append(event)


class StoreTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="companion-store-"))
        self.path = self.tmp / "c.sqlite3"
        self.db = Database(self.path)

    def tearDown(self):
        self.db.close()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def engine(self, store_class=SqliteEventStore):
        return ConversationEngine(store=store_class(self.db),
                                  clock=lambda: "2026-12-01T00:00:00+00:00")

    def reopen(self):
        self.db.close()
        self.db = Database(self.path)

    def submit(self, engine, message_id, text):
        return engine.handle({"v": 1, "type": "input.submit",
                              "message_id": message_id, "text": text})


class PersistenceTest(StoreTestCase):
    def test_events_survive_process_restart(self):
        engine = self.engine()
        self.submit(engine, "m-1", "안녕")
        turn = engine.start_turn()
        engine.complete_turn(turn["turn_id"], 1, "응 안녕")
        before = engine.events()

        self.reopen()
        restored = self.engine()

        self.assertEqual(restored.events(), before)
        self.assertEqual(self.submit(restored, "m-1", "안녕")["status"], "duplicate")

    def test_running_turn_is_interrupted_after_restart_from_disk(self):
        engine = self.engine()
        self.submit(engine, "m-1", "안녕")
        engine.start_turn()

        self.reopen()
        restored = self.engine()

        last = restored.events()[-1]
        self.assertEqual((last["type"], last["code"], last["retryable"]),
                         ("turn.failed", "interrupted", True))
        # 재시작을 한 번 더 해도 실패 이벤트를 다시 만들지 않는다.
        self.reopen()
        self.assertEqual(len(self.engine().events()), len(restored.events()))


class FailureAtomicityTest(StoreTestCase):
    def test_failed_write_changes_nothing_and_resend_succeeds_once(self):
        engine = self.engine(FlakyStore)
        engine._store.fail_next = True
        with self.assertRaises(OSError):
            self.submit(engine, "m-1", "안녕")  # 클라이언트는 응답을 받지 못한다
        self.assertEqual(engine.events(), [])

        self.assertEqual(self.submit(engine, "m-1", "안녕")["status"], "accepted")
        self.assertEqual(self.submit(engine, "m-1", "안녕")["status"], "duplicate")
        self.reopen()
        self.assertEqual(len(self.engine().events()), 1)

    def test_transaction_rolls_back_on_error(self):
        with self.assertRaises(RuntimeError):
            with self.db.transaction() as conn:
                conn.execute("INSERT INTO settings VALUES ('k', 'v')")
                raise RuntimeError("boom")
        self.assertEqual(self.db.execute("SELECT * FROM settings"), [])


class RedactionOnDiskTest(StoreTestCase):
    def test_redacted_text_is_not_left_in_database_file(self):
        engine = self.engine()
        self.submit(engine, "m-1", SECRET)
        engine.redact(1)
        self.db.compact()
        self.reopen()

        restored = self.engine()
        self.assertIsNone(restored.events()[0]["text"])
        raw = self.path.read_bytes()
        self.assertNotIn(SECRET.encode("utf-8"), raw)
        self.assertNotIn(json.dumps(SECRET)[1:-1].encode("ascii"), raw)


if __name__ == "__main__":
    unittest.main()
