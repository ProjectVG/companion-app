# R0 실측 결과

2026-12-14 · Claude Sonnet 5.5. [로드맵](roadmap.md) R0(뼈대와 위험 확인)의 구현 결과와 실측값이다. 설계 문서는 고치지 않았다. 설계를 바꿔야 하는 항목은 6절에 모았다.

## 1. 판정 요약

| 항목 | 판정 | 핵심 값 |
|---|---|---|
| Live2D 로드 (moc3 v4) | **조건부** | easy-live2d 1.2는 안 뜸(Core R5 필요). untitled-pixi-live2d-engine 1.5.3은 됨, 로드 145~164ms, 60fps |
| 입 파라미터 직접 쓰기 | **된다** | `ParamMouthOpenY` 0→1이 화면과 값에 반영 |
| alpha 클릭 통과 | **된다** | Windows 히트 테스트 4/4 일치 |
| 메모리(앱 + echo 엔진) | **된다** | 작업 집합 합 990MB (오버레이 포함, 목표 1.2GB) |
| 메모리(앱 + 검색 모델을 올린 엔진) | **안 된다** | 엔진만 3.3GB, 합계 약 4.3GB |
| 음성: 체크포인트 스트리밍 로드 | **된다** | 첫 청크 p50 0.20s, 최대 0.35s |
| 음성: whisper large-v3 동시 상주 | **조건부** | int8_float16이면 됨. float16은 다른 앱이 VRAM을 쓰면 STT가 3.5~4.3s로 느려짐 |

## 2. 측정 환경

- Windows 11 Pro 10.0.26300, RTX 4060 Ti 8GB, 화면 배율 100%
- Electron 45.7.0, electron-vite 6.0.0, Vite 8.4.3, PixiJS 8.23.0, Node 26.14(빌드)
- 엔진: CPython 3.13.8, torch 2.13.0+cpu (설계의 번들 3.12·torch 2.15와 다름. torch 설치 크기 527MB)
- 음성: Warfarin `envs/fast`(torch 2.11.0+cu128, faster-qwen3-tts 0.5.4, faster-whisper 1.2.1). 저장소는 읽기만 했고 실행 전후 `git status`가 같다
- 실제 모델 API 호출은 없다

## 3. Live2D

시험 모델: 개인 moc3 v4 모델(4096px 텍스처 6장, `LipSync` 그룹 비어 있음). 저장소에 넣지 않았다.

Cubism Core: 이 PC에 있는 것은 **R3(5.0.0)** 뿐이다.

| 라이브러리 | 결과 |
|---|---|
| easy-live2d 1.2.0 | `requires Cubism 5 SDK for Web R5 Core` 오류로 그리지 못함. R5 Core로는 **시험하지 않았다**(받으려면 Live2D 사용권 동의가 필요해 사람이 해야 한다) |
| untitled-pixi-live2d-engine 1.5.3 (`/cubism`) | 됨. 현재 코드는 이것을 쓴다 |

- 창 420×640, 투명 배경, 60fps.
- 입 파라미터: `beforeModelUpdate`(물리 뒤, 모델 갱신 앞)에서 매 프레임 `coreModel.setParameterValueById`. 범위 0~1, 넣은 값이 그대로 읽히고 입이 열리는 것을 스크린샷으로 확인했다. 라이브러리의 `getIdSafe`(타입상 protected)를 써서 ID를 얻는다.
- 클릭 통과: 창은 `setIgnoreMouseEvents(true, {forward:true})`로 두고, 렌더 직후 커서 아래 1픽셀의 alpha(≥16)를 읽어 바꾼다. 커서를 실제로 옮기고 `WindowFromPoint`로 "클릭을 받을 창"을 확인했다(클릭은 하지 않음). 캐릭터 위 = 오버레이, 빈 곳 = 아래 창, 번갈아 4회 모두 일치. 창 전체에서 불투명 비율은 22%.
- **하지 않은 것**: 배율 100%가 아닌 화면, 다중 모니터, 전체 화면 앱 위.

## 4. 메모리

앱을 실행하고 30초 뒤 프로세스 트리를 쟀다. 두 번 재서 차이는 3MB 이내. 작업 집합(WS) 합은 공유 메모리를 중복해서 센다.

