"""검색 모델(임베딩·재정렬) 구성. 백엔드는 onnx-mixed(기본), torch(PyTorch), onnx-int8, onnx-fp32."""

import logging
import threading
from importlib.util import find_spec
from pathlib import Path

log = logging.getLogger("companion_engine.search")

# ONNX 백엔드의 (임베딩, 재정렬) 정밀도
PRECISIONS = {"onnx-int8": ("int8", "int8"), "onnx-fp32": ("fp32", "fp32"), "onnx-mixed": ("int8", "fp32")}
BACKENDS = ("torch", *PRECISIONS)
DEFAULT_BACKEND = "onnx-mixed"


def missing_models(backend: str, models_dir: Path) -> list[str]:
    """onnx 백엔드에 필요한데 없는 파일. memlab이 import 경로에 있어야 한다."""
    from memlab.onnx_backend import EMBEDDER, RERANKER, model_dir

    files = (model_dir(models_dir, name, precision) / part
             for name, precision in zip((EMBEDDER, RERANKER), PRECISIONS[backend])
             for part in ("model.onnx", "tokenizer.json"))
    return [f"{path.parent.name}/{path.name}" for path in files if not path.is_file()]


def resolve_backend(requested: str | None, models_dir: Path) -> str:
    """고른 백엔드는 그대로 쓴다. 고르지 않았으면 기본값을 쓰되, 준비가 안 됐으면 torch로 내려간다."""
    if requested:
        return requested
    missing = [name for name in ("onnxruntime", "tokenizers") if find_spec(name) is None]
    missing = missing or missing_models(DEFAULT_BACKEND, models_dir)
    if not missing:
        return DEFAULT_BACKEND
    log.warning("%s 준비 안 됨(%s), torch로 실행", DEFAULT_BACKEND, ", ".join(missing))
    return "torch"


def shared_search_models(backend: str, models_dir: Path):
    """캐릭터들이 함께 쓰는 (embedder, reranker, warmup). 디스크 캐시는 character_embedder로 캐릭터마다 둔다.

    임베딩 모델은 여러 스레드에서 안전한지 확인되지 않아 한 번에 하나씩 부른다. 재정렬은 memlab이
    이미 잠금을 둔다.
    """
    from memlab.embed import Embedder

    inner, reranker, _ = build_search_models(backend, None, models_dir)

    class Locked(Embedder):
        def __init__(self):
            super().__init__()
            self.name = inner.name
            self._lock = threading.RLock()

        @property
        def dim(self):
            return inner.dim

        def _key(self, text, role):
            return inner._key(text, role)

        def encode(self, texts, role="passage"):
            with self._lock:
                return inner.encode(texts, role)

        def forget_text(self, text):
            with self._lock:
                inner.forget_text(text)

    embedder = Locked()

    def warmup():
        embedder.encode(["예열"], "query")
        reranker.score("예열", ["예열"])

    return embedder, reranker, warmup


def character_embedder(shared, cache_dir: Path):
    """공용 임베딩 모델 위의 캐릭터별 벡터 캐시. 캐릭터를 지우면 캐시도 함께 지워진다."""
    from memlab.embed import DiskCachedEmbedder

    return DiskCachedEmbedder(shared, Path(cache_dir) / f"emb_{shared.name}.npz")


def build_search_models(backend: str, cache_dir: Path | None, models_dir: Path):
    """(embedder, reranker, warmup). 모델은 warmup이나 첫 사용 때 올라간다."""
    from memlab.embed import make_embedder
    from memlab.rerank import OnnxReranker, Reranker

    if backend == "torch":
        embedder = make_embedder("bge-m3", cache_dir)
        reranker = Reranker()
    else:
        embed_precision, rerank_precision = PRECISIONS[backend]
        embedder = make_embedder("bge-m3", cache_dir, backend=f"onnx-{embed_precision}", onnx_dir=models_dir)
        reranker = OnnxReranker(models_dir, rerank_precision)

    def warmup():
        # 디스크 캐시를 거치면 모델이 로드되지 않으므로 안쪽 임베더를 부른다.
        getattr(embedder, "inner", embedder).encode(["예열"], "query")
        reranker.score("예열", ["예열"])

    return embedder, reranker, warmup
