import json
from types import SimpleNamespace
from unittest.mock import Mock
from test_memlab_integration import unittest
from companion_engine.memlab_adapter import ModelBridge
from companion_engine.runtime import ResponderError
from memlab.llm import LLMUnavailable


class ModelBridgeTest(unittest.TestCase):
    def test_original_schema_is_forwarded(self):
        responder = Mock()
        responder.request.return_value = SimpleNamespace(text='{"memories": []}')
        bridge = ModelBridge(responder)
        result = bridge.call_json(purpose="extract", prompt_version="test",
                                  system="extract", payload={"source": "synthetic"},
                                  schema={"required": ["memories"]})
        self.assertEqual(result, {"memories": []})
        payload, instruction = responder.request.call_args.args
        self.assertEqual(json.loads(payload), {"source": "synthetic"})
        self.assertIn('"memories"', instruction)

    def test_failure_preserves_only_classification(self):
        responder = Mock()
        responder.request.side_effect = ResponderError("timeout")
        bridge = ModelBridge(responder)
        with self.assertRaises(LLMUnavailable):
            bridge.call_json(purpose="extract", prompt_version="test",
                             system="extract", payload={})
        self.assertEqual(bridge.last_error, "timeout")


    def test_markdown_json_fence_is_accepted(self):
        responder = Mock()
        responder.request.return_value = SimpleNamespace(
            text=chr(10).join(["```json", '{"memories": []}', "```"]))
        bridge = ModelBridge(responder)
        result = bridge.call_json(purpose="extract", prompt_version="test",
                                  system="extract", payload={})
        self.assertEqual(result, {"memories": []})
