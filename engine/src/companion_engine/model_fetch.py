"""검색 모델 준비(E10): 원본을 찾거나 내려받아 ONNX로 바꿔 <dest>에 둔다.

앱은 `python -m companion_engine fetch-models --dest DIR [--download]`로 부르고 진행을 JSON 줄로 읽는다.
원본이 HuggingFace 로컬 캐시에 있으면 그대로 쓴다. 없으면 --download를 줬을 때만 <dest>/.source로
내려받고, 변환이 끝나면 지운다(사용자 캐시에 4.6GB를 남기지 않는다).
변환에는 torch, transformers, onnx, onnxruntime이 필요하다.
"""
import gc
import os
import shutil
import threading
import warnings
from pathlib import Path
from typing import NamedTuple


class Model(NamedTuple):
    name: str
    repo: str
    revision: str          # 품질 관문을 통과한 원본에 고정한다.
    is_reranker: bool
    files: tuple


_TOKENIZER_FILES = ("config.json", "sentencepiece.bpe.model", "special_tokens_map.json",
                    "tokenizer.json", "tokenizer_config.json")
EMBEDDER = Model("bge-m3", "BAAI/bge-m3", "5617a9f61b028005a4858fdac845db406aefb181", False,
                 (*_TOKENIZER_FILES, "pytorch_model.bin"))
RERANKER = Model("bge-reranker-v2-m3", "BAAI/bge-reranker-v2-m3",
                 "953dc6f6f85a1b2dbfca4c34a2796e7dde08d41e", True,
                 (*_TOKENIZER_FILES, "model.safetensors"))

# 앱 기본값(onnx-mixed): 임베딩 int8 + 재정렬 fp32. search_models.PRECISIONS와 같아야 한다.
DEFAULT_PLAN = ((EMBEDDER, "int8"), (RERANKER, "fp32"))

# 변환 중 가장 많이 쓸 때(내보낸 임시 파일 + 결과)의 여유 공간.
CONVERT_FREE_BYTES = 6 * 1024**3


class FetchError(Exception):
    """앱에 알려 줄 수 있는 실패. code는 not_cached | network | disk_full | missing_packages."""

    def __init__(self, code):
        super().__init__(code)
        self.code = code


def ready(dest: Path, name: str, precision: str) -> bool:
    folder = Path(dest) / f"{name}-{precision}"
    return (folder / "model.onnx").is_file() and (folder / "tokenizer.json").is_file()


class HubSource:
    """HuggingFace에서 원본 파일을 찾고 받는다."""

    def cached(self, model: Model) -> str | None:
        """기본 캐시에 필요한 파일이 모두 있으면 그 snapshot 폴더."""
        from huggingface_hub import try_to_load_from_cache
        paths = [try_to_load_from_cache(model.repo, file, revision=model.revision) for file in model.files]
        if all(isinstance(path, str) for path in paths):
            return os.path.dirname(paths[0])
        return None

    def size(self, model: Model) -> int:
        from huggingface_hub import get_hf_file_metadata, hf_hub_url
        return sum(get_hf_file_metadata(hf_hub_url(model.repo, file, revision=model.revision)).size
                   for file in model.files)

    def download(self, model: Model, cache_dir: Path) -> str:
        from huggingface_hub import hf_hub_download
        paths = [hf_hub_download(model.repo, file, revision=model.revision, cache_dir=cache_dir)
                 for file in model.files]
        return os.path.dirname(paths[0])


def _tree_size(root: Path) -> int:
    total = 0
    for folder, _, files in os.walk(root):
        if os.path.basename(folder) != "blobs":
            continue
        for file in files:
            try:
                total += os.path.getsize(os.path.join(folder, file))
            except OSError:
                pass  # 이름이 바뀌는 중인 임시 파일
    return total


def _is_network_error(exc: BaseException) -> bool:
    names = {cls.__name__ for cls in type(exc).__mro__}
    return bool(names & {"ConnectionError", "TimeoutError", "Timeout", "HTTPError",
                         "RequestException", "TransportError", "LocalEntryNotFoundError",
                         "HfHubHTTPError"})


def _download(models, source, cache_dir: Path, emit, poll_seconds) -> dict:
    try:
        total = sum(source.size(model) for model in models)
    except Exception as exc:
        if _is_network_error(exc):
            raise FetchError("network") from exc
        raise
    cache_dir.mkdir(parents=True, exist_ok=True)
    if shutil.disk_usage(cache_dir).free < total - _tree_size(cache_dir) + CONVERT_FREE_BYTES:
        raise FetchError("disk_full")

    done = threading.Event()

    def report():
        while not done.wait(poll_seconds):
            emit({"event": "progress", "stage": "download",
                  "done": min(_tree_size(cache_dir), total), "total": total})

    emit({"event": "progress", "stage": "download", "done": min(_tree_size(cache_dir), total), "total": total})
    reporter = threading.Thread(target=report, daemon=True, name="download-progress")
    reporter.start()
    try:
        paths = {model.name: source.download(model, cache_dir) for model in models}
    except OSError as exc:
        if exc.errno == 28:
            raise FetchError("disk_full") from exc
        if _is_network_error(exc):
            raise FetchError("network") from exc
        raise
    except Exception as exc:
        if _is_network_error(exc):
            raise FetchError("network") from exc
        raise
    finally:
        done.set()
        reporter.join()
    emit({"event": "progress", "stage": "download", "done": total, "total": total})
    return paths


