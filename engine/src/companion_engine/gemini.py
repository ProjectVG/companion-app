"""Gemini REST generateContent 어댑터. 문서: engine/docs/model-connection.md

표준 라이브러리만 사용한다. 전송 함수를 주입할 수 있어 네트워크 없이 검증한다.
- API 키는 호출 시점에 환경변수 GEMINI_API_KEY에서 읽고 보관하지 않는다.
- 예외 메시지와 로그에 API 키, 요청·응답 원문을 넣지 않는다.
- 자동 재시도하지 않는다. 출력 텍스트가 없거나 HTTP가 실패하면 GeminiError를 던진다.
- 예산 제한은 이 모듈의 책임이 아니다. 실제 호출 전에 별도 영속 예산 계층이 막아야 한다.
"""

import json
import os
import re
import urllib.error
import urllib.request
from dataclasses import dataclass
from decimal import Decimal

DEFAULT_MODEL = "gemini-3.1-flash-lite"
API_BASE = "https://generativelanguage.googleapis.com/v1beta"
API_KEY_ENV = "GEMINI_API_KEY"
DEFAULT_TIMEOUT_SECONDS = 60.0

# USD / 1M 토큰, 텍스트 입력 기준 공식 가격(model-connection.md 참조).
INPUT_USD_PER_MTOK = Decimal("0.25")
OUTPUT_USD_PER_MTOK = Decimal("1.50")
_MTOK = Decimal(1_000_000)

ROLES = frozenset({"user", "model"})
_MODEL_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_STATUS_TOKEN = re.compile(r"^[A-Z][A-Z_]{0,63}$")


class GeminiError(Exception):
    """모델 호출 실패. 메시지에는 분류 정보만 담고 키와 원문은 담지 않는다.

    code: missing_api_key | timeout | transport_error | http_error
          | invalid_response | blocked | empty_output
    usage: 응답에서 사용량을 읽었으면 Usage, 아니면 None(예산 정산용).
    """

    def __init__(
        self, code, detail="", *, http_status=None, api_status=None,
        finish_reason=None, block_reason=None, usage=None,
    ):
        self.code = code
        self.http_status = http_status
        self.api_status = api_status
        self.finish_reason = finish_reason
        self.block_reason = block_reason
        self.usage = usage
        super().__init__(f"{code}: {detail}" if detail else code)


@dataclass(frozen=True)
class Usage:
    prompt_tokens: int
    candidates_tokens: int
    total_tokens: int
    thoughts_tokens: int = 0

    @property
    def billed_output_tokens(self):
        """출력 단가로 셀 토큰. 사고 토큰 등 누락을 막으려고 보수적으로 크게 잡는다."""
        return max(self.candidates_tokens, self.total_tokens - self.prompt_tokens)

    @property
    def cost_usd(self):
        return cost_usd(self.prompt_tokens, self.billed_output_tokens)


@dataclass(frozen=True)
class GenerationResult:
    text: str
    usage: Usage
    model: str
    finish_reason: str | None = None


