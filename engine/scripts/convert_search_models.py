"""검색 모델(bge-m3, bge-reranker-v2-m3)을 ONNX로 바꾼다.

    python engine/scripts/convert_search_models.py --out <폴더> [--precision int8|fp32] [--download]

HuggingFace 로컬 캐시의 원본으로 변환한다. 캐시에 없으면 실패하고, --download를 줬을 때만
내려받는다(원본 두 개 합계 약 4.6GB). 결과 파일은 저장소에 커밋하지 않는다.
필요한 패키지: torch, transformers, onnx, onnxruntime.
"""
import argparse
import gc
import os
import shutil
import sys
import warnings
from pathlib import Path

MODELS = {"bge-m3": ("BAAI/bge-m3", False), "bge-reranker-v2-m3": ("BAAI/bge-reranker-v2-m3", True)}


def convert(folder_name, repo, is_reranker, out: Path, precision: str):
    import onnx
    import torch
    from onnxruntime.quantization import QuantType, quantize_dynamic
    from transformers import AutoModel, AutoModelForSequenceClassification, AutoTokenizer

    final = out / f"{folder_name}-{precision}"
    if (final / "model.onnx").is_file() and (final / "tokenizer.json").is_file():
        print(f"{final.name}: 이미 있음")
        return
    # 중간에 멈춰도 반쯤 만든 폴더를 쓰지 않게, 옆 폴더에서 만들고 마지막에 이름을 바꾼다.
    work, export = out / f".{final.name}.part", out / f".{final.name}.export"
    for path in (work, export, final):
        if path.exists():
            shutil.rmtree(path)
    work.mkdir(parents=True)
    export.mkdir()

    loader = AutoModelForSequenceClassification if is_reranker else AutoModel
    model = loader.from_pretrained(repo, dtype=torch.float32, attn_implementation="eager").eval()

    class FirstOutput(torch.nn.Module):
        def __init__(self, inner):
            super().__init__()
            self.inner = inner

        def forward(self, input_ids, attention_mask):
            result = self.inner(input_ids=input_ids, attention_mask=attention_mask, return_dict=False)[0]
            # 재정렬: 점수 [batch, 1] / 임베딩: CLS 위치 [batch, hidden]
            return result[:, 0]

    tokenizer = AutoTokenizer.from_pretrained(repo)
    sample = tokenizer(["예열 문장", "조금 더 긴 예열 문장 하나"], padding=True, return_tensors="pt")
    raw = export / "model.onnx"
    torch.onnx.export(
        FirstOutput(model), (sample["input_ids"], sample["attention_mask"]), str(raw),
        input_names=["input_ids", "attention_mask"], output_names=["out"],
        dynamic_axes={"input_ids": {0: "b", 1: "s"}, "attention_mask": {0: "b", 1: "s"}, "out": {0: "b"}},
        opset_version=17, dynamo=False)
    del model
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
    size = sum(f.stat().st_size for f in final.iterdir()) >> 20
    print(f"{final.name}: {size} MB")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", required=True)
    parser.add_argument("--precision", choices=("int8", "fp32"), default="int8")
    parser.add_argument("--download", action="store_true", help="캐시에 없는 원본을 내려받는다")
    args = parser.parse_args(argv)
    if not args.download:
        os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["CUDA_VISIBLE_DEVICES"] = ""
    warnings.filterwarnings("ignore")
    out = Path(args.out).resolve()
    for folder_name, (repo, is_reranker) in MODELS.items():
        convert(folder_name, repo, is_reranker, out, args.precision)
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())
