"""Opus 코드 리뷰 후속 수정의 회귀 검사. 모델 호출 없이 합성 입력과 결함 주입만 쓴다.

1. 대체 검색 색인의 쓰기·검색 실패가 기억 수명 작업을 막지 않고 기본 검색으로 대체된다.
2. 답변/작업 확정 실패는 롤백 뒤 재시도 가능한 internal_error로 확정된다.
3. 기억 변경과 겹친 생성은 옛 맥락의 응답을 확정·후처리하지 않는다(interrupted).
4. redact_sources 삭제가 memlab에도 즉시 반영된다.
5. 공개 이벤트 읽기는 Companion.handle을 거치지 않는다.
"""
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from fakes import InMemoryCase
from support import CompanionTestCase
from companion_engine.ports import ModelText, RecallQuery, Reply, TextDelta

import test_memlab_search_substitute as base

try:  # vendor/memlab은 numpy가 필요하다. 없으면 memlab 검사만 건너뛴다.
    from companion_engine.memlab_adapter import MemlabMemory
    from memlab.engine import Config
    HAS_MEMLAB = True
except ImportError:
    HAS_MEMLAB = False

needs_memlab = unittest.skipUnless(HAS_MEMLAB, "numpy가 없어 vendor/memlab을 불러올 수 없음")
CONFIG = base.CONFIG
CLOCK = base.CLOCK
NOW_UTC = base.NOW_UTC
SECRET = "SECRET-본문-123"


class FaultySearch(base.SubstringSearch):
    """쓰기·검색 실패를 주입하는 대체 색인. 예외 본문에 비밀 문자열을 넣어 로그 유출을 본다."""

    def __init__(self):
        super().__init__()
        self.fail_writes = False
        self.search_mode = None     # raise | none | scalar | short | nan | inf | bool

    def _maybe_fail(self):
        if self.fail_writes:
            raise RuntimeError(SECRET)

    def upsert(self, user_id, doc_id, text):
        self._maybe_fail()
        super().upsert(user_id, doc_id, text)

    def remove(self, user_id, doc_id):
        self._maybe_fail()
        super().remove(user_id, doc_id)

    def drop_user(self, user_id):
        self._maybe_fail()
        super().drop_user(user_id)

    def search(self, user_id, query, allowed, k):
        mode = self.search_mode
        if mode is None:
            return super().search(user_id, query, allowed, k)
        self.calls.append(frozenset(allowed))
        any_id = next(iter(allowed), "x")
        if mode == "raise":
            raise RuntimeError(SECRET)
        return {"none": None, "scalar": 42, "short": [(any_id,)],
                "nan": [(any_id, float("nan"))], "inf": [(any_id, float("inf"))],
                "bool": [(any_id, True)]}[mode]


