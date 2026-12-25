"""python -m companion_voice serve --port 0 --managed

관리 실행(앱이 띄움)의 stdout은 JSON 줄만 낸다(엔진 E3와 같은 방식):
  {"event":"listening","port":N} → {"event":"loading","stage":"tts|warmup"} … → {"event":"ready"}
  쓸 수 없으면 {"event":"fatal","code":"vram_low|load_failed"}를 내고 끝난다.
stdin이 닫히면 끝낸다. 환경변수 COMPANION_TOKEN이 있으면 요청에 Bearer 토큰이 필요하다.
--stt openai의 키는 환경변수 OPENAI_API_KEY로만 받는다(명령줄에 남지 않게).
"""

import argparse
import json
import logging
import os
import sys
import threading
import time

from . import vram
from .server import VoiceServer, VoiceState
from .stt import COMPUTE_TYPES, FakeStt, OpenAiStt, WhisperStt
from .tts import FakeTts, QwenTts


def _wait_stdin_eof(poll_seconds=0.2):
    """stdin이 닫힐 때까지 기다린다. Windows 파이프를 read로 막아 두면 torch 로드가 멈출 수 있어 들여다본다."""
    try:
        fd = sys.stdin.fileno()
    except (AttributeError, OSError, ValueError):
        return
    if os.name == "nt":
        import ctypes
        import msvcrt
        from ctypes import wintypes

        try:
            handle = msvcrt.get_osfhandle(fd)
        except OSError:
            return
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.GetFileType.argtypes = [wintypes.HANDLE]
        kernel32.PeekNamedPipe.argtypes = [wintypes.HANDLE, wintypes.LPVOID, wintypes.DWORD,
                                           wintypes.LPVOID, ctypes.POINTER(wintypes.DWORD), wintypes.LPVOID]
        if kernel32.GetFileType(handle) == 3:   # FILE_TYPE_PIPE
            available = wintypes.DWORD()
            while kernel32.PeekNamedPipe(handle, None, 0, None, ctypes.byref(available), None):
                if available.value:
                    if not os.read(fd, available.value):
                        return
                else:
                    time.sleep(poll_seconds)
            return
    while os.read(fd, 4096):
        pass


def _build_tts(args):
    if args.engine == "fake":
        return FakeTts(load_delay=args.fake_load_delay, chunk_delay=args.fake_chunk_delay)
    return QwenTts(args.model_dir, speaker=args.speaker, language=args.language,
                   ref_audio=args.ref_audio, ref_text=args.ref_text)


def _build_stt(args, tier):
    """듣기는 통화할 수 있는 메모리(full)일 때만 올린다(R0 결정 5)."""
    if tier != "full":
        return None
    if args.engine == "fake":
        return FakeStt()
    if args.stt == "openai":
        key = os.environ.pop("OPENAI_API_KEY", "").strip()      # 읽은 뒤에는 환경에 남기지 않는다.
        return OpenAiStt(key) if key else None
    return WhisperStt(args.stt_model_dir, compute_type=args.stt_compute_type) if args.stt_model_dir else None


def _parser():
    parser = argparse.ArgumentParser(prog="companion_voice")
    commands = parser.add_subparsers(dest="command", required=True)
    serve = commands.add_parser("serve")
    serve.add_argument("--port", type=int, default=0)
    serve.add_argument("--managed", action="store_true")
    serve.add_argument("--engine", choices=("qwen3", "fake"), default="qwen3")
    serve.add_argument("--model-dir")
    serve.add_argument("--speaker")
    serve.add_argument("--language", default="Korean")
    serve.add_argument("--ref-audio")
    serve.add_argument("--ref-text", default="")
    serve.add_argument("--stt", choices=("whisper", "openai"), default="whisper", help="듣기를 돌리는 곳")
    serve.add_argument("--stt-model-dir", help="faster-whisper 모델 폴더. 없으면 듣기를 올리지 않는다")
    serve.add_argument("--stt-compute-type", choices=COMPUTE_TYPES, default="int8_float16")
    serve.add_argument("--vram-free-mb", type=int, help="시험용: 잰 값 대신 쓴다")
    serve.add_argument("--fake-load-delay", type=float, default=0.0)
    serve.add_argument("--fake-chunk-delay", type=float, default=0.0)
    return parser


def main(argv=None):
    args = _parser().parse_args(argv)
    logging.basicConfig(level=logging.WARNING, stream=sys.stderr, format="%(levelname)s %(name)s %(message)s")

    # 라이브러리의 print가 프로토콜 줄에 섞이지 않게 stdout은 따로 쥐고 나머지는 stderr로 보낸다.
    protocol = sys.stdout
    sys.stdout = sys.stderr
    lock = threading.Lock()

    def emit(**message):
        with lock:
            protocol.write(json.dumps(message) + "\n")
            protocol.flush()

    free = args.vram_free_mb
    if free is None and args.engine != "fake":
        free = vram.free_mb()
    # 가짜 엔진은 GPU를 쓰지 않으므로 통화까지 연다.
    tier = "full" if free is None and args.engine == "fake" else vram.tier(
        free, local_stt=args.stt == "whisper", full=vram.full_mb(args.stt_model_dir, args.stt_compute_type))
    if tier == "off":
        emit(event="fatal", code="vram_low")
        return 3
    try:
        tts = _build_tts(args)
    except ValueError:
        emit(event="fatal", code="not_configured")
        return 2

    stt = _build_stt(args, tier)
    state = VoiceState(tts, stt=stt, tier=tier, free_mb=free)
    server = VoiceServer(state, port=args.port, token=os.environ.get("COMPANION_TOKEN") or None)
    server.start()
    emit(event="listening", port=server.port)

    closed = threading.Event()

    def watch():
        _wait_stdin_eof()
        closed.set()

    if args.managed:
        threading.Thread(target=watch, daemon=True, name="stdin-watch").start()

    result = {}

    def load():
        try:
            tts.load(lambda stage: emit(event="loading", stage=stage))
            if stt:
                stt.load(lambda stage: emit(event="loading", stage=stage))
            state.phase = "ready"
            emit(event="ready")
        except Exception as error:  # noqa: BLE001
            logging.getLogger("companion_voice").error("load failed (%s)", type(error).__name__)
            state.phase, state.detail = "failed", "load_failed"
            result["code"] = 4
            emit(event="fatal", code="load_failed")
            closed.set()

    threading.Thread(target=load, daemon=True, name="voice-load").start()
    try:
        closed.wait()
    except KeyboardInterrupt:
        pass
    server.close()
    return result.get("code", 0)


if __name__ == "__main__":
    code = main()
    sys.stderr.flush()
    os._exit(code)   # 로드 중인 torch 스레드를 기다리지 않는다.
