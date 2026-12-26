"""OpenAI Responses API 어댑터(스트리밍). 문서: engine/docs/model-connection.md

표준 라이브러리 urllib만 쓴다. 전송 함수를 주입할 수 있어 네트워크 없이 검증한다.
- API 키는 호출 시점에 환경변수 OPENAI_API_KEY에서 읽고 보관하지 않는다.
- 대화 원문이 공급자 저장소에 남지 않게 항상 store=false를 보낸다.
- 예외와 로그에 키, 요청·응답 원문을 넣지 않는다. 자동 재시도하지 않는다.
- 가격은 코드에 두지 않는다. 가격 파일이 있을 때만 USD로 환산하고 없으면 비용 미상이다.
"""

import base64
import json
import os
import re
import time
import urllib.error
import urllib.request
from decimal import Decimal, InvalidOperation
from urllib.parse import urlsplit

from .ports import ModelText, ResponderError, TextDelta

API_URL = "https://api.openai.com/v1/responses"
API_KEY_ENV = "OPENAI_API_KEY"
URL_OVERRIDE_ENV = "COMPANION_OPENAI_URL"
_LOOPBACK = frozenset({"127.0.0.1", "localhost", "::1"})
DEFAULT_TIMEOUT_SECONDS = 60.0
MAX_OUTPUT_TOKENS = 2048
_MTOK = Decimal(1_000_000)
_MODEL_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")


