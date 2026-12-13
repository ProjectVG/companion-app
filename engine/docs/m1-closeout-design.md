# M1 마무리 설계

2026-12-14 · Claude Opus 5.5 설계. 구현·검증은 Claude Sonnet이 맡는다. 근거는 [M1 구현과 검증 현황](implementation-status.md)의 "M1 마무리 판정" 표다.

## 사용자 결정 (2026-12-14)

| 결정 | 내용 | 영향 |
|---|---|---|
| 순서 | M2(데스크톱) 전에 M1 잔여 항목부터 마무리한다. | M2 설계는 이 문서의 항목이 합격한 뒤 시작한다. |
| 모델 위치 | 대화 모델은 외부 모델을 유지하고 **OpenAI API 키를 주력**으로 쓴다. 검색용 bge-m3·reranker만 PC에서 실행한다. | OpenAI API 어댑터가 새로 필요하다(D항). |
| 비용 | **실제 API를 호출하는 테스트는 하지 않는다.** | 모든 검증은 가짜 모델·녹화된 SSE로 한다. 실제 모델의 지연·품질 합격 판정은 보류로 기록한다(E항). |

## 범위

| ID | 문제 | 관련 수용 기준 |
|---|---|---|
| A | 정정한 기억이 검색돼도 예전 대화가 함께 들어가 이전 값으로 답한다. | CTRL-02, "정정 전 값의 재등장 0건" |
| B | 삭제하며 사용자 원문을 지워도, 그 값을 인용한 과거 AI 답변에서 옛값이 다시 나온다. | CTRL-04, "삭제한 기억의 재등장 0건" |
| C1 | 오후 5시 일정이 오전 9시 후보가 되어 일정 전에 "어떻게 됐어?"를 보낼 수 있다. | INIT-02 |
| C2 | 먼저 말 걸기를 켠 상태에서도 모델이 "먼저 보낼 수 없다"고 안내한다. | INIT-05 |
| D | OpenAI API 어댑터가 없다. | 모델 경계([model-boundary.md](model-boundary.md)) |
| E | 응답 지연 목표(첫 출력 중앙값 2초, 완료 p95 10초) 미달. | NFR 지연 |

범위 밖: vendor/memlab 원본 수정(해시 고정 유지), DB 스키마 변경이 필요한 두 DB 원자 삭제, M2 화면.

## 원인 (코드 확인)

- **A** — `response.default_prompt`가 `context["transcript"]`(최근 40개 이벤트)를 그대로 대화 이력으로 넣는다. 정정은 memlab claim만 새로 만들고(`engine.edit` → supersede) 원래 발화 이벤트는 손대지 않는다. 또 memlab 회상 카드에는 `type: "evidence"`(원문 발화 그대로) 카드가 섞이고, 프롬프트는 `card["text"]`만 이어 붙여 정정된 값(`evidence: "user_edit"`)과 옛 발화를 구별할 표시가 없다. 모델 입장에서는 같은 무게의 두 값이 보인다.
- **B** — `runtime._c_memory_delete`의 `redact_sources`는 기억의 `source_seqs`(사용자 원문)만 지운다. 같은 값을 되풀이한 캐릭터 답변(`reply.completed`)은 출처가 아니므로 남고, transcript와 memlab evidence 카드 양쪽으로 다시 들어온다.
- **C1** — `memlab_adapter.schedule_candidates`가 claim의 `event_date`(날짜만)에 `T09:00`을 붙인다. `pending_outcome`(결과 묻기)도 같은 날 09시가 되어 일정 전에 발송 가능하다.
- **C2** — reply 모드 맥락에 먼저 말 걸기 설정이 없다. 모델은 자기 능력을 모르니 일반 AI처럼 "먼저 연락할 수 없다"고 답한다.
- **E** — 측정된 지연의 대부분은 모델 대기다(첫 실행 39초는 검색 모델 로딩). 실제 호출을 금지했으므로 모델 몫은 이번에 판정할 수 없다.

## 설계

### A·B 공통 — "무효화된 출처" 집합

엔진이 매 턴 맥락을 만들 때 **무효화된 이벤트 seq 집합**을 계산하고, 그 집합에 속한 내용은 모델에 원문으로 가지 않게 한다. 이벤트 로그를 고치지 않으므로 이력·내보내기·감사는 그대로다.

1. `MemoryBackend`에 읽기 연산 `invalidated_sources() -> dict[int, str]`를 추가한다(값: `"corrected"` | `"deleted"`).
   - `"corrected"`: 상태가 superseded인 기억의 `source_seqs`. 단, 같은 seq가 아직 active인 다른 기억의 출처이기도 하면 제외하지 않고 표시만 한다(아래 2의 주석 처리).
   - `"deleted"`: 삭제 기억의 출처 seq. memlab은 삭제 시 원문 근거를 지우므로 B의 2단계가 주 경로다.
   - NativeMemory는 superseded 체인과 tombstone에서, MemlabMemory는 `list_memories`의 supersede 관계와 삭제 로그(`log_op`)에서 계산한다. 원문은 반환하지 않는다.
