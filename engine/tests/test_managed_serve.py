"""앱이 관리하는 실행(E3)과 세션 epoch·SSE tail(E16, E15의 SSE 부분). 모의 응답과 루프백만 쓴다."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from http.client import HTTPConnection
from pathlib import Path
from queue import Queue

import support
from companion_engine.server import CompanionServer

SRC = Path(__file__).resolve().parents[1] / "src"
TOKEN = "test-token-not-real"


class ManagedServeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="managed-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        env = dict(os.environ, PYTHONPATH=str(SRC), COMPANION_TOKEN=TOKEN, PYTHONUTF8="1")
        self.process = subprocess.Popen(
            [sys.executable, "-B", "-m", "companion_engine", "serve", "--port", "0",
             "--managed", "--app-version", "9.9.9-test", "--responder", "echo",
             "--data-dir", str(self.tmp)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            env=env, encoding="utf-8")
        self.addCleanup(self._stop)
        self.lines = Queue()
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()

    def _read(self):
        for line in self.process.stdout:
            self.lines.put(line.rstrip("\n"))
        self.lines.put(None)

    def _stop(self):
        if self.process.poll() is None:
            self.process.kill()
        self.process.wait(10)
        self.reader.join(10)
        for pipe in (self.process.stdin, self.process.stdout):
            if pipe and not pipe.closed:
                pipe.close()

    def event(self):
        line = self.lines.get(timeout=30)
        self.assertIsNotNone(line, "엔진이 예상보다 먼저 stdout을 닫았다")
        return json.loads(line)

    def start(self):
        listening = self.event()
        self.assertEqual(listening["event"], "listening")
        self.assertEqual(self.event(), {"event": "ready"})
        return listening["port"]

    def health(self, port):
        connection = HTTPConnection("127.0.0.1", port, timeout=5)
        try:
            connection.request("GET", "/v1/health",
                               headers={"Authorization": "Bearer " + TOKEN})
            response = connection.getresponse()
            self.assertEqual(response.status, 200)
            return json.load(response)
        finally:
            connection.close()

    def test_announces_port_and_ready_then_exits_when_stdin_closes(self):
        port = self.start()
        self.assertGreater(port, 0)
        health = self.health(port)
        self.assertTrue(health["ok"])
        self.assertRegex(health["session_epoch"], r"^[0-9a-f]{32}$")
        # 들어온 내용은 무시하고 계속 실행한다.
        self.process.stdin.write("noise\n")
        self.process.stdin.flush()
        self.assertEqual(self.health(port)["session_epoch"], health["session_epoch"])
        self.assertIsNone(self.process.poll())
        self.process.stdin.close()
        self.assertEqual(self.process.wait(10), 0)
        self.assertIsNone(self.lines.get(timeout=5))  # JSON 줄 밖의 stdout 출력은 없다.
        self.assertTrue((self.tmp / "characters" / "liria" / "companion.sqlite3").exists())


class SessionEpochTest(support.CompanionTestCase):
    def test_epoch_changes_on_wipe_and_restart(self):
        first = self.app.health()["session_epoch"]
        self.assertEqual(self.app.health()["session_epoch"], first)
        self.control("data.wipe", confirm="DELETE_ALL")
        wiped = self.app.health()["session_epoch"]
        self.assertNotEqual(wiped, first)
        self.restart()
        self.assertNotIn(self.app.health()["session_epoch"], (first, wiped))

    def test_wait_ready_reports_warmup(self):
        self.assertTrue(self.app.wait_ready(0))
        release = threading.Event()
        self.app.start_warmup(lambda: release.wait(5))
        self.assertFalse(self.app.wait_ready(0))
        release.set()
        self.assertTrue(self.app.wait_ready(3))


class StreamTailTest(support.CompanionTestCase):
    def setUp(self):
        super().setUp()
        for index in range(5):
            self.say(f"말 {index}")
        self.server = CompanionServer(self.app, port=0, tick_seconds=3600)
        serving = threading.Thread(target=self.server.httpd.serve_forever, daemon=True)
        serving.start()
        self.addCleanup(self.server.httpd.server_close)
        self.addCleanup(self.server.httpd.shutdown)
        self.addCleanup(self.server.httpd.stopping.set)

    def first_page(self, query="", last_event_id=None):
        connection = HTTPConnection("127.0.0.1", self.server.httpd.server_address[1], timeout=5)
        try:
            headers = {} if last_event_id is None else {"Last-Event-ID": str(last_event_id)}
            connection.request("GET", "/v1/events" + query, headers=headers)
            response = connection.getresponse()
            if response.status != 200:
                return response.status, None
            while True:
                line = response.readline().decode("utf-8")
                if line.startswith("data: "):
                    return response.status, [e["seq"] for e in json.loads(line[6:])["events"]]
        finally:
            connection.close()

    def test_tail_starts_at_the_last_events(self):
        self.assertEqual(self.first_page("?tail=2"), (200, [4, 5]))
        self.assertEqual(self.first_page("?tail=300"), (200, [1, 2, 3, 4, 5]))

    def test_last_event_id_wins_over_tail(self):
        self.assertEqual(self.first_page("?tail=1", last_event_id=2), (200, [3, 4, 5]))

    def test_bad_tail_is_rejected(self):
        for query in ("?tail=-1", "?tail=x"):
            self.assertEqual(self.first_page(query)[0], 400, query)


if __name__ == "__main__":
    unittest.main()
