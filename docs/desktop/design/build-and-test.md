# 빌드·배포·검증

2026-12-14 · Claude Opus 5.5. 버전은 2026-12-14 조사 기준이며, 구현 시작 때 다시 고정한다.

## 1. 도구와 버전

| 항목 | 고정 | 비고 |
|---|---|---|
| Electron | 45.x (최신 45.7.0, Chromium 156, Node 24) | 46에서 safeStorage 동기 API 제거 예정 → 비동기만 사용 |
| 빌드 | electron-vite, TypeScript strict | |
| 패키징 | electron-builder 26.18, NSIS `oneClick`, `perMachine:false` | 사용자별 설치 기본값 |
| 엔진 런타임 | python-build-standalone 20261211, CPython 3.12.16 install_only (47.5MB) | |
| torch | 2.15.0 CPU 휠 (~127MB 압축) | 검색 모델용. 설치 후 크기는 R0에서 실측 |
| 검색 모델 | 첫 실행 때 내려받기(E10 `fetch-models`) | 설치 파일에 넣지 않는다 |
| Live2D | untitled-pixi-live2d-engine 1.5.x + PixiJS 8, Cubism Core R3(5.0.0)는 빌드 때 받아 해시 확인 후 넣음(저장소 커밋 금지) | [R0 결정](r0-decisions.md) 1 |
| 음성 | 설치 파일에 넣지 않음. 사용자 CUDA 환경을 설정에서 지정 | [음성 서버](voice-server.md) 1절 |
| 글꼴 | Pretendard, MaruBuri woff2 + OFL 파일 | |

## 2. 빌드 순서

```text
scripts/
  fetch-python.ts      python-build-standalone 받기 + SHA256 확인 → build/python/
  install-engine.ts    build/python 에 engine 의존성 설치(잠금 파일 requirements-desktop.lock, --require-hashes)
  fetch-cubism-core.ts Cubism SDK for Web에서 live2dcubismcore.min.js 받기(라이선스 동의는 사람이 한 번, 파일 해시 고정)
  check-contrast.ts    디자인 토큰 대비 검사
  check-licenses.ts    npm·pip 의존성 라이선스 허용 목록 검사(GPL 계열 차단)
```

electron-builder `extraResources`: `build/python → python/`, `engine/src → engine/`, `engine/characters → engine/characters/`. 설치 파일 크기 목표 < 600MB(압축). NSIS 2GB 한계에서 멀다. 넘으면 torch를 첫 실행 내려받기로 옮긴다.

## 3. 서명·업데이트

- 코드 서명 인증서는 소유자 결정 사항(비용). 서명 전까지 SmartScreen 경고를 설치 안내에 적는다.
- 자동 업데이트(electron-updater)는 서명 뒤에 켠다. 그 전에는 정보 화면에 "새 버전 확인" 링크(릴리스 페이지)만.
- 업데이트 때 엔진 DB 형식 이전은 E13(백업 후 이전).

## 4. 시험 층

| 층 | 도구 | 무엇 | 실행 |
|---|---|---|---|
| 엔진 단위 | 기존 unittest | E·L 변경, 세계 모델(가짜 시계·가짜 모델), 하루 계획 검증, 사람 속도 분포 | CI |
| 음성 단위 | pytest, 가짜 TTS/STT | 프레임, 큐, 취소, 에코 필터 | CI |
| 데스크톱 단위 | Vitest | IPC 스키마, 상태 패치, SSE 파서·재연결, 캐릭터 연출 층(시드 고정), 플레이어 예약 계산, 팩 검증 | CI |
| 계약 | Vitest + 실제 엔진(echo, 가짜 시계) | IPC → 엔진 → SSE 왕복, reset·epoch, 채널 묶기, 통화 취소 | CI |
| 화면 | Playwright(Electron) | 첫 실행, 메시지 보내기·읽음·쓰는 중, 피드 좋아요·댓글, 놀러 가기 진입·물건·나가기, 같이 있기 토글, 통화(가짜 음성 서버), 서재, 키보드만으로 전체 흐름, axe 접근성 | CI(Windows 러너) |
| 시각 | Playwright 스크린샷 비교 | 주요 화면 × 밝음/어두움 × 시간대 빛 | CI, 차이는 사람이 승인 |
| 하루 시나리오 | 가짜 시계 24시간 압축 실행 | 세계 일관성(컨셉 10절): 자는 시간 게시 0, 옷·장소 어긋남 0, happenings 모순 0(가짜 모델 고정 응답) | CI 야간 |
| 살아 있음 | 30분 파라미터 기록 | 깜빡임 변동계수, 큰 동작 반복 | 수동(R3) |
| 음성 성능 | GPU PC | 첫 소리, 끼어들기, 통화 왕복 | 수동(R3·R4) |
| 실제 모델 | 소유자 승인 시만 | 하루 계획 품질, 채널 말투, 페르소나 유지 | 수동(비용) |
| 2주 사용 | 소유자 | "거기 있다 / 기계 같다" 기록 | R7 |

