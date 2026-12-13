"""소켓 없이 프로세스 안에서 공개 스트림(Companion.open_stream)을 검사한다.

기존 실제 HTTP SSE 검사(test_pipeline.test_sse_delivers_partial_before_model_finishes)는
그대로 남아 있고, 여기서는 같은 계약을 전송 없이 확인한다. SQLite 저장소와 SQLite 없는
저장소 양쪽에서 같은 결과여야 한다.
"""
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor

from fakes import InMemoryCase
from support import CompanionTestCase
from companion_engine.ports import Reply, TextDelta


class StreamScenarios:
    def drain(self, stream, limit=20):
        items = []
        for _ in range(limit):
            item = stream.next(timeout=0.05)
            if item is None:
                break
            items.append(item)
        return items

    def test_delta_snapshot_then_events_then_reset_after_wipe(self):
        entered, release = threading.Event(), threading.Event()
        def stream_fn(context):
            yield TextDelta("초안 하나")
            entered.set()
            self.assertTrue(release.wait(3))
            yield Reply("초안 하나")
        self.responder.stream = stream_fn
        stream = self.app.open_stream(0)
        try:
            self.assertIsNone(stream.next(timeout=0.05))          # 보낼 것이 없으면 keepalive
            self.say("스트림 입력")
            first = stream.next(timeout=0.5)
            self.assertEqual((first[0], first[2]), ("events", 1))
            with ThreadPoolExecutor(max_workers=1) as pool:
                future = pool.submit(self.app.process_next_turn)
                try:
                    self.assertTrue(entered.wait(2))
                    items = []
                    for _ in range(20):
                        item = stream.next(timeout=0.2)
                        items.append(item)
                        if item is not None and item[0] == "delta":
                            break
                    self.assertEqual(items[-1][0], "delta")        # 초안 스냅샷
                    self.assertEqual(items[-1][1]["messages"], ["초안 하나"])
                    self.assertEqual(items[-1][1]["turn_id"], "turn-1")
                finally:
                    release.set()
                self.assertEqual(future.result(timeout=3)["outcome"], "completed")
            done = self.drain(stream)
            kinds = [item[0] for item in done]
            self.assertIn("events", kinds)
            last_events = [item for item in done if item[0] == "events"][-1]
            self.assertEqual(last_events[1]["events"][-1]["type"], "reply.completed")
            self.assertEqual(stream.cursor, last_events[2])
            self.control("data.wipe", confirm="DELETE_ALL")
            self.assertEqual(stream.next(timeout=0.5), ("reset", None))
            self.assertEqual(stream.cursor, 0)
            self.assertIsNone(stream.next(timeout=0.05))
            self.say("초기화 뒤 입력")                              # 새 로그를 처음부터 읽는다
            again = stream.next(timeout=0.5)
            self.assertEqual((again[0], again[2]), ("events", 1))
        finally:
            stream.close()

    def test_cursor_ahead_resets_to_the_beginning(self):
        self.say("하나")
        stream = self.app.open_stream(99)
        try:
            self.assertEqual(stream.next(timeout=0.2), ("reset", None))
            item = stream.next(timeout=0.2)
            self.assertEqual((item[0], item[2]), ("events", 1))
        finally:
            stream.close()

    def test_delta_of_a_finished_attempt_is_filtered(self):
        self.responder.stream = lambda context: iter([TextDelta("지난 초안"), Reply("지난 초안")])
        stream = self.app.open_stream(0)
        try:
            self.say("입력")
            self.assertEqual(self.app.process_next_turn()["outcome"], "completed")
            kinds = [item[0] for item in self.drain(stream)]
            self.assertEqual(kinds, ["events"])                   # 확정된 턴의 초안은 걸러진다
        finally:
            stream.close()

    def test_volatile_queue_keeps_latest_32_and_close_unsubscribes(self):
        channel = self.app.subscribe()
        self.responder.stream = lambda context: iter(
            [TextDelta("가") for _ in range(40)] + [Reply("가" * 40)])
        self.say("많은 초안")
        self.assertEqual(self.app.process_next_turn()["outcome"], "completed")
        drained = []
        while not channel.empty():
            drained.append(channel.get_nowait())
        self.assertEqual(len(drained), 32)
        self.assertEqual(len(drained[0]["messages"][0]), 9)       # 가장 오래된 8건이 밀려났다
        self.assertEqual(len(drained[-1]["messages"][0]), 40)
        self.app.unsubscribe(channel)
        stream = self.app.open_stream(0)
        stream.close()
        stream.close()                                            # 두 번 닫아도 안전하다
        self.say("구독 해제 뒤")
        self.assertTrue(self.app.health()["ok"])

    def test_health_has_config_version(self):
        health = self.app.health()
        self.assertTrue(health["ok"])
        self.assertEqual(health["config_version"], self.app.config_version)


class StreamSqliteTest(StreamScenarios, CompanionTestCase):
    pass


class StreamInMemoryTest(StreamScenarios, InMemoryCase):
    pass


if __name__ == "__main__":
    unittest.main()
