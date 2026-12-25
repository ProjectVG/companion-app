"""OpenAI Responses 어댑터(m1-closeout-design D). 녹화한 SSE 바이트만 쓰며 네트워크를 열지 않는다."""
import io
import json
import shutil
import tempfile
import unittest
from contextlib import redirect_stderr
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

import support  # noqa: F401 - src 경로를 잡는다.
from companion_engine import __main__ as cli
from companion_engine.model import EvaluationBudget
from companion_engine.openai_api import (API_URL, OpenAIModel, TransportTimeout, load_prices)
from companion_engine.ports import ModelText, ResponderError, TextDelta

KEY = "test-key-not-real"
ENV = {"OPENAI_API_KEY": KEY}
CHAT = [{"role": "user", "text": "안녕"}, {"role": "assistant", "text": "왔네."},
        {"role": "user", "text": "오늘은 어때?"}]


def sse(*events):
    """공식 문서의 형식: event 줄, data 줄(type 포함), 빈 줄."""
    return "".join(f"event: {e['type']}\ndata: {json.dumps(e, ensure_ascii=False)}\n\n"
                   for e in events).encode("utf-8")


def delta(text):
    return {"type": "response.output_text.delta", "delta": text}


USAGE = {"input_tokens": 1000, "output_tokens": 200, "total_tokens": 1200}
COMPLETED = {"type": "response.completed", "response": {"status": "completed", "usage": USAGE}}
NORMAL = sse({"type": "response.created", "response": {}}, delta("음, "), delta("괜찮아."),
             {"type": "response.output_text.done", "text": "음, 괜찮아."}, COMPLETED)


class Transport:
    def __init__(self, status=200, body=NORMAL, error=None):
        self.status, self.body, self.error = status, body, error
        self.calls = []

    def __call__(self, url, headers, body, timeout):
        self.calls.append((url, headers, json.loads(body)))
        if self.error is not None:
            raise self.error
        self.response = io.BytesIO(self.body)
        return self.status, self.response


class Broken(io.BytesIO):
    def __iter__(self):
        yield b'data: {"type": "response.output_text.delta", "delta": "a"}\n'
        yield b"\n"
        raise ConnectionResetError("비밀 본문")


class OpenAICase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="openai-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.budget = EvaluationBudget(self.tmp / "budget.sqlite3")

    def model(self, transport, *, environ=ENV, prices=None):
        return OpenAIModel("test-model", self.budget, transport=transport,
                           environ=environ, prices=prices)

    def failure(self, transport, **options):
        with self.assertRaises(ResponderError) as caught:
            list(self.model(transport, **options).stream(CHAT, "지시"))
        return caught.exception


class ImageTest(OpenAICase):
    def chat(self):
        path = self.tmp / "photo.jpg"
        path.write_bytes(b"\xff\xd8\xffsynthetic")
        return [{"role": "user", "text": "[사진]", "images": [str(path), str(self.tmp / "gone.jpg")]}]

    def test_photos_go_as_base64_input_images(self):
        transport = Transport()
        list(self.model(transport).stream(self.chat(), "지시"))
        text, image = transport.calls[0][2]["input"][0]["content"]
        self.assertEqual(text, {"type": "input_text", "text": "[사진]"})
        self.assertEqual((image["type"], image["detail"]), ("input_image", "high"))
        self.assertTrue(image["image_url"].startswith("data:image/jpeg;base64,/9j/"))
        self.assertFalse(transport.calls[0][2]["store"])

    def test_bad_request_with_a_photo_is_reported_as_the_photo(self):
        with self.assertRaises(ResponderError) as caught:
            list(self.model(Transport(status=400)).stream(self.chat(), "지시"))
        self.assertEqual((caught.exception.code, caught.exception.retryable), ("image_rejected", False))
        self.assertEqual(self.failure(Transport(status=400)).code, "http_error")


