"""실행: python -m companion_engine serve [--data-dir DIR] [--port N] [--responder none|echo]

PYTHONPATH에 engine/src를 넣거나 engine/src에서 실행한다.
환경변수 COMPANION_TOKEN이 있으면 모든 요청에 Authorization: Bearer가 필요하고 검증 화면은 끈다.
"""

import argparse
import logging
import os
import sys
import time
from pathlib import Path

from .runtime import Companion, EchoResponder, UnconfiguredResponder
from .server import CompanionServer
from .model import EvaluationBudget, GeminiModel
from .openai_api import OpenAIModel, load_prices
from .usage import DEFAULT_DAILY_CALL_LIMIT, DailyUsageMeter
from .response import PersonaResponder
from .analysis import EventAnalyzer


def main(argv=None):
    parser = argparse.ArgumentParser(prog="companion_engine")
    sub = parser.add_subparsers(dest="command", required=True)
    serve = sub.add_parser("serve", help="로컬 서버 실행")
    serve.add_argument("--data-dir", default="local-data")
    serve.add_argument("--port", type=int, default=8765)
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
    args = parser.parse_args(argv)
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

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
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
    memory_factory = warmup = None
    if model is not None:
        os.environ.setdefault("HF_HUB_OFFLINE", "1")
        from .memlab_adapter import MemlabMemory
        from .character import default_character
        from memlab.embed import make_embedder
        from memlab.rerank import Reranker
        embedder = make_embedder("bge-m3", Path(args.data_dir) / "memlab-cache")
        reranker = Reranker()

        def warmup():
            # 디스크 캐시를 거치면 모델이 로드되지 않으므로 안쪽 임베더를 부른다.
            getattr(embedder, "inner", embedder).encode(["예열"], "query")
            reranker.score("예열", ["예열"])
        def memory_factory(clock):
            return MemlabMemory(Path(args.data_dir) / "memory.sqlite3", clock,
                                "default", responder=model,
                                embedder=embedder, reranker=reranker,
                                persona=default_character()["persona"])
    analyzer = EventAnalyzer(model) if model is not None else None
    companion = Companion(Path(args.data_dir) / "companion.sqlite3",
                          responder=responder, analyzer=analyzer,
                          memory_factory=memory_factory, usage_meter=usage_meter)
    if warmup is not None:
        companion.start_warmup(warmup)
    token = os.environ.get("COMPANION_TOKEN") or None
    server = CompanionServer(companion, port=args.port, tick_seconds=args.tick_seconds,
                             token=token)
    server.start()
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
        companion.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
