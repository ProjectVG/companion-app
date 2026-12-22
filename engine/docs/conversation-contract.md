# 클라이언트·엔진 대화 계약 v1

입력, 응답, 실패, 재전송·재시도, 먼저 온 메시지를 정의한다. HTTP·WebSocket·프로세스 내 호출 같은 전송 방식, 저장 방식, 모델은 정하지 않는다. 메시지는 JSON 객체이고 이 문서의 `v`는 `1`이다.

- 참조 구현: [conversation.py](../src/companion_engine/conversation.py) (메모리 저장, 전송 계층 없음)
- 검증: [test_conversation_contract.py](../tests/test_conversation_contract.py)
- 상위 기준: [엔진 수용 기준](acceptance.md), [PRD](../../docs/product/companion-ai-prd.md)

## 1. 기본 규칙

- 대화 이력의 기준은 엔진의 **이벤트 로그**다. 응답, 실패, 먼저 온 메시지는 모두 이 로그에 쌓이고 클라이언트는 같은 방법으로 읽는다.
- 이벤트의 `seq`는 1부터 1씩 늘어난다. 기록한 이벤트의 내용과 순서는 바꾸지 않는다.
- 엔진은 이벤트를 **저장한 뒤에** 접수 응답을 보내거나 읽기에 노출한다.
- 응답 생성은 클라이언트 연결과 무관하게 계속된다.
- 대화 상대는 M1의 기본 캐릭터 하나다. 대화방 식별자는 두지 않는다(PRD D9).
- 상태를 바꾸는 처리는 한 번에 하나씩 원자적으로 적용한다.

## 2. 요청과 응답

요청에는 아래 필드만 넣는다. 필드가 빠지거나 더 있으면 거부한다. 클라이언트는 응답과 이벤트에서 모르는 필드를 무시한다.

| 요청 `type` | 필드 | 성공 응답 `type`과 필드 |
|---|---|---|
| `input.submit` | `message_id`, `text` | `input.receipt`: `message_id`, `status`, `seq` |
| `turn.retry` | `turn_id`, `failed_attempt` | `retry.receipt`: `turn_id`, `status`, `attempt` |
| `events.read` | `after_seq` (0 이상 정수) | `events.page`: `events`, `last_seq` |

- `message_id`는 클라이언트가 메시지마다 새로 만드는 고유 문자열(UUID 권장, 공백만 아닌 1~128자)이다.
- `text`는 공백만이 아닌 문자열이며 엔진은 받은 그대로 보관한다.
- `status`는 `accepted`(이번에 반영) 또는 `duplicate`(이미 반영, 상태 변화 없음)다.
- `events.read`는 `seq > after_seq`인 이벤트를 순서대로 돌려준다.

```json
{"v": 1, "type": "input.submit", "message_id": "m-1", "text": "금요일에 발표가 끝나."}
{"v": 1, "type": "input.receipt", "message_id": "m-1", "status": "accepted", "seq": 1}
```

### 거부

`{"v": 1, "type": "rejected", "code": "..."}`. 거부된 요청은 아무것도 바꾸지 않는다. 거부 응답과 운영 기록에는 대화 원문을 넣지 않는다(NFR-07).

| `code` | 뜻 | 클라이언트 동작 |
|---|---|---|
| `unsupported_version` | 지원하지 않는 `v` | 클라이언트·엔진 버전 확인 |
| `invalid_request` | 형식 오류, 현재보다 큰 `failed_attempt` | 요청 수정 |
| `idempotency_conflict` | 같은 `message_id`, 다른 `text` | 새 메시지라면 새 ID 사용 |
| `unknown_turn` | 없는 턴 | 이벤트 다시 읽기 |
| `not_failed` | 실패 상태가 아닌 턴의 재시도 | 이벤트 다시 읽기 |
| `not_retryable` | 재시도할 수 없는 실패 | 실패 표시 유지 |
| `superseded` | 이후 턴이 시작됨 | 이벤트 다시 읽기 |
| `cursor_ahead` | `after_seq`가 로그 끝보다 큼 | 로컬 사본을 버리고 0부터 읽기 |