def convert_model(model: Model, source_dir: str, out: Path, precision: str) -> None:
    """source_dir(로컬 폴더나 repo 이름)의 원본을 <out>/<이름>-<정밀도>로 바꾼다."""
    import onnx
    import torch
    from onnxruntime.quantization import QuantType, quantize_dynamic
    from transformers import AutoModel, AutoModelForSequenceClassification, AutoTokenizer

    warnings.filterwarnings("ignore")
    final = out / f"{model.name}-{precision}"
    # 중간에 멈춰도 반쯤 만든 폴더를 쓰지 않게, 옆 폴더에서 만들고 마지막에 이름을 바꾼다.
    work, export = out / f".{final.name}.part", out / f".{final.name}.export"
    for path in (work, export, final):
        if path.exists():
            shutil.rmtree(path)
    work.mkdir(parents=True)
    export.mkdir()

    loader = AutoModelForSequenceClassification if model.is_reranker else AutoModel
    network = loader.from_pretrained(source_dir, dtype=torch.float32, attn_implementation="eager").eval()

    class FirstOutput(torch.nn.Module):
        def __init__(self, inner):
            super().__init__()
            self.inner = inner

        def forward(self, input_ids, attention_mask):
            result = self.inner(input_ids=input_ids, attention_mask=attention_mask, return_dict=False)[0]
            # 재정렬: 점수 [batch, 1] / 임베딩: CLS 위치 [batch, hidden]
            return result[:, 0]

    tokenizer = AutoTokenizer.from_pretrained(source_dir)
    sample = tokenizer(["예열 문장", "조금 더 긴 예열 문장 하나"], padding=True, return_tensors="pt")
    raw = export / "model.onnx"
    torch.onnx.export(
        FirstOutput(network), (sample["input_ids"], sample["attention_mask"]), str(raw),
        input_names=["input_ids", "attention_mask"], output_names=["out"],
        dynamic_axes={"input_ids": {0: "b", 1: "s"}, "attention_mask": {0: "b", 1: "s"}, "out": {0: "b"}},
        opset_version=17, dynamo=False)
    del network
    gc.collect()

    if precision == "int8":
        quantize_dynamic(str(raw), str(work / "model.onnx"), weight_type=QuantType.QInt8)
    else:
        # 텐서마다 흩어진 외부 데이터를 파일 하나로 모은다.
        onnx.save_model(onnx.load(str(raw)), str(work / "model.onnx"), save_as_external_data=True,
                        all_tensors_to_one_file=True, location="model.onnx.data")
    tokenizer.backend_tokenizer.save(str(work / "tokenizer.json"))
    shutil.rmtree(export)
    os.replace(work, final)


def fetch(dest: Path, download: bool, emit, *, plan=DEFAULT_PLAN, source=None,
          convert=convert_model, poll_seconds=1.0) -> None:
    """plan의 모델 중 <dest>에 없는 것을 만든다. 실패는 FetchError나 원래 예외로 낸다."""
    dest = Path(dest).resolve()
    dest.mkdir(parents=True, exist_ok=True)
    cache_dir = dest / ".source"
    todo = [(model, precision) for model, precision in plan if not ready(dest, model.name, precision)]
    if todo:
        try:
            source = source or HubSource()
            paths = {model.name: source.cached(model) for model, _ in todo}
        except ImportError as exc:
            raise FetchError("missing_packages") from exc
        missing = [model for model, _ in todo if paths[model.name] is None]
        if missing:
            if not download:
                raise FetchError("not_cached")
            paths.update(_download(missing, source, cache_dir, emit, poll_seconds))
        if shutil.disk_usage(dest).free < CONVERT_FREE_BYTES:
            raise FetchError("disk_full")
        for step, (model, precision) in enumerate(todo, 1):
            emit({"event": "progress", "stage": "convert", "model": model.name,
                  "step": step, "steps": len(todo)})
            try:
                convert(model, paths[model.name], dest, precision)
            except ImportError as exc:
                raise FetchError("missing_packages") from exc
            except OSError as exc:
                if exc.errno == 28:
                    raise FetchError("disk_full") from exc
                raise
    shutil.rmtree(cache_dir, ignore_errors=True)
