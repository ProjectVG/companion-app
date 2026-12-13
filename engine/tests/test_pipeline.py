"""실제 모델 비용 없이 스트리밍·후처리·재시작의 동작을 검증한다."""
import json
import threading
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from support import CompanionTestCase
from companion_engine.ports import Reply, TextDelta, ModelText
from companion_engine.response import PersonaResponder, MESSAGE_BREAK
from companion_engine.server import CompanionServer
from companion_engine import affect


class PipelineTest(CompanionTestCase):
    def test_next_reply_does_not_wait_for_previous_analysis(self):
        entered, release = threading.Event(), threading.Event()
        def analyze(context, text):
            entered.set()
            self.assertTrue(release.wait(3))
            return {}
        self.analyzer.analyze = analyze
        self.say("첫 입력")
        self.app.process_next_turn()
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(self.app.process_next_analysis)
            try:
                self.assertTrue(entered.wait(1))
                self.say("다음 입력")
                self.assertEqual(self.app.process_next_turn()["outcome"], "completed")
                self.assertFalse(future.done())
            finally:
                release.set()
            self.assertEqual(future.result(timeout=2)["status"], "completed")

    def test_parallel_context_work_and_stage_measurements(self):
        barrier = threading.Barrier(2)
        original_retrieve, original_compute = self.app.memory.retrieve, affect.compute
        def retrieve(*args, **kwargs):
            barrier.wait(2)
            return original_retrieve(*args, **kwargs)
        def compute(*args, **kwargs):
            barrier.wait(2)
            return original_compute(*args, **kwargs)
        self.say("병렬 조회")
        with patch.object(self.app.memory, "retrieve", side_effect=retrieve), patch.object(affect, "compute", side_effect=compute):
            result = self.app.process_next_turn()
        self.assertEqual(result["outcome"], "completed")
        self.assertIn("memory_retrieve", result["metrics"]["context_ms"])
        self.assertIn("affect", result["metrics"]["context_ms"])
        self.assertIn("queue", result["metrics"]["stages_ms"])
        self.assertIsNone(result["metrics"]["ttft_ms"])
        self.app.process_next_analysis()
        metrics = self.app.pipeline_metrics()
        self.assertIn("postprocess", metrics["recent"][0]["stages_ms"])
        self.assertNotIn("병렬 조회", json.dumps(metrics, ensure_ascii=False))

    def test_postprocessing_queue_survives_restart(self):
        source = self.say("미안해")
        self.app.process_next_turn()
        self.analyzer.push({"appraisals": [{"kind": "apology", "source_seq": source}]})
        self.restart()
        self.assertEqual(self.app.process_next_analysis()["status"], "completed")
        self.assertEqual(len(self.app.affect.list()), 1)
        self.assertIsNone(self.app.process_next_analysis())

    def test_partial_stream_has_ttft_and_multiple_final_messages(self):
        entered, release = threading.Event(), threading.Event()
        def stream(context):
            yield TextDelta("안녕.\n<message-")
            entered.set()
            self.assertTrue(release.wait(3))
            yield TextDelta("break>\n잘 지냈어?")
            yield Reply("안녕.\n\n잘 지냈어?", {}, ["안녕.", "잘 지냈어?"])
        self.responder.stream = stream
        channel = self.app.subscribe()
        self.say("안녕")
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(self.app.process_next_turn)
            try:
                self.assertTrue(entered.wait(1))
                self.assertEqual(channel.get(timeout=1)["messages"], ["안녕."])
                self.assertFalse(any(e["type"] == "reply.completed" for e in self.app.engine.events()))
            finally:
                release.set()
            result = future.result(timeout=2)
        event = self.app.engine.events()[-1]
        self.assertEqual([m["text"] for m in event["messages"]], ["안녕.", "잘 지냈어?"])
        self.assertEqual(len({m["message_id"] for m in event["messages"]}), 2)
        self.assertIsNotNone(result["metrics"]["ttft_ms"])
        self.app.engine.redact(event["seq"])
        self.assertTrue(all(m["text"] is None for m in self.app.engine.events()[-2]["messages"]))
        self.app.unsubscribe(channel)

    def test_incomplete_stream_fails_and_preserves_retry(self):
        def stream(context):
            yield TextDelta("부분 응답")
        self.responder.stream = stream
        self.say("다시 답할 수 있어야 해")
        self.assertEqual(self.app.process_next_turn()["outcome"], "failed")
        self.assertEqual(self.app.engine.events()[-1]["type"], "turn.failed")
        self.assertEqual(self.app.handle({"v": 1, "type": "turn.retry", "turn_id": "turn-1", "failed_attempt": 1})["status"], "accepted")

    def test_sse_delivers_partial_before_model_finishes(self):
        entered, release = threading.Event(), threading.Event()
        def stream(context):
            entered.set()
            yield TextDelta("먼저 보이는 말")
            self.assertTrue(release.wait(4))
            yield Reply("먼저 보이는 말")
        self.responder.stream = stream
        server = CompanionServer(self.app, port=0)
        server.start()
        response = None
        try:
            response = urllib.request.urlopen(server.address + "/v1/events?after_seq=0", timeout=2)
            self.say("합성 입력")
            server.httpd.wake.set()
            found = False
            for _ in range(30):
                line = response.readline().decode("utf-8")
                if line.startswith("event: delta"):
                    found = True
                    break
            self.assertTrue(found)
            self.assertTrue(entered.is_set())
            self.assertFalse(any(e["type"] == "reply.completed" for e in self.app.engine.events()))
            with urllib.request.urlopen(server.address + "/v1/metrics", timeout=2) as metrics:
                self.assertEqual(metrics.status, 200)
        finally:
            release.set()
            if response:
                response.close()
            server.stop()

    def test_wipe_discards_inflight_postprocessing(self):
        entered, release = threading.Event(), threading.Event()
        def analyze(context, text):
            entered.set()
            self.assertTrue(release.wait(3))
            return {"appraisals": [{"kind": "apology", "source_seq": 1}]}
        self.analyzer.analyze = analyze
        self.say("미안해")
        self.app.process_next_turn()
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(self.app.process_next_analysis)
            try:
                self.assertTrue(entered.wait(1))
                self.control("data.wipe", confirm="DELETE_ALL")
            finally:
                release.set()
            self.assertEqual(future.result(timeout=2)["status"], "discarded")
        self.assertEqual(self.app.affect.list(), [])

    def test_persona_supports_provider_stream_and_fallback(self):
        class Model:
            name = "stream-test"
            def stream(self, text, instruction):
                yield TextDelta("왔네.")
                yield ModelText("왔네." + MESSAGE_BREAK + "잘 지냈어?")
        self.app.responder = PersonaResponder(Model())
        self.say("안녕")
        self.assertEqual(self.app.process_next_turn()["outcome"], "completed")
        self.assertEqual(len(self.app.engine.events()[-1]["messages"]), 2)


