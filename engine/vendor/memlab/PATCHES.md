# vendor/memlab에 덧댄 수정

`UPSTREAM.json`의 해시는 원본(memory-lab `74bfd0e`) 기준이다. 아래 파일은 원본과 다르다. 원본 저장소는 고치지 않았다. 원본을 다시 가져올 때 이 수정을 다시 적용한다.

| 파일 | 수정 |
|---|---|
| `memlab/onnx_backend.py` | 새 파일. ONNX Runtime으로 검색 모델 두 개를 실행(torch를 import하지 않음) |
| `memlab/embed.py` | `OnnxEmbedder` 추가. `make_embedder`에 `backend`·`onnx_dir` 인자 추가(기본 `torch`는 동작이 같음). 벡터 캐시 이름이 백엔드별로 다름 |
| `memlab/rerank.py` | `OnnxReranker` 추가. `Reranker`는 그대로 |
| `memlab/engine.py` | 사진 설명 메시지(`device=photo`): 검색되는 근거로 색인, 장면 낱말 판정 제외, 그 메시지를 근거로 한 기억은 거절, 카드에 "사진에 보인 것" 표시 |
| `memlab/extract.py` | 지시문에 `speaker: photo`는 사용자 말이 아니라는 규칙 두 줄 |

이유: 검색 모델 두 개가 PyTorch fp32로 작업 집합 3.3GB를 차지했다. 변환은 `engine/scripts/convert_search_models.py`, 품질 관문은 `engine/eval/search_backend_gate.py`, 결과는 `docs/desktop/design/r0-findings.md`.
