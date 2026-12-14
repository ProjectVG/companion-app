# R0 실측 뒤 설계 결정

2026-12-14 · Claude Opus 5.5. [R0 실측 결과](r0-findings.md)(브랜치 `f/m2-r0-skeleton-f2d52c`, Sonnet)에서 올라온 설계 변경 6건을 정했다. 결정은 각 설계 문서에 반영했고, 이 문서는 이유를 남긴다.

## 결정 한눈에

| # | 주제 | 결정 | 고친 문서 |
|---|---|---|---|
| 1 | Live2D 라이브러리 | **untitled-pixi-live2d-engine 1.5.x로 확정**(MIT). 렌더러 계약 뒤에 숨겨 바꿀 수 있게 둔다. easy-live2d는 보류 | architecture 4절, build-and-test 1절, character-direction 6절 |
| 2 | 오버레이 CSP | 오버레이 창만 `script-src 'self' 'wasm-unsafe-eval'`, `connect-src 'self' pack: data: blob:` 허용. http(s)는 계속 막는다 | architecture 10절 |
| 3 | 메모리 예산 | 앱 ≤ 1.2GB와 엔진 ≤ **2.0GB**를 따로 잰다(합계 약 3GB). 검색 모델은 int8 ONNX(실측 1.72GB)로 바꾼다. 품질 관문을 통과해야 적용한다. 최소 사양 RAM 16GB (2차 실측 뒤 갱신) | build-and-test 5절, roadmap R1 |
| 4 | whisper 정밀도 | 기본 `int8_float16`. 마이크 실측(R4 통화)에서 CER이 float16보다 2%p 넘게 나쁘면 float16을 선택지로 연다 | voice-server 1·5절 |
| 5 | VRAM 기준 | 시작 시 여유 **≥ 5.0GB**: 목소리+통화. **3.0~5.0GB**: 목소리만(통화 버튼은 이유와 함께 꺼짐). **< 3.0GB**: 목소리 끔 | voice-server 4절, engine-api L6 |
| 6 | 음성 시작 시한 | 고정 120초 대신 **진행 줄 + 무진행 시한**. 서버가 단계마다 `{"event":"loading","stage":...}`를 내고, 120초 동안 새 줄이 없으면 실패, 전체 상한 600초 | architecture 5.1, voice-server 4절 |

## 1. Live2D 라이브러리

**자체 안**: 렌더러 계약(`AvatarRenderer`: load, setParam, setExpression, hitAlpha, dispose)을 먼저 정하고 라이브러리는 그 뒤에 둔다. 지금 되는 것으로 간다.

