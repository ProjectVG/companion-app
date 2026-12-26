# 엔진 API 변경 명세

2026-12-14 · Claude Opus 5.5. 데스크톱이 쓰는 엔진 계약. 기준은 origin/main(e45e667)의 `conversation-contract.md`와 2026-12-14 코드 조사이며, 미커밋 E1·E2(engine-guard 작업)를 반영했다. **모든 변경은 v1에 필드·타입·요청 종류를 더하는 방식이다. 새 필드가 없는 요청은 지금과 똑같이 동작한다.** 기존 클라이언트(검증 화면, 시험)는 모르는 필드와 SSE 이벤트 이름을 무시한다.

## 1. 지금 계약 요약 (바꾸지 않는 것)

- 루프백 HTTP. `POST /v1/conversation`(input.submit, turn.retry, events.read), `POST /v1/control`(settings, memory.*, state.get, feedback.rate, telemetry.*, data.export, data.wipe), `GET /v1/events`(SSE: `events`·`delta`·`reset`), `/v1/health`, `/v1/metrics`.
- 실행 중 턴에 들어온 입력은 즉시 접수, 턴이 끝나면 한 턴으로 묶음. 묶기 대기 없음.
- 실패 코드는 `model_unavailable|timeout|interrupted|internal_error` 넷.

## 2. 검사 규칙 바꾸기 (모든 추가의 전제)

지금은 요청 필드 집합이 정확히 일치해야 하고(conversation.py:80, runtime.py:527-552), `settings.update`는 `proactive`·`telemetry`만 받으며(runtime.py:580) proactive 값에 dict를 거부한다(proactive.py:58). 다음처럼 바꾼다.

| 무엇 | 지금 | 바꾼 뒤 |
|---|---|---|
| 요청 필드 | 집합이 정확히 같아야 함 | **필수 ⊆ 요청 ⊆ 필수+선택**. 모르는 필드는 여전히 `invalid_request` |
| `input.submit` | `{message_id, text}` | 선택 `channel`, `context` |
| 새 요청 종류 | - | 아래 표의 type을 conversation·control 표에 추가 |
| `settings.update.changes` | `proactive`, `telemetry` | + `usage`, `world`, `calls` (각각 아래 스키마). proactive 안의 값 규칙은 그대로 |
| 응답 이벤트 | - | 선택 필드만 더함(`channel`, `attachments`, `truncated`) |

새 설정 스키마:

| 키 | 기본 | 값 |
|---|---|---|
| `usage.daily_call_limit` | 300 | 정수 0..100000 (0=무제한) |
| `usage.price` | null | `{input_usd_per_mtok, output_usd_per_mtok}` 또는 null |
| `world.reply_pace` | `"realistic"` | `"realistic"`, `"fast"` |
| `calls.enabled` | false | bool |
| `calls.from` / `calls.to` | `"20:00"` / `"23:00"` | `"HH:MM"` |
| `calls.video` | false | bool (서하가 영상 통화로 걸어도 되는지) |
| `character.name` | 페르소나 파일의 `name` | 1~12자 문자열 또는 null(기본으로). 주변 사람 이름이면 `name_conflict`. `settings.state`는 `{name, former}`를 주며 `former`는 요청으로 받지 않는다([이름 바꾸기](names.md) 3절) |

새 요청 종류 한눈에:

| 경로 | type |
|---|---|
| conversation | `turn.cancel`, `history.page` |
| control | `memory.delete_preview`, `history.redact`, `history.search`, `history.days`, `presence.get`, `availability.set`, `call.answer`, `sns.list`, `sns.like`, `sns.comment`, `session.start`, `session.action`, `session.activity`, `session.end`, `world.replan`(시험 모드만) |

## 3. E 계열 (M2 설계 3절에서 정함, 여기서는 모양만 확정)