## 5. 성능 예산

| 항목 | 목표 |
|---|---|
| 앱 시작 → 메시지 화면 | 2초(엔진 준비와 무관하게 화면 먼저) |
| 메시지 보내기 → 화면 반영 | 50ms |
| 서하 첫 글자(사람 속도 대기 제외) | p50 3초 (T-CONV-1) |
| 오버레이 프레임 | 60fps, 메인 스레드 프레임당 4ms 이하, 가려지면 정지 |
| 메모리, 앱(main·렌더러·GPU 프로세스, 오버레이 포함) | 작업 집합 1.2GB 이하(R0 990MB) |
| 메모리, 엔진(검색 모델 포함) | 작업 집합 3.2GB 이하, 앱과 합쳐 3.7GB 이하(R7 설치본 실측 엔진 3.0GB·앱 0.5GB, [R0 결정](r0-decisions.md) 3). 최소 사양 RAM 16GB |
| 유휴 CPU(오버레이 표시 중) | 3% 이하(4코어 기준) |
| 메시지 1만 개 스크롤 | 끊김 없음(가상 목록) |

## 6. 단계별 완료 조건

각 R 단계([로드맵](roadmap.md))는 다음을 모두 만족해야 끝난다.

1. 해당 층 시험이 CI에서 통과.
2. 키보드만으로 새 기능을 쓸 수 있음(Playwright).
3. 상태 × 화면 점검 표([화면 명세](screens.md) 10절)의 해당 열을 시험 또는 수동 기록으로 확인.
4. 로그에 대화 원문이 없음(자동 검사: 시험 대화의 표식 문자열이 로그에 나오면 실패).
5. 소유자가 직접 써 보고 "기계 같은 순간" 기록을 남김.

## 7. CI (GitHub Actions)

`.github/workflows/ci.yml`. main 대상 PR과 main push에서 돈다. 비밀값과 실제 모델 호출은 없다.

| 작업 | 내용 |
|---|---|
| changes | 고르기 스크립트의 시험을 돌리고, PR에서 바뀐 파일로 아래 작업과 화면 시험 목록을 정한다. main push는 언제나 전부 |
| engine | uv + Python 3.12, `engine/ci-requirements.txt`(torch 없는 최소 의존성), `pytest engine/tests -n auto`. 큰 모델이 필요한 시험은 `unittest.skipUnless`로 건너뛴다 |
| desktop | `npm ci`, typecheck, vitest(실제 엔진을 띄우는 계약 시험 포함), build, check-licenses |
| e2e (이름) × 최대 7 | `messenger-chat`, `messenger-settings`, `messenger-layout`, `portraits`, `photos`, `overlay`, `visit`을 동시에. `COMPANION_TEST_DISPLAY=hidden`, echo 응답기, 가짜 음성. 실패해도 캡처와 결과 json을 artifact `e2e-out-<이름>`으로 올린다 |
| ci-ok | 위 결과를 모은다. 고른 작업은 성공, 고르지 않은 작업은 건너뜀이어야 통과한다. 그 밖(실패·취소, 고른 작업의 건너뜀, 고르지 않은 작업의 실행)은 실패 |

### PR에서 도는 시험

