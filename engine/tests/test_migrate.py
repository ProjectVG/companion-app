"""한 명짜리 데이터를 첫 캐릭터로 옮기기(characters.md 2.2절, "꼭 있어야 하는 시험" 2)."""

import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

from support import FakeClock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "vendor" / "memlab"))

from companion_engine.memlab_adapter import MemlabMemory  # noqa: E402
from companion_engine.migrate import MigrationFailed, migrate  # noqa: E402
from companion_engine.roster import Roster, templates  # noqa: E402
from companion_engine.runtime import Companion  # noqa: E402
from companion_engine.store import SchemaTooNew  # noqa: E402

STEPS = ("checkpointed", "copied:companion.sqlite3", "copied:memory.sqlite3", "shared", "marked",
         "renamed", "cache")
CRASH = """
import os, sys
sys.path[:0] = [sys.argv[1], sys.argv[2]]
from companion_engine.migrate import migrate
def step(name):
    if name == sys.argv[4]:
        os._exit(9)
migrate(sys.argv[3], {"format": 3, "id": "liria", "name": "리리아", "version": "1"}, step=step)
"""


def clock():
    return "2026-12-20T10:00:00+09:00"


class MigrateTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        """옛 데이터 한 벌. memory.sqlite3의 기억은 -wal에만 있게 만든다(실제 사용자 상태)."""
        cls.template = Path(tempfile.mkdtemp(prefix="legacy-"))
        source = Path(tempfile.mkdtemp(prefix="legacy-source-"))
        app = Companion(source / "companion.sqlite3", clock=FakeClock())
        app.handle({"v": 1, "type": "input.submit", "message_id": "m1", "text": "옛날에 한 말"})
        app.control({"v": 1, "type": "settings.update", "changes": {
            "usage": {"daily_call_limit": 12}, "telemetry": {"enabled": True},
            "proactive": {"quiet_start": "22:30"}}})
        cls.events = app.engine.events()
        app.close()
        shutil.copy2(source / "companion.sqlite3", cls.template / "companion.sqlite3")

        memory = MemlabMemory(source / "memory.sqlite3", clock, "default", responder=None)
        memory.store.conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        memory.store.conn.execute("PRAGMA wal_autocheckpoint=0")
        for index in range(20):
            memory.add_manual(f"옛 기억 {index}", "fact")
        # 연 채로 복사한다. 닫으면 SQLite가 체크포인트한다.
        for name in ("memory.sqlite3", "memory.sqlite3-wal"):
            shutil.copy2(source / name, cls.template / name)
        cls.memories = sorted(m["text"] for m in memory.list())
        memory.close()
        shutil.rmtree(source, ignore_errors=True)
        (cls.template / "memlab-cache").mkdir()
        (cls.template / "memlab-cache" / "emb_x.npz").write_bytes(b"vectors")

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.template, ignore_errors=True)

    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="migrate-test-")) / "engine"
        shutil.copytree(self.template, self.root)
        self.addCleanup(shutil.rmtree, self.root.parent, ignore_errors=True)
        self.persona = templates()["liria"]

    def check(self, root=None):
        root = root or self.root
        home = root / "characters" / "liria"
        self.assertEqual(sorted(p.name for p in (root / "characters").iterdir()), ["liria"])
        self.assertTrue((home / "character.json").is_file())
        memory = MemlabMemory(home / "memory.sqlite3", clock, "default", responder=None)
        try:
            self.assertEqual(sorted(m["text"] for m in memory.list()), self.memories)
        finally:
            memory.close()
        db = sqlite3.connect(home / "companion.sqlite3")
        try:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM events").fetchone()[0], len(self.events))
        finally:
            db.close()
        shared = json.loads((root / "shared.json").read_text(encoding="utf-8"))
        self.assertEqual(shared, {"usage": {"daily_call_limit": 12}, "telemetry": {"enabled": True},
                                  "quiet": {"quiet_start": "22:30", "quiet_end": "08:00"}})
        self.assertEqual((home / "memlab-cache" / "emb_x.npz").read_bytes(), b"vectors")
        for name in ("companion.sqlite3", "memory.sqlite3", "memory.sqlite3-wal", "memlab-cache"):
            self.assertFalse((root / name).exists(), name)
        self.assertTrue((root / "backup" / "before-characters" / "memory.sqlite3").is_file())
        record = json.loads((root / "backup" / "before-characters" / "migrated.json").read_text(encoding="utf-8"))
        self.assertTrue(datetime.fromisoformat(record["at"]).tzinfo)

    def test_the_fixture_keeps_memories_only_in_the_wal(self):
        alone = self.root.parent / "alone.sqlite3"
        shutil.copy2(self.root / "memory.sqlite3", alone)
        db = sqlite3.connect(alone)
        try:
            count = db.execute("SELECT COUNT(*) FROM claims").fetchone()[0]
        finally:
            db.close()
        self.assertEqual(count, 0)
        self.assertGreater((self.root / "memory.sqlite3-wal").stat().st_size, 0)

    def test_moves_everything_and_running_twice_changes_nothing(self):
        self.assertTrue(migrate(self.root, self.persona))
        self.check()
        self.assertFalse(migrate(self.root, self.persona))
        self.check()

    def test_killed_at_any_step_then_resumed(self):
        for step in STEPS:
            with self.subTest(step=step):
                root = self.root.parent / step.replace(":", "-")
                shutil.copytree(self.template, root)
                done = subprocess.run(
                    [sys.executable, "-B", "-c", CRASH, str(ROOT / "src"), str(ROOT / "vendor" / "memlab"),
                     str(root), step], env=dict(os.environ, PYTHONUTF8="1"), timeout=60)
                self.assertEqual(done.returncode, 9)
                migrate(root, self.persona)
                self.check(root)

    def test_the_roster_opens_the_moved_data(self):
        migrate(self.root, self.persona)
        roster = Roster(self.root, lambda *_: {}, clock=FakeClock(), first_meeting=True)
        roster.load()
        try:
            app = roster.get("liria").companion
            # 예전 대화가 그대로이고 첫 인사를 새로 남기지 않는다.
            self.assertEqual([e["type"] for e in app.engine.events()][:1], ["input.accepted"])
            self.assertEqual(app.control({"v": 1, "type": "settings.get"})["usage"]["daily_call_limit"], 12)
        finally:
            roster.close()

    def test_busy_database_is_not_moved(self):
        holder = sqlite3.connect(self.root / "memory.sqlite3", isolation_level=None)
        try:
            holder.execute("BEGIN")
            holder.execute("SELECT COUNT(*) FROM claims").fetchone()      # 읽는 중이면 비우지 못한다.
            writer = sqlite3.connect(self.root / "memory.sqlite3", isolation_level=None)
            writer.execute("CREATE TABLE later (x)")
            writer.close()
            with self.assertRaises(MigrationFailed):
                migrate(self.root, self.persona)
        finally:
            holder.close()
        self.assertTrue((self.root / "memory.sqlite3").is_file())
        self.assertFalse((self.root / "characters" / "liria").exists())
        self.assertTrue(migrate(self.root, self.persona))       # 다시 시도하면 옮긴다.
        self.assertTrue((self.root / "characters" / "liria" / "character.json").is_file())

    def test_corrupt_data_is_left_in_place(self):
        (self.root / "companion.sqlite3").write_bytes(b"not a database" * 100)
        with self.assertRaises(MigrationFailed):
            migrate(self.root, self.persona)
        self.assertTrue((self.root / "companion.sqlite3").is_file())

    def test_data_from_a_newer_app_is_not_moved(self):
        db = sqlite3.connect(self.root / "companion.sqlite3")
        with db:
            db.execute("UPDATE meta SET value='99' WHERE key='schema_version'")
        db.close()
        with self.assertRaises(SchemaTooNew):
            migrate(self.root, self.persona)
        self.assertTrue((self.root / "companion.sqlite3").is_file())

    def test_old_app_data_written_later_never_overwrites(self):
        """옛 버전으로 되돌렸다 다시 올리면 새로 생긴 파일은 다른 백업 폴더로 간다."""
        migrate(self.root, self.persona)
        (self.root / "companion.sqlite3").write_bytes(b"newer")
        self.assertFalse(migrate(self.root, self.persona))
        self.assertEqual((self.root / "backup" / "before-characters-2" / "companion.sqlite3").read_bytes(),
                         b"newer")
        self.assertNotEqual(
            (self.root / "backup" / "before-characters" / "companion.sqlite3").read_bytes(), b"newer")


if __name__ == "__main__":
    unittest.main()