| ID | 모양 |
|---|---|
| E1 | 엔진·음성 서버 모두: Host가 루프백 이름, Origin 있으면 `http://`+Host, `COMPANION_TOKEN` 있으면 `Authorization: Bearer`, POST는 `application/json`. 거부 `403 forbidden_host/forbidden_origin`, `401 unauthorized`, `415 unsupported_media_type` (구현 진행 중) |
| E2 | `--daily-call-limit`(기본 300). 상한 도달 `turn.failed{code:"internal_error", detail_code:"daily_call_limit_reached", retryable:true}`. 보강: `settings.update{changes:{usage:{…}}}`로 즉시 변경 |
| E3 | `serve --port 0 --managed --app-version X`. stdout 첫 줄 `{"event":"listening","port":N}`, 준비되면 `{"event":"ready"}`. stdin EOF → 진행 중 쓰기 마치고 종료(코드 0) |
| E4 | 데이터 폴더 잠금 실패 시 stdout `{"event":"fatal","code":"data_locked"}`, 종료 코드 3 |
| E5 | `turn.failed.detail_code?: auth_failed|missing_api_key|rate_limited|quota_exceeded|daily_call_limit_reached|storage_full|output_truncated|model_not_found|network` |
| E6 | 키·모델·상한처럼 설정으로 풀리는 실패는 `retryable:true` |
| E7 | `memory.delete_preview{memory_id}` → `{source_seqs, derived_reply_seqs, sibling_memory_ids}` |
| E8 | `history.redact{seqs:[int]}` → `{redacted_seqs}`. **연쇄 대상**: 기억 백엔드, SNS 사용자 댓글, 그리고 지운 말이 있던 서하의 하루 계획(아직 안 일어난 happenings·posts를 다시 만든다. 계획 입력 요약은 원래 저장하지 않는다) |
| E9 | `data.wipe`가 memory.sqlite3 사용자 행·memlab-cache·usage를 비우고 VACUUM. world_*·sns_* 표도 비운다. **열린 세션이 있으면 `session_active`로 거부**(앱이 먼저 세션을 끝낸다) |
| E10 | `fetch-models --dest DIR` 하위 명령(진행률 JSON 줄). health에 `warmup: loading|ready|failed` |
| E11 | `COMPANION_OPENAI_URL`(루프백만) |
| E12 | `history.search{q, limit}` → `{hits:[{seq, at, snippet, channel}]}`, `history.days{}` → `{days:[{date, messages, calls, visits}]}` |
| E13 | 시작 때 `schema_version` 확인, 이전 전 `backup/<날짜>.sqlite3`, 더 새 형식이면 `fatal schema_too_new` |
| E14 | `detail_code: storage_full|quota_exceeded` |
| E15 | `history.page{before_at?, limit≤200}` → `{events, has_more}`. **`at`(대화상 시각) 기준 정렬**(따라잡기로 과거 시각에 들어간 메시지 때문에 seq 순서와 다를 수 있다). SSE는 `GET /v1/events?tail=300`이면 마지막 300개 앞부터 시작(데스크톱이 쓰는 유일한 시작 방식) |

## 4. 새 E 계열

### E16 세션 epoch 노출

`GET /v1/health` → `{..., "session_epoch": "<hex>"}`. 앱은 SSE 재연결 직후 저장해 둔 epoch와 비교해 다르면 `reset`과 같이 처리한다.

### E17 턴 취소와 잘린 답 (통화 끼어들기) — 유일한 정의

```json
// 요청 (conversation)
{"v":1,"type":"turn.cancel","turn_id":"turn-12","attempt":1,"spoken":{"message_index":0,"chars":18}}
// 응답
{"v":1,"type":"cancel.receipt","turn_id":"turn-12","status":"cancelled|already_done"}
```

- 생성 중(`cancelled`): 멈추고 `reply.completed`를 잘린 내용으로 확정한다. 메시지 `message_index`의 앞 `chars`글자까지, 그 뒤 메시지는 버린다. 이벤트에 `truncated:true`.
- 이미 완료(`already_done`): 엔진이 `reply.truncated{target_seq, message_index, chars}` 이벤트를 덧붙이고, 대상 이벤트의 표시 내용을 그 길이로 줄인다(redact와 같은 제자리 수정).
- 어느 쪽이든 기억 추출은 잘린 내용 기준이다.
- **순서**: 앱은 `cancel.receipt`를 받은 뒤에 끼어든 말의 `input.submit`을 보낸다. 그래서 끼어든 말은 취소된 턴에 묶이지 않는다.

