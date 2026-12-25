"""TTS 엔진. stream(text)는 24kHz mono PCM16LE 조각을 차례로 준다.

- FakeTts: 모델 없이 계약과 립싱크를 확인하는 사인파. 글자마다 크기가 오르내린다.
- QwenTts: faster-qwen3-tts. 모델은 팩이나 사용자 폴더에 있고 저장소에 넣지 않는다.
"""

import array
import math
import time

SAMPLE_RATE = 24000
_CHUNK = SAMPLE_RATE // 10   # 100ms
# 생성 캐시를 미리 잡는 칸 수. 서버가 한 문장을 120자·32초(12Hz로 384칸)에서 끊으므로 글 토큰을 더해도 남는다.
MAX_SEQ_LEN = 768


class FakeTts:
    speaker = "fake"
    MS_PER_CHAR = 120

    def __init__(self, *, load_delay=0.0, chunk_delay=0.0):
        self.load_delay = load_delay
        self.chunk_delay = chunk_delay

    def load(self, progress):
        progress("tts")
        time.sleep(self.load_delay)
        progress("warmup")

    def stream(self, text):
        per_char = SAMPLE_RATE * self.MS_PER_CHAR // 1000
        total = per_char * max(1, len(text))
        for start in range(0, total, _CHUNK):
            samples = array.array("h")
            for i in range(start, min(start + _CHUNK, total)):
                # 음절처럼 열고 닫히는 크기
                envelope = math.sin(math.pi * (i % per_char) / per_char)
                samples.append(int(9000 * envelope * math.sin(2 * math.pi * 220 * i / SAMPLE_RATE)))
            time.sleep(self.chunk_delay)
            yield samples.tobytes()


class QwenTts:
    def __init__(self, model_dir, *, speaker=None, language="Korean", ref_audio=None, ref_text=""):
        if not speaker and not ref_audio:
            raise ValueError("speaker or ref_audio is required")
        self.model_dir = str(model_dir)
        self.speaker = speaker or "clone"
        self.language = language
        self.ref_audio = str(ref_audio) if ref_audio else None
        self.ref_text = ref_text
        self._model = None

    def load(self, progress):
        # 진행 줄 사이가 무진행 시한(240초)을 넘지 않게 나눈다. 디스크 캐시가 식으면 라이브러리 읽기만으로도 오래 걸린다.
        progress("import")
        import torch
        from faster_qwen3_tts import FasterQwen3TTS

        progress("tts")
        self._model = FasterQwen3TTS.from_pretrained(
            self.model_dir, device="cuda", dtype=torch.bfloat16, attn_implementation="sdpa", max_seq_len=MAX_SEQ_LEN)
        if not self.ref_audio:
            # 음성 코덱의 encoder는 참조 음성을 토큰으로 바꿀 때만 쓴다. 화자 이름으로 말하면 내려 GPU 메모리를 돌려준다.
            self._model.model.model.speech_tokenizer.model.encoder = None
            torch.cuda.empty_cache()
        progress("warmup")
        self._model.warmup()
        for _ in self.stream("안녕."):
            pass

    def stream(self, text):
        import numpy

        if self.ref_audio:
            chunks = self._model.generate_voice_clone_streaming(
                text=text, language=self.language, ref_audio=self.ref_audio, ref_text=self.ref_text, chunk_size=4)
        else:
            chunks = self._model.generate_custom_voice_streaming(
                text=text, speaker=self.speaker, language=self.language, chunk_size=4)
        for audio, sample_rate, _timing in chunks:
            if sample_rate != SAMPLE_RATE:
                raise RuntimeError("unexpected_sample_rate")
            yield (numpy.clip(audio, -1.0, 1.0) * 32767).astype("<i2").tobytes()
