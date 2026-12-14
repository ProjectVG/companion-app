# 아키텍처

2026-12-14 · Claude Opus 5.5. 데스크톱 앱(`desktop/`)과 엔진·음성 서버의 구조, 모듈, 상태 기계, 저장, 오류, 로그를 정한다. 기술 선택의 근거(Electron, Live2D, 번들 Python)는 [M2 설계](../m2-design.md) 4절과 [오버레이 설계](../m2-overlay-design.md) 4절이고, 이 문서는 그 결정 위에서 구현 구조를 정한다. 라이브러리 사실은 2026-12-14 조사 기준이다.

## 1. 프로세스

```text
┌──────────────────────── Electron (Node 24, Electron 45.x) ────────────────────────┐
│ main 프로세스                                                                      │
│   EngineSupervisor ── spawn ──▶ python.exe -m companion_engine serve (CPU)          │
│   VoiceSupervisor  ── spawn ──▶ voice python (GPU, 선택)                            │
│   EngineClient(HTTP+SSE, 토큰) · VoiceClient(HTTP 스트림)                            │
│   EventHub(SSE 1개 → 모든 창에 배포) · Store(앱 설정, 키)                              │
│   WindowManager · Notifier · Tray · Shortcuts · SystemState(잠금·유휴·전체화면)        │
│                                                                                     │
│ renderer 창 (모두 sandbox, contextIsolation, preload로 좁은 API만)                     │
│   app      : 레일 + 메시지·통화·피드·놀러 가기·서재                                      │
│   overlay  : 같이 있기 (투명, 항상 위)                                                │
│   call     : 통화 창                                                                 │
│   ringing  : 수신 창                                                                 │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

| 결정 | 근거 |
|---|---|
| 엔진·음성 서버 호출은 **main만** 한다 | E1 접근 보호가 Origin을 검사해 렌더러(`file://`, 커스텀 스킴) 직접 호출은 403이다. 토큰도 렌더러에 두지 않는다 |
| SSE 연결은 main에서 **하나** | 창이 여럿이라도 커서·중복 제거를 한 곳에서. 창에는 IPC로 배포 |
| Python은 `child_process.spawn` | `utilityProcess`는 Node 진입점만 지원 |
| 오디오 재생·마이크는 렌더러(call, overlay, app) | WebAudio·getUserMedia가 렌더러에 있다. PCM은 main이 받아 IPC로 넘긴다(전송 단위 ~80ms) |
| 시스템 상태(전체 화면)는 엔진의 ctypes 대신 **main의 작은 네이티브 호출** | 엔진은 사용자 PC 상태를 몰라야 한다(책임 경계). `windows-notification-state` 또는 koffi로 `SHQueryUserNotificationState` 2초 폴링. R0에서 둘 중 빌드 쉬운 것을 고른다 |

## 2. 저장소 배치

```text
companion-app/
  engine/                      (기존 Python 엔진 + world/ 추가)
  voice/                       음성 서버 (새로, Python)
    src/companion_voice/ server.py tts.py stt.py vad.py queue.py
    tests/
  desktop/
    package.json  electron.vite.config.ts  electron-builder.yml
    src/main/
      index.ts                 앱 수명, 단일 인스턴스, 프로토콜 등록
      supervisor/engine.ts  voice.ts  process.ts(공통: 시작·준비 줄·재시작·종료)
      clients/engine.ts  sse.ts  voice.ts
      hub/events.ts            SSE → 상태 저장소 → IPC 배포
      state/store.ts           main 쪽 단일 상태(아래 4절)
      windows/manager.ts  app.ts  overlay.ts  call.ts  ringing.ts
      system/tray.ts  shortcuts.ts  notifier.ts  presence.ts(잠금·유휴·전체화면)  autostart.ts
      config/app-settings.ts  secrets.ts(safeStorage 비동기)
      pack/loader.ts  protocol.ts(pack://)
      ipc/handlers.ts  contract.ts
      log/logger.ts
    src/preload/
      app.ts  overlay.ts  call.ts  ringing.ts   (창마다 노출 API를 다르게)
    src/shared/
      ipc.ts                   IPC 채널 이름과 타입 (유일한 원본)
      engine-types.ts          엔진 이벤트·제어 타입
      world-types.ts
    src/renderer/
      shared/ tokens.css tokens.ts ui/ hooks/ store/(창 쪽 상태 사본)
      character/ (캐릭터 연출 문서 6절)
      audio/ player.ts(청크 예약 재생) lipsync.ts(RMS) mic.ts(PCM 업링크, VAD는 음성 서버)
      app/ shell/ messages/ calls/ feed/ visit/ study/ onboarding/
      overlay/  call/  ringing/
    tests/ unit/ e2e/(Playwright Electron)
```

