"""시작 조건(E4·E11·E13)과 공급자 실패 원인(E5). 네트워크와 실제 모델은 쓰지 않는다."""
import io
import json
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import support  # noqa: F401  (경로 설정)
from companion_engine import store
from companion_engine.datadir import DataDirLocked, lock_data_dir
from companion_engine.openai_api import API_URL, _http_failure, api_url

SRC = Path(__file__).resolve().parents[1] / "src"


class StartupTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="startup-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)

    def serve(self):
        return subprocess.run(
            [sys.executable, "-B", "-m", "companion_engine", "serve", "--port", "0", "--managed",
             "--responder", "echo", "--data-dir", str(self.tmp)],
            input="", capture_output=True, encoding="utf-8", timeout=60,
            env={**__import__("os").environ, "PYTHONPATH": str(SRC), "PYTHONUTF8": "1"})

    def test_locked_data_folder_is_reported(self):
        holder = lock_data_dir(self.tmp)
        self.addCleanup(holder.close)
        with self.assertRaises(DataDirLocked):
            lock_data_dir(self.tmp)
        result = self.serve()
        self.assertEqual(result.returncode, 3)
        self.assertEqual(json.loads(result.stdout.splitlines()[0]),
                         {"event": "fatal", "code": "data_locked"})

    def test_newer_data_is_not_overwritten(self):
        store.Database(self.tmp / "companion.sqlite3").close()
        with sqlite3.connect(self.tmp / "companion.sqlite3") as db:
            db.execute("UPDATE meta SET value='99' WHERE key='schema_version'")
        db.close()
        result = self.serve()
        self.assertEqual(result.returncode, 4)
        self.assertEqual(json.loads(result.stdout.splitlines()[0])["code"], "schema_too_new")

    def test_older_data_is_backed_up_before_migration(self):
        path = self.tmp / "companion.sqlite3"
        store.Database(path).close()
        with mock.patch.object(store, "SCHEMA_VERSION", 2), mock.patch.object(
                store, "MIGRATIONS", {1: ["CREATE TABLE migrated (x)"]}):
            db = store.Database(path)
            self.addCleanup(db.close)
            self.assertEqual(db.execute("SELECT value FROM meta")[0][0], "2")
            db.execute("SELECT * FROM migrated")
        self.assertEqual(len(list((self.tmp / "backup").glob("*.sqlite3"))), 1)

    def test_openai_override_only_accepts_loopback(self):
        self.assertEqual(api_url({}), API_URL)
        url = "http://127.0.0.1:9999/v1/responses"
        self.assertEqual(api_url({"COMPANION_OPENAI_URL": url}), url)
        for bad in ("http://example.com/x", "https://127.0.0.1/x", "http://127.0.0.1.evil.test/"):
            with self.assertRaises(ValueError, msg=bad):
                api_url({"COMPANION_OPENAI_URL": bad})

    def test_quota_and_missing_model_are_told_apart(self):
        quota = io.BytesIO(b'{"error": {"code": "insufficient_quota", "message": "secret"}}')
        self.assertEqual(_http_failure(429, quota).code, "quota_exceeded")
        self.assertEqual(_http_failure(429, io.BytesIO(b"busy")).code, "rate_limited")
        self.assertEqual(_http_failure(404).code, "model_not_found")


if __name__ == "__main__":
    unittest.main()