@needs_memlab
class SubstituteFailureIsolationTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.search = FaultySearch()
        self.memory = MemlabMemory(Path(self.tmp.name) / "memory.sqlite3", lambda: CLOCK,
                                   "default", responder=base.StubModel(),
                                   config=Config(**CONFIG), search=self.search)
        self.addCleanup(self.memory.close)
        self.events = [base.event(1, "나는 보리차를 좋아해")]
        self.memory.sync(self.events)
        self.memory.engine.control_by_message("edit", "event-1", ts=CLOCK,
                                              new_text="보리차를 좋아한다")
        self.query = RecallQuery(text="보리차를 좋아한다", now_utc=NOW_UTC, events=self.events)

    def cards(self, query=None):
        return str(self.memory.recall(query or self.query).cards)

    def index(self):
        return self.memory.engine.index

    def test_search_failures_fall_back_to_default_search(self):
        for mode in ("raise", "none", "scalar", "short", "nan", "inf", "bool"):
            with self.subTest(mode=mode):
                self.search.search_mode = mode
                with self.assertLogs("companion_engine.memlab", level="WARNING") as logs:
                    cards = self.cards()
                self.assertIn("보리차를 좋아한다", cards)         # 기본 검색이 대신 찾았다
                self.assertNotIn(SECRET, "\n".join(logs.output))  # 예외 본문은 로그에 없다
                self.assertFalse(self.index().degraded)           # 검색 실패는 이번 호출만 대체
        self.search.search_mode = None
        before = len(self.search.calls)
        self.cards()
        self.assertGreater(len(self.search.calls), before)        # 회복되면 대체 검색을 다시 쓴다

    def test_write_failure_does_not_stop_lifecycle_and_switches_to_default_search(self):
        self.search.fail_writes = True
        old = next(m for m in self.memory.list() if m["text"] == "보리차를 좋아한다")
        with self.assertLogs("companion_engine.memlab", level="WARNING") as logs:
            corrected = self.memory.correct(old["id"], "보리차를 싫어한다")   # upsert 실패
        self.assertNotIn(SECRET, "\n".join(logs.output))
        self.assertTrue(self.index().degraded)
        calls = len(self.search.calls)
        found = self.cards(RecallQuery("보리차를 싫어한다", NOW_UTC, self.events))
        self.assertIn("보리차를 싫어한다", found)                   # 기본 검색이 새 판을 찾는다
        self.assertEqual(len(self.search.calls), calls)           # 대체 검색은 더 부르지 않는다
        sources = self.memory.delete(corrected["id"])             # remove 실패에도 삭제 완료
        self.assertEqual(sources, [1])
        self.assertNotIn(corrected["id"], [m["id"] for m in self.memory.list()])
        self.assertNotIn("보리차를 싫어한다",
                         self.cards(RecallQuery("보리차를 싫어한다", NOW_UTC, self.events)))
        self.assertEqual(len(self.search.calls), calls)

    def test_drop_user_failure_does_not_stop_wipe(self):
        self.search.fail_writes = True
        self.memory.wipe()
        self.assertTrue(self.index().degraded)
        self.assertEqual(self.memory.export()["messages"], [])

    def test_outside_ids_are_still_filtered(self):
        self.search.extra = ["ghost-claim"]
        with self.assertLogs("companion_engine.memlab", level="WARNING"):
            self.assertNotIn("ghost-claim", self.cards())
        self.assertFalse(self.index().degraded)


class CommitFailureTest(InMemoryCase):
    def types(self):
        return [e["type"] for e in self.app.engine.events()]

    def test_commit_failure_is_persisted_as_retryable_and_can_be_retried(self):
        self.say("안녕")
        self.storage.faults["jobs_enqueue"] = RuntimeError("boom")
        result = self.app.process_next_turn()
        self.assertEqual(result["outcome"], "failed")
        self.assertEqual(result["metrics"]["failure_code"], "internal_error")
        self.assertEqual(result["analysis"], {"status": "not_required"})
        self.assertNotIn("reply.completed", self.types())
        failed = self.app.engine.events()[-1]
        self.assertEqual((failed["type"], failed["code"], failed["retryable"]),
                         ("turn.failed", "internal_error", True))
        self.assertEqual(self.storage.job_statuses(), {})        # 후처리 작업도 없다
        self.assertIsNone(self.app.process_next_analysis())
        # 프로세스 재시작 없이 재시도한다.
        receipt = self.app.handle({"v": 1, "type": "turn.retry", "turn_id": "turn-1",
                                   "failed_attempt": 1})
        self.assertEqual(receipt["status"], "accepted")
        self.assertEqual(self.turn()["outcome"], "completed")
        self.assertEqual(self.app.engine.events()[-1]["type"], "reply.completed")

    def test_failure_event_save_failure_keeps_original_error_and_restart_recovery(self):
        self.say("안녕")
        self.storage.faults["jobs_enqueue"] = RuntimeError("boom")
        with patch.object(self.app.engine, "fail_turn", side_effect=RuntimeError("again")):
            with self.assertRaises(RuntimeError) as caught:
                self.app.process_next_turn()
        self.assertEqual(str(caught.exception), "boom")
        self.assertNotIn("reply.completed", self.types())         # 롤백 + reload 유지
        self.assertNotIn("turn.failed", self.types())
        self.restart()
        last = self.app.engine.events()[-1]
        self.assertEqual((last["type"], last["code"]), ("turn.failed", "interrupted"))