## 3. IPC 계약

원본은 `desktop/src/shared/ipc.ts` 하나. 렌더러는 `window.companion.<영역>.<동작>`만 쓴다. 채널 이름은 `영역:동작`.

| 방향 | 채널 | 인자 → 결과 | 창 |
|---|---|---|---|
| R→M invoke | `conv:send` | `{text, channel, context?}` → `{message_id, status}` | app, overlay, call |
| | `conv:retry` | `{turn_id, failed_attempt}` → receipt | app, overlay |
| | `conv:page` | `{before_seq?, limit}` → `{events, has_more}` (E15) | app |
| | `conv:search` / `conv:days` | E12 | app |
| | `control:*` | 엔진 제어 그대로(settings, memory, data, state) | app |
| | `world:presence` | → presence | 전부 |
| | `feed:list` / `feed:like` / `feed:comment` | L8 | app |
| | `call:start` `{video}` / `call:accept` / `call:decline` / `call:hangup` | 통화 상태 기계(6.2). 엔진 `session.start/end`, `call.answer{session_id}`로 옮김 | app, ringing, call |
| | `call:audioIn` | 마이크 PCM 청크(16kHz Int16) | call |
| | `visit:enter` `{place}` / `visit:action` `{object, verb}` / `visit:leave` | L9 | app |
| | `invite:toggle` / `invite:activity` | 오버레이 | app, overlay |
| | `voice:say` `{text, turn_ref}` / `voice:stop` | TTS | overlay, app(visit) |
| | `app:setting.get/set`, `app:openDataFolder`, `app:exportDiagnostics` | | app |
| | `overlay:setIgnoreMouse` `{ignore}` | 투명 클릭 통과 | overlay |
| R→M invoke | `state:snapshot` | → `MainState` 전체 (창이 열릴 때 한 번) | 전부 |
| M→R send | `state:patch` | 상태 저장소 변경분(4절) | 전부 |
| | `conv:events` | 새 확정 이벤트 묶음 `{events}` (메시지 화면에 붙임) | app, overlay, call |
| | `conv:delta` | 진행 중 초안 | 해당 채널 창 |
| | `audio:chunk` | `{stream_id, seq, pcm: Float32Array, sr}` | 재생 창 |
| | `audio:end` / `audio:cancel` | | |
| | `nav:open` | `{screen, seq?}` (알림 클릭 등) | app |

- 모든 invoke 결과는 `{ok: true, data} | {ok: false, error: AppError}`(7절).
- preload는 창별로 필요한 영역만 노출한다(overlay에는 `control:*` 없음).
- 렌더러 → main 인자는 main에서 zod 스키마로 검증한다.

## 4. 상태

### main 상태 저장소 (단일 원본)

```ts
type MainState = {
  engine: { phase: EnginePhase; detail?: string; memoryReady: boolean };
  voice:  { phase: VoicePhase; tts: boolean; stt: boolean };
  presence: Presence | null;            // world-model 6절
  conversation: { lastSeq: number; unread: number; typing: boolean; unsent: PendingInput[] };
  // unsent: 엔진이 꺼져 있거나 연결이 끊겨 아직 접수(input.receipt)되지 않은 입력만.
  // 접수된 뒤의 대기(사람 속도, 오프라인 재예약)는 엔진 대기열이 맡는다.
  feed: { unseen: number };
  call: CallState;                      // 6.2, session_id 포함
  sessions: { call?: string; visit?: string; invite?: string };  // 엔진 L9 겹침 규칙을 따른 열린 세션
  invite: { active: boolean; activity: 'idle'|'focus'|'rest'; endsAt?: string };
  visit: { place: 'shop'|'home'|null };
  system: { locked: boolean; idle: boolean; fullscreen: boolean; dnd: boolean; online: boolean };
  usage: { today: number; limit: number };
};
```