class StreamTest(OpenAICase):
    def test_d1_deltas_in_order_then_final_text(self):
        transport = Transport()
        events = list(self.model(transport).stream(CHAT, "지시"))
        self.assertEqual([e.text for e in events if isinstance(e, TextDelta)], ["음, ", "괜찮아."])
        self.assertIsInstance(events[-1], ModelText)
        self.assertEqual(events[-1].text, "음, 괜찮아.")
        self.assertEqual(events[-1].usage["tokens"], 1200)
        self.assertLessEqual(events[-1].usage["timings_ms"]["setup"],
                             events[-1].usage["timings_ms"]["first_delta"])
        url, headers, body = transport.calls[0]
        self.assertEqual(url, API_URL)
        self.assertEqual(headers["Authorization"], "Bearer " + KEY)
        self.assertIs(body["store"], False)
        self.assertIs(body["stream"], True)
        self.assertEqual(body["instructions"], "지시")
        self.assertEqual([m["role"] for m in body["input"]], ["user", "assistant", "user"])
        self.assertEqual(body["input"][-1]["content"], "오늘은 어때?")
        self.assertTrue(transport.response.closed)

    def test_d1_request_returns_the_final_text(self):
        transport = Transport()
        self.assertEqual(self.model(transport).request("질문", "지시").text, "음, 괜찮아.")
        self.assertEqual(transport.calls[0][2]["input"], [{"role": "user", "content": "질문"}])


class FailureTest(OpenAICase):
    def test_d2_http_statuses(self):
        for status, code, retryable in ((401, "auth_failed", False), (403, "auth_failed", False),
                                        (429, "rate_limited", True), (500, "provider_error", True),
                                        (503, "provider_error", True), (400, "http_error", False)):
            error = self.failure(Transport(status, b'{"error": {"message": "secret"}}'))
            self.assertEqual((error.code, error.retryable), (code, retryable), status)
            self.assertNotIn("secret", str(error))

    def test_d2_transport_and_stream_failures(self):
        cases = [
            (Transport(error=OSError("refused")), "provider_unreachable"),
            (Transport(error=TransportTimeout()), "timeout"),
            (Transport(body=sse(delta("a"))), "incomplete_model_stream"),
            (Transport(body=b"data: {broken\n\n"), "invalid_response"),
            (Transport(body=sse({"type": "error", "code": "server_error", "message": "m"})),
             "provider_error"),
            (Transport(body=sse({"type": "response.failed", "response": {}})), "provider_error"),
            (Transport(body=sse(delta("a"), {"type": "response.incomplete", "response": {
                "incomplete_details": {"reason": "max_output_tokens"}}})), "output_truncated"),
            (Transport(body=sse(COMPLETED)), "empty_output"),
        ]
        for transport, code in cases:
            error = self.failure(transport)
            self.assertEqual((error.code, error.retryable), (code, True), code)

    def test_d2_connection_lost_mid_stream(self):
        def transport(url, headers, body, timeout):
            return 200, Broken()
        error = self.failure(transport)
        self.assertEqual((error.code, error.retryable), ("provider_unreachable", True))
        self.assertNotIn("비밀", str(error))

    def test_d2_missing_key_fails_before_reserving(self):
        transport = Transport()
        error = self.failure(transport, environ={})
        self.assertEqual((error.code, error.retryable), ("missing_api_key", False))
        self.assertEqual(transport.calls, [])
        self.assertEqual(self.budget.summary()["reserved_calls"], 0)


class CostTest(OpenAICase):
    def test_d3_price_file_records_usd(self):
        path = self.tmp / "prices.json"
        path.write_text('{"input_usd_per_mtok": 2.0, "output_usd_per_mtok": 10}', encoding="utf-8")
        result = self.model(Transport(), prices=load_prices(path)).request(CHAT, "지시")
        self.assertEqual(Decimal(result.usage["cost_usd"]), Decimal("0.004"))
        summary = self.budget.summary()
        self.assertEqual(Decimal(summary["known_cost_usd"]), Decimal("0.004"))
        self.assertEqual(summary["unknown_cost_calls"], 0)

    def test_d3_without_price_file_cost_stays_unknown(self):
        result = self.model(Transport()).request(CHAT, "지시")
        self.assertNotIn("cost_usd", result.usage)
        self.assertEqual(result.usage["input_tokens"], 1000)
        self.assertEqual(self.budget.summary()["unknown_cost_calls"], 1)

    def test_d3_invalid_price_file_is_rejected(self):
        path = self.tmp / "prices.json"
        for content in ("{}", "[]", '{"input_usd_per_mtok": -1, "output_usd_per_mtok": 1}', "x"):
            path.write_text(content, encoding="utf-8")
            with self.assertRaises(ValueError, msg=content):
                load_prices(path)


class CommandLineTest(unittest.TestCase):
    def test_openai_responder_requires_a_model_id(self):
        errors = io.StringIO()
        with redirect_stderr(errors), patch.object(cli, "CompanionServer") as server:
            with self.assertRaises(SystemExit):
                cli.main(["serve", "--responder", "openai"])
        server.assert_not_called()
        self.assertIn("--openai-model", errors.getvalue())


if __name__ == "__main__":
    unittest.main()