| 구성 | WS 합 | 개인 WS 합 | 커밋 합 |
|---|---|---|---|
| 진단 창 + echo 엔진 | 400MB | 106MB | 185MB |
| 진단 창 + 오버레이(모델) + echo 엔진 | 990MB | 370MB | 760MB |

오버레이 모델이 더하는 것: 렌더러 WS 452MB(개인 256MB), GPU 프로세스 커밋 +290MB. 텍스처 4096px 6장 모델 기준이다.

**echo 응답기는 검색 모델을 올리지 않는다.** 실제 응답기(gemini·codex·openai) 구성의 값:

| 상태 | WS | 커밋 |
|---|---|---|
| bge-m3만 | 1.9GB | 4.1GB |
| bge-m3 + bge-reranker-v2-m3 | **3.3GB** | **6.6GB** |
| 같은 구성을 `--managed`로 실행 | 3.3GB | 6.6GB. `listening` 0.4s, `ready` 13s(모델 파일이 디스크 캐시에 있을 때) |

모델 파일 크기는 bge-m3 4.3GB, reranker 2.2GB(HF 캐시 기준)다.

### 추가 실측: 검색 모델 압축 (CPU)

bge-m3(임베딩)와 bge-reranker-v2-m3(재정렬) 두 개를 따로 띄운 프로세스에서 쟀다. 앱 코드는 바꾸지 않았다.

| 방식 | 메모리(WS) | 질문 임베딩 | 재정렬 12개 | fp32와 비교 |
|---|---|---|---|---|
| fp32 (지금) | 3.37GB | 47ms | 485ms | 기준 |
| fp16 (PyTorch) | 3.19GB, 로드 중 최대 5.3GB | 72ms | 2394ms | 점수 차 0.01 이하 |
| int8 (PyTorch, 저장 후 다시 로드) | Linear만 4.28GB, 임베딩층까지 2.78GB | 36~42ms | 약 210ms | 변환만 한 실행에서 점수 차 최대 3.0, 문턱 판정 5~6/144개 바뀜 |
| int8 (ONNX Runtime, torch 없음) | **1.72GB** (최대 1.9GB) | 31ms | 577ms | 점수 차 중앙값 0.02·최대 1.17, 문턱 판정 1/144개 바뀜 |
| int8 ONNX, 임베딩만 | **0.88GB** | 10ms | 없음 | 재정렬 관문이 사라짐 |

- ONNX int8 파일은 모델마다 약 543MB. 설치돼 있던 `onnx`·`onnxruntime`과 로컬 모델 캐시로 변환했고 새로 받은 것은 없다.
- 비교는 만들어 낸 문장(질문 12개 × 기억 12개)으로 한 점검이다. 검색 품질 평가가 아니다. 1등 결과는 12개 중 11개가 같았다.
- 적용하려면 memory-lab의 `embed.py`·`rerank.py`에 ONNX 백엔드를 넣고, `rerank_floor`(-9.3)를 dev 세트로 다시 확인해야 한다.
- 모델만 1.72GB라서 앱과 합치면 여전히 1.2GB를 넘는다(대략 2.6GB, 합산 추정).

### 검색 모델 ONNX 적용과 품질 관문 (2026-12-14)

`serve --search-backend`로 `torch`, `onnx-fp32`, `onnx-mixed`(임베딩 int8 + 재정렬 fp32), `onnx-int8`을 고를 수 있게 했다. 측정 뒤 설계 승인을 받아 기본값을 `onnx-mixed`로 바꿨고(엔진 예산 2.5GB), 변환한 모델이 없으면 `torch`로 내려간다.

관문: memory-lab test 세트(24개 시나리오, 탐침 402개)를 저장된 LLM 응답만으로 다시 돌렸다(API 호출 없음, 추출 실패 0). `engine/eval/search_backend_gate.py`. 문턱 `rerank_floor`는 -9.3 그대로다.

