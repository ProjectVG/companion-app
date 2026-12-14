"""검색 모델 준비(E10). 가짜 원본·가짜 변환기만 쓴다. 내려받기와 torch는 부르지 않는다."""
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import support  # noqa: F401
from companion_engine import model_fetch
from companion_engine.model_fetch import DEFAULT_PLAN, EMBEDDER, RERANKER, FetchError, fetch
from companion_engine.search_models import DEFAULT_BACKEND, PRECISIONS

SRC = Path(__file__).resolve().parents[1] / "src"


class FakeSource:
    def __init__(self, cached=(), fail=None):
        self._cached, self.fail, self.downloaded = set(cached), fail, []

    def cached(self, model):
        return f"cache/{model.name}" if model.name in self._cached else None

    def size(self, model):
        return 100

    def download(self, model, cache_dir):
        if self.fail:
            raise self.fail
        blobs = Path(cache_dir) / model.name / "blobs"
        blobs.mkdir(parents=True)
        (blobs / "weights").write_bytes(b"x" * 100)
        self.downloaded.append(model.name)
        return str(blobs)


def fake_convert(model, source_dir, out, precision):
    folder = out / f"{model.name}-{precision}"
    folder.mkdir()
    (folder / "model.onnx").write_bytes(b"m")
    (folder / "tokenizer.json").write_bytes(b"t")


class FetchTest(unittest.TestCase):
    def setUp(self):
        self.dest = Path(tempfile.mkdtemp(prefix="models-test-"))
        self.addCleanup(shutil.rmtree, self.dest, ignore_errors=True)
        self.lines = []
        free = mock.patch.object(model_fetch.shutil, "disk_usage",
                                 return_value=shutil._ntuple_diskusage(10**12, 0, 10**12))
        free.start()
        self.addCleanup(free.stop)

    def run_fetch(self, source, download=False, convert=fake_convert):
        fetch(self.dest, download, self.lines.append, source=source, convert=convert, poll_seconds=0.01)

    def test_default_plan_matches_default_backend(self):
        self.assertEqual(tuple(p for _, p in DEFAULT_PLAN), PRECISIONS[DEFAULT_BACKEND])

    def test_cached_originals_are_converted_without_download(self):
        source = FakeSource(cached={EMBEDDER.name, RERANKER.name})
        self.run_fetch(source)
        self.assertEqual(source.downloaded, [])
        self.assertTrue(model_fetch.ready(self.dest, "bge-m3", "int8"))
        self.assertTrue(model_fetch.ready(self.dest, "bge-reranker-v2-m3", "fp32"))
        self.assertEqual([(line["model"], line["step"], line["steps"]) for line in self.lines],
                         [("bge-m3", 1, 2), ("bge-reranker-v2-m3", 2, 2)])

    def test_missing_original_needs_permission(self):
        with self.assertRaises(FetchError) as raised:
            self.run_fetch(FakeSource(cached={EMBEDDER.name}))
        self.assertEqual(raised.exception.code, "not_cached")

    def test_download_reports_bytes_and_removes_originals(self):
        source = FakeSource(cached={EMBEDDER.name})
        self.run_fetch(source, download=True)
        self.assertEqual(source.downloaded, [RERANKER.name])
        downloads = [line for line in self.lines if line["stage"] == "download"]
        self.assertEqual((downloads[0]["done"], downloads[-1]["done"], downloads[-1]["total"]), (0, 100, 100))
        self.assertFalse((self.dest / ".source").exists())

    def test_network_failure_keeps_partial_download(self):
        (self.dest / ".source").mkdir()
        with self.assertRaises(FetchError) as raised:
            self.run_fetch(FakeSource(fail=ConnectionError("x")), download=True)
        self.assertEqual(raised.exception.code, "network")
        self.assertTrue((self.dest / ".source").exists())

    def test_disk_full(self):
        model_fetch.shutil.disk_usage.return_value = shutil._ntuple_diskusage(10, 10, 0)
        for download in (False, True):
            with self.assertRaises(FetchError) as raised:
                self.run_fetch(FakeSource(cached=set() if download else {EMBEDDER.name, RERANKER.name}),
                               download=download)
            self.assertEqual(raised.exception.code, "disk_full")

    def test_finished_models_are_skipped(self):
        for model, precision in DEFAULT_PLAN:
            fake_convert(model, "", self.dest, precision)
        self.run_fetch(FakeSource(), convert=None)
        self.assertEqual(self.lines, [])

    def test_missing_packages(self):
        def convert(*args):
            raise ImportError("torch")
        with self.assertRaises(FetchError) as raised:
            self.run_fetch(FakeSource(cached={EMBEDDER.name, RERANKER.name}), convert=convert)
        self.assertEqual(raised.exception.code, "missing_packages")

    def test_command_prints_only_json_lines(self):
        for model, precision in DEFAULT_PLAN:
            fake_convert(model, "", self.dest, precision)
        done = subprocess.run(
            [sys.executable, "-B", "-m", "companion_engine", "fetch-models", "--dest", str(self.dest)],
            env={**__import__("os").environ, "PYTHONPATH": str(SRC), "PYTHONUTF8": "1"},
            capture_output=True, encoding="utf-8", timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual([json.loads(line) for line in done.stdout.splitlines()], [{"event": "done"}])


if __name__ == "__main__":
    unittest.main()