class MemoryRevisionOverlapTest(InMemoryCase):
    def setUp(self):
        super().setUp()
        seq = self.say("보리차가 좋아")
        self.record = self.app.memory.add(events=self.app.engine.events(), text="보리차를 좋아한다",
                                          source_seqs=[seq])

    def archive_during(self, release_after):
        """생성이 막힌 동안 성공한 기억 변경을 겹친다."""
        with ThreadPoolExecutor(max_workers=1) as pool:
            work = pool.submit(self.app.process_next_turn)
            self.assertTrue(release_after["entered"].wait(2))
            reply = self.control("memory.archive", memory_id=self.record["id"])
            self.assertEqual(reply["type"], "memory.updated")
            release_after["release"].set()
            return work.result(timeout=3)

    def assert_interrupted_without_reply(self, result):
        self.assertEqual(result["outcome"], "failed")
        self.assertEqual(result["metrics"]["failure_code"], "interrupted")
        self.assertEqual(result["analysis"], {"status": "not_required"})
        events = self.app.engine.events()
        self.assertNotIn("reply.completed", [e["type"] for e in events])
        failed = events[-1]
        self.assertEqual((failed["type"], failed["code"], failed["retryable"]),
                         ("turn.failed", "interrupted", True))
        self.assertEqual(self.storage.job_statuses(), {})
        self.assertIsNone(self.app.process_next_analysis())

    def test_completed_reply_from_old_memory_context_is_not_committed(self):
        gates = {"entered": threading.Event(), "release": threading.Event()}

        def generate(context):
            gates["entered"].set()
            self.assertTrue(gates["release"].wait(3))
            return "오래된 응답"

        self.responder.generate = generate
        self.assert_interrupted_without_reply(self.archive_during(gates))
        # 새 맥락으로 안전하게 재시도한다.
        self.responder.generate = lambda context: "새 응답"
        self.app.handle({"v": 1, "type": "turn.retry", "turn_id": "turn-1", "failed_attempt": 1})
        retried = self.turn()
        self.assertEqual((retried["outcome"], retried["attempt"]), ("completed", 2))
        self.assertEqual(self.app.engine.events()[-1]["text"], "새 응답")

    def test_no_delta_is_published_after_memory_change(self):
        channel = self.app.subscribe()
        gates = {"entered": threading.Event(), "release": threading.Event()}

        def stream(context):
            yield TextDelta("옛")
            gates["entered"].set()
            self.assertTrue(gates["release"].wait(3))
            yield TextDelta("옛 응답")
            yield Reply("옛 응답")

        self.responder.stream = stream
        result = self.archive_during(gates)
        deltas = []
        while not channel.empty():
            deltas.append(channel.get_nowait())
        self.app.unsubscribe(channel)
        self.assertEqual([d["messages"] for d in deltas], [["옛"]])   # 변경 뒤 델타는 없다
        self.assert_interrupted_without_reply(result)


class RedactionSyncTest(InMemoryCase):
    def test_memory_sync_failure_does_not_fail_a_committed_deletion(self):
        seq = self.say("보리차가 좋아")
        record = self.app.memory.add(events=self.app.engine.events(), text="보리차를 좋아한다",
                                     source_seqs=[seq])
        with patch.object(self.memory, "prepare", side_effect=RuntimeError(SECRET)):
            with self.assertLogs("companion_engine.runtime", level="WARNING") as logs:
                deleted = self.control("memory.delete", memory_id=record["id"],
                                       redact_sources=True)
        self.assertEqual((deleted["type"], deleted["redacted_seqs"]), ("memory.deleted", [seq]))
        self.assertNotIn(SECRET, "\n".join(logs.output))
        self.assertIsNone(self.app.engine.events()[seq - 1]["text"])   # 로그 redaction은 확정


class ExportSyncTest(InMemoryCase):
    def test_export_syncs_memory_first_and_succeeds(self):
        self.say("보리차가 좋아")
        with patch.object(self.memory, "prepare", wraps=self.memory.prepare) as prepare:
            exported = self.control("data.export")
        self.assertEqual(exported["type"], "data.export")
        prepare.assert_called_once()
        self.assertEqual(len(prepare.call_args.args[0]), 1)   # 현재 이벤트 로그로 동기화

    def test_export_is_blocked_when_sync_fails_without_leaking_details(self):
        self.say("보리차가 좋아")
        with patch.object(self.memory, "prepare", side_effect=RuntimeError(SECRET)):
            with self.assertLogs("companion_engine.runtime", level="WARNING") as logs:
                result = self.control("data.export")
        self.assertEqual(result["type"], "rejected")
        self.assertEqual(result["code"], "memory_sync_failed")
        self.assertNotIn(SECRET, str(result) + "\n".join(logs.output))
        self.assertNotIn("memories", result)


