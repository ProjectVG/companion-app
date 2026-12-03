import json
import os
import subprocess
import sys
from pathlib import Path
from unittest import TestCase
from unittest.mock import Mock, patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from companion_engine.codex_subscription import CodexSubscriptionModel
from companion_engine.ports import ResponderError


def success():
    return "\n".join(json.dumps(event) for event in [
        {"type": "thread.started", "thread_id": "test"},
        {"type": "item.completed", "item": {"type": "agent_message", "text": "안녕."}},
        {"type": "turn.completed", "usage": {"input_tokens": 20, "output_tokens": 5}},
    ])


class SubscriptionAdapterTest(TestCase):
    def test_subscription_request_does_not_use_api_key_or_repository(self):
        runner = Mock(return_value=subprocess.CompletedProcess([], 0, success(), ""))
        with patch.dict(os.environ, {"OPENAI_API_KEY": "synthetic-secret", "CODEX_API_KEY": "synthetic-secret"}):
            result = CodexSubscriptionModel(executable="codex-test", runner=runner).request(
                [{"role": "user", "text": "합성 입력"}], "캐릭터로 답해")
        args, kwargs = runner.call_args
        self.assertIn('forced_login_method="chatgpt"', args[0])
        self.assertIn("--ephemeral", args[0])
        self.assertIn("--ignore-user-config", args[0])
        self.assertNotIn("OPENAI_API_KEY", kwargs["env"])
        self.assertNotIn("CODEX_API_KEY", kwargs["env"])
        self.assertEqual(json.loads(kwargs["input"])["messages"][0]["text"], "합성 입력")
        self.assertFalse(Path(kwargs["cwd"]).exists())
        self.assertEqual(result.text, "안녕.")
        self.assertEqual(result.usage["billing"], "chatgpt_subscription")
        self.assertNotIn("cost_usd", result.usage)

    def test_timeout_is_not_retried(self):
        runner = Mock(side_effect=subprocess.TimeoutExpired("codex-test", 1))
        with self.assertRaises(ResponderError) as caught:
            CodexSubscriptionModel(executable="codex-test", runner=runner).request("안녕", "답해")
        self.assertEqual(caught.exception.code, "timeout")
        self.assertEqual(runner.call_count, 1)

    def test_limit_error_preserves_only_classification(self):
        runner = Mock(return_value=subprocess.CompletedProcess([], 1, "", "Usage limit. private content"))
        with self.assertRaises(ResponderError) as caught:
            CodexSubscriptionModel(executable="codex-test", runner=runner).request("안녕", "답해")
        self.assertEqual(caught.exception.code, "subscription_limit_reached")
        self.assertNotIn("private content", str(caught.exception))

    def test_partial_answer_is_not_a_completed_turn(self):
        partial = json.dumps({"type": "item.completed", "item": {"type": "agent_message", "text": "partial"}})
        with self.assertRaises(ResponderError):
            CodexSubscriptionModel._parse(partial)

    def test_tool_execution_is_rejected(self):
        event = json.dumps({"type": "item.completed", "item": {"type": "command_execution"}})
        with self.assertRaises(ResponderError) as caught:
            CodexSubscriptionModel._parse(event)
        self.assertEqual(caught.exception.code, "unexpected_model_tool_use")


class AppServerStreamTest(TestCase):
    def process(self, notifications):
        import io
        events = [
            {"id": 1, "result": {}},
            {"id": 2, "result": {"account": {"type": "chatgpt"}}},
            {"id": 5, "result": {"config": {"mcp_servers": {"private-tool": {"command": "unused"}}}}},
            {"id": 3, "result": {"thread": {"id": "thread-test"}}},
        ] + notifications
        process = Mock()
        process.stdin = io.StringIO()
        process.stdout = io.StringIO("".join(json.dumps(e)+"\n" for e in events))
        process.poll.return_value = None
        return process

    def test_real_deltas_precede_final_result_and_tools_are_disabled(self):
        from companion_engine.ports import TextDelta, ModelText
        process = self.process([
            {"method": "item/agentMessage/delta", "params": {"itemId": "m1", "delta": "안녕"}},
            {"method": "item/agentMessage/delta", "params": {"itemId": "m1", "delta": "."}},
            {"method": "item/completed", "params": {"item": {"id": "m1", "type": "agentMessage", "text": "안녕."}}},
            {"method": "turn/completed", "params": {"turn": {"status": "completed"}}},
        ])
        factory = Mock(return_value=process)
        stream = CodexSubscriptionModel(executable="mock", popen=factory).stream("안녕", "답해")
        self.assertEqual(next(stream), TextDelta("안녕"))
        self.assertEqual(next(stream), TextDelta("."))
        final = next(stream)
        self.assertIsInstance(final, ModelText)
        self.assertEqual(final.text, "안녕.")
        sent = [json.loads(line) for line in process.stdin.getvalue().splitlines()]
        params = next(e["params"] for e in sent if e["method"] == "thread/start")
        self.assertTrue(params["ephemeral"])
        self.assertEqual(params["model"], "gpt-6.2-sol")
        self.assertEqual(next(e["params"] for e in sent if e["method"] == "turn/start")["effort"], "low")
        self.assertEqual(params["sandbox"], "read-only")
        self.assertFalse(params["config"]["mcp_servers"]["private-tool"]["enabled"])
        stream.close()
        process.terminate.assert_called_once()

    def test_missing_completion_discards_partial(self):
        process = self.process([{ "method": "item/agentMessage/delta", "params": {"itemId": "m1", "delta": "부분"}}])
        with self.assertRaises(ResponderError) as caught:
            list(CodexSubscriptionModel(executable="mock", popen=Mock(return_value=process)).stream("안녕", "답해"))
        self.assertEqual(caught.exception.code, "codex_incomplete_response")
        process.terminate.assert_called_once()

    def test_model_tool_item_is_rejected(self):
        process = self.process([{ "method": "item/started", "params": {"item": {"type": "commandExecution"}}}])
        with self.assertRaises(ResponderError) as caught:
            list(CodexSubscriptionModel(executable="mock", popen=Mock(return_value=process)).stream("안녕", "답해"))
        self.assertEqual(caught.exception.code, "unexpected_model_tool_use")
