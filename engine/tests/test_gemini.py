"""Gemini 어댑터 검증. 네트워크와 실제 API 키 없이 전송 함수를 주입한다."""

import json
import logging
import sys
import unittest
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from companion_engine import gemini  # noqa: E402
from companion_engine.gemini import (  # noqa: E402
    DEFAULT_MODEL,
    GeminiClient,
    GeminiError,
    TransportTimeout,
    Usage,
    cost_usd,
)

FAKE_KEY = "test-key-not-real-0123456789"
USER_TEXT = "금요일에 발표가 끝나."
REPLY_TEXT = "끝나면 어땠는지 들려줘."
SECRET_ECHO = "ECHOED-PROMPT-금요일"


def ok_payload(text=REPLY_TEXT, usage=None, finish="STOP", parts=None):
    return {
        "candidates": [{
            "content": {"role": "model", "parts": parts or [{"text": text}]},
            "finishReason": finish,
        }],
        "usageMetadata": usage if usage is not None else {
            "promptTokenCount": 12,
            "candidatesTokenCount": 8,
            "totalTokenCount": 20,
        },
    }


class FakeTransport:
    def __init__(self, status=200, payload=None, raw=None, error=None):
        self.status = status
        self.raw = raw if raw is not None else json.dumps(
            payload if payload is not None else ok_payload(), ensure_ascii=False
        ).encode("utf-8")
        self.error = error
        self.calls = []

    def __call__(self, url, headers, body, timeout):
        self.calls.append(
            {"url": url, "headers": dict(headers), "body": json.loads(body),
             "timeout": timeout}
        )
        if self.error is not None:
            raise self.error
        return self.status, self.raw


class GeminiTestCase(unittest.TestCase):
    def client(self, transport, environ=None, **options):
        env = {"GEMINI_API_KEY": FAKE_KEY} if environ is None else environ
        return GeminiClient(transport=transport, environ=env, **options)

    def generate(self, client, **options):
        options.setdefault("max_output_tokens", 256)
        return client.generate([{"role": "user", "text": USER_TEXT}], **options)

    def assert_safe_error(self, error):
        """오류 문자열과 연결된 예외에 키·원문이 없어야 한다."""
        text = f"{error!s} {error!r}"
        for secret in (FAKE_KEY, USER_TEXT, REPLY_TEXT, SECRET_ECHO):
            self.assertNotIn(secret, text)
        self.assertIsNone(error.__cause__)
        self.assertTrue(error.__context__ is None or error.__suppress_context__)


class RequestTest(GeminiTestCase):
    def test_default_model(self):
        self.assertEqual(DEFAULT_MODEL, "gemini-3.1-flash-lite")
        self.assertEqual(GeminiClient().model, "gemini-3.1-flash-lite")

    def test_request_shape(self):
        transport = FakeTransport()
        self.generate(
            self.client(transport), max_output_tokens=300,
            system_instruction="너는 서하다.",
        )
        call = transport.calls[0]
        self.assertEqual(
            call["url"],
            "https://generativelanguage.googleapis.com/v1beta/models/"
            "gemini-3.1-flash-lite:generateContent",
        )
        self.assertNotIn(FAKE_KEY, call["url"])
        self.assertEqual(call["headers"]["x-goog-api-key"], FAKE_KEY)
        self.assertTrue(call["headers"]["Content-Type"].startswith("application/json"))
        self.assertEqual(call["body"], {
            "contents": [{"role": "user", "parts": [{"text": USER_TEXT}]}],
            "generationConfig": {"maxOutputTokens": 300},
            "systemInstruction": {"parts": [{"text": "너는 서하다."}]},
        })

    def test_multi_turn_order_and_no_system_instruction(self):
        transport = FakeTransport()
        self.client(transport).generate(
            [{"role": "user", "text": "a"}, {"role": "model", "text": "b"},
             {"role": "user", "text": "c"}],
            max_output_tokens=10,
        )
        body = transport.calls[0]["body"]
        self.assertEqual([c["role"] for c in body["contents"]], ["user", "model", "user"])
        self.assertNotIn("systemInstruction", body)

    def test_key_read_at_call_time(self):
        environ = {}
        transport = FakeTransport()
        client = self.client(transport, environ=environ)
        environ["GEMINI_API_KEY"] = FAKE_KEY
        self.generate(client)
        environ["GEMINI_API_KEY"] = "rotated-key"
        self.generate(client)
        keys = [call["headers"]["x-goog-api-key"] for call in transport.calls]
        self.assertEqual(keys, [FAKE_KEY, "rotated-key"])
        self.assertNotIn(FAKE_KEY, repr(vars(client)))

    def test_missing_key_does_not_call_transport(self):
        for environ in ({}, {"GEMINI_API_KEY": "   "}):
            transport = FakeTransport()
            with self.assertRaises(GeminiError) as caught:
                self.generate(self.client(transport, environ=environ))
            self.assertEqual(caught.exception.code, "missing_api_key")
            self.assertEqual(transport.calls, [])

    def test_invalid_arguments(self):
        client = self.client(FakeTransport())
        bad_calls = [
            ([], 10),
            ([{"role": "system", "text": "x"}], 10),
            ([{"role": "user", "text": "  "}], 10),
            ([{"role": "user"}], 10),
            ([{"role": "user", "text": "x"}], 0),
            ([{"role": "user", "text": "x"}], True),
        ]
        for messages, max_tokens in bad_calls:
            with self.subTest(messages=messages, max_tokens=max_tokens):
                with self.assertRaises(ValueError):
                    client.generate(messages, max_output_tokens=max_tokens)
        for model in ("", "a/b", "../x", "m?key=1"):
            with self.subTest(model=model), self.assertRaises(ValueError):
                GeminiClient(model)


