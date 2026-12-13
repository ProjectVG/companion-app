"""대화 계약 v1 검증. UI·네트워크·모델 없이 합성 대화만 사용한다."""

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from companion_engine.conversation import ConversationEngine  # noqa: E402

NOW = "2026-01-01T00:00:00+00:00"
HELLO = "금요일에 발표가 끝나."
REPLY = "끝나면 어땠는지 들려줘."


class ContractTestCase(unittest.TestCase):
    def setUp(self):
        self.engine = self.new_engine()

    def new_engine(self, events=(), **options):
        return ConversationEngine(events, clock=lambda: NOW, **options)

    def call(self, request_type, **fields):
        """전송 계층을 흉내 내 요청과 응답을 모두 JSON으로 왕복시킨다."""
        request = {"v": 1, "type": request_type, **fields}
        response = self.engine.handle(json.loads(json.dumps(request)))
        return json.loads(json.dumps(response, ensure_ascii=False))

    def submit(self, message_id="m-1", text=HELLO):
        return self.call("input.submit", message_id=message_id, text=text)

    def retry(self, turn_id="turn-1", failed_attempt=1):
        return self.call("turn.retry", turn_id=turn_id, failed_attempt=failed_attempt)

    def events(self, after_seq=0):
        return self.call("events.read", after_seq=after_seq)["events"]

    def types(self):
        return [event["type"] for event in self.events()]

    def fail_first_turn(self, **options):
        self.submit()
        turn = self.engine.start_turn()
        self.engine.fail_turn(turn["turn_id"], 1, "model_unavailable", **options)

    def restart(self, **options):
        saved = json.loads(json.dumps(self.events()))
        self.engine = self.new_engine(saved, **options)

    def assert_rejected(self, response, code):
        self.assertEqual(response, {"v": 1, "type": "rejected", "code": code})


class TurnTest(ContractTestCase):
    def test_synthetic_turn(self):
        self.assertEqual(
            self.submit(),
            {
                "v": 1,
                "type": "input.receipt",
                "message_id": "m-1",
                "status": "accepted",
                "seq": 1,
            },
        )
        turn = self.engine.start_turn()
        self.assertTrue(self.engine.complete_turn(turn["turn_id"], 1, REPLY))

        self.assertEqual(
            self.events(),
            [
                {
                    "seq": 1,
                    "type": "input.accepted",
                    "at": NOW,
                    "message_id": "m-1",
                    "text": HELLO,
                },
                {
                    "seq": 2,
                    "type": "turn.started",
                    "at": NOW,
                    "turn_id": "turn-1",
                    "attempt": 1,
                    "reply_to": ["m-1"],
                },
                {
                    "seq": 3,
                    "type": "reply.completed",
                    "at": NOW,
                    "turn_id": "turn-1",
                    "attempt": 1,
                    "reply_to": ["m-1"],
                    "text": REPLY,
                },
            ],
        )

    def test_inputs_during_generation_are_answered_by_next_turn(self):
        self.submit("m-1")
        first = self.engine.start_turn()
        self.assertEqual(self.submit("m-2", "그리고")["status"], "accepted")
        self.assertEqual(self.submit("m-3", "하나 더")["status"], "accepted")
        self.assertIsNone(self.engine.start_turn())

        self.engine.complete_turn(first["turn_id"], 1, REPLY)
        second = self.engine.start_turn()

        self.assertEqual(second["turn_id"], "turn-2")
        self.assertEqual(second["reply_to"], ["m-2", "m-3"])


