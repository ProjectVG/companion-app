"""통화에 쓰는 그래픽 메모리와 지연·받아쓰기 정확도를 잰다. 앱이 쓰는 QwenTts·WhisperStt를 그대로 부른다.

앱과 다른 GPU 프로그램을 끄고, 음성 환경의 파이썬으로 PYTHONPATH=voice/src;<faster-qwen3-tts> 를 주고 실행한다.

    python -B voice/scripts/vram_probe.py --mode both --checkpoint <체크포인트> --speaker <화자> \
        --stt-model <faster-whisper 폴더> --set <조건별 하위 폴더와 refs.json> --out <임시 폴더>

--mode tts(말하기만) | stt(듣기만) | both(통화). 모델은 읽기만 하고 결과는 --out에만 쓴다.
"""

import argparse
import json
import os
import subprocess
import sys
import threading
import time
import wave
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from cer import distance, letters  # noqa: E402

TEXTS = [
    "응, 나 여기 있어.",
    "오늘은 어떤 하루였어? 천천히 얘기해 줘.",
    "아까 비가 잠깐 왔는데, 창문 열어 두길 잘했다고 생각했어.",
    "괜찮아, 실수 좀 했다고 큰일 나진 않아. 내가 옆에 있을게.",
    "그래서 결국 어느 쪽을 고를 건데? 너무 오래 고민하면 차가 다 식어.",
]
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


class Meter:
    """nvidia-smi로 전체 사용량을 100ms마다 본다. 값은 시작 시점보다 늘어난 양(MiB)이다."""

    def __init__(self):
        self.process = subprocess.Popen(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits", "-lms", "100"],
            stdout=subprocess.PIPE, text=True, creationflags=NO_WINDOW)
        self.base = self.now = self.peak = int(self.process.stdout.readline())
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        for line in self.process.stdout:
            if line.strip().isdigit():
                self.now = int(line)
                self.peak = max(self.peak, self.now)

    def reset_peak(self):
        self.peak = self.now

    def stage(self):
        time.sleep(0.5)
        return {"resident_mb": self.now - self.base, "peak_mb": self.peak - self.base,
                "process_dedicated_mb": process_dedicated()}


def process_dedicated():
    """이 프로세스의 전용 GPU 메모리(MB). Windows 성능 카운터."""
    command = ("[int](((Get-Counter '\\GPU Process Memory(pid_%d_*)\\Dedicated Usage').CounterSamples"
               "|measure CookedValue -Sum).Sum/1MB)") % os.getpid()
    out = subprocess.run(["pwsh", "-NoProfile", "-Command", command], capture_output=True, text=True,
                         creationflags=NO_WINDOW).stdout.strip()
    return int(out) if out.isdigit() else None


