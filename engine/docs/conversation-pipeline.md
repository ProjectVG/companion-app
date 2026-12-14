# 대화 파이프라인

현재 실행 코드 기준이다. 실행 조립은 __main__.py, 잠금·세션 조정과 단계 호출 순서는 runtime.py, 대화 단계 함수는 pipeline.py, 공급자·기억·저장소 계약은 ports.py에서 관리한다.

## 모듈 경계

코어가 계약을 소유하고 구현은 바깥 모듈에 둔다. runtime.py에는 SQL·파일 경로·memlab 내부 접근이 없으며 `memory_factory`를 읽는 분기는 `_open` 한 곳뿐이다.

| 경계 | 계약(코어) | 구현 | 교체 방법 |
|---|---|---|---|
| 기억/RAG | ports.MemoryBackend, RecallQuery·RecallResult | native_memory.NativeMemory(기존 MemoryStore·Scenes 재사용, 검색만 ranker로 교체), memlab_adapter.MemlabMemory | `Companion(memory_factory=...)` |
| 저장소 | ports.CompanionStorage | storage.SqliteStorage(기존 Database·SqliteEventStore·스키마 v1) | `Companion(storage_factory=...)` |
| 대화 단계 | 없음(평범한 함수) | pipeline.py: begin_turn → prepare_context → [turn_stages] → 안전 재고정 → generate_reply → [reply_stages] → commit_turn → build_metrics, claim_postprocess → run_postprocess | 고정 골격은 단계 함수 하나와 `process_next_turn`의 호출 한 줄. 사용자 단계는 아래 "사용자 단계" 행 |
| 전송 | service.EventStream, Companion.open_stream·health | server.py(Last-Event-ID, SSE 프레이밍, keepalive, 라우팅만) | 소켓 없이 `open_stream(after_seq).next(timeout)` |
| 감정 | ports.EmotionModel(`compute` → character_mood·user_mood·history) | affect.DefaultEmotion | `Companion(emotion_model=...)` |
| 관계 | ports.RelationshipModel(`compute` → relationship) | affect.DefaultRelationship | `Companion(relationship_model=...)` |
| 선제 대화 계기 | ports.ProactivePolicy(`select`), 고정 `proactive.guard` | proactive.DefaultPolicy | `Companion(proactive_policy=...)` |
| 맥락 조립 | ports.ContextAssembler(`assemble(ContextFacts)`) | pipeline.DefaultAssembler | `Companion(context_assembler=...)` |
| 프롬프트 | ports.PromptBuilder(`(context) -> (chat, instruction)`) | response.default_prompt | `PersonaResponder(model, prompt_builder=...)` |
| 사용자 단계 | `turn_stages`: `(context) -> dict`, `reply_stages`: `(Reply, context) -> Reply` | 기본값은 빈 tuple | `Companion(turn_stages=(...), reply_stages=(...))` |

기본 구현 조립과 기본 저장소(`SqliteStorage.open`)는 defaults.py에 있고 runtime은 구체 구현을 이 모듈로만 가져온다.

