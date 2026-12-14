# 모델 연결 — Gemini generateContent 어댑터

구현: `engine/src/companion_engine/gemini.py` · 검증: `engine/tests/test_gemini.py`

엔진이 Gemini REST API의 `generateContent`를 한 번 호출하고, 답변 텍스트와 토큰 사용량을 돌려받는 경계다. Python 표준 라이브러리(`urllib`)만 사용한다. 대화 계약·저장소·캐릭터 구성과는 독립적이며, 그 계층과의 연결은 아직 하지 않았다.

## 확인된 API 계약

출처: [Gemini API 레퍼런스](https://ai.google.dev/api), [토큰 이해와 계산](https://ai.google.dev/gemini-api/docs/tokens). 2026-12-02 기준.

| 항목 | 값 |
|---|---|
| 엔드포인트 | `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` |
| 기본 모델 | `gemini-3.1-flash-lite` (`DEFAULT_MODEL`) |
| 인증 | `x-goog-api-key` 헤더. URL 쿼리에 키를 넣지 않는다. |
| 요청 | `contents[].role`(`user`·`model`) + `contents[].parts[].text`, `generationConfig.maxOutputTokens`. 선택 사항으로 `systemInstruction.parts[].text`. |
| 응답 텍스트 | `candidates[0].content.parts[].text`를 이어 붙인다. `thought: true`인 부분은 제외한다. |
| 사용량 | `usageMetadata.promptTokenCount`·`candidatesTokenCount`·`totalTokenCount`. 있으면 `thoughtsTokenCount`도 읽는다. 값이 0인 필드는 응답에서 생략될 수 있어 0으로 본다. |

## 사용법

```python
from companion_engine.gemini import GeminiClient, GeminiError

client = GeminiClient()  # 모델 기본값 gemini-3.1-flash-lite
try:
    result = client.generate(
        [{"role": "user", "text": "..."}],
        max_output_tokens=512,
        system_instruction="...",  # 선택
    )
except GeminiError as error:
    ...  # error.code, error.http_status, error.usage
else:
    result.text, result.usage.cost_usd, result.finish_reason
```

- **키**: `GEMINI_API_KEY`를 `generate()` 호출 시점에 읽는다. 클라이언트 객체에 보관하지 않으므로 키를 바꾸면 다음 호출부터 반영된다. 키가 없으면 전송 없이 `missing_api_key`로 실패한다.
- **전송 주입**: `GeminiClient(transport=fn)`. `fn(url, headers, body_bytes, timeout) -> (status, response_bytes)`. 단위 테스트는 이 경로로 네트워크 없이 실행한다. 기본 전송은 `urllib`이며, 리다이렉트를 따라가지 않는다(키 헤더가 다른 호스트로 넘어가지 않게 한다).
- **잘린 답변**: `finish_reason == "MAX_TOKENS"`이면 텍스트는 돌려주되 잘렸다는 사실을 호출자가 판단한다.

## 실패 처리

자동 재시도하지 않는다. 모든 실패는 `GeminiError` 한 종류로 던지고 `code`로 구분한다. 재시도 여부는 대화 계약의 명시적 재시도(`turn.retry`)가 결정한다.

| code | 조건 | 대화 계약 실패 코드(연결 시 제안) |
|---|---|---|
| `missing_api_key` | 환경변수가 없거나 공백 | `model_unavailable` |
| `timeout` | 전송 시간 초과 | `timeout` |
| `transport_error` | 연결 실패 등 전송 오류 | `model_unavailable` |
| `http_error` | 2xx가 아닌 응답. `http_status`와 검증된 `api_status`(예: `RESOURCE_EXHAUSTED`)만 남긴다. | `model_unavailable` |
| `invalid_response` | JSON이 아니거나 `usageMetadata`가 없거나 값이 잘못됨 | `internal_error` |
| `blocked` | 후보 없음 + `promptFeedback.blockReason` | `model_unavailable` |
| `empty_output` | 후보가 없거나, 후보에 비어 있지 않은 텍스트가 없음(`finish_reason` 보존) | `model_unavailable` |

`blocked`·`empty_output`은 사용량을 읽을 수 있으면 `error.usage`에 담는다. 텍스트가 없어도 과금될 수 있으므로 예산 계층이 정산에 써야 한다.

## 비용

공식 가격([Gemini 3.1 Flash-Lite](https://aistudio.google.com/docs/pricing#gemini-3.1-flash-lite), 2026-12-02 확인): 입력 **USD 0.25 / 100만 토큰**, 출력 **USD 1.50 / 100만 토큰**. 텍스트 입력 기준이며 오디오 등 다른 입력 단가는 반영하지 않았다.

- `Usage.cost_usd`는 `Decimal`로 계산한다.
- 출력 과금 토큰은 `max(candidatesTokenCount, totalTokenCount - promptTokenCount)`로 잡는다. 사고(thinking) 토큰은 출력 단가로 과금되므로, 응답에서 별도 필드가 빠져도 과소 계산하지 않도록 보수적으로 크게 센다.
- 실제 호출에서 `maxOutputTokens`가 사고 토큰을 포함해 제한하는지는 확인하지 않았다. 첫 실측 때 `thoughtsTokenCount`와 함께 기록해 확인한다.

## 예산 — 실제 호출 전 필수

사용자의 M1 평가 예산은 **KRW 10,000**이다. 이 어댑터는 예산을 강제하지 않는다. **실제 API를 호출하기 전에 별도의 영속 예산 제한을 먼저 구현해야 한다.**

- 누적 사용액을 프로세스 재시작 후에도 남는 저장소에 기록한다(메모리 카운터만으로는 재시작하면 초기화된다).
- 호출 전에 최악 비용(입력 추정 토큰 + `maxOutputTokens`, 출력 단가)을 예약하고, 남은 예산을 넘으면 호출하지 않는다. 호출 후 `usage`로 정산하고, 사용량을 모르는 실패는 예약액을 그대로 사용한 것으로 남긴다.
- 원화 환산에는 고정된 보수적 환율을 예산 설정에 명시한다. 이 모듈은 환율을 갖지 않는다.
- 예산 기록에는 토큰 수·비용·시각·모델만 남기고 대화 원문은 남기지 않는다.

## 보관 금지

- API 키와 대화 원문(요청·응답 텍스트)을 코드, 문서, 테스트 픽스처, 로그, 커밋, 예외 메시지에 남기지 않는다.
- 어댑터는 로그를 쓰지 않는다. 오류 메시지에는 분류 코드, HTTP 상태, 검증된 API 상태 토큰만 담는다. 오류 응답 본문의 `message`와 하위 예외 메시지는 버리고 예외 연결(`__cause__`)도 끊는다.
- 테스트는 가짜 키와 합성 대화만 쓴다.

## 로컬 실행

단위 테스트는 키나 네트워크 없이 저장소 루트에서 실행한다.

```sh
python -B -m unittest discover -s engine/tests -p "test_gemini.py" -v
python -B -m unittest discover -s engine/tests -v   # 엔진 전체
```

실제 호출은 영속 예산 제한을 구현한 뒤에만 한다. 키는 파일에 저장하지 말고 현재 셸 세션의 환경변수로만 넣는다.

```powershell
# PowerShell — 입력이 화면과 기록에 남지 않게 읽는다
$env:GEMINI_API_KEY = Read-Host -MaskInput "GEMINI_API_KEY"
# ... 실행 후
Remove-Item Env:GEMINI_API_KEY
```

```sh
# POSIX 셸
read -rs GEMINI_API_KEY && export GEMINI_API_KEY
# ... 실행 후
unset GEMINI_API_KEY
```

키를 명령줄 인자나 `.env` 파일로 넘기지 않는다(셸 기록·커밋에 남을 수 있다).

## OpenAI Responses API 어댑터 (주력 경로)

구현: `engine/src/companion_engine/openai_api.py` · 검증: `engine/tests/test_openai_api.py`(녹화한 SSE 바이트만 사용). **실제 API는 호출해 보지 않았다**(2026-12-14 비용 정책).

출처: [Responses API 레퍼런스](https://developers.openai.com/api/reference/resources/responses/methods/create), [openai-openapi](https://github.com/openai/openai-openapi). 2026-12-14 확인.

| 항목 | 값 |
|---|---|
| 엔드포인트 | `POST https://api.openai.com/v1/responses`, `stream: true`, `store: false` |
| 요청 | `instructions`(시스템 지시), `input`(`role`·`content` 배열), `max_output_tokens` 2048 |
| 키 | 환경변수 `OPENAI_API_KEY`. 없으면 예산 예약 전에 `missing_api_key` |
| 모델 ID | `--openai-model`(필수). 기본 모델은 제품 소유자가 아직 정하지 않았다 |
| 가격 | `--openai-price-file`의 `{"input_usd_per_mtok": …, "output_usd_per_mtok": …}`. 없으면 비용 미상 |
| 호출 상한 | 실사용 기록 `usage.sqlite3`와 `--daily-call-limit`(기본 300, 0은 무제한). 평가용 40회 예약 상한은 적용하지 않는다 |

```powershell
$env:PYTHONPATH="src"; python -m companion_engine serve --responder openai --openai-model <모델 ID>
```

### 사용량 기록과 하루 상한

구현: `usage.py` · 검증: `test_usage.py`.

- 데이터 폴더의 `usage.sqlite3`에 호출마다 현지 날짜, 입력·출력·전체 토큰, USD 금액(가격 파일이 있을 때)을 남긴다. 대화 원문은 남기지 않는다. `data.export`의 `model_usage`에 합계와 날짜별 값이 들어간다.
- 답변·분석·기억 추출·먼저 말 걸기 생성이 각각 1회다. 요청 직전에 세므로 실패하거나 중단한 호출도 포함한다. 토큰을 받지 못한 호출은 0으로 합산되고 금액은 `unknown_cost_calls`로 센다.
- 상한에 닿으면 요청을 보내지 않고 `daily_call_limit_reached`(재시도 가능)로 실패한다. 공개 `turn.failed` 코드는 `internal_error`이고 원래 코드는 `/v1/metrics`의 `provider_failure_code`에 남는다. 날짜가 바뀌거나 상한을 올려 다시 시작하면 `turn.retry`로 다시 보낼 수 있다.
- 답변 뒤에 상한에 닿으면 그 턴의 감정·일정 분석은 실패로 남고 자동으로 다시 하지 않는다.
- 상한은 데이터 폴더 단위다. 호출 수 상한이며 금액 상한이 아니다.
- `data.wipe`는 이 파일을 지우지 않는다(후속 작업).
