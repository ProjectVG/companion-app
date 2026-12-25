"""OpenAI 듣기. 가짜 전송만 쓰고 실제 API는 부르지 않는다.

    PYTHONPATH=voice/src python -m unittest discover -s voice/tests
"""

import base64
import io
import json
import logging
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
import wave
from pathlib import Path
from unittest import mock

SOURCE = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(SOURCE))

from companion_voice import __main__ as cli, vram  # noqa: E402
from companion_voice.listen import recognize  # noqa: E402
from companion_voice.server import VoiceServer, VoiceState  # noqa: E402
from companion_voice.stt import FakeStt, OpenAiStt, SttError  # noqa: E402
from companion_voice.tts import FakeTts  # noqa: E402

KEY = "sk-test-SECRET123"
PCM = b"\x10\x00" * 16000


def answer(status=200, payload=b'{"text": " \\uc548\\ub155 "}', raises=None):
    calls = []

    def send(url, headers, body, timeout):
        calls.append((url, headers, body, timeout))
        if raises:
            raise raises
        return status, payload

    return send, calls


class OpenAiSttTest(unittest.TestCase):
    def test_sends_wav_and_korean_and_returns_text(self):
        send, calls = answer()
        self.assertEqual(OpenAiStt(KEY, send=send).transcribe(PCM), "안녕")
        url, headers, body, timeout = calls[0]
        self.assertEqual(url, "https://api.openai.com/v1/audio/transcriptions")
        self.assertEqual(headers["Authorization"], f"Bearer {KEY}")
        self.assertIn(b'name="model"\r\n\r\ngpt-transcribe\r\n', body)
        self.assertIn(b'name="languages[]"\r\n\r\nko\r\n', body)
        self.assertNotIn(b'name="language"', body)
        self.assertEqual(timeout, 8.0)
        audio = body[body.index(b"RIFF"):body.rindex(b"\r\n--")]
        with wave.open(io.BytesIO(audio), "rb") as handle:
            self.assertEqual((handle.getframerate(), handle.getnchannels(), handle.readframes(handle.getnframes())),
                             (16000, 1, PCM))

    def test_failures_are_told_apart_without_the_key(self):
        cases = [
            ({"raises": TimeoutError()}, "network"),
            ({"raises": urllib.error.URLError("down")}, "network"),
            ({"status": 401}, "key"),
            ({"status": 429}, "limit"),
            ({"status": 500}, "failed"),
            ({"payload": b"not json"}, "failed"),
            ({"raises": ValueError(f"Invalid header value b'Bearer {KEY}'")}, "failed"),
        ]
        for options, code in cases:
            with self.subTest(code=code, options=options):
                stt = OpenAiStt(KEY, send=answer(**options)[0])
                with self.assertLogs("companion_voice.listen", logging.WARNING) as logs:
                    result = recognize(stt, PCM, False, [])
                self.assertEqual((result["text"], result["error"]), ("", code))
                self.assertNotIn(KEY, json.dumps(result) + "".join(logs.output))
                with self.assertRaises(SttError) as raised:
                    stt.transcribe(PCM)
                self.assertNotIn(KEY, str(raised.exception))
                self.assertIsNone(raised.exception.__cause__)

    def test_empty_answer_is_reported_but_echo_is_not(self):
        self.assertEqual(recognize(OpenAiStt(KEY, send=answer(payload=b'{"text": ""}')[0]), PCM, False, [])["error"],
                         "empty")
        send, _ = answer(payload=json.dumps({"text": "오늘은 어땠어"}).encode())
        echoed = recognize(OpenAiStt(KEY, send=send), PCM, True, ["오늘은 어땠어?"])
        self.assertEqual(echoed["text"], "")
        self.assertNotIn("error", echoed)


class SlowStt(FakeStt):
    """밖에 보내는 듣기. release할 때까지 답하지 않는다."""

    remote = True

    def __init__(self):
        super().__init__()
        self.release = threading.Event()
        self.count = 0

    def transcribe(self, pcm):
        self.count += 1
        number = self.count
        if number == 1:
            self.release.wait(5)
        return f"말 {number}"


class DeferredListenTest(unittest.TestCase):
    def setUp(self):
        self.stt = SlowStt()
        self.state = VoiceState(FakeTts(), stt=self.stt, tier="full")
        self.addCleanup(self.state.remote.shutdown)
        self.addCleanup(self.stt.release.set)

    def say(self):
        return self.state.listen("c", PCM, ptt=True, end=True)

    def finals(self, events):
        return [event["text"] for event in events if event["type"] == "final"]

    def test_listening_goes_on_and_results_keep_spoken_order(self):
        began = time.monotonic()
        first = self.say()
        second = self.say()
        self.assertLess(time.monotonic() - began, 2)
        self.assertEqual(first[-1], {"type": "pending"})
        # 둘째가 먼저 끝나도 첫째보다 앞서 주지 않는다.
        for _ in range(100):
            if self.state.listeners["c"].pending[1].done():
                break
            time.sleep(0.01)
        polled = self.state.listen("c", b"", ptt=True)
        self.assertEqual((self.finals(second), self.finals(polled), polled), ([], [], [{"type": "pending"}]))
        self.stt.release.set()
        for future in list(self.state.listeners["c"].pending):
            future.result(5)
        self.assertEqual(self.finals(self.state.listen("c", b"", ptt=True)), ["말 1", "말 2"])
        self.assertEqual(self.state.listen("c", b"", ptt=True), [])


class ListenBodyTest(unittest.TestCase):
    def test_accepts_two_seconds_of_audio_at_once(self):
        state = VoiceState(FakeTts(), stt=FakeStt(), tier="full")
        state.phase = "ready"
        server = VoiceServer(state)
        server.start()
        self.addCleanup(server.close)
        body = json.dumps({"session": "c", "pcm": base64.b64encode(bytes(64_000)).decode()}).encode()
        request = urllib.request.Request(f"http://127.0.0.1:{server.port}/v1/listen", data=body,
                                         headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=5) as response:
            self.assertEqual(response.status, 200)


class SetupTest(unittest.TestCase):
    def test_remote_listening_needs_only_voice_memory(self):
        self.assertEqual(vram.tier(3072, local_stt=False), "full")
        self.assertEqual(vram.tier(3071, local_stt=False), "off")
        self.assertEqual(vram.tier(3072), "voice")

    def test_key_comes_from_environment_and_leaves_it(self):
        args = cli._parser().parse_args(["serve", "--stt", "openai"])
        with mock.patch.dict(cli.os.environ, {"OPENAI_API_KEY": KEY}):
            self.assertIsInstance(cli._build_stt(args, "full"), OpenAiStt)
            self.assertNotIn("OPENAI_API_KEY", cli.os.environ)
            self.assertIsNone(cli._build_stt(args, "full"))


if __name__ == "__main__":
    unittest.main()