- 검색만 대체하는 경계는 두 구현에 각각 있다. NativeMemory는 `ranker`, MemlabMemory는 `search=`(memlab_adapter.SearchSubstitute)다. memlab 쪽은 memlab이 가시성 판정(보관·대체·후보·장면·삭제 억제)으로 허용 문서 ID 집합을 만든 뒤 `index.search` 한 자리만 바꾼다. 대체 검색은 `search(user_id, query, allowed, k)`가 allowed 안의 ID만 점수순으로 돌려줘야 하고(어긋난 ID는 버리고 경고), 색인 변경(`upsert`·`remove`·`drop_user`)을 받아 자료를 유지한다. 점수는 어휘 점수로 취급되어 bm25 하한과 비교되며 밀집 점수는 없다. 대체 구현을 주면 시작 때 색인을 한 번 더 만든다. 기본 검색 설정·모델·vendor·스키마는 그대로다.
- 기억 백엔드는 epoch와 revision을 모르고 runtime 잠금을 잡지 않는다. `consolidate`·`recall`은 호출자가 memory_lock을 깊이 1로 잡은 상태에서만 부르며, 외부 모델을 기다리는 동안의 양보는 `model_wait`(coordination.SessionGate.model_wait)로만 한다.
- 후처리가 필요한 조건은 `분석기가 있거나 백엔드가 extracts`일 때다. extracts 백엔드(memlab)는 분석기의 memories·corrections를 버린다.
- 조정 상태(lock·memory_lock·epoch·revision)는 coordination.SessionGate가 소유한다. 기존 `_epoch`·`_memory_revision`·`memory_lock`·`db`는 Companion의 읽기 전용 호환 속성이며 새 모듈은 쓰지 않는다.
- 답변 확정과 후처리 작업 등록은 한 `atomic()` 구간이다. 둘 중 하나가 실패하면 함께 취소되고, 엔진의 인메모리 로그도 저장소 기준으로 다시 읽어(`ConversationEngine.reload`) 공개 이벤트 조회에 롤백된 답변이 남지 않는다. 이때 시작된 턴은 재시작 때 interrupted로 확정된다.
- 단계 입력은 `ContextDeps`·`PostprocessDeps`의 필드로 드러낸다. Companion 객체를 넘기지 않는다.
- 경계가 실제로 쓰이는지는 test_boundaries(소스 대조), test_replaceability(SQLite·memlab 없는 구성), test_service_stream(소켓 없는 스트림)이 확인한다.

## 확장 지점

엔진은 스레드 기반이고 세션이 하나다. 그래서 Pipeline 클래스·requires/provides 검증·대화별 락·출력 문장 버퍼링·UoW는 두지 않는다. 무효화는 SessionGate의 epoch·revision, 원자성은 `storage.atomic()`, 후처리 큐는 `jobs_*`가 이미 맡는다.

### 교체 예제 3개

```python
from companion_engine.ports import Reply
from companion_engine.response import PersonaResponder, default_prompt
from companion_engine.runtime import Companion

# 1. 감정만 교체: relationship은 기본 구현 그대로다. 순수 함수여야 한다.
class CalmEmotion:
    name = "calm"
    def compute(self, appraisals, now, character):
        return {"character_mood": {}, "user_mood": None, "history": []}
app = Companion(path, emotion_model=CalmEmotion())

# 2. 프롬프트만 교체: 맥락 조립은 기본 그대로다. model은 TextModel 구현이다.
def terse_prompt(context):
    chat, instruction = default_prompt(context)
    return chat, instruction + "\n짧게 답한다."
app = Companion(path, responder=PersonaResponder(model, prompt_builder=terse_prompt))

# 3. 사용자 단계: 순서는 tuple 순서이고 삽입·교체·순서 변경·제거는 tuple을 바꾸는 것이다.
def recent_only(context):         # turn_stage: (context) -> dict. 모델이 볼 이력을 줄인다.
    return {**context, "transcript": context["transcript"][-10:]}
def shout(reply, context):        # reply_stage: (Reply, context) -> Reply
    return Reply(reply.text + "!", reply.usage, reply.messages)
app = Companion(path, responder=PersonaResponder(model),
                turn_stages=(recent_only,), reply_stages=(shout,))
```

`shout`처럼 text만 바꾸면 messages는 text에서 다시 나뉜다(아래 "사용자 단계 동작").

### 고정 경계(교체·단계로 바꿀 수 없다)

| 경계 | 이유 |
|---|---|
| 입력 스냅샷, 기억·감정 병렬 조회 | 같은 시점 기준의 일관된 맥락 |
| 안전 검사(`safety.assess`)와 위기 템플릿 | 단계·조립기가 `safety`·`mode`·`turn`·`session_epoch`를 지우거나 중첩 값을 제자리에서 바꿔도, 단계가 끝나면 사본(깊은 복사)으로 되돌리고 안전이 요구한 instructions를 다시 합친다. 위기 입력은 단계와 무관하게 `CRISIS_REPLY`이며 모델을 부르지 않고 reply_stage도 건너뛴다 |
| 선제 대화 `proactive.guard` | disabled·quiet_hours·daily_limit·min_interval·awaiting_reply는 정책 앞에서 항상 검사한다. `still_valid`와 `send_proactive`의 재검사도 그대로다 |
| `storage.atomic()` | 답변 확정과 후처리 작업 등록은 한 구간이다 |
| epoch·revision 확인 | 확정 직전 lock 안에서 다시 본다. 초기화면 discarded, 기억 변경이면 interrupted(재시도 가능)다. 델타 게시도 같은 검사를 거친다 |