def cost_usd(input_tokens, output_tokens):
    """텍스트 입력·출력 토큰 수로 USD 비용을 계산한다(Decimal)."""
    return (
        Decimal(input_tokens) * INPUT_USD_PER_MTOK
        + Decimal(output_tokens) * OUTPUT_USD_PER_MTOK
    ) / _MTOK


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """리다이렉트를 따라가면 키 헤더가 다른 호스트로 갈 수 있으므로 막는다."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


class TransportTimeout(Exception):
    pass


def urllib_transport(url, headers, body, timeout):
    """기본 전송 함수. (HTTP 상태, 응답 바이트)를 돌려준다."""
    request = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with _OPENER.open(request, timeout=timeout) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        try:
            return error.code, error.read()
        finally:
            error.close()
    except TimeoutError:
        raise TransportTimeout() from None
    except urllib.error.URLError as error:
        if isinstance(error.reason, TimeoutError):
            raise TransportTimeout() from None
        raise


def _text(value):
    return isinstance(value, str) and bool(value.strip())


def _count(container, key):
    value = container.get(key, 0)
    if type(value) is not int or value < 0:
        raise GeminiError("invalid_response", f"usageMetadata.{key}")
    return value


def _parse_usage(payload):
    metadata = payload.get("usageMetadata")
    if not isinstance(metadata, dict):
        return None
    return Usage(
        prompt_tokens=_count(metadata, "promptTokenCount"),
        candidates_tokens=_count(metadata, "candidatesTokenCount"),
        total_tokens=_count(metadata, "totalTokenCount"),
        thoughts_tokens=_count(metadata, "thoughtsTokenCount"),
    )


def _api_status(body):
    """오류 응답에서 error.status 토큰만 꺼낸다. 메시지 본문은 버린다."""
    try:
        status = json.loads(body).get("error", {}).get("status")
    except (ValueError, AttributeError):
        return None
    return status if isinstance(status, str) and _STATUS_TOKEN.match(status) else None


class GeminiClient:
    def __init__(
        self, model=DEFAULT_MODEL, *, transport=None,
        timeout=DEFAULT_TIMEOUT_SECONDS, environ=None, api_base=API_BASE,
    ):
        if not isinstance(model, str) or not _MODEL_NAME.match(model):
            raise ValueError("invalid model name")
        self.model = model
        self.timeout = timeout
        self.api_base = api_base.rstrip("/")
        self._transport = transport or urllib_transport
        self._environ = environ  # None이면 호출 시점의 os.environ

    @property
    def url(self):
        return f"{self.api_base}/models/{self.model}:generateContent"

    def _api_key(self):
        environ = os.environ if self._environ is None else self._environ
        key = (environ.get(API_KEY_ENV) or "").strip()
        if not key:
            raise GeminiError("missing_api_key", f"set {API_KEY_ENV}")
        return key

    @staticmethod
    def build_body(messages, *, max_output_tokens, system_instruction=None):
        """messages: [{"role": "user"|"model", "text": str}, ...] (시간순)."""
        if type(max_output_tokens) is not int or max_output_tokens < 1:
            raise ValueError("max_output_tokens must be a positive int")
        if not messages:
            raise ValueError("messages must not be empty")
        contents = []
        for index, message in enumerate(messages):
            role = message.get("role") if isinstance(message, dict) else None
            text = message.get("text") if isinstance(message, dict) else None
            if role not in ROLES or not _text(text):
                raise ValueError(f"invalid message at index {index}")
            contents.append({"role": role, "parts": [{"text": text}]})
        body = {
            "contents": contents,
            "generationConfig": {"maxOutputTokens": max_output_tokens},
        }
        if system_instruction is not None:
            if not _text(system_instruction):
                raise ValueError("invalid system_instruction")
            body["systemInstruction"] = {"parts": [{"text": system_instruction}]}
        return body

    def generate(self, messages, *, max_output_tokens, system_instruction=None):
        """한 번 호출한다. 실패하면 재시도하지 않고 GeminiError를 던진다."""
        body = self.build_body(
            messages, max_output_tokens=max_output_tokens,
            system_instruction=system_instruction,
        )
        headers = {
            "Content-Type": "application/json; charset=utf-8",
            "x-goog-api-key": self._api_key(),
        }
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        try:
            status, raw = self._transport(self.url, headers, data, self.timeout)
        except TransportTimeout:
            raise GeminiError("timeout") from None
        except Exception as error:
            # 하위 예외 메시지는 버린다(URL·본문이 섞일 수 있음).
            raise GeminiError("transport_error", type(error).__name__) from None
        finally:
            del headers, data
        if not 200 <= status < 300:
            api_status = _api_status(raw)
            detail = f"HTTP {status}" + (f" {api_status}" if api_status else "")
            raise GeminiError(
                "http_error", detail, http_status=status, api_status=api_status
            )
        return self._parse(raw)

    def _parse(self, raw):
        try:
            payload = json.loads(raw)
        except (ValueError, TypeError):
            raise GeminiError("invalid_response", "not JSON") from None
        if not isinstance(payload, dict):
            raise GeminiError("invalid_response", "not an object")
        usage = _parse_usage(payload)
        candidates = payload.get("candidates") or []
        if not isinstance(candidates, list) or not candidates:
            feedback = payload.get("promptFeedback")
            reason = feedback.get("blockReason") if isinstance(feedback, dict) else None
            reason = reason if isinstance(reason, str) else None
            raise GeminiError(
                "blocked" if reason else "empty_output",
                reason or "no candidates", block_reason=reason, usage=usage,
            )
        candidate = candidates[0] if isinstance(candidates[0], dict) else {}
        finish = candidate.get("finishReason")
        finish = finish if isinstance(finish, str) else None
        content = candidate.get("content")
        parts = content.get("parts") if isinstance(content, dict) else None
        texts = [
            part["text"] for part in parts or ()
            if isinstance(part, dict) and isinstance(part.get("text"), str)
            and not part.get("thought")
        ]
        text = "".join(texts)
        if not text.strip():
            raise GeminiError(
                "empty_output", finish or "no text",
                finish_reason=finish, usage=usage,
            )
        if usage is None:
            raise GeminiError("invalid_response", "missing usageMetadata")
        return GenerationResult(
            text=text, usage=usage, model=self.model, finish_reason=finish
        )