class IdempotencyTest(ContractTestCase):
    def test_resent_input_is_processed_once(self):
        first = self.submit()
        self.assertEqual(self.submit(), {**first, "status": "duplicate"})
        turn = self.engine.start_turn()
        self.assertEqual(self.submit()["status"], "duplicate")
        self.engine.complete_turn(turn["turn_id"], 1, REPLY)
        self.assertEqual(self.submit()["status"], "duplicate")

        self.assertIsNone(self.engine.start_turn())
        self.assertEqual(
            self.types(), ["input.accepted", "turn.started", "reply.completed"]
        )

    def test_same_id_with_different_text_is_rejected(self):
        self.submit()
        self.assert_rejected(self.submit(text="다른 말"), "idempotency_conflict")
        self.assertEqual(len(self.events()), 1)

    def test_invalid_requests_change_nothing(self):
        valid = {"v": 1, "type": "input.submit", "message_id": "m-1", "text": HELLO}
        cases = [
            (None, "invalid_request"),
            ({**valid, "v": 2}, "unsupported_version"),
            ({**valid, "v": True}, "unsupported_version"),
            ({**valid, "type": "unknown"}, "invalid_request"),
            ({**valid, "type": []}, "invalid_request"),
            ({**valid, "extra": 1}, "invalid_request"),
            ({**valid, "text": "  "}, "invalid_request"),
            ({**valid, "message_id": 1}, "invalid_request"),
            ({**valid, "message_id": "m" * 129}, "invalid_request"),
            ({"v": 1, "type": "events.read", "after_seq": -1}, "invalid_request"),
            (
                {"v": 1, "type": "turn.retry", "turn_id": "x", "failed_attempt": 0},
                "invalid_request",
            ),
        ]
        for request, code in cases:
            with self.subTest(request=request):
                self.assert_rejected(self.engine.handle(request), code)
        self.assertEqual(self.events(), [])


class DeliveryTest(ContractTestCase):
    def test_cursor_recovers_reply_missed_while_disconnected(self):
        cursor = self.submit()["seq"]
        turn = self.engine.start_turn()
        self.engine.complete_turn(turn["turn_id"], 1, REPLY)

        missed = self.events(cursor)

        self.assertEqual(
            [e["type"] for e in missed], ["turn.started", "reply.completed"]
        )
        self.assertEqual(self.events(cursor), missed)
        self.assertEqual(self.events(missed[-1]["seq"]), [])

    def test_cursor_beyond_log_is_rejected(self):
        self.assert_rejected(
            self.call("events.read", after_seq=1), "cursor_ahead"
        )


class FailureAndRetryTest(ContractTestCase):
    def test_failed_turn_keeps_input_and_waits_for_explicit_retry(self):
        self.fail_first_turn()

        failed = self.events()[-1]
        self.assertEqual(
            (failed["type"], failed["code"], failed["retryable"]),
            ("turn.failed", "model_unavailable", True),
        )
        self.assertEqual(self.submit()["status"], "duplicate")
        self.assertIsNone(self.engine.start_turn())

    def test_retry_is_idempotent_per_failed_attempt(self):
        self.fail_first_turn()
        accepted = self.retry()
        self.assertEqual((accepted["status"], accepted["attempt"]), ("accepted", 2))
        self.assertEqual(self.retry(), {**accepted, "status": "duplicate"})
        second = self.engine.start_turn()
        self.engine.fail_turn(second["turn_id"], 2, "timeout")

        # 첫 재시도 요청이 늦게 다시 도착해도 3차 시도를 만들지 않는다.
        self.assertEqual(self.retry()["status"], "duplicate")
        self.assertIsNone(self.engine.start_turn())

        self.assertEqual(self.retry(failed_attempt=2)["status"], "accepted")
        third = self.engine.start_turn()
        self.assertEqual((third["turn_id"], third["attempt"]), ("turn-1", 3))
        self.engine.complete_turn("turn-1", 3, REPLY)
        self.assertEqual(self.types().count("input.accepted"), 1)
        self.assertEqual(self.types().count("reply.completed"), 1)

    def test_late_result_of_old_attempt_is_discarded(self):
        self.fail_first_turn()
        self.assertFalse(self.engine.complete_turn("turn-1", 1, REPLY))
        self.retry()
        self.engine.start_turn()

        self.assertFalse(self.engine.complete_turn("turn-1", 1, REPLY))
        self.assertFalse(self.engine.fail_turn("turn-1", 1, "timeout"))
        self.assertTrue(self.engine.complete_turn("turn-1", 2, REPLY))
        self.assertFalse(self.engine.complete_turn("turn-1", 2, REPLY))
        self.assertEqual(self.types().count("reply.completed"), 1)

    def test_retry_rejections(self):
        self.assert_rejected(self.retry(), "unknown_turn")
        self.submit()
        self.engine.start_turn()
        self.assert_rejected(self.retry(), "not_failed")
        self.assert_rejected(self.retry(failed_attempt=2), "invalid_request")
        self.engine.fail_turn("turn-1", 1, "internal_error", retryable=False)
        self.assert_rejected(self.retry(), "not_retryable")

    def test_accepted_retry_runs_before_pending_input(self):
        self.fail_first_turn()
        self.submit("m-2", "하나 더")

        self.assertEqual(self.retry()["status"], "accepted")
        retried = self.engine.start_turn()
        self.engine.complete_turn("turn-1", 2, REPLY)

        self.assertEqual(retried["reply_to"], ["m-1"])
        self.assertEqual(self.engine.start_turn()["reply_to"], ["m-2"])

    def test_failed_turn_cannot_be_retried_after_newer_turn(self):
        self.fail_first_turn()
        self.submit("m-2", "다시 말할게")
        self.engine.start_turn()

        self.assert_rejected(self.retry(), "superseded")