2. `prepare_context`에서 transcript와 회상 카드에 적용한다.
   - transcript: `"corrected"` seq의 사용자 발화는 텍스트를 `"(이 발화의 일부 내용은 사용자가 나중에 정정했다)"`로 바꾼다. 대화 흐름(누가 언제 말했는지)은 남기고 옛값만 뺀다. 그 발화에 바로 답한 캐릭터 답변(`reply_to` 목록에 그 seq가 있는 `reply.completed`)도 같은 주석으로 바꾼다.
   - 회상 카드: `type == "evidence"`이고 `sources`가 무효화 집합에 걸리는 카드는 버린다. `type == "memory"` 카드는 memlab이 이미 superseded를 거르므로 그대로 둔다.
3. 정정된 값을 우선하도록 표시한다. `default_prompt`의 기억 블록을 `card["text"]` 대신 memlab이 만든 `card["rendered"]`(날짜·근거 라벨 포함)로 쓰고, `evidence == "user_edit"` 카드는 `[사용자가 정정한 최신 사실]` 라벨을 붙인다. 지시문에 "사용자가 정정한 사실은 이전 대화의 내용보다 우선한다"를 한 줄 추가한다. NativeMemory 카드에 `rendered`가 없으면 기존 `text`로 대체한다.

### B 추가 — 삭제 시 캐릭터 답변의 파생 인용 처리

`memory.delete(redact_sources=true)`에서 사용자 원문 redaction에 더해, **그 원문 seq에 응답한 `reply.completed`와 `proactive.sent`(계기가 그 기억인 것)** 도 redact 대상에 넣는다. 판정은 구조 기반(응답 관계·schedule의 `source_seq`)만 쓴다. 문자열 유사도 매칭은 쓰지 않는다(오탐 시 무관한 답변을 지우고, 미탐을 보장하지 못한다).

구조로 잡지 못하는 경우(몇 턴 뒤에 캐릭터가 옛값을 다시 언급)는 A의 1단계가 막는다: 삭제 기억의 출처와 그 직접 답변이 빠지면 이후 답변이 옛값을 다시 만들 근거는 transcript 창 안의 후속 인용뿐이다. 이 잔여 경로는 평가 시나리오 B-3으로 측정하고, 0건이 아니면 사용자 확인 UI(“이 값을 언급한 답변 n건도 지울까요?”)를 M2 기억 관리 화면에서 다룬다. 응답 `redacted_seqs`에 추가로 지운 seq를 함께 돌려준다(기존 필드, 형식 그대로).

### C1 — 일정 시각

vendor는 고치지 않고 `memlab_adapter.schedule_candidates`에서 시각을 정한다.

1. 후보의 출처 이벤트 원문(아직 redact되지 않은 경우)에서 시각 표현을 파싱하는 순수 함수 `parse_event_time(text) -> time | None`을 둔다. 지원 형식: `오전/오후 N시(M분)`, `N시 반`, `HH:MM`, `N시`(1~6시는 오후로 해석하지 않고 None 처리해 모호성 회피), `아침/점심/저녁/밤`(각 09:00/12:00/18:00/21:00, 대략값 표시).
2. 종류별 발송 가능 시각:
   - `upcoming`(일정 전 응원): 시각을 알면 `일정 시각 − 3시간`과 당일 `quiet_end` 중 늦은 값, 단 일정 시각 이전이어야 한다(이미 지났으면 후보 제외). 모르면 당일 `quiet_end`.
   - `pending_outcome`(결과 묻기): 시각을 알면 `일정 시각 + 2시간`. 모르면 **다음 날** `quiet_end`. 같은 날 09시는 절대 쓰지 않는다.
   - `anniversary`, `char_life`: 기존 동작(당일 `quiet_end`).
3. `quiet_end`는 하드코딩한 09시 대신 사용자 설정을 쓴다. 금지 시간 판정은 기존 `guard`가 그대로 한다.
4. `proactive.still_valid`의 발송 직전 재검사에 "`pending_outcome`은 `due_at` 이후" 조건이 이미 `due_at <= now`로 들어 있으므로 별도 변경 없음.

### C2 — 모델이 자기 능력을 알게 하기

`ContextFacts`/기본 조립기에 `capabilities: {"proactive": {"enabled": bool, "quiet_start", "quiet_end"}}`를 추가하고, `default_prompt` 지시문에 상태별 한 줄을 넣는다.
- 켜짐: "너는 사용자가 허락한 시간대에 먼저 메시지를 보낼 수 있다. 먼저 연락할 수 없다고 말하지 않는다."
- 꺼짐: "사용자가 먼저 말 걸기를 꺼 두었다. 원하면 설정에서 켤 수 있다고 안내할 수 있다."
`capabilities`는 `GUARDED_FIELDS`에 넣어 교체 단계가 바꾸지 못하게 한다.

