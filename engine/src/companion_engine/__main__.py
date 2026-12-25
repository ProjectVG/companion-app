"""실행: python -m companion_engine serve [--data-dir DIR] [--port N] [--responder none|echo]

PYTHONPATH에 engine/src를 넣거나 engine/src에서 실행한다.
환경변수 COMPANION_TOKEN이 있으면 모든 요청에 Authorization: Bearer가 필요하고 검증 화면은 끈다.

--managed는 데스크톱 앱이 띄우는 방식이다(M2 E3).
- stdout에는 JSON 줄만 낸다: {"event":"listening","port":N}, 준비가 끝나면 {"event":"ready"}.
  다른 출력은 모두 stderr로 보낸다.
- stdin이 닫히면(EOF) 진행 중인 쓰기를 마치고 종료 코드 0으로 끝난다. 앱이 죽어도 파이프가
  닫히므로 엔진이 고아로 남지 않는다.

fetch-models --dest DIR [--download]는 검색 모델을 준비한다(E10, model_fetch).
stdout JSON 줄: {"event":"progress",...}, {"event":"done"} 또는 {"event":"fatal","code":...}.
--managed면 stdin이 닫힐 때 바로 끝낸다(변환 중인 임시 폴더는 다음 실행이 지운다).
"""

import argparse
import json
import logging
import os
import sys
import threading
import time
from pathlib import Path

from .character import named
from .migrate import FIRST_ID, MigrationFailed, migrate
from .modelgate import GatedModel, ModelGate
from .roster import Roster, templates
from .runtime import APP_VERSION, FEATURES, EchoResponder, UnconfiguredResponder
from .search_models import (BACKENDS, DEFAULT_BACKEND, character_embedder, missing_models,
                            resolve_backend, shared_search_models)
from .datadir import DataDirLocked, lock_data_dir
from .server import CompanionServer
from .world.dayplan import ModelPlanner
from .store import SchemaTooNew
from .model import EvaluationBudget, GeminiModel
from .openai_api import OpenAIModel, load_prices
from .usage import DEFAULT_DAILY_CALL_LIMIT, DailyUsageMeter
from .response import PersonaResponder
from .analysis import EventAnalyzer
from .images import PhotoDescriber


_FILE_TYPE_PIPE = 3


def _wait_stdin_eof(poll_seconds=0.2):
    """stdin이 닫힐 때까지 기다린다. 들어온 내용은 읽고 버린다.

    Windows 파이프는 read로 막아 두지 않고 들여다본다. 한 스레드가 stdin 읽기에 걸려 있으면
    다른 스레드의 DLL 초기화(torch·numpy 등)나 하위 프로세스 생성이 같은 핸들에서 멈출 수 있다.
    """
    try:
        fd = sys.stdin.fileno()
    except (AttributeError, ValueError, OSError):
        return  # stdin이 없으면 곧바로 닫힌 것으로 본다.
    if os.name == "nt":
        import ctypes
        import msvcrt
        from ctypes import wintypes

        kernel32 = ctypes.WinDLL("kernel32")
        kernel32.GetFileType.argtypes = [wintypes.HANDLE]
        kernel32.PeekNamedPipe.argtypes = [
            wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD, ctypes.c_void_p,
            ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p]
        handle = msvcrt.get_osfhandle(fd)
        if kernel32.GetFileType(handle) == _FILE_TYPE_PIPE:
            available = wintypes.DWORD()
            while kernel32.PeekNamedPipe(handle, None, 0, None, ctypes.byref(available), None):
                if available.value:
                    os.read(fd, available.value)
                else:
                    time.sleep(poll_seconds)
            return
    try:
        while os.read(fd, 4096):
            pass
    except OSError:
        pass


def _emit(stream, payload):
    """supervisor가 읽는 JSON 한 줄. 앱이 이미 죽었으면 조용히 넘긴다."""
    try:
        stream.write(json.dumps(payload) + "\n")
        stream.flush()
    except (OSError, ValueError):
        pass


FATAL_EXIT = {"data_locked": 3, "schema_too_new": 4, "migration_failed": 6}


def _fatal(protocol, code):
    """앱이 원인을 알 수 있게 알리고 끝낸다(E4·E13)."""
    if protocol is not None:
        _emit(protocol, {"event": "fatal", "code": code})
    print(f"시작할 수 없습니다: {code}", file=sys.stderr)
    return FATAL_EXIT[code]


FETCH_FAILED_EXIT = 5


