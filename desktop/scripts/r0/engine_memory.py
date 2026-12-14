"""엔진 프로세스(--managed, 실제 응답기 구성)의 메모리를 잰다. 모델 API 호출 없음(키를 지우고 턴을 보내지 않는다).

    python desktop/scripts/r0/engine_memory.py --data-dir <임시 폴더> --backend onnx-int8 --models-dir <변환 폴더>
        [--no-arena] [--threads 4]

ready 시점(짧은 예열만)과, 실제 길이의 검색을 20번 한 뒤를 각각 잰다. 두 번째 값은 자식 프로세스의
예열 함수에 검색을 덧붙여 만든다. 로컬 모델 캐시와 변환한 모델만 쓴다.
"""
import argparse
import ctypes
import json
import os
import subprocess
import sys
import time
from ctypes import wintypes
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


class Counters(ctypes.Structure):
    _fields_ = [("cb", wintypes.DWORD), ("faults", wintypes.DWORD)] + [
        (name, ctypes.c_size_t) for name in (
            "peak_ws", "ws", "peak_paged", "paged", "peak_nonpaged", "nonpaged",
            "pagefile", "peak_pagefile", "private")]


def memory(pid=None):
    kernel32, psapi = ctypes.WinDLL("kernel32"), ctypes.WinDLL("psapi")
    kernel32.OpenProcess.restype = kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD]
    handle = kernel32.OpenProcess(0x1000, False, pid) if pid else kernel32.GetCurrentProcess()
    counters = Counters(cb=ctypes.sizeof(Counters))
    psapi.GetProcessMemoryInfo(wintypes.HANDLE(handle), ctypes.byref(counters), counters.cb)
    return {"ws_mb": counters.ws >> 20, "peak_ws_mb": counters.peak_ws >> 20, "commit_mb": counters.private >> 20}


def child(argv):
    """엔진을 그대로 띄우되, 예열 뒤에 실제 크기의 검색을 더 하고 메모리를 stderr에 적는다."""
    options = json.loads(os.environ["MEASURE_OPTIONS"])
    sys.path[:0] = [str(ROOT / "engine" / "src"), str(ROOT / "engine" / "vendor" / "memlab")]
    from memlab import onnx_backend

    original_init = onnx_backend.OnnxModel.__init__

    def init(self, folder, max_length, **kwargs):
        original_init(self, folder, max_length, threads=options["threads"], cpu_mem_arena=options["arena"])

    onnx_backend.OnnxModel.__init__ = init
    from companion_engine import __main__ as engine

    original_build = engine.build_search_models

    def build(*args):
        embedder, reranker, warmup = original_build(*args)

        def measured():
            warmup()
            inner = getattr(embedder, "inner", embedder)
            first = memory()
            memory_text = "사용자는 다음 주 금요일 오후에 면접이 있어서 요즘 저녁마다 예상 질문을 연습하고 있다. " * 2
            embed_s = rerank_s = 0.0
            for index in range(20):
                query = f"{index}번째 질문이야. 내가 저번에 말한 면접 일정이 언제였는지 혹시 기억하고 있어?"
                started = time.perf_counter()
                inner.encode([query], "query")
                embed_s += time.perf_counter() - started
                started = time.perf_counter()
                reranker.score(query, [f"{n} {memory_text}" for n in range(12)])
                rerank_s += time.perf_counter() - started
            cpu_before = time.process_time()
            time.sleep(3)
            print("MEASURE " + json.dumps({
                "after_warmup": first, "after_20_searches": memory(), "torch_loaded": "torch" in sys.modules,
                "embed_ms": round(embed_s * 50), "rerank12_ms": round(rerank_s * 50),
                "idle_cpu_s_per_3s": round(time.process_time() - cpu_before, 2)}), file=sys.stderr, flush=True)

        return embedder, reranker, measured

    engine.build_search_models = build
    return engine.main(argv)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--data-dir", required=True)
    parser.add_argument("--backend", required=True)
    parser.add_argument("--models-dir", required=True)
    parser.add_argument("--no-arena", action="store_true")
    parser.add_argument("--threads", type=int, default=0)
    args = parser.parse_args()
    env = dict(os.environ, HF_HUB_OFFLINE="1", PYTHONDONTWRITEBYTECODE="1", PYTHONIOENCODING="utf-8",
               MEASURE_OPTIONS=json.dumps({"threads": args.threads, "arena": not args.no_arena}))
    for name in ("OPENAI_API_KEY", "GEMINI_API_KEY", "COMPANION_TOKEN"):
        env.pop(name, None)
    command = [sys.executable, str(Path(__file__).resolve()), "child", "serve", "--port", "0", "--managed",
               "--data-dir", args.data_dir, "--responder", "openai", "--openai-model", "measurement-only",
               "--search-backend", args.backend, "--search-models-dir", args.models_dir]
    started = time.perf_counter()
    log = Path(args.data_dir)
    log.mkdir(parents=True, exist_ok=True)
    with (log / "engine.stderr.log").open("w", encoding="utf-8") as errors:
        process = subprocess.Popen(command, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   stderr=errors, encoding="utf-8")
        result = {"backend": args.backend, "arena": not args.no_arena, "threads": args.threads}
        try:
            for line in process.stdout:
                if json.loads(line).get("event") == "ready":
                    result["ready_s"] = round(time.perf_counter() - started, 1)
                    result["at_ready"] = memory(process.pid)
                    break
            process.stdin.close()
            result["exit"] = process.wait(timeout=30)
        finally:
            if process.poll() is None:
                process.kill()
    for line in (log / "engine.stderr.log").read_text(encoding="utf-8", errors="replace").splitlines():
        if line.startswith("MEASURE "):
            result.update(json.loads(line[8:]))
    print(json.dumps(result), flush=True)


if __name__ == "__main__":
    if sys.argv[1:2] == ["child"]:
        sys.exit(child(sys.argv[2:]))
    main()
