"""듣기: 말 끝 찾기, 누르고 말하기, 에코 거르기, /v1/listen 계약. 모델 없이 가짜 VAD·STT로 확인한다."""

import array
import base64
import json
import threading
import unittest
import urllib.error
import urllib.request

from companion_voice.listen import Listener, is_echo
from companion_voice.server import VoiceServer, VoiceState
from companion_voice.stt import FakeStt, FakeVad
from companion_voice.tts import FakeTts


def tone(ms, level=4000):
    return array.array("h", [level, -level] * (16 * ms // 2)).tobytes()


def silence(ms):
    return b"\0\0" * (16 * ms)


def run(listener, pcm, **flags):
    """100ms씩 흘려 보낸다."""
    events, utterances = [], []
    for start in range(0, len(pcm), 3200):
        found, utterance = listener.feed(pcm[start:start + 3200], **flags)
        events += found
        if utterance:
            utterances.append(utterance)
    return events, utterances


class ListenerTest(unittest.TestCase):
    def test_finds_one_utterance_with_preroll(self):
        events, utterances = run(Listener(FakeVad()), silence(500) + tone(1000) + silence(1000))
        self.assertEqual(events, ["start", "end"])
        self.assertGreater(len(utterances[0]), len(tone(1000)))

    def test_short_noise_is_not_speech(self):
        events, _ = run(Listener(FakeVad()), silence(500) + tone(100) + silence(1000))
        self.assertEqual(events, [])

    def test_speaker_echo_needs_longer_and_louder_voice(self):
        burst = silence(500) + tone(300) + silence(1000)
        self.assertEqual(run(Listener(FakeVad()), burst, speaking=True)[0], [])
        self.assertEqual(run(Listener(FakeVad()), burst, speaking=True, headphones=True)[0], ["start", "end"])
        loud = silence(500) + tone(600) + silence(1000)
        self.assertEqual(run(Listener(FakeVad()), loud, speaking=True)[0], ["start", "end"])

    def test_push_to_talk_ends_on_release_and_ignores_a_tap(self):
        listener = Listener(FakeVad())
        self.assertEqual(listener.feed(tone(200), ptt=True), (["start"], None))
        events, utterance = listener.feed(tone(200), ptt=True, end=True)
        self.assertEqual((events, len(utterance)), (["end"], len(tone(400))))
        self.assertIsNone(listener.feed(tone(100), ptt=True, end=True)[1])

    def test_echo_of_recent_words_is_recognized(self):
        spoken = ["오늘은 가게에 손님이 많았어."]
        self.assertTrue(is_echo("가게에 손님이 많았어", spoken))
        self.assertFalse(is_echo("나는 오늘 비를 맞았어", spoken))
        self.assertFalse(is_echo("응", spoken))


class ListenServerTest(unittest.TestCase):
    def setUp(self):
        self.state = VoiceState(FakeTts(), stt=FakeStt(text="가게에 손님이 많았어"), tier="full")
        self.state.phase = "ready"
        self.server = VoiceServer(self.state, token="t")
        self.server.start()
        self.addCleanup(self.server.close)

    def post(self, path, body):
        request = urllib.request.Request(
            f"http://127.0.0.1:{self.server.port}{path}", data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json", "Authorization": "Bearer t"})
        try:
            with urllib.request.urlopen(request, timeout=5) as response:
                return response.status, json.loads(response.read())
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read())

    def say(self, **flags):
        events = []
        pcm = silence(500) + tone(800) + silence(1000)
        for start in range(0, len(pcm), 3200):
            status, body = self.post("/v1/listen", {
                "session": "s-1", "pcm": base64.b64encode(pcm[start:start + 3200]).decode(), **flags})
            self.assertEqual(status, 200)
            events += body["events"]
        return events

    def test_returns_vad_and_final_text(self):
        events = self.say()
        self.assertEqual([e.get("state", e.get("text")) for e in events],
                         ["start", "end", "가게에 손님이 많았어"])
        self.assertEqual(self.post("/v1/listen/close", {"session": "s-1"})[0], 200)
        self.assertEqual(self.state.listeners, {})

    def test_own_voice_through_the_speaker_is_dropped(self):
        self.state.spoken.append("오늘은 가게에 손님이 많았어.")
        self.assertEqual(self.say(speaking=True)[-1]["text"], "")

    def test_rejects_bad_input_and_missing_stt(self):
        self.assertEqual(self.post("/v1/listen", {"session": "s", "pcm": "!!"})[0], 400)
        self.assertEqual(self.post("/v1/listen", {"session": "s", "pcm": "", "speaking": 1})[0], 400)
        self.state.stt = None
        self.assertEqual(self.post("/v1/listen", {"session": "s", "pcm": ""})[0], 503)


if __name__ == "__main__":
    unittest.main()