- 바뀔 때 JSON Patch(RFC 6902) 변경분을 `state:patch`로 모든 창에 보낸다. 창은 처음 열릴 때 `state:snapshot`을 받는다.
- 렌더러는 이 사본을 Zustand 저장소 하나에 두고 읽기만 한다. 바꾸려면 IPC invoke.
- 대화 이력 자체는 상태에 두지 않는다(크다). 메시지 화면은 `conv:page`로 읽고, 새 이벤트는 `state:patch` 대신 `conv:events` 푸시로 붙인다.

### 렌더러 라이브러리

| 쓰임 | 선택 | 이유 |
|---|---|---|
| UI | React 19 + TypeScript | 기존 결정 |
| 상태 사본 | Zustand | 작고 IPC 사본에 맞음 |
| 긴 목록 | @tanstack/react-virtual | 메시지·피드 수천 개 |
| 검증 | zod | IPC 경계 |
| Live2D | untitled-pixi-live2d-engine 1.5.x (PixiJS 8, MIT), Cubism Core R3(5.0.0) | R0 실측으로 확정(로드·입 파라미터·alpha 판정 됨). easy-live2d 1.2는 Core R5가 필요해 보류. 라이브러리는 `AvatarRenderer` 계약 뒤에만 둔다([R0 결정](r0-decisions.md) 1) |
| 아이콘 | lucide-react | 디자인 시스템 7절 |

## 5. 엔진·음성 서버 관리

### 5.1 공통 수명 (process.ts)

1. 포트 0, 토큰(32바이트 무작위, 실행마다 새로)을 환경변수 `COMPANION_TOKEN`으로 넘겨 spawn. stdin은 파이프로 열어 둔다(E3: stdin EOF면 엔진이 스스로 종료 — 앱이 죽어도 고아 프로세스가 남지 않는다).
2. stdout 첫 줄 JSON `{"event":"listening","port":N}` → 포트 확보. 이후 `{"event":"ready"}` 또는 health 폴링(250ms)으로 준비 확인([엔진 API](engine-api.md) E3). 시한 60초(엔진). 음성은 진행 줄(`{"event":"loading","stage":...}`)마다 시한을 새로 잡아 240초 동안 줄이 없으면 실패, 전체 상한 600초. 음성 서버는 앱 시작 때 뒤에서 미리 올린다([R0 결정](r0-decisions.md) 6).
3. 비정상 종료 → 1s, 4s, 15s 간격 3번 재시작. 그래도 죽으면 `failed` + 진단 버튼. `ready`로 60초 넘게 있었으면 횟수를 0으로 되돌린다.
4. 앱 종료 → stdin 닫기 → 5초 기다림 → 강제 종료(`taskkill /T /F`).
   - 강제 종료 뒤에도 남으면 로그(`engine.stop.forced`, path=`stuck`)를 남기고 끝낸다. 종료 전체에도 15초 시한이 있다.
5. 남은 엔진 정리: 띄울 때 `engine-process.json`에 PID와 포트를 적고, 앱 시작 때 그 PID의 명령줄에 `companion_engine serve`와 이 데이터 폴더가 있을 때만 끝낸다. 포트 응답 여부는 로그에만 남긴다(멈춘 엔진은 응답하지 않는다).

### 5.2 엔진 상태 기계

```text
 stopped ─start→ starting ─port→ warming ─ready→ ready
    ▲               │ 시한/종료      │ 종료         │ 종료
    │               ▼               ▼              ▼
    └──── failed ◀── crashed ──(재시도 ≤3)──▶ starting
 ready ─data.wipe→ ready (SSE reset 처리)      ready ─앱 종료→ stopping → stopped
```

