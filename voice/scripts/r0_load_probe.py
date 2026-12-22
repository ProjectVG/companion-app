"""목소리 모델 로드 시간을 단계별로 잰다. 음성 저장소는 읽기만 한다.

Warfarin의 fast 환경으로 실행한다.

    $env:PYTHONPATH = '<Warfarin>\\third_party\\faster-qwen3-tts'
    & '<Warfarin>\\envs\\fast\\Scripts\\python.exe' -B voice/scripts/r0_load_probe.py `
        --checkpoint <체크포인트 폴더> --whisper <whisper 폴더> [--evict <폴더> ...]

--evict로 준 폴더의 파일은 시작하기 전에 Windows 파일 캐시에서 내보낸다(식은 상태).
캐시 없이 열면(FILE_FLAG_NO_BUFFERING) 그 파일의 캐시가 비워지는 동작을 이용한다.
관리자 권한이 필요 없지만 보장된 방법은 아니라서, 첫 읽기 속도로 식었는지 확인한다.
"""
import argparse
import ctypes
import json
import os
import sys
import time
from ctypes import wintypes
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--checkpoint", required=True, type=Path)
parser.add_argument("--whisper", required=True, type=Path)
parser.add_argument("--evict", action="append", default=[], type=Path)
parser.add_argument("--compute-type", default="int8_float16")
args = parser.parse_args()

os.environ["HF_HUB_OFFLINE"] = "1"
sys.dont_write_bytecode = True
result = {}


def evict(root: Path):
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateFileW.restype = wintypes.HANDLE
    kernel32.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p,
                                     wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    count = 0
    for folder, _, names in os.walk(root):
        for name in names:
            # GENERIC_READ, 모두 공유, OPEN_EXISTING, FILE_FLAG_NO_BUFFERING
            handle = kernel32.CreateFileW(os.path.join(folder, name), 0x80000000, 7, None, 3, 0x20000000, None)
            if handle != wintypes.HANDLE(-1).value:
                kernel32.CloseHandle(handle)
                count += 1
    return count


def timed(label, function):
    started = time.perf_counter()
    value = function()
    result[label] = round(time.perf_counter() - started, 2)
    print(label, result[label], flush=True)
    return value


def read_files(root: Path):
    size, buffer = 0, bytearray(8 << 20)
    for path in sorted(root.rglob("*")):
        if path.is_file():
            with path.open("rb", buffering=0) as handle:
                while got := handle.readinto(buffer):
                    size += got
    return size


for root in args.evict:
    print("evicted", evict(root), "files under", root.name, flush=True)

timed("import_torch_s", lambda: __import__("torch"))
timed("import_tts_s", lambda: (__import__("faster_qwen3_tts"), __import__("qwen_tts")))
import torch  # noqa: E402
from faster_qwen3_tts import FasterQwen3TTS  # noqa: E402

timed("cuda_init_s", lambda: torch.zeros(1, device="cuda"))
size = timed("tts_file_read_s", lambda: read_files(args.checkpoint))
result["tts_files_mb"] = size >> 20
# 파일은 위에서 캐시에 올라왔으므로, 아래는 파싱·GPU 이동·객체 구성 시간이다.
model = timed("tts_from_pretrained_s", lambda: FasterQwen3TTS.from_pretrained(
    str(args.checkpoint), device="cuda", dtype=torch.bfloat16, attn_implementation="sdpa",
    max_seq_len=2048, local_files_only=True))
timed("tts_graph_capture_s", model.warmup)


def first_sentence():
    for _ in model.generate_custom_voice_streaming(text="응, 나 여기 있어.", speaker="si", language="Korean",
                                                    chunk_size=4, max_new_tokens=256):
        pass


timed("tts_first_generate_s", first_sentence)
timed("tts_second_generate_s", first_sentence)

timed("import_whisper_s", lambda: __import__("faster_whisper"))
from faster_whisper import WhisperModel  # noqa: E402

size = timed("stt_file_read_s", lambda: read_files(args.whisper))
result["stt_files_mb"] = size >> 20
timed("stt_load_s", lambda: WhisperModel(str(args.whisper), device="cuda", compute_type=args.compute_type,
                                         local_files_only=True))
print(json.dumps(result), flush=True)