### 순수 함수 요건

`EmotionModel.compute`·`RelationshipModel.compute`는 read_pool 스레드와 후처리 스레드에서 동시에 불린다. `ProactivePolicy.select`와 `ContextAssembler.assemble`도 lock 밖에서 불릴 수 있다. 모두 입력을 바꾸지 않고 전역·인스턴스 상태를 쓰지 않아야 한다. 교체된 구현에는 입력의 깊은 사본을 주지만 이를 동시성 보장으로 믿지 말고 순수하게 짠다. 기본 구현끼리일 때만 감정·관계를 `affect.compute` 한 번으로 계산한다(`combine`은 교체된 결과를 같은 모양의 dict로 합친다).

### 사용자 단계 동작

`begin → prepare_context → [turn_stages] → 안전 재고정 → generate_reply → [reply_stages] → lock{epoch·revision 확인 → commit_turn → metrics}`

- 모든 단계는 lock 밖에서 실행한다. turn_stage는 context의 사본을 받으므로 공유 객체(character 등)를 바꿀 수 없다.
- reply_stage는 답변 사본을 받고, 결과는 매번 `validate_reply`로 다시 검증한 뒤 text와 messages를 일치시킨다(저장된 text == `"\n\n".join(messages)`). 비교 기준은 단계를 부르기 전에 떠 둔 값이라 사본을 제자리에서 바꿔 돌려줘도 감지한다. messages가 빈 리스트면 "지정 안 함"이라 본문이 우선이고, text만 바꾸면 text에서 `<message-break>` 기준으로 다시 나누며(태그는 본문에서 사라진다), messages만 바꾸거나 둘 다 그대로면 messages가 기준이다. 둘 다 바꿨는데 어긋나거나, messages가 `None`·문자열 등 잘못된 타입이거나, 본문이 비었거나 태그뿐이면 단계 실패(`internal_error`)다. 여러 단계를 거친 뒤에도 저장 text는 항상 messages를 두 줄바꿈으로 결합한 값이다.
- 단계와 교체 알고리즘은 신뢰하는 동기 확장이다. `Exception`만 실패로 바꾸며 `BaseException`(SystemExit·KeyboardInterrupt 등)은 일부러 잡지 않는다. 그런 예외가 나면 턴이 running으로 남아 재시작 때 interrupted로 복구될 때까지 세션이 멈추고, 단계에는 타임아웃도 없다. 느리거나 멈출 수 있는 작업은 단계에 넣지 않는다.
- 교체한 감정·관계 모델의 오류 격리는 관측 계산에만 적용한다. 후처리의 변경 전·후 비교(텔레메트리용)가 실패하면 그 관측만 건너뛰고 기억·일정·평가 반영은 롤백하지 않는다. 답변 맥락과 `state.get`의 계산이 실패하면 위에서 말한 대로 턴 실패·`internal_error` 거부다.
- 선제 정책의 trigger는 생성 전에 검사한다. 일정 항목을 가리키면 항목이 있고 kind가 같으며 대기(pending) 상태이고 기한이 지났고 id가 `{kind}:{schedule_id}`여야 하며, id는 공백이 아니어야 한다. 어긋나면 모델을 부르지 않고 `policy_error`다.
- 교체한 prompt_builder가 `instructions`(예: AI임을 밝히라는 지시)를 무시할 수 있다. 위기 템플릿은 모델·프롬프트를 거치지 않아 안전하지만, 그 밖의 지시를 지킬 책임은 builder에 있다.
- 단계나 교체 알고리즘(조립기·감정·관계)이 예외를 내거나 모양이 틀린 값을 돌려주면 `internal_error`(재시도 가능)로 `commit_turn`이 확정한다. 입력은 보존되고 다음 입력과 `turn.retry`가 정상 동작한다. 로그에는 단계 이름만 남고 원문·예외 본문은 남지 않는다.
- 선제 대화와 후처리에는 사용자 단계를 적용하지 않는다. 선제 정책이 예외를 내거나 trigger 모양(id·kind·schedule_id)이 틀리면 `{"sent": false, "reason": "policy_error"}`다.
- `config_version`은 기본 구성이면 이전과 같고, 교체된 알고리즘이 있을 때만 `+{name}`이 붙는다(name 속성이 없으면 클래스 이름). 기본이 아닌 prompt_builder는 `+prompt:{함수 이름}`, 사용자 단계는 `+turn:{이름/이름}`·`+reply:{이름}`이 이어서 붙는다. 이름만 쓰므로 민감값은 들어가지 않지만, 같은 이름의 함수 본문이 바뀌거나 이름이 같은 다른 구현(예: 여러 `<lambda>`)은 구분하지 못한다. 구분이 필요하면 `__name__`을 명시한다.
- 남은 위험: reply_stage를 쓰면 화면에 보였던 스트리밍 초안과 확정 응답이 달라질 수 있고(초안은 확정 이벤트로 교체된다), 느린 turn_stage는 그만큼 첫 델타(TTFT)를 늦춘다.