`warming`(검색 모델 예열, `memory_ready:false`) 동안에도 보내기는 받는다(엔진이 첫 턴을 기다림). 화면은 "서하가 준비 중이에요" 띠 대신 메시지에 "쓰는 중"만 길어진다(사람 느낌 유지). 30초를 넘으면 그때 띠를 보인다.

### 5.3 SSE (sse.ts)

- `GET /v1/events`에 `Authorization: Bearer`, `Last-Event-ID`. Node `fetch` 스트림으로 직접 파싱한다(EventSource는 헤더를 못 붙임).
- 끊기면 0.5s→1s→2s→…최대 10s 재연결, `Last-Event-ID = lastSeq`.
- `reset` 프레임 → 상태·캐시 비우고 커서 0. 연결이 끊긴 동안 wipe를 놓치는 결함(엔진 보류 항목)은 재연결 직후 `health.session_epoch` 비교로 막는다(E 변경 추가 필요: health에 epoch — [엔진 API](engine-api.md) E16).
- 첫 프레임이 전체 로그인 문제: 처음 연결은 `GET /v1/events?tail=300`(E15)으로 마지막 300개부터, 재연결은 `Last-Event-ID`로. 더 이전은 `conv:page`(`at` 기준)로 필요할 때 읽는다.
- 시스템 상태(방해 금지·잠금·전체 화면·음성 준비)가 바뀔 때마다, 그리고 엔진이 ready가 될 때 `availability.set`을 보낸다(L6).

## 6. 상태 기계

### 6.1 같이 있기 (오버레이 창)

```text
 hidden ─toggle→ entering(400ms) → present ─toggle→ leaving(400ms) → hidden
 present ─Ctrl+Alt+H→ hidden(즉시)          present ─fullscreen→ suppressed ─해제→ present
 present 안의 하위 상태: idle | inputOpen | thinking | speaking | focus(25m) | rest(5m)
```

입력·말풍선 하위 상태는 [오버레이 설계](../m2-overlay-design.md) 2절의 표를 그대로 쓴다.

### 6.2 통화

```text
 idle ─user call→ dialing(2~8s) ─answered→ connecting ─voice ready→ active
 idle ─call.ringing 이벤트→ ringing ─accept→ connecting / ─decline→ declined→idle / ─call.missed 이벤트→ missed→idle
 (30초 시한은 엔진만 잰다. 앱은 시한을 재지 않고, 늦은 수락이 call_expired면 "전화가 끊겼어요"를 보인다)
 any ─다른 세션 시작으로 엔진이 끝냄(ended_session_id)→ idle
 active 하위: listening ⇄ userSpeaking → thinking → seohaSpeaking ─barge-in→ userSpeaking
 active ─hangup(양쪽)→ ending → idle        any ─voice server down→ failed → idle(안내)
```

- `listening`: 마이크 열림, VAD가 말 시작 감지 → `userSpeaking`. 말 끝(무음 600ms) → STT 확정 → `conv:send(channel:'call')` → `thinking`.
- `seohaSpeaking`: 엔진 delta가 문장 단위로 끊기면 즉시 TTS 대기열에 넣는다(답 완료를 기다리지 않음 → 첫 소리까지 단축).
- **끼어들기**: `seohaSpeaking` 중 음성 서버 VAD가 사용자 음성 시작을 알림(헤드폰 200ms, 스피커 400ms 연속) → 재생 멈춤(`audio:cancel`), TTS 대기열 비우기 → 플레이어가 실제로 재생한 위치(`message_index`, `chars`)로 엔진에 `turn.cancel` → `cancel.receipt`를 받은 뒤 끼어든 말을 `input.submit`. 잘린 기록은 엔진이 만든다([엔진 API](engine-api.md) E17이 유일한 정의). 0.3초 안에 멈춤 기준은 헤드폰일 때만 적용한다(스피커는 에코 오탐을 막으려고 더 늦다).
- 에코: 통화 중 재생 소리가 마이크로 다시 들어가지 않게 getUserMedia `echoCancellation: true`. 그래도 VAD 오탐이 있으면 재생 중 VAD 문턱을 올린다(R4에서 실측).