## 3. 이벤트

모든 이벤트에는 `seq`, `type`, `at`(엔진이 기록한 ISO 8601 시각, UTC)이 있다.

| `type` | 추가 필드 | 뜻 |
|---|---|---|
| `input.accepted` | `message_id`, `text` | 사용자 입력 확정 |
| `turn.started` | `turn_id`, `attempt`, `reply_to` | 응답 생성 시작 |
| `reply.completed` | `turn_id`, `attempt`, `reply_to`, `text`, 선택 `messages` | 답변 확정 |
| `turn.failed` | `turn_id`, `attempt`, `code`, `retryable` | 이번 시도 실패 |
| `turn.retry_accepted` | `turn_id`, `attempt` (새 시도 번호) | 재시도 대기 |
| `proactive.sent` | `trigger` (`id`, `kind`), `text` | 먼저 온 메시지 확정 |

`reply_to`는 이 턴이 답하는 `message_id` 목록이다.

messages가 있으면 1~4개의 별도 메시지다. 항목은 message_id(턴·시도·순서로 만든 안정 ID), index(0부터), text를 가진다. 한 턴의 확정 이벤트는 한 개를 유지하고 기존 클라이언트는 합쳐진 text를 표시할 수 있다. 원문 삭제는 text와 모든 messages의 text를 함께 제거한다.

## 4. 턴의 흐름

```text
input.accepted ─▶ turn.started ─▶ reply.completed
                      ▲      └──▶ turn.failed
                      │                 │ turn.retry
                      └── turn.retry_accepted
```

- 생성 중에도 새 입력을 접수한다(CONV-02). 그 입력들은 다음 턴이 함께 답한다.
- 동시에 생성하는 턴은 하나다.
- 한 턴의 `reply.completed`는 최대 1개다.
- 결과는 현재 실행 중인 `turn_id`와 `attempt`에만 반영한다. 실패 처리 뒤에 도착한 이전 시도의 결과는 버린다.
- 실패해도 접수한 입력은 남는다. 실패한 턴 대신 새 턴이 시작되면 이전 입력은 이력으로만 남으므로, 엔진은 다음 답변의 맥락에 포함한다.

실패 `code`는 `model_unavailable`, `timeout`, `interrupted`, `internal_error`다. 재시도 가능 여부는 `code`로 추정하지 않고 `retryable`을 따른다.

## 5. 재전송과 재시도

두 동작은 구별한다. **재전송**은 응답을 못 받은 요청을 그대로 다시 보내는 것이고, **재시도**는 실패가 확인된 턴을 다시 생성해 달라는 새 요청이다.

### 재전송 (CONV-05)

- 응답을 받지 못하면(연결 끊김, 시간 초과, 전송·저장 오류) 결과를 모르는 상태다. 같은 `message_id`와 `text`로 다시 보낸다.
- 이미 접수한 입력이면 처음과 같은 `seq`와 `duplicate`를 돌려준다. 턴이 완료·실패한 뒤에도 같고, 실패한 턴을 다시 실행하지 않는다.
- 엔진은 이력을 보관하는 동안 `message_id`를 기억한다. 재시작 뒤에도 같다.

### 재시도

- `turn.retry`의 `failed_attempt`에는 `turn.failed`에서 확인한 `attempt`를 넣는다. 접수하면 새 시도 번호는 `failed_attempt + 1`이다.
- 같은 요청이 다시 오면 `duplicate`를 돌려준다. 늦게 도착한 요청은 이후 시도가 또 실패했어도 새 시도를 만들지 않는다.
- 가장 최근 턴만 재시도한다. 대기 중인 새 입력이 있어도 엔진이 새 턴을 시작하기 전이면 재시도할 수 있고, 접수한 재시도를 새 턴보다 먼저 실행한다.

## 6. 연결 끊김과 재시작 (CONV-04, NFR-06)