## 설계 문서

| 문서 | 내용 |
|---|---|
| [제품 PRD](../../docs/product/companion-ai-prd.md) | 제품 요구사항과 품질 목표 |
| [M1 수용 기준](acceptance.md) | 완료·성공 판정 |
| [LLM 경계](model-boundary.md) | 인터페이스와 공급자 어댑터 |
| [대화 계약](conversation-contract.md) | 입력·실패·재시도·이벤트 전달 |
| [기존 연구 인수](research-handoff.md) | 기존 검증 결과와 미달 항목 |
| [GPT 구독](chatgpt-subscription.md) | 인증·실행·사용량 |
| [구현 상태](implementation-status.md) | 검증 근거와 남은 작업 |

## 사용자가 말을 걸 때

```text
입력 접수·저장 → 턴 시작 → 입력·이력·시간 스냅샷
                          ├─ 장면 조회 → 관련 기억 검색
                          ├─ 기존 감정·관계 계산
                          └─ 안전 규칙 검사
                         → 합류 → 프롬프트 조립 → 모델 텍스트 델타 → SSE → 화면
                                            → 최종 답변·후처리 작업 원자 저장
                                                                  └─ 별도 작업자
                                                                     사건 분석 → 기억 추출 → 상태 반영
```

1. 클라이언트는 POST /v1/conversation으로 입력을 접수한다. 중복 message_id는 다시 처리하지 않는다.
2. 대화 작업자는 입력·이력·상태의 스냅샷을 잡은 뒤 잠금을 풀고 조회를 실행한다. 장면과 관련 기억은 순서 의존성이 있고, 감정·관계 계산 및 안전 검사는 이 경로와 병렬이다. 짧은 SQLite 읽기는 동일 연결의 잠금으로 직렬화된다.
3. PersonaResponder는 페르소나·기억·상태를 조립한다. 모델 공급자의 인증·전송·델타 변환은 어댑터가 맡는다.
4. GPT 구독은 공식 Codex app-server의 item/agentMessage/delta를 공통 TextDelta로 전달한다. 서버의 GET /v1/events가 SSE로 푸시한다. 화면의 1초 반복 조회는 제거했다.
5. 부분 응답은 초안이다. 최종 Reply를 받으면 reply.completed 한 건과 analysis_jobs의 작업 참조를 같은 트랜잭션으로 저장한다. 실패·재시도·초기화 시 이전 초안은 확정되지 않는다.
6. 별도 후처리 작업자가 사건 분석과 기억 추출을 실행한다. 외부 기억 추출 모델을 기다리는 동안 memory_lock을 양보하므로 다음 대화의 기억 조회가 진행된다. 로컬 검색·인덱스 변경 자체는 여전히 메모리 잠금으로 보호한다.
7. 분석 실패가 기억 추출을 건너뛰게 하지는 않는다. 오류는 코드로 기록한다. 후처리 결과는 반영된 이후에 시작하는 대화부터 사용되며, 직후 새 턴은 이전 상태를 사용할 수 있다.

## 여러 메시지와 스트리밍