### 6.3 음성 재생 대기열 (renderer/audio/player.ts)

```text
 문장 큐: [s1, s2, …]  →  각 문장: requested → streaming(첫 청크) → playing → done
 재생: AudioContext 시각 t 누적 예약. 첫 청크 +0.08s, 문장 사이 0.25~0.5s 쉼(숨)
 cancel: 예약된 모든 source.stop(), 큐 비우기, 서버에 취소
```

립싱크: `source → analyser → destination`, 매 프레임 RMS → attack 40ms / release 120ms 평활 → `speech` 층.

## 7. 오류 모델

```ts
type AppError = {
  code: 'engine_unavailable'|'engine_rejected'|'auth_failed'|'daily_limit'|'quota_exceeded'
      | 'offline'|'storage_full'|'voice_unavailable'|'mic_denied'|'pack_invalid'|'internal';
  detail?: string;      // 엔진 detail_code (E5)
  retryable: boolean;
  userMessage: string;  // 해요체, 기존 오류 문구 표
  action?: 'openSettings'|'retry'|'openDataFolder'|'none';
};
```

- 엔진 `turn.failed`의 `internal_error`는 E5 `detail_code`로 원인을 나눈다.
- 오류는 서하의 말로 바꾸지 않는다(앱의 말, `Banner`). 단 통화 중 음성 서버가 잠깐 끊기면 서하 목소리 대신 자막만 이어 간다.

## 8. 저장

| 무엇 | 어디 | 형식 |
|---|---|---|
| 엔진 데이터 | `%APPDATA%\SeohaCompanion\engine\` | 엔진 소유(sqlite) |
| 앱 설정 | `%APPDATA%\SeohaCompanion\app-settings.json` | 스키마 버전 포함, 원자적 쓰기(임시 파일 → rename) |
| API 키 | `%APPDATA%\SeohaCompanion\secrets.bin` | `safeStorage.encryptStringAsync` (동기 API는 Electron 46에서 제거 예정이라 쓰지 않음) |
| 창 위치 | app-settings 안 | 모니터 ID + 상대 좌표 |
| 로그 | `%LOCALAPPDATA%\SeohaCompanion\logs\` | 아래 |
| 캐릭터 팩 | 사용자가 고른 폴더(경로만 설정에 저장) | 읽기 전용 |
| 음성 모델 | 팩 `voice/` 또는 사용자가 고른 폴더 | 읽기 전용 |

## 9. 로그·진단

- main·엔진·음성 서버 로그를 하루 단위 파일로, 7일·50MB 보관. JSON 줄.
- **대화 원문, 기억 본문, 음성, API 키는 로그에 쓰지 않는다**(프로젝트 규칙 4). 길이·seq·시간·코드만.
- "진단 내보내기": 로그 + 앱 설정(키 제외) + 버전 + 엔진 `/v1/metrics` 요약을 zip으로. 저장 위치를 사용자가 고른다.

## 10. 보안 경계

- 렌더러: `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, CSP `default-src 'self' pack:; script-src 'self'; connect-src 'none'`(렌더러는 네트워크를 쓰지 않는다). 오버레이 창만 Live2D 때문에 `script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' pack: data: blob:`. http·https·ws는 어느 창에도 없다. PixiJS는 `pixi.js/unsafe-eval` 모듈을 쓰고 텍스처 작업자를 끈다([R0 결정](r0-decisions.md) 2).
- `pack://` 프로토콜: 팩 폴더 밖 경로·`..`·절대 경로는 400. 확장자 허용 목록(json, moc3, png, webp, jpg, ogg, motion3.json 등).
- `will-navigate`·`new-window` 차단, 외부 링크는 `shell.openExternal`에 허용 목록(라이선스 페이지)만.
- 엔진·음성 서버: 127.0.0.1, 실행마다 바뀌는 토큰, Host·Origin 검사(E1).