규칙은 [`.github/scripts/select-tests.mjs`](../../../.github/scripts/select-tests.mjs) 한 곳에 있고 `select-tests.test.mjs`가 확인한다. 파일마다 위에서부터 처음 맞는 줄을 쓰고, 여러 파일이면 합친다. main push이거나 바뀐 파일을 알아내지 못하면 전부 돈다.

| 바뀐 파일 | engine | desktop | 화면 시험 |
|---|---|---|---|
| `.github/**`, `engine/**`(`.md` 포함: 설치본에 담긴다) | ○ | ○ | 전부 |
| `docs/**`, `*.md`(`desktop/licenses` 제외) | | | 없음 |
| `desktop/e2e/<이름>.e2e.mjs` | | ○ | 그 시험(`messenger`는 셋) |
| `desktop/src/main/images/**` | | ○ | portraits, photos, messenger-chat |
| `desktop/src/main/visit/**`, `renderer/app/visit/**`(CSS 제외) | | ○ | visit |
| `desktop/src/main/overlay/**`, `renderer/overlay/`의 `Overlay`·`Effects`·`TalkButton`·`bubble-layout`·`speaker`·`main`·`index.html`·`overlay.css` | | ○ | overlay |
| `desktop/tests/fixtures/scene-pack/**`(`engine/tests/test_visit.py`도 읽는다) | ○ | ○ | visit, overlay |
| 그 밖의 `desktop/**` | | ○ | 전부 |
| 위에 없는 모든 파일(`voice/**`, `assets-src/**` 등) | ○ | ○ | 전부 |

전용 폴더는 import를 따라가 정했다. 아래는 이름만 보면 전용 같지만 넓게 도는 것들이다.

- `renderer/overlay/core.ts`, `stage.ts`는 아바타 화면이, `sentences.ts`는 통화 화면이 쓴다.
- `renderer/app/visit/visit.css`는 앱 창에 전역으로 불려 `.stage`, `.layer` 같은 넓은 선택자가 다른 화면에 번질 수 있다.
- messenger 4절은 감춘 기능의 단축키 미등록과 요청 거절을 확인하지만, 그 판단은 `main/index.ts`와 `main/ipc/handlers.ts`에 있다. `main/overlay`와 `main/visit`에는 기능 플래그를 읽는 코드가 없어 전용으로 둔다.
- `main/images`는 친구를 추가·삭제할 때도 지나므로 messenger의 대화 부분을 함께 돈다.
- `engine/**`에 desktop이 들어가는 것은 계약 시험과 단위 시험이 `engine/src`, `engine/characters`, 시험 팩을 읽기 때문이다.

새로 전용 폴더를 만들면 규칙에 넣기 전까지는 전부 돈다. 규칙에 적은 파일을 옮기거나 지우면 스크립트 시험이 실패한다. 다만 전용 파일을 다른 화면에서 새로 import하는 것은 시험이 잡지 못한다. 그때는 main push의 전체 실행에서 드러난다.

### messenger 시험 나누기

`messenger.e2e.mjs --part chat|settings|layout`. 인자가 없으면 예전처럼 한 앱으로 차례로 돈다.

| 부분 | 도는 것 | 시작 상태 |
|---|---|---|
| chat | 1~5절(설정 동작과 창 크기 제외) | 빈 데이터 |
| settings | 옮김 표의 설정 동작(`settingsWork`) | 앱 이름을 바꿔 둔 설정, 메시지 두 개 |
| layout | 창 크기마다 넘침·이름표·키보드(`layoutHolds`) | 설정을 다 바꾼 뒤의 값(긴 경로, 펼친 고급 칸), 캐릭터 이름 `지호`, 메시지 두 개 |

settings와 layout은 앞 절이 남기던 상태를 스스로 만든다. 확인 이름은 하나도 줄지 않았고, settings에는 "설정을 바꾼 뒤에도 대화가 된다"와 준비 확인이 더 있다. 구간별 시간은 artifact의 `timings.json`과 작업 로그의 `시간 …` 줄에 남는다.

