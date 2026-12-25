"""통화의 듣기: 흐르는 16kHz PCM16에서 말의 시작과 끝을 찾고 받아 적는다(voice-server.md 2절).

서하가 스피커로 말하는 동안에는 문턱을 올려 제 목소리에 끼어드는 것을 줄이고,
받아 적은 말이 서하가 방금 한 말과 겹치면 에코로 보고 버린다.
"""

import collections
import logging
import re
import time

from .stt import FRAME_BYTES, SAMPLE_RATE, SttError, rms

FRAME_MS = 32
START_MS = 200                   # 이만큼 이어지면 말의 시작
START_SPEAKER_MS = 400           # 스피커로 서하가 말하는 중
ECHO_MARGIN = 4.0                # 스피커일 때 바닥 소음보다 12dB
END_SILENCE_MS = 700
PREROLL_MS = 300
MAX_UTTERANCE_MS = 25_000
MIN_PTT_MS = 300
ECHO_OVERLAP = 0.7
log = logging.getLogger("companion_voice.listen")


def _frames(ms):
    return max(1, round(ms / FRAME_MS))


def _bigrams(text):
    plain = re.sub(r"[\W_]+", "", text)
    return [plain[i:i + 2] for i in range(len(plain) - 1)]


def is_echo(heard, spoken):
    """heard의 글자 쌍이 서하의 최근 말에 대부분 들어 있는가. 아주 짧은 말은 가리지 않는다."""
    pairs = _bigrams(heard)
    if len(pairs) < 3:
        return False
    known = {pair for text in spoken for pair in _bigrams(text)}
    return sum(pair in known for pair in pairs) / len(pairs) >= ECHO_OVERLAP


class Listener:
    """한 통화의 듣기 상태. feed는 차례로만 부른다."""

    def __init__(self, vad):
        self.vad = vad
        self.noise = 100.0
        self._rest = b""
        self.pending = collections.deque()      # 아직 받아 적는 중인 말(말한 순서)
        self._preroll = collections.deque(maxlen=_frames(PREROLL_MS) + _frames(START_SPEAKER_MS))
        self._reset()

    def _reset(self):
        self._speech = []        # 말하는 중이면 프레임들
        self._run = 0            # 시작 전: 이어진 말 프레임, 시작 뒤: 이어진 침묵 프레임
        self.started = False
        self.echo_possible = False

    def feed(self, pcm, *, speaking=False, headphones=False, ptt=False, end=False):
        """(events, utterance) — events는 'start'|'end', utterance는 받아 적을 PCM(없으면 None)."""
        if ptt:
            return self._push_to_talk(pcm, end=end)
        data = self._rest + pcm
        cut = len(data) - len(data) % FRAME_BYTES
        self._rest = data[cut:]
        events, utterance = [], None
        guarded = speaking and not headphones
        for offset in range(0, cut, FRAME_BYTES):
            frame = data[offset:offset + FRAME_BYTES]
            level = rms(frame)
            voiced = self.vad.probability(frame) >= 0.5
            if guarded and not self.started:
                voiced = voiced and level >= self.noise * ECHO_MARGIN
            if not voiced:
                self.noise += (max(level, 30.0) - self.noise) * 0.05
            if not self.started:
                self._preroll.append(frame)
                self._run = self._run + 1 if voiced else 0
                if self._run >= _frames(START_SPEAKER_MS if guarded else START_MS):
                    keep = _frames(PREROLL_MS) + self._run
                    self._speech = list(self._preroll)[-keep:]
                    self.started, self._run = True, 0
                    self.echo_possible = guarded
                    events.append("start")
                continue
            self._speech.append(frame)
            self.echo_possible = self.echo_possible or guarded
            self._run = 0 if voiced else self._run + 1
            if self._run >= _frames(END_SILENCE_MS) or len(self._speech) >= _frames(MAX_UTTERANCE_MS):
                events.append("end")
                utterance, echo = b"".join(self._speech), self.echo_possible
                self._reset()
                self._preroll.clear()
                self.echo_possible = echo
                break            # 남은 조각은 다음 호출에서 이어진다.
        return events, utterance

    def _push_to_talk(self, pcm, *, end):
        events = []
        if not self.started:
            self._reset()
            self.started = True
            events.append("start")
        self._speech.append(pcm)
        length = sum(map(len, self._speech))
        if not end and length < SAMPLE_RATE * 2 * MAX_UTTERANCE_MS // 1000:
            return events, None
        utterance = b"".join(self._speech)
        self._reset()
        events.append("end")
        return events, utterance if len(utterance) >= SAMPLE_RATE * 2 * MIN_PTT_MS // 1000 else None


def recognize(stt, utterance, echo_possible, spoken):
    """{"text", "ms"}. 에코면 text가 비어 있다. 알아듣지 못했으면 error가 붙는다."""
    began = time.monotonic()
    result = {"type": "final", "text": ""}
    try:
        text = stt.transcribe(utterance)
    except SttError as error:
        log.warning("stt failed (%s)", error.code)
        result["error"] = error.code
    else:
        if not text:
            if stt.remote:
                result["error"] = "empty"
        elif not (echo_possible and is_echo(text, spoken)):
            result["text"] = text
    result["ms"] = int((time.monotonic() - began) * 1000)
    return result