class CarriedContextTest(ContractTestCase):
    """DEV-7 공백: 실패한 채 밀려난 턴의 입력이 다음 턴의 맥락에 전달되는지."""

    def ids(self, events):
        return [e["message_id"] for e in events]

    def test_superseded_failed_inputs_are_handed_to_next_turn(self):
        self.fail_first_turn()
        self.submit("m-2", "다시 말할게")
        turn = self.engine.start_turn()

        inputs = self.engine.turn_inputs(turn["turn_id"])

        self.assertEqual(turn["reply_to"], ["m-2"])  # 이벤트 계약은 그대로
        self.assertEqual(self.ids(inputs["carried_over"]), ["m-1"])
        self.assertEqual(inputs["carried_over"][0]["text"], HELLO)
        self.assertEqual(self.ids(inputs["reply_to"]), ["m-2"])

    def test_consecutive_failures_accumulate_until_a_turn_completes(self):
        self.fail_first_turn()
        self.submit("m-2", "둘")
        second = self.engine.start_turn()
        self.engine.fail_turn(second["turn_id"], 1, "timeout")
        self.submit("m-3", "셋")
        third = self.engine.start_turn()
        self.assertEqual(
            self.ids(self.engine.turn_inputs(third["turn_id"])["carried_over"]),
            ["m-1", "m-2"],
        )
        self.engine.complete_turn(third["turn_id"], 1, REPLY)

        self.submit("m-4", "넷")
        fourth = self.engine.start_turn()
        self.assertEqual(self.engine.turn_inputs(fourth["turn_id"])["carried_over"], [])

    def test_retried_turn_does_not_carry_its_own_inputs(self):
        self.fail_first_turn()
        self.retry()
        turn = self.engine.start_turn()
        inputs = self.engine.turn_inputs(turn["turn_id"])
        self.assertEqual(inputs["carried_over"], [])
        self.assertEqual(self.ids(inputs["reply_to"]), ["m-1"])

    def test_carry_survives_restart_and_proactive_message(self):
        self.submit()
        self.engine.start_turn()
        self.restart()  # 실행 중 턴은 interrupted로 실패 확정
        self.assertIsNotNone(
            self.engine.send_proactive("check-1", "check_in", "괜찮아?")
        )
        self.submit("m-2", "응, 아까 말 이어서")
        turn = self.engine.start_turn()
        self.assertEqual(
            self.ids(self.engine.turn_inputs(turn["turn_id"])["carried_over"]),
            ["m-1"],
        )