### D — OpenAI API 어댑터

`openai_api.py`에 `OpenAIModel(TextModel)`을 둔다. 표준 라이브러리 `urllib`만 쓴다(기존 gemini.py와 같은 방식, 새 의존성 없음).

| 항목 | 결정 |
|---|---|
| 엔드포인트 | `POST https://api.openai.com/v1/responses`, `stream: true`, `instructions`=시스템 지시, `input`=대화 메시지 배열 |
| 개인정보 | `store: false`를 항상 보낸다(대화 원문을 공급자 저장소에 남기지 않음) |
| 스트림 | `response.output_text.delta` → `TextDelta`, `response.completed` → `ModelText`(전체 텍스트, usage). `response.failed`/`error` → `ResponderError`. `response.incomplete`(max_output_tokens) → `output_truncated`(retryable) |
| 키 | 환경변수 `OPENAI_API_KEY`만. 없으면 예산 예약 전에 `missing_api_key`(retryable=false). 키·요청 본문은 로그에 남기지 않는다 |
| 모델 ID | CLI `--openai-model`로 받는다. 기본값은 구현 시점에 제품 소유자가 정한다(문서에 기록). 코드에 가격표를 하드코딩하지 않는다 |
| 비용 | 기존 `EvaluationBudget` 예약을 그대로 쓴다. usage 토큰은 기록하고, 단가는 `--openai-price-file`(입력·출력 USD/1M)이 있을 때만 USD로 환산한다. 없으면 `actual_usd=NULL`(비용 미상)로 남겨 기존 집계가 "unknown_cost_calls"로 센다 |
| 오류 | 401/403 → `auth_failed`(비재시도), 429/5xx/타임아웃 → retryable, 연결 실패 → `provider_unreachable`(M2 DESK-05에서 사용자에게 표시할 코드) |
| CLI | `--responder openai`를 추가하고 분석기·기억 추출도 같은 모델로 연결한다(기존 codex/gemini 배선과 동일 위치) |

검증은 녹화된 SSE 바이트열(위 공식 문서의 이벤트 형식)을 돌려주는 가짜 전송으로만 한다. 네트워크를 여는 테스트는 만들지 않는다.

### E — 지연

실제 호출 금지로 모델 구간은 이번에 합격 판정하지 않는다. 엔진이 통제하는 구간만 줄이고 측정한다.

1. **검색 모델 예열**: `serve` 시작 시 bge-m3·reranker를 백그라운드로 로드하고, `/v1/health`에 `memory_ready`를 노출한다. 예열 전 첫 턴은 기다리되 첫 출력 시간과 분리해 `warmup` 지표로 기록한다(39초가 첫 턴에 섞이는 문제 제거).
2. **엔진 오버헤드 측정**: 지연 0의 가짜 스트리밍 모델로 `/v1/metrics`의 queue·snapshot·recall·assemble·commit 구간을 기억 0/300/3,000건에서 각각 50턴 측정해 결과를 이 문서에 표로 남긴다. 목표: 모델 제외 첫 출력까지 엔진 오버헤드 중앙값 0.5초 이하(2초 목표에서 모델 몫 1.5초를 남김).
3. 실제 모델 TTFT는 "보류 — 비용 정책으로 미측정"으로 implementation-status에 기록한다. 제품 소유자가 측정을 승인하면 같은 지표 경로로 재측정한다.

## 비교: 자체 설계와 기존 방법

자체 설계를 먼저 만든 뒤 아래 공개 방식과 대조했다.

| 방식 | 출처 | 정정·삭제 처리 | 이 프로젝트에 맞는가 |
|---|---|---|---|
| 자체 안: 무효화 출처 집합 + 맥락 필터 | 이 문서 | 로그는 보존, 모델에 가는 사본에서만 옛값 제거·주석 | 이벤트 로그가 기준인 현재 계약을 유지한다. vendor·스키마 변경 없음 |
| 시간 유효성(bi-temporal) 무효화 | Zep/Graphiti — 사실 edge에 `invalid_at`을 찍어 검색에서 제외 | 사실 단위로는 같은 발상. 원문 대화 이력 처리는 다루지 않음 | memlab supersede가 이미 같은 역할. 원문 이력 경로(A의 실제 원인)는 별도로 막아야 함 |
| 기억 UPDATE/DELETE 연산 | mem0 — 추출 시 기존 기억과 비교해 갱신·삭제 | 기억 저장소만 갱신 | 대화 이력이 컨텍스트에 직접 들어가는 구조에서는 옛값이 남는다(A와 같은 문제) |
| 이력 요약·재작성 | 일반적인 대화 요약 압축 | 오래된 이력을 요약본으로 대체 | 요약 자체가 모델 호출(비용)이고 옛값을 요약에 남길 위험이 있다 |