## 5. L 계열 (세계 모델)

설계 배경은 [세계 모델](world-model.md).

### L1 캐릭터 형식 3

`format: 3`, `life` 절 추가. 형식 2 파일도 계속 읽는다(life가 없으면 세계 기능은 꺼짐 — presence는 `null`, 하루 계획 안 만듦, 모든 채널 즉시 처리).

### L2 하루 계획

| 이벤트 | 필드 |
|---|---|
| `life.day_planned` | `life_day`(서하의 하루 날짜, 세계 모델 4절), `weather`, `happening_count`, `post_count`, `backfilled_days?` |
| `life.happened` | `happening_id`, `text`, `at` |

- `state.get` → `world: {life_day, weather, happened:[...지난 것만]}`. 아직 안 일어난 일은 앱에 주지 않는다.
- 첫 실행(로그가 비었을 때)과 `data.wipe` 직후: 엔진이 팩 `feed/seed.json`을 SNS 표에 넣고, 시간대에 맞춘 첫 인사를 `proactive.sent{trigger:{kind:"first_meeting"}, channel:"messenger"}`로 보낸다(캐릭터 `greeting` 기반, 모델 호출 없음). `first_meeting`은 새 trigger kind이며 하루 횟수에 세지 않는다.

### L3 presence

- `presence.get{}` → presence 객체(세계 모델 6절).
- SSE 새 프레임 이름 `presence`(id 없음).

### L4 채널

- `input.submit`의 선택 `channel: "direct"|"messenger"|"overlay"|"call"|"visit"|"sns"`. **없으면 `direct`: 지금과 똑같이 즉시 처리**한다(검증 화면·기존 시험 보호). 데스크톱 메신저는 항상 `"messenger"`를 명시한다.
- `context?: object`(≤2KB, 채널별 스키마: visit `{place, action?, object?}`, call `{session_id}`, overlay `{activity?}`).
- `input.accepted`, `turn.started`, `reply.completed`, `proactive.sent`에 `channel`(direct면 생략).
- 묶기 규칙: 채널이 다른 대기 입력은 같은 턴으로 묶지 않는다. 앞 채널 턴이 끝난 뒤 들어온 순서대로.

### L5 사람 속도 (messenger 채널만)

- 입력 접수 뒤 `turn.scheduled{turn_id, not_before}` 이벤트. `not_before` = 읽기까지 지연 + 쓰기 시작까지 지연(세계 모델 5절).
- **읽음은 답이 성공한 뒤에 확정한다**: 턴이 `reply.completed`로 끝나면 그 직전에 `message.read{message_ids, at}`을 내며, `at`은 "읽었어야 할 시각"(접수 + 읽기 지연, 단 지금보다 과거)이다. 턴이 실패하면 읽음을 내지 않는다(읽고 답 안 하는 모습 방지).
- 실패 처리: 설정으로 풀리는 실패(`auth_failed`, `daily_call_limit_reached`, `quota_exceeded`)는 지금처럼 앱 띠 + 재시도. 일시적 실패(`network`, `timeout`, `rate_limited`)는 메신저 채널에 한해 엔진이 **자동 재예약**한다(1, 5, 15분, 이후 엔진이 다시 온라인을 확인할 때마다). 재예약 중에는 읽음·쓰는 중 표시가 없다.
  - 온라인 확인은 앱이 한다(엔진은 PC 상태를 보지 않는다). 인터넷이 돌아오면 앱이 `network.restored{}`를 보내고, 엔진은 재예약을 기다리는 턴을 바로 시도하게 당긴다 → `network.ack{retried}`. `rate_limited`로 밀린 턴은 당기지 않는다.