class RedactionTest(ContractTestCase):
    def test_redacted_text_is_gone_and_clients_are_told(self):
        self.submit()
        self.assertTrue(self.engine.redact(1))
        self.assertFalse(self.engine.redact(1))

        events = self.events()
        self.assertIsNone(events[0]["text"])
        self.assertTrue(events[0]["redacted"])
        self.assertEqual(
            {k: events[1][k] for k in ("seq", "type", "target_seq")},
            {"seq": 2, "type": "history.redacted", "target_seq": 1},
        )
        self.assertNotIn(HELLO, json.dumps(events, ensure_ascii=False))
        self.assertEqual(self.engine.transcript(), [])

    def test_resend_of_redacted_input_is_duplicate(self):
        self.submit()
        self.engine.redact(1)
        self.assertEqual(self.submit()["status"], "duplicate")
        self.assertEqual(self.submit(text="아무 말")["status"], "duplicate")

    def test_only_text_events_can_be_redacted(self):
        self.submit()
        self.engine.start_turn()
        with self.assertRaises(ValueError):
            self.engine.redact(2)
        with self.assertRaises(ValueError):
            self.engine.redact(99)


class RestartTest(ContractTestCase):
    def test_running_turn_becomes_interrupted_and_can_be_retried(self):
        self.submit()
        self.engine.start_turn()

        self.restart()

        failed = self.events()[-1]
        self.assertEqual(
            (failed["type"], failed["code"], failed["retryable"]),
            ("turn.failed", "interrupted", True),
        )
        self.assertEqual(self.submit()["status"], "duplicate")
        self.assertEqual(self.retry()["status"], "accepted")
        self.assertEqual(self.engine.start_turn()["attempt"], 2)

    def test_accepted_input_and_retry_survive_restart(self):
        self.submit()
        self.restart()
        self.assertEqual(self.engine.start_turn()["reply_to"], ["m-1"])
        self.engine.fail_turn("turn-1", 1, "timeout")
        self.retry()

        self.restart()

        self.assertEqual(self.retry()["status"], "duplicate")
        self.assertEqual(self.engine.start_turn()["attempt"], 2)


class ProactiveTest(ContractTestCase):
    def send(self, trigger_id="promise-1"):
        return self.engine.send_proactive(trigger_id, "promise", "발표는 어땠어?")

    def test_message_without_input_is_read_through_same_log(self):
        sent = self.send()

        self.assertEqual(self.events(), [sent])
        self.assertEqual(sent["type"], "proactive.sent")
        self.assertEqual(sent["trigger"], {"id": "promise-1", "kind": "promise"})
        self.assertIsNone(self.engine.start_turn())

    def test_only_one_message_until_user_sends_new_input(self):
        self.submit("m-1")
        turn = self.engine.start_turn()
        self.engine.complete_turn(turn["turn_id"], 1, REPLY)
        self.assertIsNotNone(self.send("promise-1"))
        self.assertIsNone(self.send("promise-2"))
        self.submit("m-1")  # 예전 입력의 재전송은 답장이 아니다.
        self.assertIsNone(self.send("promise-2"))
        self.restart()
        self.assertIsNone(self.send("promise-2"))

        self.submit("m-2", "잘 끝났어.")
        turn = self.engine.start_turn()
        self.engine.complete_turn(turn["turn_id"], 1, "고생했어.")

        self.assertIsNone(self.send("promise-1"))  # 같은 계기는 한 번만
        self.assertIsNotNone(self.send("promise-2"))

    def test_not_sent_while_reply_is_outstanding(self):
        self.submit()
        self.assertIsNone(self.send())
        self.engine.start_turn()
        self.assertIsNone(self.send())
        self.engine.fail_turn("turn-1", 1, "timeout")
        self.retry()
        self.assertIsNone(self.send())

    def test_failed_turn_does_not_block_message(self):
        self.fail_first_turn()
        self.assertIsNotNone(self.send())

    def test_disabled_sends_nothing(self):
        self.engine = self.new_engine(proactive_enabled=False)
        self.assertIsNone(self.send())
        self.assertEqual(self.events(), [])

    def test_trigger_is_required(self):
        with self.assertRaises(ValueError):
            self.engine.send_proactive("", "promise", "안녕")
        with self.assertRaises(ValueError):
            self.engine.send_proactive("x", "no_reason", "안녕")
        self.assertEqual(self.events(), [])


if __name__ == "__main__":
    unittest.main()
