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