class StaleDeltaInQueueTest(InMemoryCase):
    def test_queued_old_delta_is_not_sent_after_memory_change(self):
        seq = self.say("보리차가 좋아")
        record = self.app.memory.add(events=self.app.engine.events(), text="보리차를 좋아한다",
                                     source_seqs=[seq])
        gates = {"entered": threading.Event(), "release": threading.Event()}

        def stream(context):
            yield TextDelta("옛")
            gates["entered"].set()
            self.assertTrue(gates["release"].wait(3))
            yield Reply("옛 응답")

        self.responder.stream = stream
        events = self.app.open_stream(self.app.engine.last_seq)
        try:
            with ThreadPoolExecutor(max_workers=1) as pool:
                work = pool.submit(self.app.process_next_turn)
                self.assertTrue(gates["entered"].wait(2))   # 옛 델타가 이미 큐에 있다
                self.control("memory.archive", memory_id=record["id"])
                gates["release"].set()
                work.result(timeout=3)
            kinds = []
            while (item := events.next(timeout=0.05)) is not None:
                kinds.append(item[0])
            self.assertNotIn("delta", kinds)
        finally:
            events.close()

    def test_delta_payload_has_no_internal_fields_and_manual_notice_still_works(self):
        stream = self.app.open_stream(0)
        try:
            self.responder.stream = lambda context: iter([TextDelta("초안"), Reply("초안")])
            self.say("입력")
            # 진행 중인 시도의 알림을 직접 넣는다(내부 revision 정보 없음).
            self.app.engine.start_turn()
            epoch = self.app.gate.epoch
            self.app._publish({"type": "reply.delta", "turn_id": "turn-1", "attempt": 1,
                               "session_epoch": epoch, "messages": ["수동"]})
            delta = next(item for item in iter(lambda: stream.next(timeout=0.05), None)
                         if item[0] == "delta")
            self.assertEqual(set(delta[1]), {"type", "turn_id", "attempt", "session_epoch",
                                             "messages"})
        finally:
            stream.close()


@needs_memlab
class MemlabRedactionTest(CompanionTestCase):
    def setUp(self):
        super().setUp()
        self.app.close()
        self.app = self.open(memory_factory=lambda clock: MemlabMemory(
            self.tmp / "memory.sqlite3", clock, "default", responder=base.StubModel(),
            config=Config(**CONFIG)))

    def messages(self):
        return str(self.app.memory.export()["messages"])

    def test_redact_sources_removes_text_from_memlab_without_next_turn(self):
        self.say("나는 보리차를 좋아해")
        self.app.memory.prepare(self.app.engine.events())
        self.app.memory.engine.control_by_message(
            "edit", "event-1", ts=self.clock().isoformat(), new_text="보리차를 좋아한다")
        self.assertIn("보리차를 좋아해", self.messages())            # 사전 조건
        memory_id = next(m["id"] for m in self.control("memory.list")["memories"]
                         if m["text"] == "보리차를 좋아한다")
        deleted = self.control("memory.delete", memory_id=memory_id, redact_sources=True)
        self.assertEqual(deleted["redacted_seqs"], [1])
        self.assertNotIn("보리차를 좋아해", self.messages())          # 다음 턴 없이 export에서 사라진다


class StreamPageReadTest(CompanionTestCase):
    def test_public_event_read_does_not_use_companion_handle(self):
        self.say("안녕")
        with patch.object(self.app, "handle", side_effect=AssertionError("must not be used")):
            read = self.app.read_stream_page(0, None)
        self.assertEqual(read["page"]["type"], "events.page")
        self.assertEqual(read["page"]["last_seq"], 1)
        self.assertFalse(read["reset"])


if __name__ == "__main__":
    unittest.main()