- 쓰는 중은 별도 이벤트가 없다. 앱이 `turn.started`부터 표시하고, `reply.completed`의 메시지를 하나씩 "쓰는 중(글자 수 × 120ms, 0.8~4초) → 말풍선" 순서로 풀어 보인다.
- 설정 `world.reply_pace`. 대기 중 입력은 재시작 뒤에도 `not_before`를 지킨다(표에 저장). 앱이 오래 꺼져 있던 동안 쌓인 입력은 따라잡기(세계 모델 4절)가 처리한다.

### L6 먼저 연락 채널과 걸려 오는 전화

- 앱이 사용자 상태를 알린다: `availability.set{dnd, locked, fullscreen, voice_ready}` → `{ok}`. 앱은 바뀔 때마다, 그리고 시작 때 보낸다. 엔진은 PC를 직접 보지 않는다.
- 엔진은 `dnd|locked|fullscreen`이거나 `voice_ready:false`이면 **전화를 걸지 않는다**. `voice_ready`는 목소리와 듣기가 모두 올라와 통화할 수 있을 때만 `true`다([R0 결정](r0-decisions.md) 5)(기록도 남기지 않음). 메시지 먼저 연락은 보내되 앱이 알림을 미룬다(기존 통합 규칙).
- 걸 때: `session.start`와 같은 세션을 만들고 `call.ringing{session_id, video, reason}`을 낸다. 30초 시한은 **엔진만** 잰다.
- 앱 응답 `call.answer{session_id, accept}` → 수락이면 `call.started{session_id, video}`, 거절 `call.declined{session_id}`. 시한이 지나면 엔진이 `call.missed{session_id}`를 내고, 그 뒤 온 `call.answer`는 `call_expired`로 거부한다.
- `call.list{limit}` → `{calls:[{session_id, at, status, video, direction, duration_s, first_seq, first_at?}]}` 최근 것부터. 통화 탭이 쓴다(2026-12-15 추가).

### L7 사진 첨부

- `reply.completed.messages[i]`와 `proactive.sent`에 선택 `attachments:[{type:"photo", photo_id}]`. 엔진 실행 인자 `--pack DIR`로 `photos.json` 설명을 문맥에 넣는다.

### L8 SNS

계정 id: `shop`(느린 서가), `personal`(서하). **엔진이** 관계 친밀도(`state.affect.relationship.closeness`) 0.3 미만이면 `personal` 요청에 `{locked:true, posts:[]}`를 준다. 넘는 순간 `sns.unlocked{account:"personal"}` 이벤트 1회.

| 요청 (control) | 응답 |
|---|---|
| `sns.list{account, before_id?, limit}` | `{locked, posts:[{id, account, at, photo_ids, caption, likes, liked_by_user, comments:[{id, author, text, at, reply_to?}]}], has_more}` |
| `sns.like{post_id, liked}` | `{post_id, likes, liked_by_user}` |
| `sns.comment{post_id, text}` | `{comment_id}` — 서하의 답 댓글은 나중에 이벤트로 |

이벤트: `sns.posted{post_id, account}`, `sns.commented{post_id, comment_id, author}`. 원문은 표에만. `history.redact`·`data.wipe`·`data.export` 대상에 포함.

구현하며 정한 것(R5):

- `history.redact`에 내 댓글의 `sns.commented` seq를 주면 그 댓글과 서하의 답을 표에서 지운다. 대화 seq와 섞어 보내지 않는다. 내 댓글에는 `seq`가 붙어 온다.
- 게시물은 하루 계획(`world_days`)의 `posts`에서 가져온다(`Sns.add_planned`). 자는 시간의 글은 버리고 하루 2개까지다.
- 답 댓글은 한 게시물에 쌓인 내 댓글을 묶어 1회 부른다. 호출 실패는 3번까지, 모델 미연결·상한은 15분마다 다시 보며 24시간 뒤 접는다. 위기 신호 댓글은 모델 없이 안전 안내문으로 답한다.
- 잠긴 개인 계정의 글·댓글은 이벤트를 내지 않는다.

