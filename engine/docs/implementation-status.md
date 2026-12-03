# M1 구현과 검증 현황

2026-12-02. 이 문서는 현재 구현에 대한 근거이며 M1 전체의 합격 선언은 아니다.

| 항목 | 확보한 근거 | 남은 확인 |
|---|---|---|
| 대화 계약·저장·재시작 | 계약·저장소 테스트와 실제 SQLite 재열기 | HTTP 중단과 동시 요청에서 전체 앱 경로 확인 |
| 기억 부품 | 원본 커밋 74bfd0e4를 MIT 라이선스와 해시 목록으로 포함 | 앱의 장면·정정·삭제·내보내기 전 과정에서 원본 계약 유지 |
| 앱과 기억 부품 연결 | 합성 입력 HTTP 접수, 모델 답변 완료, 추출 2건 처리, 기억 1건 생성, 기존 bge-m3와 reranker 설정으로 회상 1건 확인 | 다른 관계 식별자를 제품에서 지원할 때 경계 연결 |
| 감정·관계 상태 | 사건 근거를 저장하고 재시작 후 복원, 사과 후 기분과 신뢰가 다른 속도로 변하는 통합 검사 | 실제 모델의 사건 판단과 대화 표현을 사람 평가 |
| 먼저 말 걸기 | 앱 tick 경로에서 발송·재시작 후 무응답 제한·금지 시간·끄기 검증 | 기억 부품의 일정 계기와 앱 스케줄러 연결 및 1회 발송 검사 통과 |
| 로컬 관측 | 집계·설정 제어 구현 존재 | 끄기·삭제·저장 실패 통합 검사 통과 |
| API 연결 | 실제 Gemini 요청 성공, 토큰과 비용 집계 | 답변·추출·분석 비용의 턴별 합산 연결 완료 |
| 평가 예산 | 40회 예약 상한과 동시 요청·재시작 검사 | 보수적 예약액과 실제 사용액을 사용자에게 표시 |

첫 Gemini 합성 호출은 총 588토큰, 추정 USD 0.000167이었다. 로컬 서버의 첫 검색 모델 로딩에는 약 39초가 소요됐다. 이후 답변 생성은 한 사례에서 약 2.28초였다. 이 값은 통계적인 지연 목표의 합격 근거로 쓰지 않는다.

원본 기억 연구의 합격과 미달 범위, 페르소나 결과는 research-handoff.md에 요약했다. 모델이나 설정이 달라진 부분은 해당 차이의 영향을 확인한다.

## LLM 외 경계 리팩토링 (기억·저장소·대화 단계·전송)

2026-12-03 검증. Claude Opus 5.5가 설계하고 Claude Sonnet 5.5가 구현했다. Windows에서 기존 회귀 검사와 신규 교체 검사를 포함해 전체 178개가 통과했다.

| 경계 | 계약 소유 | 구현 |
|---|---|---|
| 기억/RAG | ports.MemoryBackend | native_memory.NativeMemory, memlab_adapter.MemlabMemory |
| 저장소 | ports.CompanionStorage | storage.SqliteStorage |
| 조정 상태 | coordination.SessionGate | runtime이 하나만 보유 |
| 대화 단계 | 없음 | pipeline.py |
| 전송 | service.EventStream | server.py는 프레이밍·라우팅만 |

변경하지 않은 것: `Companion(...)` 기존 인자, HTTP 경로와 응답 코드, v1 이벤트, DB 스키마(`SCHEMA_VERSION=1`), vendor/memlab, 잠금 순서(memory_lock → lock).

검증 명령(PowerShell, 저장소 루트 기준). 모델·네트워크를 쓰지 않는다.

    cd engine
    $env:HF_HUB_OFFLINE = "1"
    python -B -m unittest discover -s tests -v

