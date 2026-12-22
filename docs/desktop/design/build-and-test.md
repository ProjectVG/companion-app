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

`.github/workflows/ci.yml`. feat/m2-desktop·main 대상 PR과 두 브랜치 push에서 돈다. 비밀값과 실제 모델 호출은 없다.

| 작업 | 내용 |
|---|---|
| engine | uv + Python 3.12, `engine/ci-requirements.txt`(torch 없는 최소 의존성), `pytest engine/tests`. 큰 모델이 필요한 시험은 `unittest.skipUnless`로 이미 건너뛴다(별도 마커 불필요). uv 캐시 사용 |
| desktop | `npm ci`, typecheck, vitest, build, check-licenses. npm 캐시 사용 |
| e2e (desktop 뒤) | `messenger.e2e.mjs`를 `COMPANION_TEST_DISPLAY=hidden`, echo 응답기, 가짜 음성, 엔진 시험 팩(`engine/tests/fixtures/pack`)으로 실행. 그 뒤 `overlay.e2e.mjs --no-model`, `visit.e2e.mjs`(시험 장면 팩 `desktop/tests/fixtures/scene-pack`)를 같은 hidden 모드로 실행한다. 실패해도 캡처(png)와 결과 json을 artifact `e2e-out`으로 올린다 |

### CI에서 뺀 것

- **overlay.e2e.mjs 전체와 visit.e2e의 Live2D 확인**: Live2D 시험 모델(개인용)과 Cubism Core가 필요하다. 둘 다 저장소에 없고 라이선스상 CI에 넣을 수 없다. `fetch-cubism-core`는 CI에서 실행하지 않는다. CI는 이 부분을 skip으로 남긴다(visit: 서하가 서는지·발밑 그림자 / overlay: 시선·표정·말풍선·프레임·퇴장).
- **설치본 빌드(`npm run dist`)**: 이번 범위 밖. 나중에 태그(`v*`) 릴리스 작업으로 추가할 수 있다(fetch-python → install-engine → check-licenses → electron-builder → check-bundle, 산출물은 release artifact). 코드 서명은 소유자 결정 사항이다.

### overlay E2E 중 모델 없이 도는 부분(구현됨)

`node e2e/overlay.e2e.mjs --no-model --display hidden`: 창 위치, 창 위에 앉기·따라가기·닫으면 떨어지기, 구석 숨기기·내밀기, CPU(한 코어의 25% 이하. 러너 변동이 커서 모델 있을 때의 5%보다 넉넉히), 렌더러 오류 없음. 시선·표정·말풍선·프레임 수·퇴장은 캐릭터를 그려야 해 skip(결과 json의 `skipped`). `--display hidden`은 창을 화면에 띄우지 않고(메인이 `show`를 막음) 위치만 받아 주므로 보조 모니터가 없는 CI에서 돈다. 모델 없이 오버레이는 "캐릭터 팩이 없어요" 안내만 띄운다.