- 클라이언트는 반영을 마친 마지막 `seq`를 보관하고 `events.read`로 이어 읽는다. 접수 응답의 `seq`로 커서를 건너뛰지 않는다.
- 같은 이벤트를 다시 읽을 수 있으므로 `seq`로 중복을 제거한다.
- 새 이벤트를 알리는 방법(반복 조회, 푸시)은 전송 계층의 선택이다. 푸시를 놓쳐도 커서 읽기로 복구한다.
- 재시작한 엔진은 확정 이벤트를 그대로 복원한다. 실행 중이던 턴은 `interrupted`(재시도 가능) 실패로 확정한다. 대기 중인 입력과 접수한 재시도는 유지한다.

화면 상태(DESK-02)는 이렇게 구분한다. 접수 응답 전은 전송 중, `input.accepted`는 접수, `turn.started`는 응답 중, `reply.completed`는 완료, `turn.failed`는 실패다.

## 7. 먼저 온 메시지 (INIT)

시점과 내용은 엔진이 정한다. 클라이언트는 `proactive.sent`를 커서 읽기로 받아 표시하며, 클라이언트가 연결돼 있지 않아도 로그에 남는다.

- 모든 메시지에 계기가 있다(INIT-02). `trigger.kind`는 `promise`, `check_in`, `long_gap`, `anniversary`, `character_life` 중 하나다.
- 같은 `trigger.id`로는 재시작 뒤에도 한 번만 보낸다. `id`는 계기가 발생한 회차마다 고유하게 만들고 대화 원문을 넣지 않는다.
- 이 메시지 뒤에 **새** 사용자 입력이 접수되기 전에는 다음 메시지를 보내지 않는다(INIT-06). 재전송은 새 입력이 아니다.
- 대기 중인 입력이나 대기·실행 중인 턴이 있으면 보내지 않는다. 실패로 끝난 턴은 발송을 막지 않는다.
- 기능이 꺼져 있으면 생성하지 않는다(INIT-01).
- 허용 시간과 빈도(INIT-03)는 발송을 결정하는 엔진 정책이 지킨다.
- 사용자의 답은 일반 `input.submit`이다. 어느 화제를 이어 갈지는 로그 순서와 내용으로 엔진이 판단한다.

PC 알림(DESK-06)은 클라이언트의 일이다. 같은 이벤트를 다시 읽어도 `seq`가 같으면 알림과 이력을 추가하지 않는다.

## 8. 부분 응답 (선택, 미검증)

GET /v1/events는 SSE로 확정 이벤트 페이지(event: events)와 휘발성 초안(event: delta)을 전달한다. 확정 이벤트의 id는 last_seq이며 Last-Event-ID로 이어 읽는다. 부분 응답에는 영속 id가 없다.

reply.delta는 turn_id, attempt, messages(해당 시도의 최신 초안 문자열 배열)를 담는다. 토큰 하나씩 저장하지 않고 최신 스냅샷으로 대체한다. 연결 중 세션 초기화는 event: reset으로 알린다. 클라이언트는 완료·실패 시 해당 시도의 초안을 제거하고 완료 이벤트를 최종 표시한다. 실패한 초안은 대화 이력·기억 근거가 아니다. 부분 메시지는 재접속 시 다음 델타 또는 완료 이벤트로 복구한다.

현재 공급자별 스트리밍 지원과 측정 범위는 [대화 파이프라인](conversation-pipeline.md)을 따른다.

## 9. 검증 범위와 남은 결정

참조 구현은 `handle(request)`가 클라이언트 경계다. `start_turn`, `complete_turn`, `fail_turn`, `send_proactive`는 엔진 내부 호출이며 테스트가 모델과 정책의 자리를 대신한다. 테스트의 재시작은 이벤트를 JSON으로 옮겨 새 객체를 만드는 모의다.

계약 참조 검사에 더해 저장·동시 호출·실제 SSE 전송·부분 응답·후처리 분리 검사를 추가했다. 세부 근거는 [구현 상태](implementation-status.md)와 [대화 파이프라인](conversation-pipeline.md)에 둔다. 이 검사만으로 M1 전체 품질 합격을 선언하지 않는다.

다음 버전이나 구현에서 정할 것:

- 설정 변경 요청(먼저 말 걸기 켜기·끄기·시간·빈도). 참조 구현은 `proactive_enabled` 값만 가진다.
- 기억·이력의 정정과 삭제(CTRL-04·07)를 클라이언트 사본에 전파하는 방법. 로그 불변 규칙의 예외와, 삭제한 메시지의 `message_id`를 원문 없이 기억하는 방법을 함께 정해야 한다.
- 이벤트 페이지 크기, `text` 길이 제한.
- 전송 계층의 인증과 접근 범위.
- 실패한 턴 뒤에 먼저 온 메시지가 있을 때 이전 턴의 재시도를 계속 허용할지. v1은 허용한다.

## 10. 데스크톱 추가분 (M2 R1)

계약의 기준은 [엔진 API 변경 명세](../../docs/desktop/design/engine-api.md)다. 새 필드가 없는 요청은 지금까지와 똑같이 동작한다. 요청 검사는 "필수 ⊆ 요청 ⊆ 필수+선택"이다.

| 추가 | 내용 |
|---|---|
| `input.submit` 선택 필드 | `channel`(direct·messenger·overlay·call·visit·sns), `context`(2KB 이하 객체). 없으면 direct |
| 응답 이벤트 선택 필드 | `channel`(direct면 생략), `turn.failed.detail_code`, `reply.completed.truncated` |
| `turn.scheduled` | `turn_id`, `read_at`, `not_before`. 메신저의 사람 속도 대기. `auto_retry:true`면 일시 실패를 엔진이 스스로 다시 시도한다. 아직 시작하지 않은 턴을 가리킬 수 있다 |
| `message.read` | `message_ids`, `at`(읽었어야 할 과거 시각). 답이 성공한 턴의 `reply.completed` 바로 앞에만 낸다 |
| `reply.truncated` | `target_seq`, `message_index`, `chars`. 대상 답의 본문을 그 길이로 줄였다 |
| `trigger.kind` `first_meeting` | 대화가 없을 때의 첫 인사. 하루 횟수에 세지 않는다 |
| 요청 `turn.cancel`, `history.page` | 말한 곳까지만 남기고 턴 종료(E17), `at` 순 이력 쪽(E15) |
| SSE `presence` | 캐릭터의 지금 상태. id가 없고 로그에 남지 않는다 |

제어 API에 `memory.delete_preview`, `history.redact`, `history.search`, `history.days`, `presence.get`, `availability.set`과 `settings.update`의 `usage`·`world`·`calls` 키를 더했다. `serve --managed`는 시작할 수 없으면 `{"event":"fatal","code":"data_locked"|"schema_too_new"}`를 내고 종료 코드 3·4로 끝난다.

## 11. 데스크톱 추가분 (M2 R2)

| 이벤트·필드 | 내용 |
|---|---|
| `life.day_planned` | `life_day`, `weather{sky,temp_c}`, `happening_count`, `post_count`(그날 계획의 게시물 수), `backfilled_days?` |
| `life.happened` | `happening_id`(`날짜:h번호`), `text`, `at`(그 일이 난 시각), `backfilled?`. 대화 이력(`history.page`)에는 없다 |
| `state.get` | `world: {life_day, weather, happened[]}` 또는 `null`. 아직 안 지난 일은 주지 않는다 |
| `presence` | `weather`가 하루 계획의 값으로 채워진다 |
| `proactive.sent` | 선택 `attachments:[{type:"photo", photo_id}]`, `backfilled`. 하루 계획의 말은 `trigger.kind="character_life"`, `id="plan:날짜"` |
| `reply.completed` | 꺼져 있어 답할 때를 놓친 메신저 답은 `at`이 원래 `not_before`이고 `backfilled` |
| `serve --pack DIR` | `pack.json`, `photos/photos.json`만 읽는다 |

`backfilled` 이벤트는 `seq`가 지금 순서이고 `at`이 과거다. 화면은 `at`으로 정렬한다.
연달아 먼저 말하지 않는 규칙(7절)은 따라잡기에도 그대로 적용한다.