- 신규 검사: test_boundaries(소스·계약 대조), test_replaceability(SQLite·memlab 없는 구성, 검색 교체, 롤백), test_service_stream(소켓 없는 스트림), test_memlab_search_substitute(memlab 검색 교체와 보관·정정·삭제·초기화 연동). 실제 공급자 호출 없이 검증했다.
- 수정한 기존 검사: test_runtime_integration의 기억 후보 1회 발송 검사가 `Mock`을 `app.memory`에 바꿔 끼우던 것을 `memory_factory` 주입으로 바꿨다. 검증 대상(기억 계기의 1회 발송)은 같다.
- 이 결과는 어댑터 교체와 동작 회귀의 검증 근거다. 현재 실행 중인 서버에는 적용하지 않았으며, 실제 모델을 사용한 M1 수용 시연과 성능 측정은 별도로 기록한다.

남은 결합: 도메인 저장소(affect·schedule·scenes·telemetry)와 NativeMemory 내부는 여전히 SQL을 직접 쓴다. 대신 InMemoryStorage가 같은 공개 연산을 dict로 다시 구현해 계약을 증명한다. 확정 롤백 뒤 실패 이벤트까지 저장하지 못해 시작된 턴이 남으면 재시작 때 interrupted가 된다(아래 후속 수정 참고).

### 코드 리뷰 후속 수정

2026-12-03. Windows에서 아래 검증 명령으로 새 회귀 검사를 포함한 전체 193개를 통과했다. 새 오류 코드는 기존 API v1 거부 응답 형식을 따른다.

- 대체 검색 색인(`SubstitutedIndex`): 원본 색인을 바꾼 뒤 대체 색인의 upsert/remove/drop_user가 실패하면 `degraded`로 표시하고 이후 검색은 기본 검색을 쓴다. 기억 수명 작업(정정·삭제·초기화)은 중단되지 않는다. 대체 search의 예외·형식 오류·유한하지 않은 점수는 그 호출만 기본 검색으로 대체한다. 허용 집합 밖 ID는 계속 거른다. 로그에는 연산 이름과 예외 형식만 남긴다. degraded는 프로세스 수명 동안 유지되며 재시작해 색인을 다시 채울 때 풀린다.
- 확정 실패(`pipeline.commit_turn`): 원자 롤백과 `engine.reload`는 그대로다. 그 뒤 이 시도를 재시도 가능한 `internal_error`로 따로 확정해 재시작 없이 재시도할 수 있다. 결과·지표는 failed이고 답변·후처리 작업은 없다. 실패 이벤트 저장까지 실패하면 원래 예외를 올리고 재시작 복구(interrupted)에 맡긴다.
- 기억 revision: 생성 시작 때 revision을 잡는다(`TurnStart.revision`). 성공한 기억 변경으로 달라지면 이후 델타를 게시하지 않고, 이미 완료된 응답도 확정·후처리하지 않고 재시도 가능한 `interrupted`로 확정한다. 이미 화면에 나간 초안은 기존 turn.failed 처리로 사라진다. 이전 epoch 결과 폐기는 그대로다.
- `memory.delete`(`redact_sources=true`): 이벤트 로그 확정 뒤 `memory.prepare(events)`를 불러 memlab에도 원문 redaction을 즉시 반영한다. **한계**: 이벤트 로그(Companion DB)와 memlab 저장소는 별개 DB라 한 트랜잭션이 아니다. 로그 확정 뒤 memlab 반영이 실패하면 삭제는 성공으로 답하고 경고만 남기며, 다음 sync가 같은 redaction을 멱등하게 반영한다. 그 사이에는 memlab에 원문이 남을 수 있다. 완전한 원자 삭제는 별도 계약 변경으로 보류했다.
- `read_stream_page`: `ConversationEngine.handle`을 직접 써 전역 잠금 안에서 `Companion.handle`의 전체 로그 복사를 거치지 않는다.

