"""검색 모델 백엔드 품질 관문: memory-lab 평가 세트를 저장된 LLM 응답만으로 다시 돌린다. API 호출 없음.

    python engine/eval/search_backend_gate.py --memory-lab <memory-lab 폴더> --work <임시 폴더>
        --onnx-dir <변환 폴더> --split dev --backend onnx-int8 --floors -9.3,-9.0

memory-lab은 읽기만 한다(데이터와 캐시를 --work로 복사해서 돌린다).
기억 추출에 들어가는 맥락 검색은 원래 임베더(torch bge-m3)로 고정한다(--extract-backend torch).
그래야 저장된 응답이 그대로 쓰이고, 바뀌는 것은 회상(검색·재정렬)뿐이다.
--extract-backend same은 추출 맥락까지 바꿨을 때 저장된 응답이 몇 번 빗나가는지 센다.
"""
import argparse
import json
import os
import shutil
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["MEMLAB_OFFLINE"] = "1"
for name in ("GEMINI_API_KEY", "OPENAI_API_KEY"):
    os.environ.pop(name, None)

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "vendor" / "memlab"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from memlab.baselines.systems import EngineSystem, LockedEmbedder  # noqa: E402
from memlab.embed import make_embedder  # noqa: E402
from memlab.eval import freeze  # noqa: E402
from memlab.eval import run as R  # noqa: E402
from memlab.eval.dataset import load_split  # noqa: E402
from memlab.index import SearchIndex  # noqa: E402
from memlab.rerank import OnnxReranker, Reranker  # noqa: E402

from companion_engine.search_models import BACKENDS, PRECISIONS  # noqa: E402


class MemoReranker:
    """문턱만 바꿔 다시 돌릴 때 같은 (질문, 기억) 점수를 다시 계산하지 않는다."""

    def __init__(self, inner):
        self.inner, self.memo, self.lock = inner, {}, threading.Lock()

    def score(self, query, docs):
        with self.lock:
            missing = [d for d in dict.fromkeys(docs) if (query, d) not in self.memo]
            if missing:
                for doc, value in zip(missing, self.inner.score(query, missing)):
                    self.memo[query, doc] = value
            return [self.memo[query, d] for d in docs]


def prepare(memory_lab: Path, work: Path):
    for part in ("data", "cache/llm"):
        if not (work / part).exists():
            shutil.copytree(memory_lab / part, work / part)
    cached = work / "cache" / "emb_bge-m3.npz"
    if not cached.exists():
        shutil.copy2(memory_lab / "cache" / "emb_bge-m3.npz", cached)
    R.ROOT = work
    freeze.ROOT = work / "data"
    freeze.MANIFEST = freeze.ROOT / "MANIFEST.json"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--memory-lab", type=Path, required=True)
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--onnx-dir", type=Path)
    parser.add_argument("--split", choices=("dev", "test"), required=True)
    parser.add_argument("--backend", choices=BACKENDS, required=True)
    parser.add_argument("--extract-backend", choices=("torch", "same"), default="torch")
    parser.add_argument("--floors", default="-9.3")
    args = parser.parse_args(argv)
    prepare(args.memory_lab.resolve(), args.work.resolve())

    original = LockedEmbedder(make_embedder("bge-m3", args.work / "cache"))
    if args.backend == "torch":
        recall_embedder, reranker = original, Reranker()
    else:
        embed_precision, rerank_precision = PRECISIONS[args.backend]
        recall_embedder = LockedEmbedder(make_embedder(
            "bge-m3", args.work / "cache", backend=f"onnx-{embed_precision}", onnx_dir=args.onnx_dir))
        reranker = OnnxReranker(args.onnx_dir, rerank_precision)
    reranker = MemoReranker(reranker)
    reranker.score("예열", ["예열"])  # 모델이 없으면 점수 없이 조용히 넘어가지 않고 여기서 실패한다
    recall_embedder.encode(["예열"], "query")

    llm = R.shared("llm", lambda: R.LLM(model="mix-v1", cache_dir=args.work / "cache" / "llm",
                                        ledger_path=args.work / "results" / "cost_ledger.jsonl", offline=True))
    run_args = argparse.Namespace(window=6, budget=700, lag=20.0, keep_cards=False)
    floor_box = {}

    def make_system(key, run_args_, cfg_over):
        config = R.Config(name="P", purge_llm_cache=False, rerank_floor=floor_box["floor"])
        system = EngineSystem(llm, recall_embedder, config, lag_s=run_args_.lag, reranker=reranker)
        if args.extract_backend == "torch":
            system.eng.xindex = SearchIndex(original, "kiwi")
        return system

    R.make_system = make_system
    freeze.verify()
    scenarios = load_split(args.work / "data", args.split)
    for floor in (float(v) for v in args.floors.split(",")):
        floor_box["floor"] = floor
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(lambda sc: R.run_scenario(sc, "P", run_args, {}, []), scenarios))
        summary = R.aggregate(results)
        overall = summary["overall"]
        row = {"split": args.split, "backend": args.backend, "extract": args.extract_backend, "floor": floor}
        for metric in ("recall", "recall_src", "leak", "abstain_ok"):
            values = overall.get(metric, {})
            row[metric] = None if values.get("mean") is None else round(values["mean"], 4)
            row[f"{metric}_n"] = values.get("n", 0)
        row["abstain_fail"] = round(row["abstain_ok_n"] * (1 - (row["abstain_ok"] or 0)))
        row["leak_count"] = round(row["leak_n"] * (row["leak"] or 0))
        row["extract_fail"] = int(summary["engine"].get("extract_fail", 0))
        row["claims"] = int(summary["engine"].get("n_claims", 0))
        print(json.dumps(row), flush=True)
    for embedder in (original, recall_embedder):
        if hasattr(embedder.inner, "save"):
            embedder.inner.save()
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())