class ResponseTest(GeminiTestCase):
    def test_success(self):
        result = self.generate(self.client(FakeTransport()))
        self.assertEqual(result.text, REPLY_TEXT)
        self.assertEqual(result.model, DEFAULT_MODEL)
        self.assertEqual(result.finish_reason, "STOP")
        self.assertEqual(result.usage, Usage(12, 8, 20))
        self.assertEqual(result.usage.cost_usd, cost_usd(12, 8))

    def test_joins_text_parts_and_skips_thoughts(self):
        payload = ok_payload(parts=[
            {"text": "생각 중", "thought": True}, {"text": "끝나면 "},
            {"text": "들려줘."},
        ])
        result = self.generate(self.client(FakeTransport(payload=payload)))
        self.assertEqual(result.text, "끝나면 들려줘.")

    def test_max_tokens_truncation_is_returned_with_reason(self):
        payload = ok_payload(finish="MAX_TOKENS")
        result = self.generate(self.client(FakeTransport(payload=payload)))
        self.assertEqual(result.finish_reason, "MAX_TOKENS")

    def test_thought_tokens_billed_as_output(self):
        usage = {"promptTokenCount": 100, "candidatesTokenCount": 10,
                 "thoughtsTokenCount": 40, "totalTokenCount": 150}
        result = self.generate(self.client(FakeTransport(payload=ok_payload(usage=usage))))
        self.assertEqual(result.usage.thoughts_tokens, 40)
        self.assertEqual(result.usage.billed_output_tokens, 50)
        self.assertEqual(result.usage.cost_usd, cost_usd(100, 50))

    def test_omitted_zero_counts_default_to_zero(self):
        usage = {"promptTokenCount": 5, "totalTokenCount": 7}
        result = self.generate(self.client(FakeTransport(payload=ok_payload(usage=usage))))
        self.assertEqual(result.usage.candidates_tokens, 0)
        self.assertEqual(result.usage.billed_output_tokens, 2)

    def test_missing_usage_is_error(self):
        payload = ok_payload()
        del payload["usageMetadata"]
        with self.assertRaises(GeminiError) as caught:
            self.generate(self.client(FakeTransport(payload=payload)))
        self.assertEqual(caught.exception.code, "invalid_response")
        self.assert_safe_error(caught.exception)

    def test_bad_usage_value_is_error(self):
        usage = {"promptTokenCount": "12", "totalTokenCount": 20}
        with self.assertRaises(GeminiError) as caught:
            self.generate(self.client(FakeTransport(payload=ok_payload(usage=usage))))
        self.assertEqual(caught.exception.code, "invalid_response")

    def test_invalid_json(self):
        for raw in (b"<html>", b"[]", b"\xff\xfe"):
            with self.subTest(raw=raw), self.assertRaises(GeminiError) as caught:
                self.generate(self.client(FakeTransport(raw=raw)))
            self.assertEqual(caught.exception.code, "invalid_response")
            self.assert_safe_error(caught.exception)