**필수 검사(제안, 아직 걸지 않음).** 2026-12-25 기준 main에는 branch protection도 ruleset도 없다. 건다면 main에 "PR 필수"와 필수 검사 `ci-ok` 하나만 건다. 작업 이름 하나만 걸면 matrix를 늘리거나 작업 이름을 바꿔도 설정을 고치지 않는다. `release`의 작업은 걸지 않는다(경로가 맞지 않는 PR에서는 아예 돌지 않아 "대기"로 남는다).

### CI에서 뺀 것

- **overlay.e2e.mjs 전체와 visit.e2e의 Live2D 확인**: Live2D 시험 모델(개인용)과 Cubism Core가 필요하다. 둘 다 저장소에 없고 라이선스상 CI에 넣을 수 없다. `fetch-cubism-core`는 CI에서 실행하지 않는다. CI는 이 부분을 skip으로 남긴다(visit: 서하가 서는지·발밑 그림자 / overlay: 시선·표정·말풍선·프레임·퇴장).
- **설치본 빌드**: `ci.yml`이 아니라 `release.yml`이 한다(8절).

### overlay E2E 중 모델 없이 도는 부분(구현됨)

`node e2e/overlay.e2e.mjs --no-model --display hidden`: 창 위치, 창 위에 앉기·따라가기·닫으면 떨어지기, 구석 숨기기·내밀기, CPU(한 코어의 25% 이하. 러너 변동이 커서 모델 있을 때의 5%보다 넉넉히), 렌더러 오류 없음. 시선·표정·말풍선·프레임 수·퇴장은 캐릭터를 그려야 해 skip(결과 json의 `skipped`). `--display hidden`은 창을 화면에 띄우지 않고(메인이 `show`를 막음) 위치만 받아 주므로 보조 모니터가 없는 CI에서 돈다. 모델 없이 오버레이는 "캐릭터 팩이 없어요" 안내만 띄운다.

### CI 설계 결정 (2026-12-25)

조사 전에 낸 안을 공식 문서와 비교해 정했다.

| 주제 | 고른 것 | 다른 안과 비교 |
|---|---|---|
| E2E 시간 | 셋을 matrix로 동시에, `needs: desktop` 제거 | 기능 플래그로 감춘 화면(`visit`·`overlay`)은 관련 파일이 바뀔 때만 도는 안: 동시에 돌면 전체 시간은 가장 긴 것 하나라 이득이 작고, 화면 코드와 파일의 대응표가 틀리면 조용히 놓친다. 공개 저장소라 러너 시간 요금도 없다 |
| 문서만 바뀐 PR | 작업의 `if:`로 건너뜀 | workflow의 `paths-ignore`: 건너뛴 workflow의 필수 검사는 계속 "대기"로 남는다[^required]. 경로 판별용 외부 action: `git diff` 세 줄이면 돼서 공급망을 늘리지 않는다 |
| 결과 모으기 | `ci-ok`(`if: always()`) | 작업마다 필수 검사: `if:`로 건너뛴 작업은 "성공"으로 보고되고, 앞 작업이 실패해 건너뛴 작업은 병합을 막지 않을 수 있다[^required] |
| `pytest` | `pytest-xdist -n auto`, 임시 폴더는 D: | 시험마다 임시 폴더와 빈 포트를 쓴다. 로컬에서 4개 병렬 6번, 8개 병렬 3번 모두 505개 통과, 4개 병렬이 1개의 2배 이상 빨랐다 |
| 캐시 | uv는 main만 저장(`save-cache`)[^uv], npm은 `setup-node` 기본 그대로 | PR은 원래 main(대상 브랜치)의 캐시를 읽는다[^cache]. PR마다 쌓인 캐시는 잠금 파일이 main과 달랐던 때의 것이었다. `setup-node`에는 읽기만 하는 선택지가 없고[^node], `actions/cache`로 직접 짜면 단계가 늘어 그대로 둔다 |
| main 연속 병합 | main은 커밋마다 따로 묶어 취소하지 않음 | 취소하지 않기만 하면 대기 중인 앞 실행은 여전히 새 실행으로 바뀐다(`queue: max`로 줄 세울 수는 있다)[^concurrency]. 릴리즈 검사가 태그 커밋의 CI 성공을 보므로 커밋마다 결과가 있어야 한다 |
| 안전 | 최소 `permissions`, `persist-credentials: false`, action은 커밋 SHA 고정, `pull_request_target` 안 씀[^secure] | 태그(`@v4`) 고정은 태그가 옮겨질 수 있다[^secure] |
| 고정한 action 갱신 | Dependabot 월 1회, 묶음 PR, 7일 지난 판만[^dependabot] | 손으로 갱신: 잊기 쉽다. SHA 고정에서도 옆의 버전 주석까지 고쳐 준다 |

