"""음성 서버 계약 시험. 가짜 TTS만 쓴다(개인 음성 모델과 GPU 없이).

    PYTHONPATH=voice/src python -m unittest discover -s voice/tests
"""

import json
import os
import struct
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

SOURCE = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(SOURCE))

from companion_voice import frames, vram  # noqa: E402
from companion_voice.server import MAX_TEXT, VoiceServer, VoiceState, max_bytes  # noqa: E402
from companion_voice.tts import MAX_SEQ_LEN, SAMPLE_RATE, FakeTts, QwenTts  # noqa: E402


def parse(data):
    out, offset = [], 0
    while offset < len(data):
        length, kind = struct.unpack_from("<IB", data, offset)
        offset += 5
        out.append((kind, data[offset:offset + length]))
        offset += length
    return out


class EndlessTts(FakeTts):
    """끝나지 않는 체크포인트."""

    def stream(self, text):
        while True:
            yield bytes(4800)


class VoiceServerTest(unittest.TestCase):
    def start(self, tts=None, phase="ready", token="t0"):
        state = VoiceState(tts or FakeTts())
        state.phase = phase
        server = VoiceServer(state, token=token)
        server.start()
        self.addCleanup(server.close)
        return server, state

    def request(self, server, path, body=None, *, token="t0", headers=None):
        request = urllib.request.Request(
            f"http://127.0.0.1:{server.port}{path}", data=None if body is None else json.dumps(body).encode(),
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json", **(headers or {})})
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as error:
            return error.code, error.read()

    def test_tts_streams_pcm_frames_then_end(self):
        server, _ = self.start()
        status, body = self.request(server, "/v1/tts", {"stream_id": "s1", "text": "안녕"})
        self.assertEqual(status, 200)
        parts = parse(body)
        self.assertEqual({kind for kind, _ in parts[:-1]}, {frames.PCM})
        kind, data = parts[-1]
        self.assertEqual(kind, frames.END)
        info = json.loads(data)
        self.assertEqual((info["chars"], info["truncated"]), (2, False))
        self.assertEqual(sum(len(d) for _, d in parts[:-1]), 24000 * 240 // 1000 * 2)

    def test_runaway_generation_is_cut(self):
        server, _ = self.start(EndlessTts())
        _, body = self.request(server, "/v1/tts", {"stream_id": "s1", "text": "가"})
        parts = parse(body)
        self.assertTrue(json.loads(parts[-1][1])["truncated"])
        self.assertEqual(sum(len(d) for _, d in parts[:-1]), max_bytes("가"))

    def test_cancel_stops_the_stream_and_next_one_works(self):
        first_sent, release = threading.Event(), threading.Event()

        class Gated(FakeTts):
            def stream(self, text):
                yield bytes(480)
                first_sent.set()
                release.wait(5)
                yield bytes(480)
                yield bytes(480)

        server, _ = self.start(Gated())
        got = {}
        thread = threading.Thread(target=lambda: got.update(
            result=self.request(server, "/v1/tts", {"stream_id": "s1", "text": "긴 문장"})))
        thread.start()
        self.assertTrue(first_sent.wait(5))
        _, body = self.request(server, "/v1/tts/cancel", {"all": True})
        self.assertEqual(json.loads(body), {"cancelled": ["s1"]})
        release.set()
        thread.join(10)
        parts = parse(got["result"][1])
        self.assertEqual(len(parts), 2)
        self.assertTrue(json.loads(parts[-1][1])["truncated"])
        _, body = self.request(server, "/v1/tts", {"stream_id": "s2", "text": "다음"})
        self.assertFalse(json.loads(parse(body)[-1][1])["truncated"])

    def test_access_guard_and_input_limits(self):
        server, _ = self.start()
        self.assertEqual(self.request(server, "/v1/health", token="x")[0], 401)
        self.assertEqual(self.request(server, "/v1/health", headers={"Origin": "http://evil.test"})[0], 403)
        self.assertEqual(self.request(server, "/v1/tts", {"stream_id": "s", "text": "가" * 121})[0], 400)
        self.assertEqual(self.request(server, "/v1/tts", {"stream_id": "s", "text": "  "})[0], 400)

    def test_not_ready_refuses_tts_but_answers_health(self):
        server, _ = self.start(phase="loading")
        self.assertEqual(self.request(server, "/v1/tts", {"stream_id": "s", "text": "가"})[0], 503)
        health = json.loads(self.request(server, "/v1/health")[1])
        self.assertEqual((health["phase"], health["stt"]), ("loading", None))

    def test_vram_tiers(self):
        self.assertEqual([vram.tier(v) for v in (5120, 5119, 3072, 3071, None)],
                         ["full", "voice", "voice", "off", "voice"])

    def test_small_local_stt_model_lowers_the_call_threshold(self):
        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(vram.full_mb(folder, "int8_float16"), vram.FULL_MB)   # model.bin이 없다
            model = Path(folder, "model.bin")
            for size, compute_type, expected in ((1_600_000_000, "int8_float16", vram.LIGHT_FULL_MB),
                                                 (1_600_000_000, "float16", vram.FULL_MB),
                                                 (3_100_000_000, "int8_float16", vram.FULL_MB)):
                with model.open("wb") as handle:
                    handle.truncate(size)
                self.assertEqual(vram.full_mb(folder, compute_type), expected, (size, compute_type))
        self.assertEqual(vram.full_mb(None, "int8_float16"), vram.FULL_MB)
        self.assertEqual([vram.tier(v, full=vram.LIGHT_FULL_MB) for v in (4096, 4095)], ["full", "voice"])


class QwenLoadTest(unittest.TestCase):
    """torch와 faster_qwen3_tts 자리에 가짜를 넣고, GPU에 무엇을 남기는지만 본다."""

    def load(self, **voice):
        codec = SimpleNamespace(encoder=object(), decoder=object())
        model = mock.MagicMock()
        model.model.model.speech_tokenizer.model = codec
        model.generate_custom_voice_streaming.return_value = []
        model.generate_voice_clone_streaming.return_value = []
        library = SimpleNamespace(FasterQwen3TTS=mock.Mock())
        library.FasterQwen3TTS.from_pretrained.return_value = model
        modules = {"torch": mock.MagicMock(), "numpy": mock.MagicMock(), "faster_qwen3_tts": library}
        with mock.patch.dict(sys.modules, modules):
            QwenTts("model", **voice).load(lambda stage: None)
        return codec, library.FasterQwen3TTS.from_pretrained.call_args.kwargs

    def test_named_speaker_drops_codec_encoder(self):
        codec, _ = self.load(speaker="si")
        self.assertIsNone(codec.encoder)
        self.assertIsNotNone(codec.decoder)

    def test_cache_holds_the_longest_sentence_the_server_allows(self):
        _, options = self.load(speaker="si")
        audio_frames = max_bytes("가" * MAX_TEXT) / 2 / SAMPLE_RATE * 12    # 코덱은 1초에 12칸
        prompt_tokens = MAX_TEXT + 32                                       # 글 토큰과 틀(넉넉히)
        self.assertEqual(options["max_seq_len"], MAX_SEQ_LEN)
        self.assertGreaterEqual(MAX_SEQ_LEN, audio_frames + prompt_tokens)

    def test_cloning_keeps_codec_encoder(self):
        codec, _ = self.load(ref_audio="ref.wav")
        self.assertIsNotNone(codec.encoder)


class ManagedRunTest(unittest.TestCase):
    def run_voice(self, *extra):
        process = subprocess.Popen(
            [sys.executable, "-B", "-m", "companion_voice", "serve", "--port", "0", "--managed",
             "--engine", "fake", *extra],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
            env={**os.environ, "PYTHONPATH": str(SOURCE)})
        self.addCleanup(lambda: process.poll() is None and process.kill())
        return process

    def test_progress_lines_then_ready_and_exit_on_stdin_close(self):
        process = self.run_voice()
        lines = []
        for line in process.stdout:
            lines.append(json.loads(line))
            if lines[-1]["event"] == "ready":
                break
        self.assertEqual([entry.get("stage", entry["event"]) for entry in lines],
                         ["listening", "tts", "warmup", "stt", "ready"])
        process.stdin.close()
        self.assertEqual(process.wait(10), 0)
        process.stdout.close()

    def test_low_vram_says_why_and_exits(self):
        process = self.run_voice("--vram-free-mb", "1000")
        output, _ = process.communicate(timeout=30)
        self.assertEqual(json.loads(output), {"event": "fatal", "code": "vram_low"})
        self.assertEqual(process.returncode, 3)


if __name__ == "__main__":
    unittest.main()
