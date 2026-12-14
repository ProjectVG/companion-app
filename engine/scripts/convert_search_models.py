"""검색 모델(bge-m3, bge-reranker-v2-m3)을 ONNX로 바꾼다.

    python engine/scripts/convert_search_models.py --out <폴더> [--precision int8|fp32] [--download]

두 모델을 같은 정밀도로 만든다(품질 관문·실측용). 앱이 쓰는 onnx-mixed 구성은
`python -m companion_engine fetch-models --dest <폴더>`로 만든다. 변환 코드는 companion_engine.model_fetch에 있다.
HuggingFace 로컬 캐시의 원본으로 변환하고, 캐시에 없으면 --download를 줬을 때만 내려받는다(약 4.6GB).
결과 파일은 저장소에 커밋하지 않는다. 필요한 패키지: torch, transformers, onnx, onnxruntime.
"""
import argparse
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", required=True)
    parser.add_argument("--precision", choices=("int8", "fp32"), default="int8")
    parser.add_argument("--download", action="store_true", help="캐시에 없는 원본을 내려받는다")
    args = parser.parse_args(argv)
    if not args.download:
        os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["CUDA_VISIBLE_DEVICES"] = ""
    from companion_engine.model_fetch import EMBEDDER, RERANKER, FetchError, fetch

    def emit(line):
        if line["stage"] == "convert":
            print(f"변환 중: {line['model']} ({line['step']}/{line['steps']})", flush=True)

    plan = ((EMBEDDER, args.precision), (RERANKER, args.precision))
    try:
        fetch(Path(args.out), args.download, emit, plan=plan)
    except FetchError as error:
        print(f"실패: {error.code}", file=sys.stderr)
        return 1
    print("완료")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())
