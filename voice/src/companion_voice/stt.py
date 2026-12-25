"""STT와 VAD. 가짜는 모델 없이 계약을 확인한다.

- WhisperStt: 이 PC의 GPU에서 faster-whisper.
- OpenAiStt: 잘라 낸 말 구간만 OpenAI로 보낸다. VAD(faster-whisper의 Silero ONNX, CPU)는 이 PC에서 돈다.
"""

import array
import collections
import contextlib
import http.client
import io
import json
import math
import urllib.error
import urllib.request
import uuid
import wave

SAMPLE_RATE = 16_000
FRAME = 512                      # Silero VAD 한 번에 보는 표본 수(32ms)
FRAME_BYTES = FRAME * 2
COMPUTE_TYPES = ("int8_float16", "float16")
OPENAI_URL = "https://api.openai.com/v1/audio/transcriptions"
OPENAI_MODEL = "gpt-transcribe"
OPENAI_TIMEOUT_SECONDS = 8.0


def rms(frame: bytes) -> float:
    samples = array.array("h", frame)
    return math.sqrt(sum(s * s for s in samples) / len(samples)) if samples else 0.0


class FakeVad:
    """크기만 본다."""

    def reset(self):
        pass

    def probability(self, frame: bytes) -> float:
        return 1.0 if rms(frame) > 500 else 0.0


class SileroVad:
    """faster-whisper에 들어 있는 Silero VAD. 흐르는 입력이라 앞 1초를 함께 넣고 마지막 값을 쓴다."""

    WINDOW = 31                  # 프레임 수(약 1초)

    def __init__(self):
        from faster_whisper.vad import get_vad_model

        self._model = get_vad_model()
        self.reset()

    def reset(self):
        self._history = collections.deque([b"\0" * FRAME_BYTES] * self.WINDOW, maxlen=self.WINDOW)

    def probability(self, frame: bytes) -> float:
        import numpy

        self._history.append(frame)
        audio = numpy.frombuffer(b"".join(self._history), dtype="<i2").astype("float32") / 32768
        return float(self._model(audio).reshape(-1)[-1])


class SttError(Exception):
    """code: key | limit | network | failed. 키와 말한 내용은 담지 않는다."""

    def __init__(self, code):
        super().__init__(code)
        self.code = code


class FakeStt:
    engine = "fake"
    remote = False

    def __init__(self, *, text="오늘 뭐 했어?"):
        self.text = text
        self.compute_type = "none"

    def load(self, progress):
        progress("stt")

    def vad(self):
        return FakeVad()

    def transcribe(self, pcm: bytes) -> str:
        return self.text


class WhisperStt:
    engine = "whisper"
    remote = False

    def __init__(self, model_dir, *, compute_type="int8_float16", language="ko"):
        if compute_type not in COMPUTE_TYPES:
            raise ValueError("unknown compute type")
        self.model_dir = str(model_dir)
        self.compute_type = compute_type
        self.language = language
        self._model = None

    def load(self, progress):
        progress("stt")
        # Windows: ctranslate2가 쓰는 CUDA DLL(cublas64_12 등)은 torch를 먼저 불러야 찾는다.
        with contextlib.suppress(ImportError):
            import torch  # noqa: F401
        from faster_whisper import WhisperModel

        self._model = WhisperModel(self.model_dir, device="cuda", compute_type=self.compute_type,
                                   local_files_only=True)
        self.transcribe(b"\0\0" * SAMPLE_RATE)      # 첫 호출 준비
        SileroVad().probability(b"\0" * FRAME_BYTES)    # 첫 말에서 VAD를 읽지 않게

    def vad(self):
        return SileroVad()

    def transcribe(self, pcm: bytes) -> str:
        import numpy

        audio = numpy.frombuffer(pcm, dtype="<i2").astype("float32") / 32768
        segments, _ = self._model.transcribe(
            audio, language=self.language, beam_size=5, condition_on_previous_text=False,
            without_timestamps=True)
        # 말이 아닌 소리에 지어낸 구간은 버린다.
        return " ".join(s.text.strip() for s in segments
                        if not (s.no_speech_prob > 0.6 and s.avg_logprob < -1.0)).strip()


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """리다이렉트를 따라가면 키 헤더가 다른 호스트로 갈 수 있으므로 막는다."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def _send(url, headers, body, timeout):
    """(HTTP 상태, 본문)을 돌려준다."""
    request = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with _OPENER.open(request, timeout=timeout) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        error.close()
        return error.code, b""


def wav_bytes(pcm: bytes) -> bytes:
    """메모리에서만 만든다. 녹음을 디스크에 남기지 않는다."""
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setparams((1, 2, SAMPLE_RATE, 0, "NONE", ""))
        handle.writeframes(pcm)
    return buffer.getvalue()


def _multipart(fields, audio, boundary):
    parts = [f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
             for name, value in fields]
    parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="speech.wav"\r\n'
                 'Content-Type: audio/wav\r\n\r\n'.encode())
    parts.append(audio + f"\r\n--{boundary}--\r\n".encode())
    return b"".join(parts)


class OpenAiStt:
    engine = "openai"
    remote = True        # 오래 걸릴 수 있어 서버가 듣기를 막지 않고 따로 돌린다.
    compute_type = "none"

    def __init__(self, api_key, *, language="ko", timeout=OPENAI_TIMEOUT_SECONDS, send=_send):
        if not api_key:
            raise ValueError("api key is required")
        self._key = api_key
        self.language = language
        self.timeout = timeout
        self._send = send

    def load(self, progress):
        progress("stt")
        SileroVad().probability(b"\0" * FRAME_BYTES)     # 첫 말에서 VAD를 읽지 않게

    def vad(self):
        return SileroVad()

    def transcribe(self, pcm: bytes) -> str:
        boundary = uuid.uuid4().hex
        body = _multipart([("model", OPENAI_MODEL), ("languages[]", self.language)], wav_bytes(pcm), boundary)
        headers = {"Authorization": f"Bearer {self._key}",
                   "Content-Type": f"multipart/form-data; boundary={boundary}"}
        # 예외를 이어 붙이지 않는다(from None). 원래 예외에 키 헤더나 응답 원문이 있을 수 있다.
        try:
            status, payload = self._send(OPENAI_URL, headers, body, self.timeout)
        except (OSError, http.client.HTTPException):    # 시간 초과와 URLError도 OSError다.
            raise SttError("network") from None
        except Exception:  # noqa: BLE001 - 잘못된 키 글자 등
            raise SttError("failed") from None
        if status != 200:
            raise SttError({401: "key", 403: "key", 429: "limit"}.get(status, "failed")) from None
        try:
            text = json.loads(payload)["text"]
            return text.strip()
        except (ValueError, KeyError, TypeError, AttributeError):
            raise SttError("failed") from None