결정: 자체 안을 채택한다. 사실 단위 무효화는 memlab supersede(Zep과 같은 모델)를 그대로 쓰고, 기존 방식들이 다루지 않는 **원문 이력 경로**를 엔진 맥락 필터로 막는다. 요약 재작성은 비용·누출 위험으로 제외했다.

## 검증 (전부 오프라인)

명령은 기존과 같다: `cd engine; $env:HF_HUB_OFFLINE="1"; python -B -m unittest discover -s tests -v`. 아래 시나리오를 새 테스트로 추가한다. "모델에 간 요청"은 가짜 모델이 받은 `(chat, instruction)`을 검사한다.

| ID | 시나리오 | 합격 |
|---|---|---|
| A-1 | "면접 3시" 발화 → 기억 생성 → "4시"로 정정 → 다음 턴 | 모델 요청 어디에도 "3시"가 없고 "4시"는 정정 라벨과 함께 있다 |
| A-2 | 같은 발화에 다른 active 기억이 함께 걸린 경우 | 그 발화는 주석 처리되고 다른 기억은 카드로 남는다 |
| B-1 | 사용자 원문 삭제(redact) | 원문과 그 직접 답변이 모델 요청·memlab 카드에 없다. `redacted_seqs`에 둘 다 있다 |
| B-2 | 삭제 기억이 계기인 proactive.sent | redact 대상에 포함 |
| B-3 | 몇 턴 뒤 캐릭터가 옛값을 다시 말한 답변이 남은 경우 | 잔여 경로 측정값을 기록(합격선 아님, M2 UI 판단 근거) |
| B-4 | 삭제 후 내보내기 | 기존 `memory_sync_failed` 동작 유지, 옛값 없음 |
| C1-1 | "내일 오후 5시 면접" → 다음 날 16:00 tick | pending_outcome 발송 0건, 19:00 이후 tick에서 1건 |
| C1-2 | 시각 없는 일정 | 결과 묻기는 다음 날 `quiet_end` 이후에만 |
| C1-3 | "내일 오후 5시" upcoming | 14:00 이후~17:00 전 발송 가능, 17:00 이후 후보 제외 |
| C1-4 | `parse_event_time` 표 테스트 | 위 형식별 기대값, "3시"는 None |
| C2-1 | 켜짐/꺼짐 각각 | 지시문에 해당 문장이 있고 교체 단계가 바꿀 수 없다 |
| D-1 | 녹화 SSE 정상·증분·완료 | TextDelta 순서와 최종 텍스트 일치, `store:false` 전송 확인 |
| D-2 | 401, 429, 500, 연결 실패, incomplete, 키 없음 | 각 오류 코드·재시도 여부, 키 없음은 예약 전 실패 |
| D-3 | 가격 파일 유무 | 있으면 USD 기록, 없으면 NULL(비용 미상) |
| E-1 | 예열 | 예열 중 `/v1/health.memory_ready=false`, 완료 후 true, 첫 턴 지표에 warmup 분리 |
| E-2 | 엔진 오버헤드 측정 | 표 기록, 중앙값 0.5초 이하 |

기존 193개 회귀는 그대로 통과해야 한다. 프롬프트 문자열을 비교하는 기존 테스트가 C2·A-3 문구 추가로 깨지면, 새 문구를 반영해 고치되 그 테스트가 검증하던 대상은 유지한다.

## 인계 (Sonnet)

```text
제품·단계: M1 마무리. 정정·삭제 후 옛값 재등장, 선제 메시지 시각·안내, OpenAI API 연결, 엔진 지연.
목표·완료 기준: 위 "검증" 표 전부 통과 + 기존 회귀 통과. 실제 API 호출 금지.
범위·제약: engine/src, engine/tests, engine/docs. vendor/memlab·DB 스키마·HTTP 경로·SSE v1 페이로드 변경 금지.
  새 의존성 금지(urllib 사용). 키·원문을 로그·테스트 픽스처에 남기지 않는다.
현재 상태: main, 설계 완료(이 문서). 다음 담당 Claude Sonnet.
결정·근거: 이 문서 "설계"와 "비교". 문자열 유사도 기반 파생 삭제는 쓰지 않는다.
검증: 위 표. 구현 순서 권장 A·B → C → D → E (A·B가 MemoryBackend 계약을 바꾸므로 먼저).
남은 판단: OpenAI 기본 모델 ID와 단가 파일(제품 소유자), B-3 잔여 경로 UI(M2), 실제 모델 지연 측정 승인(제품 소유자).
```
