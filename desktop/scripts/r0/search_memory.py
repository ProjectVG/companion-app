"""엔진이 실제 응답기를 쓸 때 올리는 검색 모델(bge-m3, reranker)의 메모리만 잰다. 모델 API 호출 없음.

    PYTHONPATH=engine/src;engine/vendor/memlab python desktop/scripts/r0/search_memory.py <임시 폴더>

로컬 모델 캐시만 쓴다(HF_HUB_OFFLINE=1). __main__.py의 예열과 같은 순서로 부른다.
"""
import ctypes
import os
import sys
import time
from ctypes import wintypes
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["CUDA_VISIBLE_DEVICES"] = ""


class Counters(ctypes.Structure):
    _fields_ = [("cb", wintypes.DWORD), ("faults", wintypes.DWORD)] + [
        (name, ctypes.c_size_t) for name in (
            "peak_ws", "ws", "peak_paged", "paged", "peak_nonpaged", "nonpaged",
            "pagefile", "peak_pagefile", "private")]


def report(label):
    kernel32, psapi = ctypes.WinDLL("kernel32"), ctypes.WinDLL("psapi")
    kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD]
    counters = Counters(cb=ctypes.sizeof(Counters))
    psapi.GetProcessMemoryInfo(kernel32.GetCurrentProcess(), ctypes.byref(counters), counters.cb)
    print(f"{label}: WS {counters.ws >> 20} MB, peak WS {counters.peak_ws >> 20} MB, "
          f"commit {counters.private >> 20} MB")


report("python")
started = time.perf_counter()
from memlab.embed import make_embedder  # noqa: E402
from memlab.rerank import Reranker  # noqa: E402

embedder = make_embedder("bge-m3", Path(sys.argv[1]) / "memlab-cache")
reranker = Reranker()
getattr(embedder, "inner", embedder).encode(["예열"], "query")
report("bge-m3 loaded")
reranker.score("예열", ["예열"])
report("bge-m3 + reranker loaded")
print(f"load seconds {time.perf_counter() - started:.1f}")