- 확정 실패 회귀 검사(`test_replaceability`의 commit_failure)는 새 동작에 맞췄다: 일시 장애는 retryable internal_error로 기록되고 재시작 없이 재시도한다. 답변·작업의 원자 롤백과 공개 뷰·저장소 일치 검증은 유지한다.
- 스트림 초안: 게시 때 기억 revision을 내부 키(`_memory_revision`)로 큐 알림에 싣고 `delta_is_current`가 대조한다. 큐에 있던 옛 델타는 기억 변경 뒤 전송되지 않는다. 밑줄 키는 `EventStream`이 떼어내므로 SSE v1 페이로드는 같다. 이 키가 없는 수동 알림은 기존처럼 취급한다.
- `data.export`: 내보내기 전에 `memory.prepare(events)`로 동기화한다. 실패하면 지운 원문이 섞일 수 있어 `rejected(memory_sync_failed)`를 돌려주고 내보내지 않는다(원문·예외 본문 없음).

보류: 연결이 끊긴 동안 초기화되면 이전 SSE 커서가 새 세션에도 유효할 수 있다. 이를 해결하려면 커서에 세션 식별을 포함해야 한다. 두 DB에 걸친 완전한 원자 삭제도 별도 설계가 필요하다.

## 실제 실행

저장소 루트에서 실행한다. Python 3.13과 기억 부품의 의존성이 필요하다. 실행 시 외부 모델 다운로드를 시도하지 않으며 bge-m3와 bge-reranker-v2-m3의 로컬 캐시를 사용한다.

PowerShell에서 GEMINI_API_KEY를 프로세스 환경변수로 준비한 뒤 다음 명령을 실행한다.

    $env:PYTHONPATH = "engine/src"
    python -B -m companion_engine serve --responder gemini --port 8766 --data-dir local-data

검증용 화면은 http://127.0.0.1:8766 이다. 이력과 기억은 local-data에 보관되며 Git에서 제외한다. 모델 API를 호출할 때 응답에 필요한 맥락은 Google로 전송된다.

## 예산의 첫 구현

API 요청은 같은 evaluation-budget.sqlite3의 예약을 사용한다. 요청당 200원, 최대 40회로 8천 원을 예약 상한으로 두고 총 승인 예산 1만 원에서 여유를 남긴다. 실패하거나 사용량을 알 수 없는 요청의 예약은 반환하지 않는다. 고정 모델, 요청 바이트 상한, 출력 토큰 상한에 맞춘 보수적 시험 제한이다. 실제 청구와 환율을 확정하는 기능은 별도로 확인해야 한다. 예약 DB를 지우거나 다른 데이터 디렉터리로 실행하면 별도 예산이 생기므로 M1 평가에서는 하나의 데이터 디렉터리를 사용한다.

기본 캐릭터는 소유자 승인 후 기존 서하 v2.2와 프롬프트 조립을 포함했다. 원본 파일 해시는 engine/characters/SOURCE.json에 기록했다. 현재 Gemini 조합의 전체 페르소나 평가 합격 여부는 아직 측정하지 않았다.

통합 보완으로 분석 중 완료 답변의 이벤트 전달을 허용하고, 초기화 전에 생성 중이던 답변을 폐기하는 세션 경계를 추가했다. 해당 동시성 회귀 검사가 통과했다. 모델의 Markdown JSON 응답도 처리한다.

ChatGPT 구독 연결도 구현했다. --responder codex가 공통 TextModel 경계로 연결되며, 실제 서하 소개 한 턴을 확인했다. 기존 Gemini 합성 비교는 일부 API 시간 초과로 미완료였고, 이후 구독 경로를 우선한다.

## 지연·스트리밍 개선

대화와 영속 후처리 큐를 분리하고, 상태 계산과 기억 조회를 병렬 실행한다. GPT 구독의 실제 텍스트 델타를 SSE로 전달하고 턴당 1~4개 별도 메시지를 지원한다. GET /v1/metrics에서 큐·조회·생성·저장·TTFT·후처리와 구독 연결 준비 시간을 확인한다. 95개 자동 검사와 GPT 구독 합성 2회로 배선과 정합성을 확인했다. 실제 표본은 응답 속도 개선의 통계적 근거가 아니며, 조건과 한계는 [대화 파이프라인](conversation-pipeline.md)에 정리했다.