### 영향받는 시험만 돌리기 (2026-12-26)

화면 시험이 늘면서 main CI가 8분 12초가 됐다(PR 37 뒤에는 약 5분). 위 표의 "감춘 화면은 관련 파일이 바뀔 때만" 안을 2026-12-25에는 고르지 않았지만, 바뀐 부분과 상관없는 시험이 도는 것을 소유자가 지적해 다시 정했다. 틀린 대응표가 조용히 놓치는 위험은 넓게 잡는 규칙, 스크립트 시험, main의 전체 실행으로 줄인다.

| 주제 | 고른 것 | 다른 안과 비교 |
|---|---|---|
| 긴 시험 | messenger를 한 파일 안에서 세 부분으로 나눔 | 파일 셋으로 분리: 도우미(`setView`, `shot` 등)를 따로 빼야 해 옮기는 코드가 많다. 확인이나 기다림을 줄이기: 시험이 약해진다 |
| 고르기 | 단위 시험이 있는 Node 스크립트, `ci.yml`은 결과만 사용 | 경로 판별 외부 action: 남의 코드가 늘고 "모르면 전부" 규칙을 표현하기 어렵다. YAML 안의 셸: 시험할 수 없다 |
| matrix | 고른 목록을 `fromJSON`으로 `matrix.include`에[^matrix], 빈 목록은 `if`로 건너뜀[^jobif] | 작업마다 `if`: 화면 시험 일곱 개를 작업 일곱 개로 적어야 한다 |
| ci-ok | `needs.*.result`[^needs]를 `changes`의 출력과 대조 | "건너뜀은 통과": 잘못 건너뛴 작업이 병합을 막지 못한다 |

### 숨긴 창의 프레임 (2026-12-26)

느린 가장 큰 원인은 시험 양이 아니었다. `--display hidden`의 한 번도 보이지 않은 창은 프레임이 초당 1번만 나와, 누르기 전에 프레임 두 개를 기다리는 Playwright의 클릭·입력이 한 번에 2초씩 걸렸다(로컬 실측: `requestAnimationFrame` 두 번 1975ms, 클릭 2025ms). `desktop/e2e/frames.mjs`가 `webContents.beginFrameSubscription`을 걸면 32ms, 47ms가 된다. messenger, portraits, photos, visit가 앱을 띄운 직후에 부른다. overlay는 CPU를 재므로 걸지 않는다.

| 시도 | 결과(rAF 두 번) |
|---|---|
| `backgroundThrottling` 끄기, 절전 끄는 Chromium 스위치 셋 | 그대로 약 1960ms |
| `--disable-frame-rate-limit --disable-gpu-vsync` | 2ms. 프레임이 무제한이라 실제 창과 다르다 |
| 프레임 구독(고른 것) | 32ms. 보이는 창과 비슷하고 앱 코드는 바꾸지 않는다 |

빨라지면서 설정 시험의 대기 하나가 빠져 있던 것이 드러났다. 팩 폴더를 바꾸면 앱이 엔진을 다시 띄우는데 시험이 그대로 다음 설정을 읽었다. 다시 연결될 때까지 기다리게 했다.

### 시간 (GitHub `windows-latest`)

| 작업(단계) | 전 | 후 |
|---|---|---|
| **전체(시작 → 끝)** | **8분 9초** | **4분 48초** |
| engine | 2분 55초 (pytest 152초) | 48초 (pytest 24초) |
| desktop | 1분 1초 | 1분 5초 |
| e2e | 6분 54초 (desktop 뒤, 셋을 차례로) | 아래 셋을 동시에 |
| e2e messenger | 133초 (단계) | 3분 20초 (단계 135초) |
| e2e overlay | 45초 (단계) | 2분 2초 (단계 50초) |
| e2e visit | 188초 (단계) | 4분 25초 (단계 194초) |
| changes, ci-ok | - | 4초, 3초 |

