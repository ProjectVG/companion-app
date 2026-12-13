import json
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from companion_engine.analysis import GeminiAnalyzer
from companion_engine.character import default_character
from companion_engine.gemini import DEFAULT_MODEL, Usage
from companion_engine.model import GeminiResponder


class AnalysisIntegrationTest(TestCase):
    def test_only_grounded_user_event_is_accepted(self):
        responder = Mock()
        responder.request.return_value = SimpleNamespace(text=json.dumps({"appraisals": [
            {"kind": "apology", "source_seq": 1, "quote": "미안해"},
            {"kind": "promise_kept", "source_seq": 2, "quote": "약속 지켰어"},
            {"kind": "care_received", "source_seq": 1, "quote": "고마워"}]}))
        result = GeminiAnalyzer(responder).analyze(
            {"inputs": {"carried_over": [], "reply_to": [{"seq": 1, "text": "미안해"}]},
             "scene": None}, "괜찮아")
        self.assertEqual(result["appraisals"], [{"kind": "apology", "source_seq": 1}])

    def test_persona_history_and_current_input_reach_model(self):
        client = Mock(model=DEFAULT_MODEL)
        client.generate.return_value = SimpleNamespace(
            text="왔네.", usage=Usage(100, 20, 120), finish_reason="STOP")
        responder = GeminiResponder(Mock(), client=client)
        reply = responder.generate({
            "mode": "reply", "character": default_character(),
            "time": {"now": "2026-12-02T10:00:00+09:00"},
            "transcript": [{"type": "input.accepted", "text": "안녕"},
                           {"type": "reply.completed", "text": "왔네."}],
            "inputs": {"carried_over": [], "reply_to": [{"text": "오늘은 어때?"}]},
            "memories": [], "affect": {}, "instructions": []})
        self.assertEqual(reply.text, "왔네.")
        messages = client.generate.call_args.args[0]
        self.assertEqual([message["role"] for message in messages], ["user", "model", "user"])
        self.assertEqual(messages[-1]["text"], "오늘은 어때?")
        self.assertIn("서하", client.generate.call_args.kwargs["system_instruction"])


    def test_fenced_analysis_is_accepted(self):
        responder = Mock()
        responder.request.return_value = SimpleNamespace(
            text=chr(10).join(["```json", '{"appraisals": []}', "```"]))
        result = GeminiAnalyzer(responder).analyze(
            {"inputs": {"carried_over": [], "reply_to": []}, "scene": None}, "")
        self.assertEqual(result, {"appraisals": []})