### L9 세션

| 요청 (control) | 이벤트 |
|---|---|
| `session.start{kind:"call"|"visit"|"invite", place?, video?}` → `{session_id, ended_session_id?}` | `call.started` / `visit.started{place}` / `invite.started` |
| `session.action{session_id, object, verb}` (방문) | `visit.action` |
| `session.activity{session_id, kind:"focus"|"rest"|"idle", minutes}` (초대) | `invite.activity` |
| `session.end{session_id}` | `call.ended{duration_s}` / `visit.ended` / `invite.ended` |

**겹침 규칙** (서하는 한 곳에만 있다):

| 열린 세션 | 새로 시작 | 결과 |
|---|---|---|
| invite | call | 둘 다 유지. 서하는 오버레이에서 "통화 중" 자세(앱이 처리), `in_session`은 `call`. 통화가 끝나면 `invite`로 돌아감 |
| invite | visit | invite를 엔진이 끝냄(`ended_session_id`). 오버레이는 "가게에 갔어" 하고 내려감 |
| visit | call | visit를 끝냄 |
| visit | invite | visit를 끝냄(`ended_session_id`). 방문 장면은 "같이 갈게" 하고 닫히고, 서하가 오버레이로 옮겨 온다 (2026-12-15 추가: R6에서 찾은 빈틈) |
| call | visit / invite 시작 | 거부 `session_busy` |
| 같은 kind | 같은 kind | 앞 것을 끝내고 새로 |

- `presence.in_session`은 우선순위 call > visit > invite의 가장 높은 것 하나.
- 엔진 시작 때 열린 세션은 마지막 활동 시각으로 닫는다(앱이 죽은 경우). 실행 중에는 10분 무활동이면 스스로 닫는다.
- 세션 중 `data.wipe`는 `session_active`로 거부(E9).

#### 방문 구현 보충 (R6, 2026-12-15)

- `visit.places{}` → `{places:[{place, open, locked, present, asleep, light, morning, label, where}], session, weather}`. 가게는 서하의 일과가 가게일 때만 `open`, 집은 친밀도 0.5 미만이면 `locked`. `light`는 배경 키(`day|late|evening|night`).
- `session.start{kind:"visit"}` 거부: `place_closed`, `place_locked`, `world_off`(일과 없음). 응답 `session.started{session_id, ended_session_id, greeting}`.
- 인사와 물건 반응은 요청 안에서 만들지 않는다. 작업자가 만들어 `proactive.sent{channel:"visit", place, trigger:{kind:"visit_greeting"|"visit_action"|"visit_farewell"}}`로 남긴다. 연달아 누르면 마지막 것만 만든다. 이 말은 먼저 연락의 횟수·답장 대기에 세지 않는다.
- `session.action`의 `verb`는 `look|pet`. 팩이 있으면 그 장면의 물건과 동작만 받는다(`unknown_object`).
- `session.end`의 응답은 `session.ack`다. 방문이면 서하가 있고 깨어 있을 때 `"또 와"`를 남기고 `farewell`로 함께 돌려준다(모델 호출 없음).
- 10분 무활동 자동 종료는 방문에만 적용했다. 통화·초대의 시한은 R3·R4가 정한다. 시작할 때는 모든 세션을 닫는다.

## 6. 시험

- 각 E·L 변경은 기존 엔진 시험 방식(가짜 시계·가짜 모델, `tests/`)으로 단위 시험을 더한다. **기존 시험은 바꾸지 않고 통과해야 한다**(channel 없는 입력 = direct).
- 계약 시험: `desktop/tests/contract/`에서 실제 엔진(echo 응답기, 가짜 시계)을 띄워 IPC → 엔진 → SSE 왕복을 확인한다. 실제 모델 호출 없음.

## R2 구현에서 달라진 점 (2026-12-15)