def speak(tts, out, seeds=(42, 43, 44)):
    """문장마다 첫 소리까지·전체 시간을 잰다. 첫 시드의 소리만 WAV로 남긴다(스피커로 재생하지 않는다)."""
    import torch

    runs = []
    for seed in seeds:
        for index, text in enumerate(TEXTS):
            torch.manual_seed(seed)
            began, first, chunks = time.perf_counter(), None, []
            for chunk in tts.stream(text):
                first = first or time.perf_counter() - began
                chunks.append(chunk)
            total, pcm = time.perf_counter() - began, b"".join(chunks)
            runs.append({"first_s": first, "total_s": total, "audio_s": len(pcm) / 48000})
            if seed == seeds[0]:
                with wave.open(str(out / f"say-{index}.wav"), "wb") as handle:
                    handle.setparams((1, 2, 24000, 0, "NONE", ""))
                    handle.writeframes(pcm)
    firsts = sorted(run["first_s"] for run in runs)
    return {"first_chunk_p50_s": round(firsts[len(firsts) // 2], 3), "first_chunk_max_s": round(firsts[-1], 3),
            "rtf": round(sum(r["total_s"] for r in runs) / sum(r["audio_s"] for r in runs), 3),
            "audio_s": round(sum(r["audio_s"] for r in runs), 2)}


def read_pcm(path):
    """16kHz 모노 PCM16."""
    import numpy
    import soundfile
    from scipy.signal import resample_poly

    audio, rate = soundfile.read(str(path), dtype="float32", always_2d=True)
    audio = audio.mean(axis=1)
    if rate != 16000:
        audio = resample_poly(audio, 16000, rate)
    return (numpy.clip(audio, -1, 1) * 32767).astype("<i2").tobytes()


def listen(stt, root, out):
    """root/<조건>/<id>.wav를 root/refs.json의 {"refs": {id: 정답}}과 비교한다. CER은 조건별 전체 글자 기준."""
    refs = json.loads((root / "refs.json").read_text(encoding="utf-8"))["refs"]
    totals, seconds, rows = {}, [], []
    for path in sorted(root.glob("*/*.wav")):
        pcm = read_pcm(path)
        began = time.perf_counter()
        heard = stt.transcribe(pcm)
        seconds.append(time.perf_counter() - began)
        expected = letters(refs[path.stem])
        errors = distance(expected, letters(heard))
        total = totals.setdefault(path.parent.name, [0, 0, 0])
        total[0] += errors
        total[1] += len(expected)
        total[2] += errors > 0
        rows.append({"cond": path.parent.name, "id": path.stem, "errors": errors, "heard": heard})
    (out / f"heard-{root.name}.json").write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
    seconds.sort()
    return {"clips": len(rows), "p50_s": round(seconds[len(seconds) // 2], 3),
            "p95_s": round(seconds[int(len(seconds) * 0.95)], 3),
            "cer_all": round(100 * sum(t[0] for t in totals.values()) / sum(t[1] for t in totals.values()), 2),
            "cer": {name: round(100 * t[0] / t[1], 2) for name, t in sorted(totals.items())},
            "wrong_clips": {name: t[2] for name, t in sorted(totals.items())}}


class QwenAsr:
    """비교 후보. qwen_asr가 있는 환경에서만 돈다."""

    def __init__(self, model_dir):
        self.model_dir = model_dir

    def load(self, progress):
        import torch
        from qwen_asr import Qwen3ASRModel

        self._model = Qwen3ASRModel.from_pretrained(self.model_dir, dtype=torch.bfloat16, device_map="cuda:0",
                                                    attn_implementation="sdpa", max_inference_batch_size=1,
                                                    max_new_tokens=256)
        self.transcribe(b"\0\0" * 16000)

    def transcribe(self, pcm):
        import numpy

        audio = numpy.frombuffer(pcm, dtype="<i2").astype("float32") / 32768
        return self._model.transcribe(audio=(audio, 16000), language="Korean")[0].text.strip()


def whisper(args):
    from companion_voice.stt import WhisperStt

    if args.stt_device == "cuda":
        return WhisperStt(args.stt_model, compute_type=args.compute_type)

    class CpuWhisper(WhisperStt):
        def load(self, progress):
            from faster_whisper import WhisperModel

            self._model = WhisperModel(self.model_dir, device="cpu", compute_type="int8",
                                       cpu_threads=args.cpu_threads, local_files_only=True)
            self.transcribe(b"\0\0" * 16000)

    return CpuWhisper(args.stt_model)


def codec_weights(tts):
    """음성 코덱이 실제로 어떤 형식으로 올라갔는지(MB)."""
    sizes = {}
    codec = tts._model.model.model.speech_tokenizer.model
    for name, value in codec.named_parameters():
        key = f"{name.split('.')[0]} {value.dtype} {value.device.type}".replace("torch.", "")
        sizes[key] = sizes.get(key, 0) + value.numel() * value.element_size() / 2**20
    return {key: round(size, 1) for key, size in sorted(sizes.items())}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=("tts", "stt", "both"), required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--checkpoint")
    parser.add_argument("--speaker")
    parser.add_argument("--stt", choices=("whisper", "qwen-asr"), default="whisper")
    parser.add_argument("--stt-model")
    parser.add_argument("--stt-device", choices=("cuda", "cpu"), default="cuda")
    parser.add_argument("--compute-type", default="int8_float16")
    parser.add_argument("--cpu-threads", type=int, default=8)
    parser.add_argument("--set", type=Path, action="append", default=[])
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    os.environ["HF_HUB_OFFLINE"] = "1"
    sys.dont_write_bytecode = True
    sys.stdout.reconfigure(encoding="utf-8")

    meter = Meter()
    result = {"mode": args.mode, "base_used_mb": meter.base, "vram": {}}
    tts = stt = None

    def mark(name):
        result["vram"][name] = meter.stage()
        print(name, result["vram"][name], flush=True)
        meter.reset_peak()

    if args.mode != "stt":
        from companion_voice.tts import QwenTts

        tts = QwenTts(args.checkpoint, speaker=args.speaker)
        began = time.perf_counter()
        tts.load(lambda stage: None)
        result["tts_load_s"] = round(time.perf_counter() - began, 1)
        result["codec_mb"] = codec_weights(tts)
        mark("tts_loaded")
        result["say"] = speak(tts, args.out)
        mark("tts_speaking")
    if args.mode != "tts":
        stt = QwenAsr(args.stt_model) if args.stt == "qwen-asr" else whisper(args)
        began = time.perf_counter()
        stt.load(lambda stage: None)
        result["stt_load_s"] = round(time.perf_counter() - began, 1)
        mark("stt_loaded")
        result["listen"] = {root.name: listen(stt, root, args.out) for root in args.set}
        mark("stt_listening")
    if args.mode == "both":
        result["say_with_stt"] = speak(tts, args.out, seeds=(42,))
        mark("call")
    if tts:
        import torch

        result["torch_peak_reserved_mb"] = torch.cuda.max_memory_reserved() >> 20
    result["peak_mb"] = max(stage["peak_mb"] for stage in result["vram"].values())
    meter.process.kill()
    (args.out / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