def _fetch_models(args):
    protocol, sys.stdout = sys.stdout, sys.stderr
    lock = threading.Lock()

    def emit(payload):
        with lock:
            _emit(protocol, payload)

    if args.managed:
        def watch():
            _wait_stdin_eof()
            os._exit(FETCH_FAILED_EXIT)     # torch 내보내기는 중간에 멈출 방법이 없다.

        threading.Thread(target=watch, daemon=True, name="stdin-watch").start()
    # huggingface_hub를 import하기 전에 정한다.
    if not args.download:
        os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    os.environ["HF_HUB_DISABLE_XET"] = "1"   # 받는 중인 파일 크기로 진행을 센다.
    os.environ["CUDA_VISIBLE_DEVICES"] = ""
    from .model_fetch import FetchError, fetch
    try:
        fetch(Path(args.dest), args.download, emit)
    except FetchError as error:
        emit({"event": "fatal", "code": error.code})
        return FETCH_FAILED_EXIT
    except Exception:
        logging.getLogger("companion_engine.models").exception("fetch_failed")
        emit({"event": "fatal", "code": "failed"})
        return FETCH_FAILED_EXIT
    finally:
        sys.stdout = protocol
    emit({"event": "done"})
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(prog="companion_engine")
    sub = parser.add_subparsers(dest="command", required=True)
    serve = sub.add_parser("serve", help="로컬 서버 실행")
    serve.add_argument("--data-dir", default="local-data")
    serve.add_argument("--port", type=int, default=8765, help="0이면 빈 포트를 고른다")
    serve.add_argument("--managed", action="store_true",
                       help="앱이 관리하는 실행: stdout JSON 줄, stdin이 닫히면 종료")
    serve.add_argument("--app-version", default=APP_VERSION, help="관측 기록에 남길 앱 버전")
    serve.add_argument("--responder", choices=("none", "echo", "gemini", "codex", "openai"),
                       default="none",
                       help="none: 모델 미연결(턴은 model_unavailable로 실패), "
                            "echo: 배선 확인용 모의 응답")
    serve.add_argument("--codex-model", default=None, help="구독에서 사용할 Codex 모델 ID, 기본 gpt-6.2-sol (추론 low)")
    serve.add_argument("--openai-model", default=None,
                       help="--responder openai에서 쓸 모델 ID(필수). 키는 환경변수 OPENAI_API_KEY")
    serve.add_argument("--openai-price-file", default=None,
                       help='{"input_usd_per_mtok": 0, "output_usd_per_mtok": 0} 형식의 JSON. '
                            "없으면 비용을 미상으로 기록한다")
    serve.add_argument("--daily-call-limit", type=int, default=DEFAULT_DAILY_CALL_LIMIT,
                       help="--responder openai의 하루 모델 호출 상한(답변·분석·기억 추출 각각 1회). "
                            f"0은 무제한, 기본 {DEFAULT_DAILY_CALL_LIMIT}")
    serve.add_argument("--tick-seconds", type=float, default=30.0)
    serve.add_argument("--pack", default=None, help="캐릭터 팩 폴더(장면 설명·사진 목록). 읽기만 한다")
    serve.add_argument("--disable", nargs="*", default=[], choices=sorted(FEATURES),
                       help="앱이 감춘 기능. 엔진도 그 기능의 일을 하지 않는다")
    serve.add_argument("--search-backend", choices=BACKENDS,
                       default=os.environ.get("COMPANION_SEARCH_BACKEND") or None,
                       help=f"검색 모델 실행 방식, 기본 {DEFAULT_BACKEND}(변환한 모델이 없으면 torch). "
                            "onnx-int8은 품질 관문을 넘지 못했다")
    serve.add_argument("--search-models-dir",
                       default=os.environ.get("COMPANION_SEARCH_MODELS"),
                       help="변환한 ONNX 모델 폴더(기본 <data-dir>/models)")
    models = sub.add_parser("fetch-models", help="검색 모델 준비")
    models.add_argument("--dest", required=True)
    models.add_argument("--download", action="store_true", help="캐시에 없는 원본(약 4.6GB)을 내려받는다")
    models.add_argument("--managed", action="store_true", help="stdin이 닫히면 종료")
    args = parser.parse_args(argv)
    if args.command == "fetch-models":
        return _fetch_models(args)
    if args.search_backend not in (None, *BACKENDS):  # 환경 변수로 들어온 기본값은 choices가 거르지 않는다
        parser.error("COMPANION_SEARCH_BACKEND는 " + ", ".join(BACKENDS) + " 중 하나여야 합니다")
    prices = None
    if args.daily_call_limit < 0:
        parser.error("--daily-call-limit은 0 이상이어야 합니다")
    if args.responder == "openai":
        if not args.openai_model:
            parser.error("--responder openai에는 --openai-model이 필요합니다")
        if args.openai_price_file:
            try:
                prices = load_prices(args.openai_price_file)
            except (OSError, ValueError):
                parser.error("--openai-price-file을 읽을 수 없습니다")

    protocol = stdin_closed = None
    if args.managed:
        # 라이브러리가 print로 낸 내용이 프로토콜 줄에 섞이지 않게 한다.
        protocol, sys.stdout = sys.stdout, sys.stderr
        stdin_closed = threading.Event()

        def watch():
            _wait_stdin_eof()
            stdin_closed.set()

        threading.Thread(target=watch, daemon=True, name="stdin-watch").start()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    started = time.monotonic()

    def stage(name):
        """시작이 늦을 때 어디서 걸렸는지 남긴다."""
        logging.getLogger("companion_engine.startup").info(
            "stage=%s ms=%d", name, (time.monotonic() - started) * 1000)

    stage("begin")
    try:
        data_lock = lock_data_dir(args.data_dir)    # 프로세스가 끝날 때까지 유지한다.
    except DataDirLocked:
        return _fatal(protocol, "data_locked")
    responder = EchoResponder() if args.responder == "echo" else UnconfiguredResponder()
    usage_meter = None
    model = None
    if args.responder == "gemini":
        usage_meter = EvaluationBudget(Path(args.data_dir) / "evaluation-budget.sqlite3")
        model = GeminiModel(usage_meter)
        responder = PersonaResponder(model)
    if args.responder == "openai":
        usage_meter = DailyUsageMeter(Path(args.data_dir) / "usage.sqlite3",
                                      daily_call_limit=args.daily_call_limit)
        model = OpenAIModel(args.openai_model, usage_meter, prices=prices)
        responder = PersonaResponder(model)
    if args.responder == "codex":
        from .codex_subscription import CodexSubscriptionModel
        model = CodexSubscriptionModel(model=args.codex_model)
        responder = PersonaResponder(model)
    stage("locked")
    # 모델 호출은 캐릭터 모두가 한 문을 지난다(characters.md 2.4절).
    if model is not None:
        model = GatedModel(model, ModelGate())
        responder = PersonaResponder(model)
    shared_embedder = reranker = warmup = None
    if model is not None:
        os.environ.setdefault("HF_HUB_OFFLINE", "1")
        from .memlab_adapter import MemlabMemory
        models_dir = Path(args.search_models_dir or Path(args.data_dir) / "models")
        backend = resolve_backend(args.search_backend, models_dir)
        if backend != "torch" and (missing := missing_models(backend, models_dir)):
            parser.error(f"검색 모델이 없습니다({', '.join(missing)}). "
                         "python -m companion_engine fetch-models로 먼저 만드세요")
        shared_embedder, reranker, warmup = shared_search_models(backend, models_dir)
    analyzer = EventAnalyzer(model) if model is not None else None
    describer = PhotoDescriber(model) if getattr(model, "supports_images", False) else None
    planner = ModelPlanner(model) if model is not None else None

    def options(character_id, folder, character):
        """캐릭터마다 다른 것: 기억 파일과 검색 캐시. 감춰 둔 기능은 첫 캐릭터에만 둔다."""
        first = character_id == FIRST_ID
        extra = {"responder": responder, "analyzer": analyzer, "planner": planner, "describer": describer,
                 "pack_dir": args.pack if first else None,
                 "disabled": args.disable if first else FEATURES}
        if model is not None:
            def memory_factory(clock):
                return MemlabMemory(folder / "memory.sqlite3", clock, "default", responder=model,
                                    embedder=character_embedder(shared_embedder, folder / "memlab-cache"),
                                    reranker=reranker, persona=named(character)["persona"])
            extra["memory_factory"] = memory_factory
        return extra

    try:
        if migrate(args.data_dir, templates()[FIRST_ID]):
            stage("migrated")
        roster = Roster(args.data_dir, options, usage_meter=usage_meter, app_version=args.app_version,
                        first_meeting=args.managed, price_model=model)
        roster.load()
    except SchemaTooNew:
        data_lock.close()
        return _fatal(protocol, "schema_too_new")
    except MigrationFailed:
        data_lock.close()
        return _fatal(protocol, "migration_failed")
    stage("opened")
    if warmup is not None:
        roster.start_warmup(warmup)
    token = os.environ.get("COMPANION_TOKEN") or None
    server = CompanionServer(roster, port=args.port, tick_seconds=args.tick_seconds,
                             token=token)
    server.start()
    if args.managed:
        _emit(protocol, {"event": "listening", "port": server.httpd.server_address[1]})
        try:
            while not roster.wait_ready(0.1):
                if stdin_closed.is_set():
                    break
            if not stdin_closed.is_set():
                _emit(protocol, {"event": "ready"})
            stdin_closed.wait()
        except KeyboardInterrupt:
            pass
        finally:
            server.stop(join_timeout=1)
            roster.close()
            data_lock.close()
            sys.stdout = protocol
        return 0
    print(f"서버 실행 중: {server.address}  (응답 생성기: {responder.name}, Ctrl+C로 종료)")
    if token:
        print("COMPANION_TOKEN 사용: 요청에 Authorization 헤더가 필요하고 검증 화면은 꺼집니다.")
    if args.responder == "echo":
        print("주의: 모의 응답입니다. 대화 품질 평가에 쓰지 마세요.")
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        pass
    finally:
        server.stop()
        roster.close()
        data_lock.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