턴 하나의 reply.completed는 계속 한 건이다. 그 안의 messages는 1~4개이며 각 항목에 message_id, index, text가 있다. 기존 클라이언트는 합쳐진 text를 계속 사용할 수 있다. 모델은 자연스러운 대화 흐름에 필요한 경우에만 `<message-break>`로 별도 메시지를 명시한다. 줄바꿈이 앞뒤에 있든 없든 인식하고 일반 새 줄은 경계가 아니다. 빈 조각은 버리며, 5개 이상이면 4번째에 합쳐 확정이 실패하지 않게 한다. 확정(response.py)과 초안 화면(runtime.py)은 같은 분리 함수를 쓰고, 초안에서는 도착 중인 태그 접두사를 숨긴다. 문장·문단을 자동으로 쪼개지 않는다. 먼저 말 걸기는 현재 단일 메시지를 유지한다.

토큰 델타와 메시지 경계는 별개다. 델타가 들어오는 동안 초안 말풍선들이 채워지고 최종 결과로 교체된다. 서버는 각 reply.delta에 해당 시도의 최신 messages 스냅샷을 넣는다. 느린 구독자의 휘발성 큐는 32건으로 제한한다. 놓친 초안의 복구는 다음 스냅샷이나 확정 이벤트가 담당한다.

StreamingTextModel/StreamingResponder는 선택 계약이다. request/generate만 구현한 공급자도 동일 경로로 완료 답변을 전달한다. 현재 Gemini는 이 완료 응답 경로를 사용하며 실제 토큰 스트리밍은 구현하지 않았다.

## 지연 지표

GET /v1/metrics는 최근 100회 메타데이터와 현재 config_version에 해당하는 성공 표본의 단계별 n·p50·p95를 반환한다. 원문과 프롬프트는 포함하지 않는다. 기존 기록에서 없는 필드는 추정해서 채우지 않는다.

| 필드 | 측정 범위 |
|---|---|
| stages_ms.queue | 입력 접수 또는 재시도 접수부터 작업 시작까지의 벽시계 시간 |
| stages_ms.context / generate / persist | 맥락 준비·전체 생성·완료 저장의 실제 경과 시간 |
| stages_ms.response_total | queue와 답변 확정까지의 경과 시간 합계 |
| ttft_ms | 접수부터 첫 텍스트 델타까지. 스트리밍이 없으면 null |
| context_ms | snapshot·memory_wait·memory_sync·scene·resumable_scene·memory_retrieve·affect·safety |
| context_ms.recall_* | 기억 부품이 제공하는 정책·검색·조립·전체 시간. 검색에는 임베딩·재정렬이 포함되며 각각을 따로 측정하지는 않는다 |
| stages_ms.analysis_queue / postprocess | 후처리 대기·실행 시간. 사용자 응답 시간에 합산하지 않는다 |
| postprocess_ms | analyzer와 memory 실행 시간 |
| usage.timings_ms | 구독 어댑터 시작 기준 initialize·setup·first_delta·completed 누적 시점. 서로 더하지 않는다. 실패한 요청은 도달한 단계와 failed 시점까지만 남긴다 |
| model_timings_ms | connect_ready(연결 준비=setup)·first_delta·first_output_after_ready(준비 후 첫 출력). 실패 요청의 도달 구간도 포함하며 summary의 model_* 항목은 실패 표본을 포함한다 |
| analysis_active_at_start | 턴 시작 시 후처리가 실행 중이었는지 |

usage_scope=reply는 답변 호출의 사용량이다. 병렬 실행 때문에 전역 예산 카운터의 차이를 턴 비용으로 해석하지 않는다. 모델 호출의 예약·정산은 Gemini 평가 경로는 영속 예산 DB에, OpenAI 경로는 날짜별 사용량 DB(`usage.sqlite3`)에 남는다. 후처리별 토큰 귀속은 아직 제공하지 않는다. 브라우저 렌더링·네트워크 왕복은 이 서버 지표 밖이다.

## 저장·재연결·재시작

companion.sqlite3는 확정 대화·감정 사건·설정·지표·후처리 작업 참조를 저장한다. memory.sqlite3는 기억·근거·장면·검색 데이터를 저장한다. 원본 기억 부품의 고정 버전과 코드는 변경하지 않았다.

