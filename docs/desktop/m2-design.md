# M2 데스크톱 앱 설계

2026-12-14 · Claude Sonnet 5.5 작성. [역할 규칙](../working-agreement.md)은 설계를 Opus에 맡기므로 **구현 전에 Opus 설계 검토가 필요하다.** 구현·검증은 Claude Sonnet이 맡는다. 기준 요구사항은 [데스크톱 수용 기준](acceptance.md)과 [마일스톤](../product/companion-ai-milestones.md)이다.

**엔진 기준은 M1 마무리가 병합된 `origin/main`(`e45e667`, [PR 2](https://github.com/ProjectVG/companion-app/pull/2))이다.** 아래 `engine/...` 설명은 병합 전 브랜치 끝(`10859e7`)을 읽은 결과다.

## 0. 요약

- 앱은 **Electron**, 엔진은 **지금의 Python 코드를 그대로 동봉**해 앱이 켜고 끈다. 같은 저장소의 `desktop/`에 둔다.
- 대화 창을 닫으면 트레이에 남고, 먼저 온 말은 Windows 알림으로 띄운다.
- API 키는 Windows 사용자 계정으로 암호화해 저장한다.
- 검색 모델(약 4.5GB)은 설치 파일에 넣지 않고 첫 실행 때 받는다.
- 앱을 만들기 전에 **엔진을 먼저 고쳐야 한다.** 그중 두 가지는 앱 사용을 막는다: 지금 서버는 아무 웹페이지의 요청도 받고, 평가 예산 40회 상한 때문에 십여 번 대화하면 답이 끊긴다.

## 1. 범위와 수용 기준

### M2에 포함

| ID | 만들 것 | 합격 확인(요약) |
|---|---|---|
| DESK-01 | 설치 파일, 첫 실행 안내, 아이콘 실행 | 개발 도구 없는 환경에서 설치 → 설정 → 첫 답변. 서버를 따로 켜지 않는다 |
| DESK-02 | 대화 화면 | 입력·전송 중·응답 중·완료·실패 구분, 긴 답과 이전 메시지 탐색 |
| DESK-03 | 종료·재개 | 앱 종료·재부팅 뒤 이력·기억·감정·관계 유지, 응답 중 종료는 미완료로 표시, 재시도해도 확정 턴 중복 0 |
| DESK-04 | 설정·기억·데이터 | 연결 설정 수정, 기억 근거 열람·정정·삭제(범위 확인 후), 내보내기 |
| DESK-05 | 장애 복구 | 서버 시작 실패·모델 연결 실패를 알리고, 고친 뒤 앱에서 재시도 |
| DESK-06 / NFR-12 | PC 알림 | 창을 닫아도 알림, 누르면 그 대화로, 이력 1건. OS 알림 끔 → 알림 0건, 먼저 말 걸기 끔 → 생성 0건 |
| NFR-16 | 로컬 사용 기록 | 항목 확인·켜기·끄기·삭제, 기간·버전별 요약, 답변 평가 표시 |
| NFR-05 | 비용 보기 | 호출 수·토큰·(단가를 넣었으면) 금액 |
| M2 완료·성공 | 설치 앱에서 M1 평가 재통과, 매일 2주 사용 | 개발 명령·수동 서버 기동 0회, 대화 유실·중복 0건 |

지연 목표는 제품 소유자 결정(TTFT 3초 이내)을 따른다. PRD `T-CONV-1`과 수용 기준에는 아직 2초라서 구현 단계에서 변경 이력과 함께 고친다. 완료 p95 10초(`T-CONV-3`)는 그대로다.

### M2에서 제외

다른 기기·커스텀 캐릭터·음성, CTRL-03(답변별 사용 기억, 권장)·CTRL-05(잠금, 권장)·CTRL-06(공유 범위), 자동 업데이트, 코드 서명, GPU 사용, Gemini·Codex 연결의 화면 설정(명령행에는 남는다).

## 2. 구조

```text
┌ Electron 앱 ────────────────────────────────────────────┐
│ renderer(화면, sandbox)                                  │
│     │ preload IPC (정해진 함수만)                         │
│ main: 엔진 켜기/끄기 · HTTP+SSE 호출 · 트레이 · 알림 · 키  │
└─────┬───────────────────────────────────────────────────┘
      │ 127.0.0.1:임의 포트 + 실행마다 새 토큰
┌ 엔진(동봉 python.exe) ──────────────────────────────────┐
│ 대화·기억·감정·관계·먼저 말 걸기·저장 (지금 코드)          │
└─────────────────────────────────────────────────────────┘
```

### 책임 경계

| 엔진 | 앱 |
|---|---|
| 대화 이력, 기억, 상태, 먼저 말 걸기 판단, 사용 기록, 모델 호출 | 실행·종료, 화면, 알림, 키 보관, 모델 파일 준비, 파일 저장 대화상자 |

앱은 엔진의 DB 파일을 읽거나 쓰지 않는다. 화면(renderer)은 HTTP를 직접 부르지 않는다. 토큰과 키는 main에만 있다. 대화·기억 텍스트는 HTML로 해석하지 않고 글자로만 그린다.

앱이 따로 저장하는 것은 창 위치, 알림 설정, 마지막으로 알린 `seq`, 접수 확인 전의 보낸 메시지(`message_id`+본문 1건)뿐이다.

### 파일 위치

| 위치 | 내용 | 전체 삭제 |
|---|---|---|
| 설치 폴더 `%LOCALAPPDATA%\Programs\<앱>` | Electron, Python, 패키지, `engine/{src,characters,vendor}` | 유지 |
| `%APPDATA%\<앱>\data` | 엔진 데이터(DB, 벡터 캐시, 사용량) | 지움 |
| `%APPDATA%\<앱>` | 앱 설정, 암호화한 키, 보내기 대기 1건, 로그 | 지움(키는 선택) |
| `%LOCALAPPDATA%\<앱>\models` | 검색 모델(`HF_HOME`) | 유지(선택해서 지움) |

`engine/`의 폴더 배치는 그대로 옮긴다. `character.py`와 `memlab_adapter.py`가 상대 경로(`parents[2]`)를 쓰기 때문이다.

### 실행

1. 단일 실행 잠금(`requestSingleInstanceLock`). 두 번째 실행은 기존 창을 띄운다.
2. 설정(키, 모델 ID, 검색 모델)이 없으면 첫 실행 안내로 간다.
3. main이 32바이트 토큰을 만들고 엔진을 실행한다.
   `python.exe -I -X utf8 -B -u -m companion_engine serve --managed --responder openai --openai-model <ID> --port 0 --data-dir <...> --app-version <V> --daily-call-limit <N> [--openai-price-file <...>]`
   환경변수: `OPENAI_API_KEY`, `COMPANION_TOKEN`, `HF_HOME`, `HF_HUB_OFFLINE=1`, `TIKTOKEN_CACHE_DIR`. `-I`는 사용자의 `PYTHON*` 환경을 무시한다. 엔진 경로는 동봉 Python의 `site-packages`에 `.pth`로 등록한다.
4. 엔진이 stdout에 한 줄 `{"type":"ready","port":N,"api_version":1}`를 낸다. 60초 안에 없으면 시작 실패다.
5. `/v1/health`의 예열 상태를 보며 "기억 준비 중"을 표시한다(M1 실측 약 11~39초). 입력은 받는다. 예열이 실패하면 "기억 검색이 제한됨"을 띄운다.
6. `/v1/events?after_seq=0`으로 이력을 받는다.

### 종료

| 상황 | 동작 |
|---|---|
| 창 닫기 | 트레이로 숨김. 처음 한 번만 "계속 실행 중" 안내 |
| 트레이 "종료", Windows 종료 | 엔진 stdin을 닫음 → 엔진이 `server.stop()`·`companion.close()` → 10초 안에 안 끝나면 강제 종료 |
| 앱이 죽음 | stdin이 끊겨 엔진도 끝난다(남는 프로세스 없음) |
| 엔진이 죽음 | 배너 표시, 1회 자동 재시작, 또 죽으면 "다시 시작"과 "로그 폴더 열기" |

강제 종료돼도 확정된 대화는 남고, 실행 중이던 턴은 다음 시작 때 `interrupted`(재시도 가능)가 된다(기존 동작). 로그는 5MB에서 돌리고, 지금처럼 원문을 넣지 않는다. 예외 추적이 원문을 담지 않는지는 검증에서 확인한다.

### API 키

- 입력 화면 → main → Electron `safeStorage`(비동기 API, Windows DPAPI)로 암호화해 파일 저장 → 엔진에는 환경변수로만 전달.
- 저장한 뒤 화면에는 "등록됨, 끝 4자리"만 보낸다. 내보내기·로그·오류 메시지에 넣지 않는다.
- 한계: DPAPI는 다른 Windows 사용자로부터는 지키지만 **같은 계정의 다른 프로그램으로부터는 지키지 못한다**([Electron 문서](https://github.com/electron/electron/blob/main/docs/api/safe-storage.md)). 개인 PC 범위에서 받아들인다.
- "연결 확인" 버튼은 `GET https://api.openai.com/v1/models/{ID}`로 키와 모델 ID를 확인한다(생성 호출 아님). 사용자가 누를 때만 실행하고 테스트에서는 가짜 서버를 쓴다. 이 조회가 무과금인지는 구현 때 공식 문서로 확인한다.
- 키나 모델 ID를 바꾸면 엔진을 다시 시작한다.

### 화면

배치·흐름·문구·모양은 [UI/UX 설계](m2-ui-design.md)와 [눌러볼 수 있는 시안](mockup/index.html)에 있다.

**대화**
- 상태: 보내는 중(접수 전) → 접수 → 응답 중(델타 표시) → 완료 / 실패(이유와 재시도).
- 보낼 때 `message_id`를 먼저 저장하고, 접수 응답을 못 받으면 **같은 ID로 다시 보낸다**(중복 방지).
- 한글 조합 중(`isComposing`)의 Enter는 전송하지 않는다.
- 위를 읽는 중이면 자동으로 내리지 않고 "새 메시지" 버튼을 보인다.
- `reset` 이벤트면 화면을 비우고 다시 읽고, `history.redacted`면 해당 메시지를 "(삭제됨)"으로 바꾼다.
- 답변 우클릭 → 평가 표시(`feedback.rate`).

**기억 관리**
- 목록: 사용 중 / 보관 / 정정 전(대체됨). 내용, 근거 종류(직접 말함·합의·롤플레이·추측·사용자 정정), 날짜.
- 근거 보기: `source_seqs`의 원래 대화로 이동.
- 정정(`memory.correct`), 보관·되살리기.
- 영구 삭제는 두 단계다. 먼저 **삭제 범위 미리보기**(이 기억, 같은 원문에서 나온 다른 기억, 지워질 원문과 그 답변)를 보여 주고, 확인하면 `memory.delete`를 부른다. "원래 대화도 지우기"는 기본 켬.
- 그 뒤의 답변이 같은 값을 다시 말했을 수 있다(M1 마무리 설계 B-3). 자동 문자열 매칭은 하지 않는다. 대화에서 검색해 **사용자가 고른 메시지만** 지우는 기능을 준다.

**설정**
- 모델 연결: 키, 모델 ID, 연결 확인, 하루 호출 상한, 단가(선택), 사용량.
- 먼저 말 걸기: 켬/끔, 금지 시간, 하루 횟수, 최소 간격, 오랜 공백 기준, 안부 허용(`settings.update` 그대로).
- 알림: 켬/끔, 내용 미리보기, Windows 알림 설정 열기. 시작: 로그인 때 자동 실행.
- 데이터: 내보내기(`data.export` → 저장 대화상자), 전체 삭제, 데이터 폴더 열기.
- 사용 기록: 수집 항목 목록, 켬/끔(기본 끔), 삭제, 날짜·버전별 요약.
- 정보: 앱·설정 버전, 오픈소스 라이선스.

**전체 삭제**는 문구를 직접 입력해 확인한다. 엔진 `data.wipe` 뒤 앱 쪽 파일(보내기 대기, 알림 커서, 로그, 선택 시 키)을 지운다.

### PC 알림

- main이 SSE를 계속 읽다가 `proactive.sent`의 `seq`가 마지막으로 알린 값보다 크고, 창이 보이지 않거나 포커스가 없으면 알린다.
- `seq`를 **저장한 뒤** 알림을 띄워 중복을 막는다. 처음 연결할 때는 현재 끝 `seq`로 맞추고 지난 것은 알리지 않는다. `reset`이면 0으로 돌린다.
- 알림을 누르면 창을 띄우고 그 메시지로 이동한다. 앱이 꺼진 뒤 알림 센터에서 누른 경우는 `Notification.handleActivation`으로 받는다(사용할 Electron 버전에 있는지 구현 때 확인).
- Windows 알림은 시작 메뉴 바로 가기와 AppUserModelID가 필요하다([Electron 알림 안내](https://github.com/electron/electron/blob/main/docs/tutorial/notifications.md)). 그래서 압축 해제본이 아니라 **설치 파일**로 배포한다.
- OS에서 알림을 끄면 Windows가 표시하지 않는다. 앱의 알림 끔은 호출 자체를 하지 않는다. 먼저 말 걸기 끔은 엔진이 생성하지 않는다.
- PC가 자는 동안에는 보내지 않고, 깨어난 뒤 엔진의 기존 금지 시간·빈도 규칙으로 판단한다.

### 배포와 첫 실행

- `electron-builder`의 NSIS 사용자 단위 설치 파일.
- Python은 [python-build-standalone](https://docs.astral.sh/python-build-standalone/running/)의 Windows shared 빌드에 빌드 시점에 패키지를 설치해 통째로 넣는다. 대상 PC에는 아무것도 설치하지 않는다. VC++ 재배포 패키지가 필요할 수 있어 깨끗한 환경에서 확인한다.
- **torch는 CPU판을 고정한다.** 현재 `.venv`의 CUDA판(`2.14.1+cu130`)은 torch만 약 3GB라 NSIS의 2GB 한계([NSIS 위키](https://nsis.sourceforge.io/Failure_when_compiling_a_big_installer))를 넘긴다. M1 현황 문서는 "CPU 빌드"라고 적었으므로 측정 때의 환경과 지금 `.venv`가 다른지 P0에서 확인한다.
- 검색 모델 `BAAI/bge-m3`와 `BAAI/bge-reranker-v2-m3`는 가중치만 각 2.27GB다. 첫 실행 때 고정 revision으로 받는다(`companion_engine fetch-models`, 진행률·이어받기·해시 확인·디스크 여유 확인). 이미 받은 폴더를 가져오는 선택지도 둔다.
- tiktoken 인코딩 파일은 빌드 때 넣는다(memlab이 첫 사용 때 내려받으려 한다).
- 서명하지 않은 설치 파일은 SmartScreen 경고가 뜬다. 개인 사용이므로 M2에서는 안내만 한다.
- 라이선스: bge-m3 MIT([FlagEmbedding](https://github.com/FlagOpen/FlagEmbedding)), reranker Apache-2.0([모델 카드](https://huggingface.co/BAAI/bge-reranker-v2-m3)), kiwipiepy LGPL-3.0([Snyk 요약](https://snyk.io/advisor/python/kiwipiepy), 원문 확인 필요). 구현 때 동봉 패키지 전체를 목록으로 만든다(C-01). 앱을 남에게 배포하면 다시 검토한다.
- 트레이에 있는 동안에도 검색 모델이 메모리를 계속 쓴다(수 GB 예상, 미측정). P0에서 잰다.

## 3. 앱보다 먼저 필요한 엔진 변경

모두 기존 v1 요청·이벤트를 깨지 않는 추가다. `--managed`나 토큰이 없으면 지금처럼 동작한다(E1의 Host 검사는 항상 켠다).

| ID | 문제(코드에서 확인) | 변경 |
|---|---|---|
| **E1 접근 보호** | `server.py`는 토큰·`Origin`·`Host`·`Content-Type`을 검사하지 않는다. 다른 출처 헤더와 `text/plain`으로 보낸 `data.wipe`와 `data.export`가 임시 데이터에서 **둘 다 200**이었다(2026-12-14 확인). 사용자가 연 웹페이지가 로컬 서버에 요청을 보낼 수 있고, DNS 리바인딩이면 내용도 읽는다(브라우저가 일부 막을 수는 있다) | `Host`가 loopback이 아니면 거부, `Origin`이 있으면 거부(검증 화면의 같은 출처는 허용), POST는 `application/json`만, `COMPANION_TOKEN`이 있으면 `Authorization: Bearer` 필수이고 `/` 화면은 끔. [Ollama 사례](https://www.nccgroup.com/research/technical-advisory-ollama-dns-rebinding-attack-cve-2024-28224/) |
| **E2 호출 상한** | `EvaluationBudget`이 평생 40회만 예약한다. 한 턴이 답변·분석·기억 추출로 여러 번 호출하므로 십여 턴이면 `evaluation_budget_exhausted` | 앱 경로용 사용량 기록: 날짜별 호출 수·토큰·금액, `--daily-call-limit`(0은 무제한). 평가용 40회는 평가 명령에 그대로 둔다 |
| E3 관리 실행 | 포트 8765 고정, 종료는 Ctrl+C뿐 | `--port 0`, ready 한 줄, `--managed`(stdin EOF면 정상 종료), `--app-version`(지금은 `0.1.0-dev` 고정) |
| E4 데이터 잠금 | 같은 데이터 폴더를 두 엔진이 열면 뒤에 켠 쪽이 진행 중 턴을 `interrupted`로 만든다 | 데이터 폴더 배타 잠금, 실패하면 오류 코드 출력 후 종료 |
| E5 실패 이유 | `pipeline.failure_of`가 `auth_failed` 등을 `internal_error`로 뭉갠다 | `turn.failed`에 선택 필드 `detail_code` |
| E6 설정 오류 재시도 | `auth_failed`·`missing_api_key`는 `retryable=false`라 키를 고쳐도 `turn.retry`가 거부된다(DESK-05 불합격) | 설정을 고치면 풀리는 실패(키, 모델 ID, 하루 상한)는 `retryable=true`. 자동 재시도는 지금도 없다. `test_openai_api`의 기대값도 함께 바꾼다 |
| E7 삭제 범위 | 삭제 전에 범위를 알 방법이 없다 | `memory.delete_preview`(읽기 전용: 원문 seq, 파생 답변 seq, 같은 원문의 다른 기억 ID) |
| E8 메시지 선택 삭제 | B-3 잔여 답변을 지울 요청이 없다 | `history.redact {seqs}` (기억 백엔드 동기화 포함) |
| E9 전체 삭제 잔존 | `data.wipe`는 `companion.sqlite3`는 지우지만 `memory.sqlite3` 파일, `memlab-cache`, 예산 DB가 남는다 | 셋도 지우거나 비우고 압축 |
| E10 모델 준비·상태 | 모델을 받는 명령이 없고 예열 실패와 진행 중이 구분되지 않는다 | `fetch-models` 하위 명령, `/v1/health`에 `warmup: loading\|ready\|failed` |
| E11 가짜 공급자 | 설치 앱에서 장애를 비용 없이 재현할 수 없다(URL 상수) | `COMPANION_OPENAI_URL`은 `http://127.0.0.1:*`만 허용. 이때 실제 키 대신 시험 키만 보낸다(앱 시험 모드) |

## 4. 기술 선택

### 자체 안과 조사 후 결정

조사 전 자체 안은 "Electron + 동봉 Python(embeddable zip) + DPAPI 키 + 첫 실행 모델 내려받기 + 토큰"이었다. 조사 뒤 바뀐 것은 Python 배포 방식(→ python-build-standalone), 알림 센터 클릭 처리, `Host` 검사 추가다.

**앱 껍데기**

| 기준 | **Electron (채택)** | Tauri 2 | pywebview+pystray | 브라우저+트레이 서버 |
|---|---|---|---|---|
| DESK-06 알림 클릭 | 지원, 알림 센터 클릭도 처리([문서](https://github.com/electron/electron/blob/main/docs/api/notification.md)) | Windows는 토스트가 화면에 있을 때만 클릭 보고([문서](https://tauri.app/reference/javascript/notification/)) | 직접 구현 | 브라우저 알림, 탭을 닫으면 따로 필요 |
| 키 보관 | `safeStorage` 내장 | 플러그인·Rust 코드 | `keyring` | 엔진에서 처리 |
| 언어 | TypeScript + Python | TypeScript + Rust + Python | Python | Python |
| 크기 | 큼(Chromium) | 작음 | 작음 | 가장 작음 |
| 판단 | 알림·트레이·키·설치가 한 도구 | 크기 이점은 검색 모델 4.5GB 앞에서 작다 | 부품을 직접 잇는 일이 많다 | DESK-01·06 경험이 약하다 |

**Python 동봉**

| 기준 | **python-build-standalone (채택)** | embeddable zip | PyInstaller | 첫 실행 때 `uv`로 설치 |
|---|---|---|---|---|
| torch·확장 모듈 | 일반 Python과 같게 동작 | pip 등 추가 작업 | 숨은 import 대응 필요 | 같음 |
| 지금 코드 | 무수정 | `._pth` 때문에 [`PYTHONPATH` 무시](https://mail.python.org/pipermail/python-bugs-list/2020-November/459377.html) | 상대 경로 수정 가능성 | 무수정 |
| 대상 PC | 설치만 | 설치만 | 설치만 | 네트워크·시간·실패 지점 추가([ComfyUI Desktop](https://github.com/Comfy-Org/desktop)의 초기 방식) |

**그 밖**: 저장소는 같은 저장소 `desktop/`(계약과 검증을 함께 바꾼다). 언어는 TypeScript, 빌드는 electron-vite + React(화면 셋과 스트리밍 상태 관리). `contextIsolation`·`sandbox` 켬, `nodeIntegration` 끔, 외부 주소 이동 차단.

## 5. 검증

자동 검사는 네트워크·실제 모델 없이 돈다.

| 층 | 방법 |
|---|---|
| 엔진 E1~E11 | `unittest` 추가, 기존 회귀 268개 통과 유지 |
| main 프로세스 | 가짜 엔진 프로세스로 ready·종료·강제 종료·재시작, 알림 dedupe, 보내기 재전송 단위 검사 |
| 앱 전체 | Playwright의 Electron 구동 + 실제 엔진(`echo`) + 가짜 OpenAI 서버(정상 SSE, 401, 429, 500, 끊김) |
| 설치본 | 새 Windows 사용자 계정에서 설치 파일로 확인(Windows 11 Home에는 Sandbox가 없다). `PATH`를 비우고 프로세스가 설치 폴더의 Python만 쓰는지 본다 |

| 기준 | 설치본에서 확인 |
|---|---|
| DESK-01 | 설치 → 키·모델 ID → 모델 내려받기 → 첫 답변. 중간에 끊고 이어받기 |
| DESK-02 | 다섯 상태, 긴 답, 스크롤, 한글 입력 |
| DESK-03 | 응답 중 종료·강제 종료 각각 → 재실행 → 재시도 → 확정 턴 수 대조. 재부팅 1회(수동) |
| DESK-04 | 정정·삭제(미리보기와 실제 결과 일치)·내보내기·전체 삭제 뒤 파일 잔존 검사 |
| DESK-05 | 엔진 파일 훼손·데이터 폴더 잠김으로 시작 실패, 401→키 수정→재시도, 오프라인→복구→재시도 |
| DESK-06 | 창 닫고 시험 일정으로 알림 1건, 클릭 이동, OS 알림 끔 0건, 기능 끔 생성 0건, 재시작 뒤 중복 0건 |
| 보안 | 다른 `Origin`·`Host`·토큰 없음 → 거부. 로그·내보내기에 키와 원문(로그) 0건 |
| 자원 | 설치 크기, 상주 메모리, 시작~ready, 예열, 엔진 TTFT 몫 |

**실제 API가 드는 항목**(제품 소유자가 요청할 때만): 설치본의 첫 실제 답변, TTFT 3초 확인, M1 평가 재통과, 2주 실사용. 승인 전에는 "보류 — 비용 정책으로 미측정"으로 기록하고 M2 완료를 선언하지 않는다. 2주 기록은 날짜·동작·성공 여부·오류 유형만 남긴다.

## 6. 구현 순서

| 단계 | 내용 | 끝났다고 보는 것 |
|---|---|---|
| P0 시험 | 동봉 Python+CPU torch+엔진을 새 계정에서 실행, 설치본에서 알림 1건과 클릭 | 크기·메모리·시작 시간 실측, 막히는 것 없음. **막히면 설계로 돌아온다** |
| P1 | 엔진 E1~E11 | 엔진 검사 통과 |
| P2 | `desktop/` 뼈대, 실행·종료·트레이·키 | DESK-03·05의 자동 검사 |
| P3 | 대화 화면 | DESK-02 |
| P4 | 기억·설정·데이터·사용 기록 | DESK-04, NFR-16 |
| P5 | 알림 | DESK-06 |
| P6 | 설치 파일·첫 실행 | DESK-01 |
| P7 | 설치본 검증, 문서(수용 기준 TTFT 3초, README) | 5절 표 |

P1의 E1·E2는 앱과 무관하게 지금 엔진에도 필요한 수정이다.

## 7. 구현 인계 (Sonnet)

```text
제품·단계: M2 데스크톱(화면은 docs/desktop/m2-ui-design.md). 개발 명령 없이 아이콘으로 실행해 대화·기억·설정을 관리하고 알림을 받는다.
목표·완료 기준: docs/desktop/m2-design.md 1절의 표와 5절의 검증. 실제 API 호출 금지(소유자 요청 시만).
범위·제약: 새 desktop/, engine의 3절 E1~E11, 관련 문서. vendor/memlab 원본, v1 기존 필드, DB의 기존 데이터는 바꾸지 않는다
  (사용량 저장이 필요하면 별도 파일). 키·대화 원문을 로그·픽스처·커밋에 남기지 않는다.
현재 상태: 설계 초안(Sonnet 작성), Opus 검토 대기. 브랜치 feat/m2-desktop(origin/main e45e667 기준). 검토 뒤 Claude Sonnet이 P0부터.
결정·근거: 2·4절. PyInstaller와 첫 실행 설치, 자동 문자열 매칭 삭제, renderer의 직접 HTTP는 쓰지 않는다.
검증: 확인된 것은 E1의 요청 수락(임시 데이터)뿐이다. 앱·패키징은 아무것도 실행해 보지 않았다.
남은 판단: 실제 API 사용 승인(P6 뒤, 8절 6번). 나머지 8절은 확정. P0 결과가 2절과 다르면 설계 검토를 다시 요청한다.
```

## 8. 제품 소유자 결정 (2026-12-14, 권장안 확정)

| # | 항목 | 결정 |
|---|---|---|
| 1 | 앱의 기본 OpenAI 모델 ID와 단가 | `gpt-6.2-sol`. 단가는 비워 두고 소유자가 입력하며, 없으면 금액은 "미상" |
| 2 | 하루 호출 상한(40회 상한 대체) | 300회, 설정에서 변경 |
| 3 | 검색 모델 실행 장치 | CPU |
| 4 | 로그인할 때 자동 실행 | 첫 실행에서 묻고 기본 켬 |
| 5 | 알림에 메시지 내용 표시 | 기본 끔, 설정에서 켬 |
| 6 | M2 완료 판정용 실제 API 사용 | P6 뒤에 승인과 예산을 요청한다. 그전까지 해당 항목은 "보류" |

6번은 요청 시점을 정한 것이며 실제 호출 승인이 아니다.

## 9. 알려진 한계와 후속

- 정정한 일정의 안부 시각이 원래 발화를 따르는 문제(M1 열린 항목)는 M2에서 고치지 않는다.
- 삭제한 답변에서 이미 추출된 캐릭터 기억은 남는다(M1 열린 항목). 삭제 미리보기에 보이지 않을 수 있다.
- 이력 전체를 한 번에 읽는다. 2주 사용에는 충분하다고 보며, 느려지면 페이지 읽기를 계약에 추가한다.
- 이벤트 DB와 기억 DB는 한 트랜잭션이 아니다(M1 기록의 한계).