| test 세트 | torch fp32 (2회) | onnx-fp32 | onnx-mixed | onnx-int8 |
|---|---|---|---|---|
| recall (285) | 82.4 / 82.4% | 82.4% | 82.8% | 83.1% |
| 아는 척 (24문항) | 8 / 9건 | 9건 | 9건 | **11건** |
| 새어 나온 기억 (147문항) | 14 / 12건 | 14건 | 10건 | **16건** |
| 판정 | 기준 | 통과(반복 범위 안) | 통과(반복 범위 안) | **불통과** |

- 같은 설정을 두 번 돌려도 아는 척 1건, 새어 나온 기억 2건이 흔들렸다. "증가 0건"은 이 범위 안에서만 말할 수 있다. 기존 공개 수치(GPU fp16)는 아는 척 9건, 새어 나온 기억 12건이다.
- **dev 세트는 저장된 응답이 모자라다.** 최종 코드로는 추출 131건이 비어(호출 없이 실패 처리) 기억 일부가 없는 상태로 돈다. test는 빠짐없이 재현된다. 그래서 dev는 문턱이 크게 어긋나지 않는지 보는 데만 썼다. -9.3에서 dev의 아는 척(6문항)은 torch 4, int8 3, mixed 4건이고 새어 나온 기억(39문항)은 4, 4, 5건이다.
- 추출 맥락 검색은 원래 임베더(torch)로 고정하고 회상(검색·재정렬)만 바꿨다. 추출까지 바뀔 때의 영향은 저장된 응답으로는 잴 수 없다(dev에서 int8로 바꿔 보니 빈 응답 수는 131건 그대로였다).
- test 세트를 백엔드 세 가지의 선택에 썼으므로, 다음 후보를 고를 때는 더 이상 "보지 않은 데이터"가 아니다.

엔진 프로세스 전체(`--managed`, 실제 응답기 구성, 턴 없음). `desktop/scripts/r0/engine_memory.py`. 검색 20회는 긴 문장 12개 재정렬이다.

| 백엔드 | 작업 집합(검색 20회 뒤) | 커밋 | 질문 임베딩 | 재정렬 12개 | 2.0GB |
|---|---|---|---|---|---|
| torch fp32 | 3.37GB | 6.7GB | 65ms | 1064ms | 넘음 |
| onnx-fp32 | 2.98GB | 3.6GB | 48ms | 849ms | 넘음 |
| onnx-mixed | 2.37GB | 3.0GB | 26ms | 811ms | **넘음** |
| onnx-int8 | 1.74GB | 2.4GB | 26ms | 380ms | 안(품질 불통과) |

- **품질 관문을 넘으면서 2.0GB 안에 드는 안은 없다.** 관문을 넘는 것 중 가장 작은 `onnx-mixed`가 기본값 후보이고 예산보다 0.37GB 크다.
- ONNX 세션 옵션: 메모리 arena를 끄면 약 0.06GB 줄고 재정렬이 1.3초로 느려졌다. 스레드 4개로 제한하면 메모리는 같고 재정렬이 1.6~2.0초였다. 기본값을 유지한다. 유휴 때 CPU를 돌며 기다리는 동작(spinning)만 껐다.
- 검색 직후 3초 동안 torch는 CPU를 2.6초(코어 합산) 썼고 ONNX는 0.1초 미만이었다. 원인은 확인하지 않았다.
- 아직 재지 않은 안: 재정렬의 어휘 임베딩층만 8비트로 줄이기(계산층은 fp32). 메모리 대부분이 그 층이라 2.0GB 안에 들 가능성이 있다(추정).

### whisper large-v3-turbo

로컬 캐시에 없다. 받으려면 약 1.62GB(`model.bin` 1.618GB + 토크나이저 약 4MB, `mobiuslabsgmbh/faster-whisper-large-v3-turbo`). 받지 않고 멈췄다.

## 5. 음성

대상: 미세학습 체크포인트 `si-clean-full` e10, `FasterQwen3TTS`, `chunk_size=4`, `max_seq_len=2048`. 문장 5개(11~39자) × 3회. 첫 생성 1회는 워밍업으로 뺐다.