후처리 큐에는 원문을 중복 저장하지 않는다. 재시작 시 pending과 실행 중이던 작업을 순서대로 재개한다. 네이티브 상태 반영과 작업 완료 표시는 같은 트랜잭션이다. 분석·추출 오류는 failed로 남기며 자동 무한 재호출하지 않는다. 진행 중인 후처리가 성공한 기억 변경(정정·보관·복원·삭제)과 겹치면 같은 작업을 pending으로 되돌려 최대 3회 다시 대기시키고(횟수는 프로세스 메모리에만 두며 재시작하면 초기화), 한도를 넘으면 `stale_memory_revision`으로 failed가 된다. 재시도는 현재 원문을 다시 읽어 지워진 근거로 분석기를 부르지 않고 `source_redacted` 근거는 거부한다. 데이터 초기화로 세션이 바뀐 결과는 폐기한다. 거부된 제어 요청은 revision을 올리지 않는다. 잠금 순서는 항상 memory_lock → lock이며 기억 잠금을 기다리는 제어 요청은 전역 lock을 잡지 않는다. 기억 부품이 실패한 추출 원문은 미처리 상태로 보존한다.

저장소 연산(설정·후처리 작업·지표·데이터 관리)은 CompanionStorage 계약으로만 접근한다. 시작 순서는 `jobs_recover()`(실행 중 작업을 pending으로) → 엔진 생성(실행 중 턴을 interrupted로 확정)이며, `destroy()`는 `close()` 뒤에만 부른다. revision은 성공한 `memory.*`·`data.wipe` 요청에서만 lock 안에서 올린다. 기억·데이터 제어는 백엔드와 무관하게 memory_lock → lock 순서로 잡고, tick의 기억 후보 조회도 항상 `memory_lock` 획득(최대 1초 대기)을 거친다.

SSE의 Last-Event-ID는 확정 이벤트의 seq다. 재연결 시 이어 읽고, 부분 델타에는 영속 커서가 없다. EventStream이 epoch 변화(초기화)와 cursor_ahead에서 reset을 내고, 지난 시도·지난 epoch의 델타를 거르며, 휘발성 큐를 32건으로 제한한다. 페이지 읽기와 epoch 확인은 같은 lock 구간이고 소켓 쓰기는 lock 밖이다. 확정 답변만 장기 이력과 기억 근거로 쓴다. 데이터 초기화 시 화면도 초기화하며, 이전 세션의 생성·분석·추출 결과를 폐기한다. 기억 정정·삭제 도중 도착한 추출 결과도 revision 검사로 폐기한다.

## 캐릭터가 먼저 말할 때

대화 작업자는 주기적으로 약속·기념일·자기 경험 계기를 확인한다. 금지 시간·빈도·무응답·중복 계기를 검사해 허용되면 문장을 생성하고 정책과 세션을 다시 검사한다. 생성 입력은 `proactive.build_proactive_context`, 생성 뒤 재검사는 `proactive.still_valid`(세션 → 정책·구성 → 기억 revision 또는 일정 상태 → 다시 판정 순, 마지막 계약 검사는 `send_proactive`)로 분리했다. 실행은 계속 대화 작업자이며 별도 스레드는 만들지 않았다. proactive.sent는 같은 확정 이벤트 경로로 전달한다. 선제 메시지 생성 자체는 대화 작업자에서 실행하므로 긴 선제 생성이 새 입력의 대기를 늘릴 가능성은 남아 있다.

## 2026-12-02 검증

95개 자동 검사 통과. 후처리 비차단·동시 조회·부분 응답·다중 메시지·SSE 실제 HTTP 전달·재시작·삭제·초기화와 공급자 오류 계약을 포함한다. 실제 모델 호출은 GPT 구독의 합성 입력 2회만 사용했다. Gemini/OpenAI 유료 API를 추가 호출하지 않았다.

두 번째 합성 호출은 공통 엔진과 실제 서하 프롬프트를 거쳤으며, 기억은 네이티브 빈 저장소를 사용하고 후처리는 끈 연결 검사다. 첫 델타 약 12.81초, 확정 약 13.74초, 구독 연결 준비 약 1.23초였다. 텍스트 델타 스냅샷 15건을 관측했다. 이전 7.52초 사례와 입력·실행 조건이 다르므로 개선율로 비교하지 않는다. 실제 검색 모델을 포함한 연속 대화의 지연 통계와 M1 품질 합격 판정은 남아 있다.