전은 실행 51771294823, 후는 51775279526. 이제 가장 긴 것은 visit E2E다. 더 줄이려면 e2e 스크립트 안을 고쳐야 한다.

`pytest`를 병렬로 돌리기만 했을 때는 151초 그대로였고 시험 하나가 26초까지 걸렸다. 임시 폴더를 D:(`RUNNER_TEMP`)로 옮기자 24초가 됐다. 러너의 C: 디스크가 병목이었다.

릴리즈 시험 빌드(51775279489): 전체 5분 46초, build 작업 5분 31초(`npm run dist` 4분 48초). 설치 파일 419.9MiB(약 440MB), `check-bundle` 통과(첫 실행 51774434222에서 31,361개 중 금지 파일 0개, build 작업 4분 35초).

### 2026-12-26의 시간

전은 main `aa6e0f2`의 실행 51940237589, 후는 이 변경의 PR 실행 51954545335(1차와 재실행)이다. 모든 파일이 바뀐 것으로 고른 전체 실행이다. 일부만 도는 PR은 고르기 스크립트 시험으로만 확인했고 실제 PR에서는 아직 보지 못했다.

| 작업(E2E 단계) | 전 | 후 1 | 후 2 |
|---|---|---|---|
| **전체(시작 → 끝)** | **8분 12초** | **2분 12초** | **2분 28초** |
| messenger (한 작업) | 7분 40초 (404초) | 아래 셋 | |
| messenger-chat | | 100초 (56초) | 118초 (60초) |
| messenger-settings | | 81초 (28초) | 74초 (27초) |
| messenger-layout | | 85초 (29초) | 96초 (30초) |
| visit | 4분 12초 (193초) | 95초 (47초) | 110초 (52초) |
| portraits | 2분 44초 (102초) | 82초 (25초) | 78초 (22초) |
| photos | 105초 (59초) | 108초 (47초) | 95초 (43초) |
| overlay | 107초 (51초) | 104초 (50초) | 121초 (50초) |
| desktop | 72초 | 79초 | 56초 |
| engine | 61초 | 86초 | 65초 |
| changes, ci-ok | 6초, 5초 | 4초, 3초 | 5초, 4초 |

가장 긴 작업은 overlay와 messenger-chat(100~120초)이고 그중 절반쯤이 준비(체크아웃, 의존성, 빌드)다. 더 줄이려면 준비를 나눠 쓰는 쪽을 봐야 한다.

## 8. 릴리즈 (`.github/workflows/release.yml`)

| 작업 | 러너·권한 | 하는 일 |
|---|---|---|
| guard | ubuntu, 읽기 | (태그일 때) 태그 = `v` + `desktop/package.json` 버전, 태그 커밋이 main에 있음, 그 커밋의 main push CI 성공 |
| build | windows, 읽기 | `npm ci` → `npm run dist`(fetch-python → install-engine → check-licenses → build → electron-builder → check-bundle) → SHA256 → artifact `installer`(3일) |
| draft | ubuntu, `contents: write` | 태그 push일 때만. SHA256을 다시 확인하고 `.github/release-notes.md`로 **초안**을 만든다. 병합한 PR 목록이 뒤에 붙는다 |

시험 빌드는 태그 없이 한다: Actions → release → Run workflow, 또는 설치본 설정(`release.yml`, `electron-builder.yml`, `scripts/*.mjs`, `package*.json`, 잠금 파일 등)을 바꾸는 PR. 시험은 artifact만 남기고 릴리즈를 만들지 않는다.

### 첫 릴리즈를 내는 순서

1. `desktop/package.json`과 `package-lock.json`의 버전을 올리는 PR을 만들어 main에 병합한다(`cd desktop; npm version <버전> --no-git-tag-version`). 지금 버전(0.3.0) 그대로 첫 릴리즈를 내면 이 단계는 건너뛴다.
2. 병합 커밋의 main CI(`ci`)가 통과할 때까지 기다린다.
3. 그 커밋에 태그를 달아 올린다.

   ```powershell
   git fetch origin
   git tag v<버전> origin/main
   git push origin v<버전>
   ```

