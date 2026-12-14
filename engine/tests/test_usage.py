"""실사용 일일 호출 상한과 사용량 기록(usage.py). 녹화한 SSE만 쓰며 네트워크를 열지 않는다."""
import io
import shutil
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stderr
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

import support  # noqa: F401 - src 경로를 잡는다.
from companion_engine import __main__ as cli
from companion_engine.openai_api import OpenAIModel
from companion_engine.ports import ResponderError
from companion_engine.usage import DailyUsageMeter
from test_openai_api import CHAT, ENV, Transport, delta, sse, USAGE

KST = timezone(timedelta(hours=9))


class Clock:
    def __init__(self):
        self.now = datetime(2026, 12, 14, 23, 59, tzinfo=KST)

    def __call__(self):
        return self.now


class UsageCase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="usage-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.clock = Clock()

    def meter(self, limit=300):
        return DailyUsageMeter(self.tmp / "usage.sqlite3", daily_call_limit=limit,
                               clock=self.clock)

    def assert_limited(self, meter):
        with self.assertRaises(ResponderError) as caught:
            meter.reserve()
        self.assertEqual((caught.exception.code, caught.exception.retryable),
                         ("daily_call_limit_reached", True))


class LimitTest(UsageCase):
    def test_limit_survives_restart_and_resets_next_day(self):
        for _ in range(3):
            self.meter(3).reserve()
        self.assert_limited(self.meter(3))
        self.clock.now += timedelta(minutes=2)
        self.meter(3).reserve()
        self.assertEqual([(d["date"], d["calls"]) for d in self.meter(3).summary()["days"]],
                         [("2026-12-14", 3), ("2026-12-15", 1)])

    def test_default_limit_is_300(self):
        meter = DailyUsageMeter(self.tmp / "usage.sqlite3", clock=self.clock)
        self.assertEqual(meter.daily_call_limit, 300)

    def test_zero_is_unlimited(self):
        meter = self.meter(0)
        for _ in range(301):
            meter.reserve()
        self.assertEqual(meter.summary()["calls"], 301)

    def test_raising_the_limit_allows_more_calls(self):
        self.meter(1).reserve()
        self.assert_limited(self.meter(1))
        self.meter(2).reserve()

    def test_concurrent_calls_stop_at_limit(self):
        meter = self.meter(20)

        def reserve(_):
            try:
                meter.reserve()
                return True
            except ResponderError:
                return False
        with ThreadPoolExecutor(max_workers=8) as pool:
            self.assertEqual(sum(pool.map(reserve, range(30))), 20)

    def test_negative_limit_is_rejected(self):
        with self.assertRaises(ValueError):
            self.meter(-1)


class OpenAIUsageTest(UsageCase):
    def model(self, meter, transport, prices=(Decimal("2"), Decimal("10"))):
        return OpenAIModel("test-model", meter, transport=transport, environ=ENV, prices=prices)

    def test_calls_tokens_and_cost_are_recorded_by_day(self):
        meter = self.meter()
        start = meter.checkpoint()
        self.model(meter, Transport()).request(CHAT, "지시")
        self.model(meter, Transport(), prices=None).request(CHAT, "지시")
        summary = meter.summary()
        day = summary["days"][0]
        self.assertEqual((day["date"], day["calls"], day["input_tokens"], day["output_tokens"],
                          day["total_tokens"]), ("2026-12-14", 2, 2000, 400, 2400))
        self.assertEqual(Decimal(day["known_cost_usd"]), Decimal("0.004"))
        self.assertEqual(day["unknown_cost_calls"], 1)
        self.assertEqual(meter.since(start)["api_calls"], 2)

    def test_truncated_response_still_records_tokens(self):
        meter = self.meter()
        body = sse(delta("a"), {"type": "response.incomplete", "response": {
            "usage": USAGE, "incomplete_details": {"reason": "max_output_tokens"}}})
        with self.assertRaises(ResponderError):
            self.model(meter, Transport(body=body)).request(CHAT, "지시")
        self.assertEqual(meter.summary()["total_tokens"], 1200)

    def test_failed_request_counts_and_limit_stops_before_sending(self):
        meter = self.meter(1)
        with self.assertRaises(ResponderError):
            self.model(meter, Transport(status=500)).request(CHAT, "지시")
        transport = Transport()
        with self.assertRaises(ResponderError) as caught:
            self.model(meter, transport).request(CHAT, "지시")
        self.assertEqual(caught.exception.code, "daily_call_limit_reached")
        self.assertEqual(transport.calls, [])


class CommandLineTest(unittest.TestCase):
    def test_negative_limit_is_a_usage_error(self):
        errors = io.StringIO()
        with redirect_stderr(errors), patch.object(cli, "CompanionServer") as server:
            with self.assertRaises(SystemExit):
                cli.main(["serve", "--daily-call-limit", "-1"])
        server.assert_not_called()
        self.assertIn("--daily-call-limit", errors.getvalue())


if __name__ == "__main__":
    unittest.main()