class EmptyOutputTest(GeminiTestCase):
    def test_blocked_prompt(self):
        payload = {
            "promptFeedback": {"blockReason": "SAFETY"},
            "usageMetadata": {"promptTokenCount": 9, "totalTokenCount": 9},
        }
        with self.assertRaises(GeminiError) as caught:
            self.generate(self.client(FakeTransport(payload=payload)))
        error = caught.exception
        self.assertEqual((error.code, error.block_reason), ("blocked", "SAFETY"))
        self.assertEqual(error.usage, Usage(9, 0, 9))
        self.assert_safe_error(error)

    def test_no_candidates_without_reason(self):
        with self.assertRaises(GeminiError) as caught:
            self.generate(self.client(FakeTransport(payload={"candidates": []})))
        self.assertEqual(caught.exception.code, "empty_output")
        self.assertIsNone(caught.exception.usage)

    def test_candidate_without_text(self):
        cases = [
            {"candidates": [{"finishReason": "SAFETY"}]},
            ok_payload(text="   \n"),
            ok_payload(parts=[{"text": "생각만", "thought": True}]),
            ok_payload(parts=[{"inlineData": {"mimeType": "image/png"}}]),
        ]
        for payload in cases:
            payload.setdefault(
                "usageMetadata", {"promptTokenCount": 3, "totalTokenCount": 3}
            )
            with self.subTest(payload=payload), self.assertRaises(GeminiError) as caught:
                self.generate(self.client(FakeTransport(payload=payload)))
            self.assertEqual(caught.exception.code, "empty_output")
            self.assertIsNotNone(caught.exception.usage)
            self.assert_safe_error(caught.exception)
        self.assertEqual(caught.exception.finish_reason, "STOP")


class FailureTest(GeminiTestCase):
    def test_http_error_not_retried_and_body_not_exposed(self):
        body = json.dumps({"error": {
            "code": 429, "status": "RESOURCE_EXHAUSTED",
            "message": f"quota {SECRET_ECHO} key={FAKE_KEY}",
        }}).encode()
        transport = FakeTransport(status=429, raw=body)
        with self.assertRaises(GeminiError) as caught:
            self.generate(self.client(transport))
        error = caught.exception
        self.assertEqual(len(transport.calls), 1)
        self.assertEqual(
            (error.code, error.http_status, error.api_status),
            ("http_error", 429, "RESOURCE_EXHAUSTED"),
        )
        self.assertIn("429", str(error))
        self.assert_safe_error(error)

    def test_http_error_with_untrusted_status_field(self):
        body = json.dumps({"error": {"status": f"bad {FAKE_KEY}"}}).encode()
        for status, raw in ((500, body), (503, b"not json"), (400, b"[]")):
            with self.subTest(status=status), self.assertRaises(GeminiError) as caught:
                self.generate(self.client(FakeTransport(status=status, raw=raw)))
            self.assertIsNone(caught.exception.api_status)
            self.assert_safe_error(caught.exception)

    def test_timeout(self):
        transport = FakeTransport(error=TransportTimeout())
        with self.assertRaises(GeminiError) as caught:
            self.generate(self.client(transport))
        self.assertEqual(caught.exception.code, "timeout")
        self.assertEqual(len(transport.calls), 1)
        self.assert_safe_error(caught.exception)

    def test_transport_error_message_dropped(self):
        transport = FakeTransport(error=OSError(f"{FAKE_KEY} {USER_TEXT}"))
        with self.assertRaises(GeminiError) as caught:
            self.generate(self.client(transport))
        self.assertEqual(caught.exception.code, "transport_error")
        self.assertEqual(len(transport.calls), 1)
        self.assert_safe_error(caught.exception)

    def test_failures_do_not_log(self):
        transport = FakeTransport(status=500, raw=b"{}")
        with self.assertNoLogs(level=logging.DEBUG):
            with self.assertRaises(GeminiError):
                self.generate(self.client(transport))


class TransportTest(unittest.TestCase):
    def test_redirects_are_refused(self):
        handler = gemini._NoRedirect()
        self.assertIsNone(
            handler.redirect_request(None, None, 302, "Found", {}, "https://evil.test/")
        )


class PricingTest(unittest.TestCase):
    def test_official_rates(self):
        self.assertEqual(cost_usd(1_000_000, 0), Decimal("0.25"))
        self.assertEqual(cost_usd(0, 1_000_000), Decimal("1.50"))
        self.assertEqual(cost_usd(2_000, 500), Decimal("0.00125"))


if __name__ == "__main__":
    unittest.main()