4. Actions의 `release`가 끝나면 Releases의 초안을 연다. "바뀐 점"을 쉬운 말로 적고, 설치 파일과 `.sha256`이 있는지 본다. 가능하면 설치 파일을 받아 설치해 본다(CI는 설치 파일을 실행하지 않는다).
5. **Publish release**를 누른다. 누르기 전에는 아무에게도 보이지 않는다.

실패하면: 검사에서 멈췄으면 원인을 고치고 "Re-run jobs"(태그가 틀렸으면 태그를 지우고 다시). 초안이 이미 있으면 덮어쓰지 않으므로 초안을 지우고 다시 돌린다.

### 설치본에 개인 자료가 들어가지 않는 이유

- CI는 저장소를 새로 받은 상태에서 만든다. 커밋하지 않는 파일(`.env`, `vendor/`의 Cubism Core와 모델, 개인 캐릭터 팩)은 처음부터 없다.
- build 작업에는 secret이 없고 `fetch-cubism-core`를 부르지 않는다.
- `check-bundle`이 Live2D 모델·Cubism Core·모델 가중치·음성·Warfarin 파일을 막는다.
- `engine/characters`는 통째로 담긴다. 여기에 커밋한 것은 공개 설치본에 들어간다.

### 릴리즈 설계 결정 (2026-12-25)

| 주제 | 고른 것 | 다른 안과 비교 |
|---|---|---|
| CI 통과 확인 | 태그 커밋의 `ci.yml` main push 성공 기록을 API로 확인 | release에서 시험을 다시 돌림: CI 한 번만큼 더 걸리고 같은 시험이 두 군데가 된다. 대신 태그는 CI가 돈 커밋(main의 push 끝 커밋)에만 달 수 있다 |
| 초안 만들기 | `gh release create --draft --verify-tag`[^gh] | 외부 release action: 쓰기 권한을 남의 코드에 준다. electron-builder의 publish: build 작업에 쓰기 권한이 필요해진다(`--publish never` 유지[^eb]) |
| 권한 | 만드는 작업과 올리는 작업을 나눔 | 한 작업: npm·pip 패키지의 코드가 쓰기 토큰이 있는 작업에서 돈다[^secure] |
| 캐시 | 릴리즈 빌드는 읽지 않음 | `build/python` 캐시: 첫 시험 빌드에서 `install-engine`은 약 40초, NSIS 압축이 약 2분 50초였다. 캐시로 아낄 수 있는 것은 많아야 40초이고 torch를 담은 큰 폴더를 되살리는 시간이 든다. 해시를 확인하지 않는 파일이 설치본에 들어가므로 넣지 않는다 |

### 나중에 붙일 것

- **코드 서명**: build 작업의 `npm run dist`에 인증서를 secret으로 넘긴다. 그 작업은 태그에서만 secret을 받게 GitHub environment로 묶는다.
- **자동 업데이트**(electron-updater, 서명 뒤): `electron-builder.yml`에 `publish`를 넣고 draft 작업이 `latest.yml`과 `.blockmap`을 함께 올린다.

[^matrix]: <https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/run-job-variations> (앞 작업의 출력을 `fromJSON`으로 matrix에 넣기)
[^jobif]: <https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idif> (`jobs.<job_id>.if`는 `strategy.matrix`보다 먼저 평가된다)
[^needs]: <https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#needs-context> (`result`는 `success`·`failure`·`cancelled`·`skipped`)
[^required]: <https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks>
[^uv]: <https://github.com/astral-sh/setup-uv/blob/v10.4.2/action.yml>
[^cache]: <https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching>
[^node]: <https://github.com/actions/setup-node/blob/v7.2.0/README.md>
[^concurrency]: <https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency>
[^secure]: <https://docs.github.com/en/actions/reference/security/secure-use>
[^dependabot]: <https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference>
[^gh]: <https://cli.github.com/manual/gh_release_create>
[^eb]: <https://github.com/electron-userland/electron-builder/blob/master/website/docs/publish.md>