**확인한 것**: untitled-pixi-live2d-engine 1.5.3은 MIT(패키지의 LICENSE), PixiJS 8 지원, R0에서 moc3 v4 로드 145~164ms·60fps·입 파라미터 직접 쓰기·alpha 판정이 모두 됐다. easy-live2d 1.2는 Cubism Core R5를 요구해 이 PC(R3)에서 뜨지 않았다. Core는 어느 쪽이든 Live2D 약관 아래에서 따로 받는다([easy-live2d 소개](https://dev.to/panzer_jack/easy-live2d-making-live2d-integration-easier-4ia8), [pixi-live2d-display 계열](https://github.com/guansss/pixi-live2d-display)).

| 기준 | easy-live2d(R5 받아 재시험) | untitled-pixi-live2d-engine(확정) |
|---|---|---|
| 지금 동작 | 안 됨(R5 필요, 소유자 약관 동의 필요) | 됨(실측) |
| 파라미터 API | 공개 API | `getIdSafe`가 타입상 protected → 계약 안에서만 쓴다 |
| 라이선스 | MPL/MIT 계열(재확인 필요) | MIT |
| 유지보수 위험 | 작은 프로젝트 | 작은 프로젝트(같은 수준) |

**결정**: 확정. 이유는 "실측으로 되는 것"이 "추천받았지만 막힌 것"보다 위험이 작아서다. protected 메서드 사용은 계약 파일 하나에 가두고, 라이브러리를 올릴 때 이 부분 시험을 먼저 돌린다. Core 버전은 R3(5.0.0) 해시로 고정한다. R5가 필요해지면(새 모델 기능) 그때 소유자가 약관에 동의해 받는다.

## 2. 오버레이 CSP

**자체 안**: Core는 WebAssembly라 `'wasm-unsafe-eval'`은 피할 수 없다. 모델·텍스처를 `fetch`로 읽으므로 `connect-src`에 `pack:`이 필요하고, PixiJS가 `data:`·`blob:`를 쓴다. 지켜야 할 것은 "렌더러가 엔진·인터넷에 직접 닿지 않는다"(E1)뿐이다.

**결정**: 오버레이 창에만 R0 값을 쓴다. `'unsafe-eval'`은 넣지 않고 `pixi.js/unsafe-eval` 모듈로 대신한다. 텍스처 작업자(`blob:` worker)는 끈다. 다른 창은 `connect-src 'none'` 그대로. http·https·ws가 없으므로 E1 불변식은 유지된다. CSP 시험(창별 헤더 스냅숏)을 R1 시험 묶음에 넣는다.

## 3. 메모리 예산

**자체 안**: 1.2GB는 "앱+엔진"으로 잡았는데, 검색 모델(bge-m3 + reranker)만 3.3GB(커밋 6.6GB)다. 이 둘은 기억(memory-lab)의 핵심이라 뺄 수 없다(reranker는 관련 없는 기억을 막는 관문). 그래서 예산을 둘로 나누고, 엔진 쪽은 모델 형식을 바꿔 줄인다.

**조사**: bge-m3 int8 ONNX 공개본은 파일 570MB, 양자화로 검색 정확도가 약 1% 떨어졌다는 보고가 있다. 메모리 매핑 방식은 개인 메모리 약 140MiB로 시작했다는 보고가 있다. 실제 RSS 수치는 찾지 못했다(직접 재야 한다). ([libryo-ai/BAAI-bge-m3-int8](https://huggingface.co/libryo-ai/BAAI-bge-m3-int8), [aapot/bge-m3-onnx 토론](https://huggingface.co/aapot/bge-m3-onnx/discussions/1), [bge-m3-lite](https://pypi.org/project/bge-m3-lite/))

| 기준 | 예산만 올리기(4.3GB 인정) | 작은 모델로 바꾸기 | int8 ONNX(결정) |
|---|---|---|---|
| 기억 품질 | 그대로 | memory-lab 결과를 다시 내야 함 | 약 1% 하락 보고 → memory-lab 회귀로 확인 |
| 8GB RAM PC | 사실상 불가 | 가능 | 가능성 높음 |
| 일 | 없음 | 큼 | 중간(변환·회귀 시험) |

**1차 결정(폐기)**: 엔진 ≤ 1.5GB. 2차 실측에서 모델만 1.72GB(최대 1.9GB)로 나와 지킬 수 없음이 확인됐다.

**2차 실측**(R0 세션, 커밋 cd8c83d, CPU, 만든 문장 12×12):

| 방식 | 메모리 | 질문 임베딩 | 재정렬 12개 | 차이 |
|---|---|---|---|---|
| fp32 PyTorch(지금) | 3.37GB | 47ms | 485ms | 기준 |
| fp16 PyTorch | 3.19GB(로드 중 5.3GB) | 72ms | 2394ms | 거의 없음 |
| int8 PyTorch | 2.78GB | 36~42ms | 210ms | 문턱 판정 5~6/144 바뀜 |
| **int8 ONNX** | **1.72GB**(최대 1.9) | 31ms | 577ms | 문턱 판정 1/144, 1등 11/12 같음 |
| int8 ONNX 임베딩만 | 0.88GB | 10ms | - | 재정렬 관문 없음 → 기각 |

**평가**: 방향(int8 ONNX)은 1차 결정과 같고, 실측이 이를 뒷받침했다. 다만 (1) 1.5GB 목표는 틀렸고, (2) "1등 11/12"는 8% 차이라 만든 문장 점검만으로는 승인할 수 없다. 재정렬 관문을 빼는 0.88GB 안은 "아는 척 막기"(memory-lab 핵심)를 잃으므로 기각한다.

**결정**: 예산은 앱 ≤ 1.2GB(R0 990MB로 충족), 엔진 ≤ 2.0GB(검색 모델 포함, 작업 집합). int8 ONNX 적용은 다음 **품질 관문**을 통과해야 한다: memory-lab 평가 세트(저장된 응답만, API 호출 없음)에서 fp32 대비 기억 판정 지표 하락 2%p 이하, 아는 척(관련 없는 기억 꺼냄) 증가 0건, `rerank_floor`는 dev 세트로 다시 맞추고 test 세트로 한 번만 잰다. 관문을 못 넘으면 fp32 ONNX(양자화 없음)로 재고 엔진 예산을 다시 정한다. R1 첫 작업으로 두 모델을 int8 ONNX로 바꾸고 memory-lab 회귀(기억 판정 시험)로 품질을 잰다. 최소 사양은 RAM 16GB(음성 기능에 8GB GPU가 필요한 PC라 현실적인 선이다).

## 4. whisper 정밀도

`int8_float16`이 합성음에서 CER 0, VRAM 약 1.5GB 절약, STT 0.42~0.83s로 float16보다 빠르거나 같았다. 기본으로 정한다. 실제 마이크·소음 조건은 재지 않았으므로 R4(통화)에서 재고, CER이 float16보다 2%p 넘게 나쁘면 설정에 float16을 연다.

## 5. VRAM 기준

실측(프로세스 전용 메모리): TTS만 2675MB, TTS+whisper(int8_float16) 4677MB. 오버레이가 GPU에 약 290MB를 더 쓰고, 다른 앱이 VRAM을 쓰면 공유 메모리로 넘쳐 STT가 3.5~4.3s로 느려졌다. 그래서 여유분을 0.3GB 정도 더 둔다.

| 시작 시 여유 VRAM | 동작 |
|---|---|
| ≥ 5.0GB | 목소리 + 통화 |
| 3.0 ~ 5.0GB | 목소리만. 통화 버튼은 꺼지고 "그래픽 메모리가 부족해 지금은 통화할 수 없어요" |
| < 3.0GB | 목소리 끔(글로만), 설정 화면 안내 |

`availability.set`의 `voice_ready`는 "통화할 수 있다"(첫 줄 단계)일 때만 `true`다. 그래서 서하가 거는 전화(L6)는 통화 가능한 PC에서만 온다. 계약 모양은 바꾸지 않고 뜻만 정했다(엔진 API L6에 적음).

## 6. 음성 시작 시한

로드가 디스크 캐시 상태에 따라 11~280초로 흔들렸다. 고정 시한으로는 "느린 것"과 "멈춘 것"을 가를 수 없다.

**결정**: 서버가 단계마다 진행 줄을 낸다(`{"event":"loading","stage":"tts|stt|warmup"}`). Supervisor는 마지막 줄 뒤 120초 동안 새 줄이 없으면 실패, 전체 상한은 600초. 그동안 서하는 글로 말하고, 통화 버튼은 "목소리 준비 중"으로 꺼져 있다.

## 7. 추가 개선 과제 (2차 검토에서 더함)

1차 결정에서 "개선 방법이 있는데 넣지 않은 것"을 다시 봤다.

| 과제 | 왜 | 언제·누가 |
|---|---|---|
| whisper **large-v3-turbo** 비교 | large-v3보다 가볍고 빠른 다국어판. VRAM 단계(5절)의 5.0GB 선을 낮출 수 있다 | R0 추가 실측(합성음 CER·VRAM·지연). 마이크 조건은 R4 |
| 목소리 모델 로드 11~205초 흔들림 원인 | 시한만 늘린 것은 대증 처리. 디스크 캐시·CUDA 그래프 준비·파일 형식 중 무엇인지 모른다 | R0 추가 실측(단계별 시간). 결과에 따라 앱 시작 때 미리 올리기 검토 |
| easy-live2d 재시험 | Core R5를 받으면 공개 API 라이브러리를 쓸 수 있다 | **소유자 일**(Live2D 약관 동의 후 R5 받기). 그 전까지 지금 라이브러리 유지 |

## R0에서 구현이 정한 것 — 승인

- SSE `reset` → 끊고 `?tail=300`으로 다시 붙기, epoch가 바뀌면 처음부터 다시 읽기: 승인.
- 재시작 횟수는 `ready`로 60초 넘게 있었으면 0으로: 승인(architecture 5.1에 반영).
- `ready` 줄은 예열 성공·실패 모두에서 내고 health `memory_ready`로 가른다: 승인.
- 개발 환경 Python 3.13·torch 2.13은 R7에서 번들 3.12·torch 2.15로 맞춘다. 차이가 생기면 R7에서 다시 본다.

## 남은 확인

- 화면 배율 125·150%, 다중 모니터, 전체 화면 앱 위의 클릭 통과 → R3(같이 있기) 완료 조건에 넣었다.
- 기본판과 청취 비교 → R3(목소리). 마이크·소음 조건 STT 정확도 → R4(통화).
- 전체 화면 감지 방식 선택 → R1.