- **따라잡기 메시지는 최대 1개**다. 세계 모델 4절은 2개까지였지만, 답 없이 연달아 먼저 말하지 않는 계약과 부딪힌다. 7일 넘게 비우면 "살아 있지?" 1개다. 이미 답을 기다리는 말이 있으면 보내지 않는다.
- **SNS 저장·게시·첫 피드는 R5(L8)**에서 했고, 하루 계획의 `posts`(하루 2개, 따라잡기는 지난 날 합쳐 3개)와 주변 사람 댓글도 만든다. 같은 계획 호출 안에서라 호출 수는 늘지 않는다.
- **계획 입력에 사용자 대화를 넣지 않는다.** "언급을 피할 주제" 요약을 빼서, 대화를 지워도 계획에 남는 내용이 없다(E8 때 계획을 다시 만들 필요가 없다).
- **`mood_bias`는 두지 않았다.**
- **사진 첨부는 먼저 온 말에만** 한다. 답에 사진을 붙이는 규칙은 아직 설계에 없다. `reply.completed.messages[i].attachments`는 쓰지 않는다.
- 오늘 있었던 일은 서하 자신의 기억에 넣는 것과 함께, 답 지시문에도 직접 넣는다(회상에 걸리지 않아도 모든 채널에서 같은 사실).
- 하루 계획의 가벼운 말은 약속 같은 계기가 없을 때에만 보낸다(같은 하루 횟수를 쓴다).

## 7. 여러 캐릭터 (S1, 2026-12-25)

[여러 캐릭터 설계](characters.md)의 S1. 여기서부터는 1절의 주소를 바꾼다. 본문과 응답 모양은 캐릭터 한 명의 것 그대로다.

### 주소

| 주소 | 하는 일 |
|---|---|
| `POST /v1/characters/<id>/{conversation,control}` | 그 캐릭터의 대화·설정·기억 |
| `GET /v1/characters/<id>/events` (SSE), `/metrics` | 그 캐릭터의 이벤트와 수치 |
| `GET /v1/characters/<id>/health` | 그 캐릭터의 `session_epoch`(E16). 앱은 SSE를 다시 이은 뒤 이것을 비교한다 |
| `GET /v1/health` | 엔진 전체(`warmup`, `memory_ready`). `session_epoch`·`config_version`은 열린 첫 캐릭터의 값 |
| `POST /v1/roster` | 친구 목록과 공용 설정 |

`<id>`는 `[a-z0-9-]{1,40}`. 모양이 다르면 404 `not_found`, 명단에 없으면 404 `unknown_character`, 열 수 없으면 503 `character_unavailable`. 지운 캐릭터의 SSE는 끊긴다. 예전 주소(`/v1/conversation` 등)는 `CompanionServer(companion)`으로 한 명만 띄운 시험·검증 화면에서만 받는다.

### `POST /v1/roster`

모두 `{"v":1,"type":...}`. 거절은 `{"v":1,"type":"rejected","code", "field"?}`.

| type | 요청 필드 | 응답 |
|---|---|---|
| `roster.list` | | `roster.list{characters:[{id, ok, name, intro, lines, has_photo, last:{at,text}\|null, in_call}]}` |
| `roster.templates` | | `roster.templates{templates:[{id, name, intro, added}]}` |
| `roster.add` | `template` 또는 `profile` 하나만 | `roster.added{id}` |
| `roster.get` | `id` | `roster.character{id, name, profile, counts:{messages, memories}, has_photo, history}` |
| `roster.portrait` | `id` | `roster.portrait{id, subject:{appearance, age, personality, intro, mood}}`. 프로필 이미지를 만들 때 쓰는 캐릭터 설정만([portraits.md](portraits.md)) |
| `roster.update` | `id`, `changes`(항목, 비우려면 null) | `roster.updated{id}` |
| `roster.revert` | `id` | `roster.updated{id}`. `profile`만 되돌린다(바탕과 이름은 그대로) |
| `roster.remove` | `id`, `confirm:"DELETE"` | `roster.removed{id}` |
| `shared.get` | | `shared.state{usage, telemetry, quiet, my_name}` |
| `shared.update` | `changes:{my_name}`(30자) | `shared.state` |
| `shared.wipe` | `confirm:"DELETE_ALL"` | `shared.wiped`. 캐릭터·백업·사용 기록을 모두 지우고 첫 실행으로 |