| 항목 | 값 |
|---|---|
| 로드 | 됨. `PYTHONPATH`의 `third_party/faster-qwen3-tts`가 쓰임(재설치 불필요) |
| 첫 청크 지연 | p50 0.20s, 최대 0.35s (whisper 상주 중 p50 0.19~0.23s) |
| 생성 속도(RTF) | 0.44~0.45 (한 번은 0.54, VRAM이 넘친 조건) |
| 발화 길이 | 글자당 최대 0.24s (설계의 끊기 기준 250ms/자 + 2s 안) |
| 취소 | 2청크 뒤 생성기를 닫고 다음 문장 정상(첫 청크 0.20s) |
| 인식 확인 | 합성음 5개를 whisper large-v3가 모두 CER 0으로 받아씀 |
| 로드 시간 | TTS 11~205s, whisper 31~78s. 긴 값은 디스크 캐시가 식었을 때 |

VRAM(MB). "전체"는 `nvidia-smi`, "프로세스"는 Windows GPU 카운터의 전용 메모리.

| 실행 | 다른 앱 사용량 | TTS만 (전체/프로세스) | TTS+whisper (전체/프로세스) | STT 한 문장 |
|---|---|---|---|---|
| float16 | 3.7GB | 6334 / 2675 | 7615 / 6144 + 공유 536 | 3.5~4.3s |
| float16 | 1.5GB | 4213 / 2675 | 7451 / 6463 | 0.46~1.34s |
| int8_float16 | 1.5GB | 4153 / 2675 | 6156 / 4677 | 0.42~0.83s |

- int8_float16의 CER도 0이었다. 다만 깨끗한 합성음이라 **마이크·배경 소음 조건의 정확도는 재지 않았다**(voice-server.md 5절 5).
- **하지 않은 것**: 기본판과의 A/B 청취, VAD, 통화 왕복 지연, 오버레이와 동시에 GPU를 쓰는 조건.

### 목소리 모델 로드 시간이 흔들리는 원인 (2026-12-14)

**원인: 모델과 파이썬 환경이 USB로 연결된 D: 드라이브에 있고, 파일 캐시에 없으면 초당 약 40MB로 읽힌다.** C:는 NVMe SSD다. `voice/scripts/r0_load_probe.py`로 단계를 나눠 쟀다. "식음"은 시작 전에 해당 파일을 Windows 파일 캐시에서 내보낸 상태다.

| 단계(초) | D: 전부 식음 | D: 바로 다시 | D: 모델만 식음 | C: 모델만 식음 |
|---|---|---|---|---|
| import torch | 16.2 | 2.7 | 2.7 | 20.0 |
| import 음성 패키지 | 17.7 | 9.3 | 9.3 | 100.5 |
| TTS 파일 읽기 (2.4GB) | **59.1** | 0.4 | **58.8** | 0.7 |
| TTS 적재(파싱·GPU 이동·구성) | 3.5 | 1.5 | 1.5 | 1.7 |
| CUDA 그래프 캡처 | 6.0 | 1.0 | 1.0 | 1.4 |
| 첫 생성 | 6.0 | 1.5 | 1.8 | 2.1 |
| whisper 파일 읽기 (2.9GB) | **72.8** | 0.5 | **72.5** | 1.0 |
| whisper 적재 | 6.1 | 4.6 | 4.3 | 6.3 |
| 합계(대략) | 195 | 23 | 153 | 134 (import 121) |

- GPU 쪽 일(적재·그래프·첫 생성)은 식어도 16초 안팎, 평소 4초 안팎이다. 흔들림의 대부분은 파일 읽기와 import다.
- C: 측정의 import가 긴 것은 파이썬 환경이 여전히 D:에 있어서다. 직전에 5.3GB를 복사하며 환경 파일이 캐시에서 밀려난 것으로 보인다(추정, 확인하지 않음).
- 제품에서는 모델과 런타임을 내장 SSD에 두면 로드가 수십 초 안에 끝날 것으로 보인다(추정: 환경까지 C:에 둔 측정은 하지 않았다). 설치 위치가 느린 디스크인 경우를 위해 진행 줄 + 무진행 시한(결정 6)은 그대로 필요하다.
- 캐시를 내보내는 방법(버퍼 없이 열기)은 보장된 동작이 아니지만, 내보낸 뒤 읽기 속도가 디스크 속도로 떨어져 식은 것을 확인했다.
- Warfarin 폴더는 읽기만 했고 실행 전후 `git status`가 같다. C: 복사본은 측정 뒤 지웠다.

