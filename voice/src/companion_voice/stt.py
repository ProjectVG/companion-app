"""STT와 VAD. 실제 것은 faster-whisper(Silero VAD ONNX 포함), 가짜는 모델 없이 계약을 확인한다."""

import array
import collections
import contextlib
import math

SAMPLE_RATE = 16_000
FRAME = 512                      # Silero VAD 한 번에 보는 표본 수(32ms)
FRAME_BYTES = FRAME * 2
COMPUTE_TYPES = ("int8_float16", "float16")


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


class FakeStt:
    engine = "fake"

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