코드: `invalid_request`, `invalid_value`, `unknown_character`, `character_unavailable`, `unknown_template`, `already_added`, `roster_full`(20명), `session_active`, `confirmation_required`, `no_history`, `missing_field`, `unknown_field`, `too_long`(한 항목 500자, 전체 8,000자), `braces_not_allowed`, `invalid_name`, `name_conflict`, `underage`.

`profile` 항목: `name`, `intro`, `relationship`, `call_me`, `age`, `personality[]`, `register`(`banmal`|`jondaet`)가 필수. 선택은 `job`, `length`, `greeting`, `rhythm`(`morning`|`evening`|`always`), `examples`(최대 5개 `{user, reply}`), `habits[]`, `avoid[]`, `background[]`, `likes[]`, `dislikes[]`, `disagree[]`.

### 캐릭터 요청에 더해지거나 달라진 것

- `memory.add{text, kind}` → `memory.updated{memory}`. `text`는 500자까지, `kind`는 `fact|preference|relationship|promise|instruction|episode|event`. 저장은 `evidence:"user_edit"`, `created_by:"user_add"`, `source_seqs:[]`. 코드 `invalid_value`, `unknown_kind`, `unsupported`.
- `settings.update`의 `usage`, `telemetry`, `proactive.quiet_start`/`quiet_end`는 어느 캐릭터로 보내도 `shared.json`에 저장되고 모두에게 적용된다. `settings.state`도 공용 값을 준다.
- `session.start{kind:"call"}`, `call.answer`: 다른 캐릭터와 통화 중이면 `call_busy`.
- `data.wipe`: 그 캐릭터의 대화와 기억만 지운다. 사용 기록은 남는다. 리리아를 지우면 옮기기 백업(`backup/`)도 지운다.
- 먼저 말 걸기: 모두 합쳐 하루 4번, 60분 간격(`shared_daily_limit`, `shared_interval`). 7일 동안 말이 없던 캐릭터는 약속·기념일이 아니면 먼저 말하지 않는다(`dormant`).

### 실행

- 옮기기에 실패하면 stdout `{"event":"fatal","code":"migration_failed"}`, 종료 코드 6. 원본은 그대로이고 다시 켜면 다시 옮긴다.
- 옮기기 백업(`backup/before-characters*`)은 14일 뒤 켤 때, 또는 리리아의 `memory.delete`·`history.redact`가 성공하면 지운다.
- 데이터는 `<data-dir>/characters/<id>/`에 있다. `--pack`과 `--disable`은 리리아에게만 적용하고 다른 캐릭터에서는 감춘 기능을 모두 끈다.

## 8. 사진 받기 (I2, 2026-12-26)

- `input.submit`의 선택 `images: [{id}]`(1~4개, id는 16진수 32자). 있으면 `text`는 빈 문자열도 된다. 파일은 앱이 먼저 `characters/<id>/images/chat/<id>.jpg`에 둔다. 엔진은 그 폴더의 JPEG(4MB 이하, 링크 아님)만 읽는다.
- 거절: `invalid_image`(파일 없음·모양·다른 메시지가 쓴 id), `image_unsupported`(응답기가 사진을 못 받음).
- 사건 `image.described{target_seq, message_id, images:[{id, description}], text}`. `history.page`는 고른 입력의 것을 함께 준다. `history.search`와 기억은 설명을 쓴다. `data.export`에는 설명만 있고 그림은 없다.
- `history.redact`는 그 메시지의 파일, 설명, 그 사진에서 나온 기억을 함께 지운다. `data.wipe`는 채팅 사진을 모두 지운다.
- 답 실패 `detail_code`: `image_rejected`(사진이 든 요청의 400), `image_unsupported`.
- health에 `images: bool`.
