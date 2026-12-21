"""M1 마무리 E: 검색 모델 예열과 엔진 오버헤드(m1-closeout-design 검증 표).

E-2의 실제 로컬 모델 측정표는 engine/eval/overhead.py로 만든다. 여기서는 모델 다운로드
없이 도는 bm25 구성으로 오버헤드 상한만 확인한다.
"""
import json
import statistics
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from urllib.request import urlopen

from support import CompanionTestCase
from companion_engine.ports import ModelText, TextDelta
from companion_engine.response import PersonaResponder
from companion_engine.server import CompanionServer
from test_m1_memory_reappearance import HAS_MEMLAB, needs_memlab

if HAS_MEMLAB:
    from companion_engine.memlab_adapter import MemlabMemory
    from memlab.engine import Config


class InstantModel:
    name = "instant-mock"

    def stream(self, chat, instruction):
        yield TextDelta("응.")
        yield ModelText("응.", {})


class WarmupTest(CompanionTestCase):
    def test_e1_health_and_first_turn_report_warmup_separately(self):
        release = threading.Event()
        server = CompanionServer(self.app, port=0, tick_seconds=3600)
        self.app.start_warmup(lambda: release.wait(5))

        def health():
            with urlopen(server.address + "/v1/health", timeout=3) as response:
                return json.load(response)

        serving = threading.Thread(target=server.httpd.serve_forever, daemon=True)
        serving.start()
        try:
            self.assertFalse(health()["memory_ready"])
            self.say("안녕")
            with ThreadPoolExecutor(max_workers=1) as pool:
                turn = pool.submit(self.app.process_next_turn)
                time.sleep(0.3)
                self.assertFalse(turn.done())        # 첫 턴은 예열을 기다린다.
                release.set()
                result = turn.result(timeout=3)
            self.assertTrue(health()["memory_ready"])
        finally:
            release.set()
            server.httpd.shutdown()
            server.httpd.server_close()
        stages = result["metrics"]["stages_ms"]
        # 느린 러너에서는 턴 스레드가 늦게 시작해 기다린 시간이 0.3초보다 짧을 수 있어, 기다림이 따로 잡혔는지만 본다.
        self.assertGreater(stages["warmup"], 0)
        self.assertLess(stages["context"], 250)
        self.assertLess(stages["response_total"] - stages["queue"], 250)
        self.say("다시")
        self.assertNotIn("warmup", self.app.process_next_turn()["metrics"]["stages_ms"])

    def test_e1_failed_warmup_does_not_block_turns(self):
        def fail():
            raise RuntimeError("비밀 경로")

        with self.assertLogs("companion_engine.runtime", "WARNING") as logs:
            self.app.start_warmup(fail)
            self.say("안녕")
            self.assertEqual(self.app.process_next_turn()["outcome"], "completed")
        self.assertNotIn("비밀", "".join(logs.output))
        self.assertFalse(self.app.health()["memory_ready"])


@needs_memlab
class OverheadTest(CompanionTestCase):
    def test_e2_overhead_before_first_output_stays_under_half_a_second(self):
        self.app.close()
        config = Config(search_mode="bm25", tokenizer="char2", rerank=False)
        path = self.tmp / "memory.sqlite3"
        self.app = self.open(
            responder=PersonaResponder(InstantModel()), analyzer=None,
            memory_factory=lambda clock: MemlabMemory(path, clock, "default",
                                                      responder=None, config=config))
        samples = []
        for number in range(20):
            self.say(f"{number}번째 이야기야. 오늘 산책을 다녀왔어.")
            samples.append(self.app.process_next_turn()["metrics"]["ttft_ms"])
        self.assertLess(statistics.median(samples), 500)


if __name__ == "__main__":
    unittest.main()
