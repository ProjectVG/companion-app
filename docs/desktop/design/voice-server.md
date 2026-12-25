# 음성 서버

2026-12-14 · Claude Opus 5.5. 서하의 목소리(TTS)와 사용자의 말 듣기(STT)를 맡는 로컬 서버. 근거는 Warfarin_Lizhiyan 음성 연구(2026-12-14 읽기 조사, 실행 없음)와 [오버레이 설계](../m2-overlay-design.md) 5절. 통화(R4)가 더해지면서 실시간 듣기·끼어들기를 새로 정한다.

## 1. 결정 요약

| 항목 | 결정 | 근거 |
|---|---|---|
| 위치 | 저장소 `voice/`(코드만). 모델·학습 음성은 팩 또는 사용자 폴더 | 학습 데이터 권리가 불명확해 배포하지 않는다 |
| 런타임 | **선택 기능**. 사용자 PC의 CUDA Python 환경을 앱 설정에서 지정(첫 버전은 Warfarin `envs/fast` 경로를 그대로 쓸 수 있게) | torch+CUDA를 설치 파일에 넣으면 수 GB. 없으면 글로만 동작 |
| TTS | faster-qwen3-tts 스트리밍 `generate_custom_voice_streaming(chunk_size=4)`, 24kHz | 첫 소리 0.18~0.21s 기록. 균형 설정 |
| STT | **faster-whisper large-v3**, `compute_type=int8_float16`(R0: VRAM 약 1.5GB 절약, 합성음 CER 0) (같은 fast 환경, 한 프로세스) | 배경 말소리에 가장 강함(통화 중 서하 목소리가 새어 들어오는 조건과 같음), Qwen3-ASR은 transformers 버전 충돌로 별도 프로세스 필요. 사용자 마이크 녹음 재측정 뒤 다시 본다 |
| VAD | Silero VAD(MIT, ONNX)를 **렌더러가 아니라 서버**에서 | 문턱 조정·에코 판단을 한 곳에서. 렌더러는 PCM만 보낸다 |
| 동시성 | GPU 작업 단일 작업자 + 우선순위 큐(STT > TTS 다음 문장) | CUDA Graph·정적 캐시는 공유 상태라 병렬 불가(추정) |
| 프로세스 | 한 프로세스(TTS+STT). Qwen3-ASR을 고르면 STT만 별도 프로세스 | env 충돌 |

### 자체 설계 vs 조사 비교 (STT 위치)

| 기준 | 자체 안: 렌더러 WebAudio로 VAD + 끝난 구간만 업로드 | 조사 권장: 누르고 말하기 WAV 업로드 | 결정 |
|---|---|---|---|
| 통화 자연스러움 | 손 안 씀 | 버튼을 눌러야 함 | 통화는 손 안 씀이 핵심 |
| 끼어들기 | 가능 | 불가 | |
| 오인식 위험 | 서하 목소리가 마이크로 들어옴 | 없음 | 에코 대책 필요 |
| 결정 | **통화는 연속 듣기(서버 VAD), 오버레이·방문은 누르고 말하기 기본** | | 두 방식 모두 구현, 통화 설정에서 바꿀 수 있음 |

### 1.1 듣기 방식: OpenAI / 내 PC (2026-12-25)

8GB 그래픽 카드에서 whisper(약 2.2GB) 때문에 통화가 자주 막혀, 듣기를 OpenAI에 맡길 수 있게 했다. 설정 > 캐릭터 > 듣기 방식. **기본은 OpenAI**다.

| | OpenAI | 내 PC |
|---|---|---|
| 받아 적기 | `gpt-transcribe`, `languages=ko` | faster-whisper (위 표) |
| 밖으로 나가는 것 | VAD가 잘라 낸 말 구간(메모리에서 만든 WAV). 디스크에 남기지 않는다 | 없음 |
| 통화에 필요한 여유 VRAM | 3072MB(목소리 기준) | 5120MB |
| 요금 | $0.0045/분(2026-12-25 문서 확인). **엔진의 예산 한도에 잡히지 않는다** | 없음 |

- VAD와 에코 거르기는 두 방식 모두 PC에서 한다.
- 키는 앱의 암호화 저장소에서 읽어 음성 서버의 환경 변수로만 넘긴다. 키가 바뀌거나 지워지면 서버를 다시 띄운다.
- 제한 시간 8초. 실패해도 통화는 이어지고, 키 오류·한도 초과·연결 끊김·빈 결과를 나눠 화면에 알린다. 자동 재시도는 하지 않는다.
- 답을 기다리는 동안 마이크가 멈추지 않게 `/v1/listen`은 `{"type":"pending"}`을 바로 주고, 앱이 빈 `pcm`으로 150ms마다 다시 물어 말한 순서대로 받는다.
- 겹치는 말: 앞 말의 결과가 다음 말을 하는 중에 올 수 있다.

## 2. 에코와 끼어들기

서하 목소리가 스피커로 나와 마이크로 다시 들어가면 STT가 그것을 사용자 말로 착각한다(Warfarin STT 시험의 "배경 말소리" 조건 — Qwen 계열은 크게 무너짐).