## 6. 설계 변경 필요

판단은 Opus가 한다.

1. **Live2D 라이브러리와 Cubism Core** (architecture.md 4절, build-and-test.md 1절). easy-live2d 1.2를 유지하려면 소유자가 사용권에 동의하고 Core R5를 받아 다시 시험해야 한다. 아니면 untitled-pixi-live2d-engine으로 결정한다(지금 코드). `fetch-cubism-core.mjs`는 R3 파일의 해시만 고정돼 있다.
2. **CSP** (architecture.md 10절). 오버레이 창은 `connect-src 'none'`으로는 Live2D가 뜨지 않는다. 지금 값: 오버레이만 `script-src 'self' 'wasm-unsafe-eval'`(Core가 WebAssembly), `connect-src 'self' pack: data: blob:`. 다른 창은 `connect-src 'none'`. PixiJS는 `pixi.js/unsafe-eval`을 import하고 텍스처 작업자(`blob:`)를 꺼야 한다. 켜 두면 오류 없이 로드가 끝나지 않는다.
3. **메모리 예산** (build-and-test.md 5절). 검색 모델을 올리면 1.2GB는 불가능하다. 고를 것: 양자화(ONNX·int8), 더 작은 모델, 필요할 때만 올리기, 또는 예산을 다시 정하기. 8GB RAM PC에서는 커밋 6.6GB가 문제가 된다.
4. **whisper 정밀도** (voice-server.md 1·5절). float16 대신 int8_float16을 권한다(약 1.5GB 절약).
5. **VRAM 부족 기준** (voice-server.md 4절). "여유 < 3GB면 실패"는 TTS만 겨우 된다. 함께 올리려면 여유 약 4.7GB(int8_float16) 또는 6.5GB(float16)가 필요하다.
6. **음성 시작 시한** (architecture.md 5.1, voice-server.md 4절). 모델 로드만 최대 약 280s였다. 120s 시한과 "6~30초" 가정이 맞지 않는다. 시한을 늘리거나 진행 상황 줄을 받아 시한을 갱신해야 한다.

### 구현하며 정한 것 (설계에 없거나 다른 부분)

- SSE: `reset` 프레임을 받으면 서버가 0부터 전부 보내므로, 끊고 `?tail=300`으로 다시 붙는다. 엔진이 재시작하면 `session_epoch`가 항상 달라져 처음부터 다시 읽는다.
- SSE `?tail=N`(E15의 일부)은 엔진에 넣었다. `history.page`는 없어서 `conv:page`는 main이 받은 최근 300개를 돌려준다(R1에서 교체).
- 재시작 횟수는 `ready`로 60초 이상 있었으면 다시 센다(설계에는 없음). 없으면 며칠 사이 세 번 죽은 것만으로 `failed`가 된다.
- 엔진 `ready` 줄은 예열이 끝나면 성공·실패 모두 낸다. 실패 여부는 health의 `memory_ready`로 본다.
- R0 앱은 엔진 응답기를 `echo`·`none`만 허용한다.

## 7. R0에서 남긴 것

- 전체 화면 감지 방식(`windows-notification-state` 대 koffi) 선택은 하지 않았다(architecture.md 1절). 알림을 만드는 R1에서 고른다.
- `electron-builder.yml`·설치 파일(R7), Playwright 화면 시험 묶음(R1), 음성 서버(R3).
- IPC 계약은 R0에 필요한 채널만 있다(`state:*`, `conv:send/page/events/delta`, `overlay:config/setIgnoreMouse`).

## 8. 다시 재는 법

[desktop/README.md](../../../desktop/README.md)를 본다. 스크립트: `desktop/scripts/r0/probe.mjs`(로드·입·alpha·클릭 통과), `memory.ps1`(프로세스 메모리, 강제 종료 뒤 고아 확인), `search_memory.py`(검색 모델), `voice/scripts/r0_probe.py`(음성).