class MemoryBackgroundTest(CompanionTestCase):
    def configure_memory(self, entered, release):
        from companion_engine.memlab_adapter import MemlabMemory
        from memlab.engine import Config
        class Model:
            def request(inner, text, instruction):
                entered.set()
                if not release.wait(3):
                    raise TimeoutError()
                return ModelText('{"memories": [], "frames": [], "requests": []}')
        def factory(clock):
            return MemlabMemory(self.tmp / "memory.sqlite3", clock, "default", responder=Model(),
                                config=Config(search_mode="bm25", tokenizer="char2", rerank=False))
        self.app.close()
        self.app = self.open(memory_factory=factory)

    def test_memory_model_wait_does_not_block_next_recall(self):
        entered, release = threading.Event(), threading.Event()
        self.configure_memory(entered, release)
        self.say("나는 보리차를 좋아해")
        self.app.process_next_turn()
        with ThreadPoolExecutor(max_workers=2) as pool:
            work = pool.submit(self.app.process_next_analysis)
            try:
                self.assertTrue(entered.wait(1))
                self.say("잘 지냈어?")
                next_turn = pool.submit(self.app.process_next_turn)
                self.assertEqual(next_turn.result(timeout=1)["outcome"], "completed")
                self.assertFalse(work.done())
            finally:
                release.set()
            self.assertEqual(work.result(timeout=2)["status"], "completed")

    def test_wipe_during_memory_extraction_does_not_touch_new_database(self):
        entered, release = threading.Event(), threading.Event()
        self.configure_memory(entered, release)
        self.say("나는 보리차를 좋아해")
        self.app.process_next_turn()
        with ThreadPoolExecutor(max_workers=1) as pool:
            work = pool.submit(self.app.process_next_analysis)
            try:
                self.assertTrue(entered.wait(1))
                self.control("data.wipe", confirm="DELETE_ALL")
            finally:
                release.set()
            self.assertEqual(work.result(timeout=2)["status"], "discarded")
        self.assertEqual(self.app.memory.export()["messages"], [])

    def test_analyzer_failure_does_not_skip_memory_extraction(self):
        entered, release = threading.Event(), threading.Event()
        release.set()
        self.configure_memory(entered, release)
        self.analyzer.analyze = lambda *args: (_ for _ in ()).throw(ValueError())
        self.say("나는 보리차를 좋아해")
        self.app.process_next_turn()
        with self.assertLogs("companion_engine.runtime", level="WARNING"):
            result = self.app.process_next_analysis()
        self.assertTrue(entered.is_set())
        self.assertIn("analyzer_error", result["analysis"]["rejected"])