| 출력 장치 | 동작 |
|---|---|
| 헤드폰(사용자가 "헤드폰 사용 중" 켬, 또는 Windows가 헤드셋으로 보고) | 연속 듣기 + 끼어들기. VAD 시작 판정 200ms 연속 → 앱이 0.3초 안에 재생을 멈춘다 |
| 스피커(기본) | 브라우저 AEC(`echoCancellation:true`)를 켜고, **서하가 말하는 동안 VAD 문턱을 올린다**(에너지 +12dB, 연속 400ms). 그래도 오탐이 많으면(통화당 2회 이상 "끼어들기 후 빈 인식") 자동으로 "서하 말이 끝나면 들어요" 모드로 내린다 |

STT 결과가 직전 서하 문장과 70% 이상 겹치면 에코로 보고 버린다(문자 n-gram 비교).

## 3. API

모든 요청에 E1과 같은 접근 보호(루프백 Host, 토큰). 데이터는 main 프로세스만 주고받는다.

| 메서드·경로 | 요청 | 응답 |
|---|---|---|
| `GET /v1/health` | - | `{phase:"loading"|"ready"|"failed", tts:{speaker, sr:24000}, stt:{engine}, gpu:{name, vram_free_mb}, detail?}` |
| `POST /v1/tts` | `{stream_id, text, speaker, speed?:0.9..1.1}` | `200 application/octet-stream` 청크 전송. 프레임: `[u32 길이][u8 종류][데이터]` 종류 1=PCM16LE 24kHz, 2=끝(JSON `{chars, audio_ms, truncated}`), 3=오류(JSON) |
| `POST /v1/tts/cancel` | `{stream_id}` 또는 `{all:true}` | `{cancelled:[ids]}` |
| `POST /v1/stt` | `audio/wav` 16kHz mono (누르고 말하기) | `{text, lang, ms}` |
| `GET /v1/listen` (WebSocket) | 업링크: PCM16 16kHz 20ms 프레임. 제어 JSON `{type:"speaking", on:bool}`(서하 재생 상태, 문턱 조정용) | 다운링크 JSON: `{type:"vad", state:"start"|"end"}`, `{type:"partial", text}`(선택), `{type:"final", text, ms}` |

- TTS 문장 길이 상한 120자. 엔진이 넘기면 앱이 쉼표·마침표에서 나눈다. `max_seq_len=2048`에서 잘리면 끝 프레임 `truncated:true` → 로그(원문 없이).
- 말이 끝나지 않는 체크포인트(EOS 문제) 대비: 문장 글자 수 × 250ms + 2s를 넘기면 서버가 끊고 `truncated:true`.

## 4. 수명

- 앱의 `VoiceSupervisor`가 엔진과 같은 방식(포트 0, 토큰, stdin EOF 종료, ready 줄)으로 띄운다.
- 시작: 모델 로드 → `warmup()` → 더미 문장 1회 생성 → ready. R0 실측 11~280초(디스크 캐시 상태에 따라). 단계마다 stdout에 `{"event":"loading","stage":"tts|stt|warmup"}`를 내고, Supervisor는 240초 동안 새 줄이 없으면 실패로 본다(전체 상한 600초). 원인은 느린 디스크의 식은 읽기였다([R0 결정](r0-decisions.md) 6). 이 동안 서하는 글로만 말하고 통화 버튼은 "목소리 준비 중"으로 꺼진다.
- 시작 시 여유 VRAM에 따라: ≥ 5.0GB 목소리+통화, 3.0~5.0GB 목소리만(STT를 올리지 않음, 통화 버튼 꺼짐과 이유 문구), < 3.0GB `failed: vram_low` → 설정 화면 안내. `availability.set`의 `voice_ready`는 첫 단계(통화 가능)일 때만 `true`([R0 결정](r0-decisions.md) 5).
- 30분 동안 요청이 없고 오버레이·통화가 꺼져 있으면 서버를 내려 VRAM을 돌려준다(설정으로 끔). 다시 필요하면 띄운다(첫 말만 글로).

## 5. 시작 전 확인할 것 (R0 / R3)

1. Warfarin `envs/fast`의 editable 설치가 옛 경로를 가리킨다 → 앱은 PYTHONPATH에 `third_party/faster-qwen3-tts`를 넣어 띄운다(재설치 없이).
2. 미세학습 체크포인트(사 si-clean-full e10)가 FasterQwen3TTS로 로드되는지, 기본판과 A/B 청취 비교. 안 되면 기본판 비스트리밍을 문장 단위로 쓴다(첫 소리 수 초 → 통화는 R4에서 다시 판단).
3. ~~TTS + whisper 동시 상주 실측~~ → R0 완료: int8_float16로 프로세스 4.7GB([R0 실측](r0-findings.md) 5절).
4. 취소 후 다음 생성이 정상인지(그래프 상태) 회귀 시험.
5. 사용자 마이크(기본 장치가 NVIDIA Broadcast)로 whisper vs qwen17 재측정. int8_float16의 CER이 float16보다 2%p 넘게 나쁘면 float16을 설정 선택지로 연다(R4).

## 6. 시험

- 단위: 프레임 인코딩, 큐 우선순위, 취소, 길이 상한, 에코 필터(가짜 TTS·STT).
- 통합(GPU 있는 PC에서만, 수동 표시): 첫 청크 지연 p50 ≤ 0.3s, 끼어들기 멈춤 ≤ 0.3s, 통화 왕복(말 끝 → 서하 첫 소리) p50 ≤ 2.5s(엔진 첫 문장 포함).
- 개인 음성 모델은 CI에 없다. CI는 가짜 TTS(사인파)·가짜 STT(고정 문장)로 계약만 본다.