class TransportTimeout(Exception):
    pass


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """리다이렉트를 따라가면 키 헤더가 다른 호스트로 갈 수 있으므로 막는다."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def api_url(environ=None):
    """기본 주소. 시험용 대체 주소(E11)는 키가 밖으로 나가지 않게 루프백만 받는다."""
    environ = os.environ if environ is None else environ
    override = (environ.get(URL_OVERRIDE_ENV) or "").strip()
    if not override:
        return API_URL
    parts = urlsplit(override)
    if parts.scheme != "http" or parts.hostname not in _LOOPBACK:
        raise ValueError("COMPANION_OPENAI_URL must be a loopback http address")
    return override


def urllib_transport(url, headers, body, timeout):
    """기본 전송 함수. (HTTP 상태, 줄 단위로 읽는 응답)을 돌려준다. 응답은 호출자가 닫는다."""
    request = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        response = _OPENER.open(request, timeout=timeout)
    except urllib.error.HTTPError as error:
        return error.code, error
    except TimeoutError:
        raise TransportTimeout() from None
    except urllib.error.URLError as error:
        if isinstance(error.reason, TimeoutError):
            raise TransportTimeout() from None
        raise
    return response.status, response


def load_prices(path):
    """{"input_usd_per_mtok": 수, "output_usd_per_mtok": 수} 파일을 (입력, 출력) Decimal로 읽는다."""
    try:
        with open(path, encoding="utf-8") as file:
            data = json.load(file, parse_float=Decimal)
        prices = tuple(Decimal(data[key])
                       for key in ("input_usd_per_mtok", "output_usd_per_mtok"))
    except (KeyError, TypeError, ValueError, InvalidOperation):
        raise ValueError("invalid price file") from None
    if not all(price.is_finite() and price >= 0 for price in prices):
        raise ValueError("invalid price file")
    return prices


def _events(response):
    """SSE의 data 줄을 모아 JSON 객체로 돌려준다. 종류는 객체의 type에 있다."""
    data = []
    for raw in response:
        line = raw.decode("utf-8").rstrip("\r\n")
        if line.startswith("data:"):
            data.append(line[5:].removeprefix(" "))
        elif not line and data:
            payload, data = "\n".join(data), []
            if payload != "[DONE]":
                yield json.loads(payload)


def _quota_exhausted(response):
    """429 본문의 error.code만 본다. 본문은 남기지 않는다."""
    try:
        body = json.loads(response.read(4096))
        return body["error"]["code"] == "insufficient_quota"
    except Exception:  # noqa: BLE001 - 모양을 알 수 없으면 일시 제한으로 본다.
        return False


def _content(message):
    """글만 있으면 문자열, 사진이 있으면 input_text와 input_image(base64). 지워진 파일은 건너뛴다.

    파일 업로드 API를 쓰지 않아 공급자 저장소에 파일이 남지 않는다. detail은 high로 고정한다:
    긴 변 1024 이하라 32px 조각 1,024개를 넘지 않는다(images.md 6절).
    """
    parts = []
    for path in message.get("images") or []:
        try:
            with open(path, "rb") as file:
                data = base64.b64encode(file.read()).decode("ascii")
        except OSError:
            continue
        parts.append({"type": "input_image", "image_url": "data:image/jpeg;base64," + data, "detail": "high"})
    return [{"type": "input_text", "text": message["text"]}, *parts] if parts else message["text"]


def _http_failure(status, response=None, *, images=False):
    if status in (401, 403):
        return ResponderError("auth_failed", retryable=False)
    if status == 404:
        return ResponderError("model_not_found", retryable=False)
    if status == 429:
        if _quota_exhausted(response):
            return ResponderError("quota_exceeded", retryable=False)
        return ResponderError("rate_limited", retryable=True)
    if status >= 500:
        return ResponderError("provider_error", retryable=True)
    if status == 400 and images:    # 사진을 못 받는 모델이거나 사진을 거절했다.
        return ResponderError("image_rejected", retryable=False)
    return ResponderError("http_error", retryable=False)


def _count(usage, key):
    value = usage.get(key) if isinstance(usage, dict) else None
    return value if type(value) is int and value >= 0 else None


class OpenAIModel:
    supports_images = True

    def __init__(self, model, budget, *, prices=None, transport=None, environ=None,
                 timeout=DEFAULT_TIMEOUT_SECONDS):
        if not isinstance(model, str) or not _MODEL_NAME.match(model):
            raise ValueError("invalid model name")
        self.name = model
        self.budget = budget
        self.prices = prices                # (입력, 출력) USD/1M 토큰. None이면 비용 미상
        self.timeout = timeout
        self._transport = transport or urllib_transport
        self._environ = environ             # None이면 호출 시점의 os.environ
        self.url = api_url(environ)

    def _api_key(self):
        environ = os.environ if self._environ is None else self._environ
        key = (environ.get(API_KEY_ENV) or "").strip()
        if not key:
            raise ResponderError("missing_api_key", retryable=False)
        return key

    def build_body(self, text, instruction):
        messages = text if isinstance(text, list) else [{"role": "user", "text": text}]
        return {
            "model": self.name,
            "instructions": instruction,
            "input": [{"role": "assistant" if m["role"] in ("assistant", "model") else "user",
                       "content": _content(m)} for m in messages],
            "max_output_tokens": MAX_OUTPUT_TOKENS,
            "stream": True,
            "store": False,
        }

    def request(self, text, instruction):
        for event in self.stream(text, instruction):
            if isinstance(event, ModelText):
                return event
        raise ResponderError("incomplete_model_stream", retryable=True)

    def stream(self, text, instruction):
        """TextDelta들 뒤에 ModelText 하나. 실패하면 ResponderError."""
        body = json.dumps(self.build_body(text, instruction), ensure_ascii=False).encode("utf-8")
        images = isinstance(text, list) and any(m.get("images") for m in text)
        headers = {"Content-Type": "application/json; charset=utf-8",
                   "Accept": "text/event-stream",
                   "Authorization": "Bearer " + self._api_key()}   # 키가 없으면 예약 전에 실패한다.
        reservation = self.budget.reserve()
        started = time.perf_counter()
        timings = {}

        def elapsed():
            return round((time.perf_counter() - started) * 1000, 3)

        def fail(error):
            error.usage = {"timings_ms": dict(timings)} if timings else {}
            return error

        response = None
        try:
            try:
                status, response = self._transport(self.url, headers, body, self.timeout)
                del headers, body
                timings["setup"] = elapsed()
                if not 200 <= status < 300:
                    raise _http_failure(status, response, images=images)   # 오류 본문은 남기지 않는다.
                parts, final = [], None
                for event in _events(response):
                    kind = event.get("type")
                    if kind == "response.output_text.delta":
                        delta = event.get("delta")
                        if not isinstance(delta, str):
                            raise ResponderError("invalid_response", retryable=True)
                        if delta:
                            timings.setdefault("first_delta", elapsed())
                            parts.append(delta)
                            yield TextDelta(delta)
                    elif kind in ("response.completed", "response.incomplete"):
                        final = event
                        break
                    elif kind in ("response.failed", "error"):
                        raise ResponderError("provider_error", retryable=True)
            except ResponderError as error:
                raise fail(error) from None
            except (TransportTimeout, TimeoutError):
                raise fail(ResponderError("timeout", retryable=True)) from None
            except (ValueError, AttributeError, TypeError):
                raise fail(ResponderError("invalid_response", retryable=True)) from None
            except Exception:  # noqa: BLE001 - 연결 실패·단절. 예외 본문은 버린다.
                raise fail(ResponderError("provider_unreachable", retryable=True)) from None
        finally:
            if response is not None:
                response.close()
        if final is None:
            raise fail(ResponderError("incomplete_model_stream", retryable=True))
        yield self._finish(final, "".join(parts), reservation, timings, fail)

    def _finish(self, final, text, reservation, timings, fail):
        result = final.get("response")
        result = result if isinstance(result, dict) else {}
        usage = result.get("usage")
        tokens_in, tokens_out = _count(usage, "input_tokens"), _count(usage, "output_tokens")
        total = _count(usage, "total_tokens")
        cost = None
        if self.prices and tokens_in is not None and tokens_out is not None:
            cost = (tokens_in * self.prices[0] + tokens_out * self.prices[1]) / _MTOK
        # 중단·차단된 응답도 과금되므로 실패 판정 전에 남긴다.
        self.budget.record_usage(reservation, input_tokens=tokens_in, output_tokens=tokens_out,
                                 total_tokens=total, cost_usd=cost)
        if final["type"] == "response.incomplete":
            details = result.get("incomplete_details")
            reason = details.get("reason") if isinstance(details, dict) else None
            if reason == "max_output_tokens":
                raise fail(ResponderError("output_truncated", retryable=True))
            raise fail(ResponderError("output_blocked", retryable=False))
        if not text.strip():
            raise fail(ResponderError("empty_output", retryable=True))
        report = {"timings_ms": dict(timings)}
        for key, value in (("input_tokens", tokens_in), ("output_tokens", tokens_out),
                           ("tokens", total)):
            if value is not None:
                report[key] = value
        if cost is not None:
            report["cost_usd"] = str(cost)
        return ModelText(text, report)
