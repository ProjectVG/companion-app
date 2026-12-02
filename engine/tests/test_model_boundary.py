"""공급자 SDK나 예산 속성이 없는 모델로 비즈니스 경로의 교체 가능성을 확인한다."""
import tempfile
from pathlib import Path
from unittest import TestCase
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from companion_engine.ports import ModelText
from companion_engine.response import PersonaResponder
from companion_engine.runtime import Companion


class SubscriptionModel:
    name = "subscription-test"

    def request(self, text, instruction):
        assert all(message["role"] in ("user", "assistant") for message in text)
        return ModelText("왔네.", {"subscription_requests": 1})


class ApiModel:
    name = "api-test"

    def request(self, text, instruction):
        assert all(message["role"] in ("user", "assistant") for message in text)
        return ModelText("왔네.", {"tokens": 10, "cost_usd": "0.001"})


class ModelBoundaryTest(TestCase):
    def test_same_business_flow_accepts_subscription_and_api_models(self):
        for model in (SubscriptionModel(), ApiModel()):
            with self.subTest(model=model.name), tempfile.TemporaryDirectory() as directory:
                app = Companion(Path(directory) / "data.sqlite3",
                                responder=PersonaResponder(model))
                try:
                    receipt = app.handle({"v": 1, "type": "input.submit",
                                          "message_id": "m1", "text": "안녕"})
                    result = app.process_next_turn()
                    self.assertEqual(receipt["type"], "input.receipt")
                    self.assertEqual(result["outcome"], "completed")
                    self.assertIn(model.name, app.config_version)
                    self.assertEqual(app.engine.events()[-1]["text"], "왔네.")
                finally:
                    app.close()
