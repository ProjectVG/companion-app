"""R0 음성 실측: 미세학습 체크포인트의 스트리밍 로드·첫 청크 지연과 faster-whisper 동시 상주 VRAM.

Warfarin의 fast 환경으로 실행한다. 그 저장소는 읽기만 하고 아무것도 쓰거나 설치하지 않는다.

    $env:PYTHONPATH = '<Warfarin>\\third_party\\faster-qwen3-tts'
    & '<Warfarin>\\envs\\fast\\Scripts\\python.exe' -B voice/scripts/r0_probe.py --repo <Warfarin> --out <임시 폴더>

결과 JSON과 들어 볼 WAV는 --out에만 쓴다. 음성·모델은 저장소에 커밋하지 않는다.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--repo", required=True, type=Path)
parser.add_argument("--out", required=True, type=Path)
parser.add_argument("--checkpoint", default="outputs/tts/si/si-clean-full/checkpoint-epoch-10")
parser.add_argument("--whisper", default="pretrained/stt/faster-whisper-large-v3")
parser.add_argument("--compute-type", default="float16")
parser.add_argument("--speaker", default="si")
args = parser.parse_args()
args.out.mkdir(parents=True, exist_ok=True)

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["HF_HOME"] = str(args.out / "hf-home")
sys.dont_write_bytecode = True

TEXTS = [
    "응, 나 여기 있어.",
    "오늘은 어떤 하루였어? 천천히 얘기해 줘.",
    "아까 비가 잠깐 왔는데, 창문 열어 두길 잘했다고 생각했어.",
    "괜찮아, 실수 좀 했다고 큰일 나진 않아. 내가 옆에 있을게.",
    "그래서 결국 어느 쪽을 고를 건데? 너무 오래 고민하면 차가 다 식어.",
]


def smi():
    out = subprocess.run(["nvidia-smi", "--query-gpu=memory.used,memory.total",
                          "--format=csv,noheader,nounits"], capture_output=True, text=True).stdout
    used, total = (int(part) for part in out.split(","))
    return {"used_mb": used, "total_mb": total}


def process_gpu():
    """이 프로세스의 전용·공유 GPU 메모리(MB). 전용이 모자라면 Windows는 공유로 넘긴다."""
    command = ("$s=(Get-Counter '\\GPU Process Memory(pid_%d_*)\\Dedicated Usage',"
               "'\\GPU Process Memory(pid_%d_*)\\Shared Usage').CounterSamples;"
               "'{0} {1}' -f [int](($s|?{$_.Path -like '*dedicated*'}|measure CookedValue -Sum).Sum/1MB),"
               "[int](($s|?{$_.Path -like '*shared*'}|measure CookedValue -Sum).Sum/1MB)") % (os.getpid(), os.getpid())
    out = subprocess.run(["pwsh", "-NoProfile", "-Command", command], capture_output=True, text=True).stdout.split()
    return {"dedicated_mb": int(out[0]), "shared_mb": int(out[1])} if len(out) == 2 else None


result = {"checkpoint": args.checkpoint, "compute_type": args.compute_type, "vram": {}}


def mark(label):
    result["vram"][label] = {**smi(), "process": process_gpu()}
    print(label, result["vram"][label], flush=True)


mark("baseline")

import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402
import torch  # noqa: E402
from faster_qwen3_tts import FasterQwen3TTS  # noqa: E402
import faster_qwen3_tts  # noqa: E402

result["versions"] = {"torch": torch.__version__, "gpu": torch.cuda.get_device_name(0),
                      "faster_qwen3_tts_from_pythonpath": "third_party" in faster_qwen3_tts.__file__}

started = time.perf_counter()
model = FasterQwen3TTS.from_pretrained(str(args.repo / args.checkpoint), device="cuda", dtype=torch.bfloat16,
                                       attn_implementation="sdpa", max_seq_len=2048, local_files_only=True)
result["tts_load_s"] = round(time.perf_counter() - started, 2)
started = time.perf_counter()
model.warmup()


def stream(text, chunk_size=4, stop_after=None):
    torch.cuda.synchronize()
    begin = time.perf_counter()
    pieces, first, rate = [], None, 24000
    generator = model.generate_custom_voice_streaming(text=text, speaker=args.speaker, language="Korean",
                                                      chunk_size=chunk_size, max_new_tokens=1024)
    for audio, rate, _ in generator:
        if first is None:
            first = time.perf_counter() - begin
        pieces.append(np.asarray(audio, dtype=np.float32).reshape(-1))
        if stop_after and len(pieces) >= stop_after:
            generator.close()
            break
    total = time.perf_counter() - begin
    wave = np.concatenate(pieces)
    return {"first_chunk_s": round(first, 3), "total_s": round(total, 3),
            "audio_s": round(len(wave) / rate, 2), "chunks": len(pieces)}, wave, rate


stream(TEXTS[0])  # 첫 생성의 일회성 비용은 지연 측정에서 뺀다.
result["tts_warmup_s"] = round(time.perf_counter() - started, 2)
mark("tts_ready")


def measure(label):
    runs, waves = [], []
    for repeat in range(3):
        for index, text in enumerate(TEXTS):
            torch.manual_seed(42 + repeat)
            row, wave, rate = stream(text)
            runs.append({"text": index, "chars": len(text), **row})
            if repeat == 0:
                sf.write(args.out / f"{label}-{index}.wav", wave, rate, subtype="PCM_16")
                waves.append((wave, rate))
    first = sorted(run["first_chunk_s"] for run in runs)
    rtf = [run["total_s"] / run["audio_s"] for run in runs]
    result[label] = {"first_chunk_p50_s": first[len(first) // 2], "first_chunk_max_s": first[-1],
                     "rtf_mean": round(sum(rtf) / len(rtf), 3),
                     "longest_s_per_char": round(max(r["audio_s"] / r["chars"] for r in runs), 3), "runs": runs}
    print(label, {k: v for k, v in result[label].items() if k != "runs"}, flush=True)
    return waves


waves = measure("tts_alone")
result["vram"]["tts_torch_reserved_mb"] = torch.cuda.memory_reserved() >> 20

# 취소 뒤 다음 생성이 정상인지(voice-server.md 5절 4).
cancelled, _, _ = stream(TEXTS[3], stop_after=2)
after, wave, rate = stream(TEXTS[1])
sf.write(args.out / "after-cancel.wav", wave, rate, subtype="PCM_16")
result["cancel"] = {"cancelled": cancelled, "next": after}

from faster_whisper import WhisperModel  # noqa: E402

started = time.perf_counter()
whisper = WhisperModel(str(args.repo / args.whisper), device="cuda", compute_type=args.compute_type,
                       local_files_only=True)
result["stt_load_s"] = round(time.perf_counter() - started, 2)


def transcribe(wave, rate):
    size = int(len(wave) * 16000 / rate)
    audio = np.interp(np.linspace(0, len(wave), size, endpoint=False), np.arange(len(wave)), wave).astype(np.float32)
    begin = time.perf_counter()
    segments, _ = whisper.transcribe(audio, language="ko", beam_size=5, condition_on_previous_text=False)
    text = "".join(segment.text for segment in segments)
    return text, time.perf_counter() - begin


def cer(reference, hypothesis):
    a, b = (re.sub(r"[^0-9A-Za-z가-힣]", "", s) for s in (reference, hypothesis))
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        previous, row[0] = row[0], i
        for j, y in enumerate(b, 1):
            previous, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, previous + (x != y))
    return row[-1] / max(1, len(a))


transcribe(*waves[0])
mark("both_loaded")
stt = []
for text, (wave, rate) in zip(TEXTS, waves):
    heard, seconds = transcribe(wave, rate)
    stt.append({"audio_s": round(len(wave) / rate, 2), "stt_s": round(seconds, 3), "cer": round(cer(text, heard), 3),
                "heard": heard.strip()})
result["stt"] = stt
mark("after_stt")
measure("tts_with_stt")
mark("after_tts_with_stt")

(args.out / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
print("done", flush=True)
