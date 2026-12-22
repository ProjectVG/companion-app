"""파이프라인 결함 수정의 회귀 검사. 모델 호출 없이 합성 입력만 사용한다."""
import io
import json
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import Mock

from support import CompanionTestCase
from companion_engine.codex_subscription import CodexSubscriptionModel
from companion_engine.ports import ModelText, Reply, ResponderError, TextDelta
from companion_engine.response import (PersonaResponder, limit_messages,
                                       reply_messages, split_messages)
from companion_engine.runtime import Companion

try:  # vendor/memlab은 numpy가 필요하다. 없으면 memlab 연동 검사만 건너뛴다.
    from companion_engine.memlab_adapter import MemlabMemory
    from memlab.engine import Config
    HAS_MEMLAB = True
except ImportError:
    HAS_MEMLAB = False

needs_memlab = unittest.skipUnless(HAS_MEMLAB, "numpy가 없어 vendor/memlab을 불러올 수 없음")
CONFIG = dict(search_mode="bm25", tokenizer="char2", rerank=False)


def event(seq, text, kind="input.accepted"):
    return {"seq": seq, "type": kind, "at": "2026-12-02T10:00:%02d+09:00" % seq, "text": text}


@needs_memlab
class MemlabSyncTest(unittest.TestCase):
    def memory(self, directory):
        return MemlabMemory(Path(directory) / "memory.sqlite3", lambda: "2026-12-02T10:00:00+09:00",
                            "default", responder=None, config=Config(**CONFIG))

    def test_truncated_or_repeated_sync_keeps_latest_scene(self):
        events = [event(1, "롤플레이 하자. 나는 승무원이야."), event(2, "롤플 끝"),
                  event(3, "상황극 하자. 이번엔 탐정이야.")]
        with tempfile.TemporaryDirectory() as directory:
            memory = self.memory(directory)
            try:
                memory.sync(events)
                latest = memory.active_scene()
                self.assertEqual(latest["id"], "auto-event-3")
                memory.sync(events[:2])   # 이전 턴의 잘린 로그
                memory.sync(events[:1])
                memory.sync(events)
                self.assertEqual(memory.active_scene(), latest)
                self.assertEqual(len(memory.export()["messages"]), 3)
            finally:
                memory.close()

    def test_redaction_is_applied_once_and_never_restored(self):
        events = [event(1, "내 비밀 이름은 하늘이야."), event(2, "알았어.", "reply.completed")]
        with tempfile.TemporaryDirectory() as directory:
            memory = self.memory(directory)
            try:
                memory.sync(events)
                memory.sync([{**events[0], "text": None, "redacted": True}, events[1]])
                self.assertNotIn("하늘", str(memory.export()["messages"]))
                # 원문이 남은 오래된 로그로 다시 sync해도 되살아나지 않는다.
                memory.sync(events)
                self.assertNotIn("하늘", str(memory.export()["messages"]))
                stored = memory.store.message("event-1")
                self.assertEqual(stored["processed"], 1)   # 지워진 원문은 추출 대기열에서 빠진다
                self.assertEqual(stored["redacted"], 1)
                memory.sync([{**events[0], "text": None, "redacted": True}])
                self.assertEqual(memory.store.message("event-1")["redacted"], 1)
            finally:
                memory.close()


class MessageSplitTest(CompanionTestCase):
    def test_delimiter_forms_and_hidden_fragments(self):
        for text in ("가<message-break>나", "가\n<message-break>\n나", "가 <message-break>\n나",
                     "가<message-break><message-break>나", "<message-break>가<message-break>나<message-break>"):
            self.assertEqual(split_messages(text), ["가", "나"], text)
        self.assertEqual(split_messages("한 줄\n다음 줄"), ["한 줄\n다음 줄"])
        self.assertEqual(split_messages("<message-break>"), [])
        with self.assertRaises(ResponderError):
            reply_messages("  <message-break> ")

    def test_incomplete_tag_prefix_is_hidden_on_screen(self):
        for tail in ("<", "<mess", "<message-break"):
            self.assertEqual(split_messages("안녕." + tail, partial=True), ["안녕."], tail)
        self.assertEqual(split_messages("안녕.<message-break>", partial=True), ["안녕."])
        self.assertEqual(split_messages("", partial=True), [])
        self.assertEqual(split_messages("안녕.<message-break>잘", partial=True), ["안녕.", "잘"])
        # 화면용과 확정용은 같은 구현이다.
        for text in ("가<message-break>나<message-break>다<message-break>라<message-break>마", "가\n나"):
            self.assertEqual(Companion._partial_messages(text), split_messages(text, partial=True))

    def test_five_or_more_pieces_merge_into_fourth(self):
        parts = split_messages("<message-break>".join("12345678"[:6]))
        self.assertEqual(parts, ["1", "2", "3", "4\n\n5\n\n6"])
        self.assertEqual(limit_messages(["a", "b"]), ["a", "b"])
        self.assertEqual(len(reply_messages("a<message-break>b<message-break>c<message-break>d<message-break>e")), 4)

    def test_turn_completes_with_five_messages_and_screen_shows_four(self):
        channel = self.app.subscribe()
        def stream(context):
            yield TextDelta("1<message-break>2<message-break>3<message-break>4<message-break>5")
            yield Reply("1\n\n2\n\n3\n\n4\n\n5", {}, ["1", "2", "3", "4", "5"])
        self.responder.stream = stream
        self.say("안녕")
        self.assertEqual(self.app.process_next_turn()["outcome"], "completed")
        self.assertEqual(channel.get(timeout=1)["messages"], ["1", "2", "3", "4\n\n5"])
        done = self.app.engine.events()[-1]
        self.assertEqual([m["text"] for m in done["messages"]], ["1", "2", "3", "4\n\n5"])
        self.app.unsubscribe(channel)

    def test_persona_responder_merges_provider_result_with_many_pieces(self):
        class Model:
            name = "many"
            def stream(self, text, instruction):
                yield ModelText("a<message-break>b<message-break>c<message-break>d<message-break>e<message-break>f")
        result = PersonaResponder(Model()).generate({
            "mode": "reply", "transcript": [], "memories": [], "affect": {}, "instructions": [],
            "time": {"now": "2026-12-02T10:00:00+09:00"},
            "inputs": {"carried_over": [], "reply_to": [{"text": "안녕"}]},
            "character": self.app.character})
        self.assertEqual(result.messages, ["a", "b", "c", "d\n\ne\n\nf"])


def memlab_factory(path, model=None):
    class Model:
        def request(inner, text, instruction):
            return ModelText('{"memories": [], "frames": [], "requests": []}')
    def factory(clock):
        return MemlabMemory(path, clock, "default", responder=model or Model(), config=Config(**CONFIG))
    return factory


class RevisionTest(CompanionTestCase):
    def remember(self, seq):
        return self.app.memory.add(text="보리차를 좋아한다", kind="stated", scope="user",
                                   source_seqs=[seq], events=self.app.engine.events())

    def blocked_analysis(self, on_first, results=None):
        calls, entered, release = [], threading.Event(), threading.Event()
        def analyze(context, text):
            calls.append(context["inputs"])
            if len(calls) == 1:
                entered.set()
                self.assertTrue(release.wait(15))
                on_first()
            return (results or (lambda: {}))()
        self.analyzer.analyze = analyze
        return calls, entered, release

    def test_only_successful_memory_changes_bump_revision(self):
        seq = self.say("보리차가 좋아")
        memory = self.remember(seq)
        self.assertEqual(self.control("memory.archive", memory_id="없음")["type"], "rejected")
        self.assertEqual(self.control("memory.delete", memory_id=memory["id"], redact_sources="x")["type"], "rejected")
        self.assertEqual(self.control("data.wipe", confirm="no")["type"], "rejected")
        self.assertEqual(self.app._memory_revision, 0)
        self.assertEqual(self.control("memory.archive", memory_id=memory["id"])["type"], "memory.updated")
        self.assertEqual(self.app._memory_revision, 1)

    def test_rejected_control_does_not_requeue_inflight_analysis(self):
        self.say("보리차가 좋아")
        self.app.process_next_turn()
        calls, entered, release = self.blocked_analysis(
            lambda: None, lambda: {"appraisals": [{"kind": "apology", "source_seq": 1}]})
        with ThreadPoolExecutor(max_workers=1) as pool:
            work = pool.submit(self.app.process_next_analysis)
            self.assertTrue(entered.wait(1))
            self.assertEqual(self.control("memory.archive", memory_id="없음")["type"], "rejected")
            release.set()
            self.assertEqual(work.result(timeout=3)["status"], "completed")
        self.assertEqual(len(self.app.affect.list()), 1)

    def test_revision_conflict_waits_again_and_applies_events_once(self):
        seq = self.say("미안해, 보리차 마실래?")
        memory = self.remember(seq)
        self.app.process_next_turn()
        calls, entered, release = self.blocked_analysis(
            lambda: None, lambda: {"appraisals": [{"kind": "apology", "source_seq": seq}]})
        with ThreadPoolExecutor(max_workers=1) as pool:
            work = pool.submit(self.app.process_next_analysis)
            self.assertTrue(entered.wait(1))
            self.control("memory.archive", memory_id=memory["id"])   # 겹친 성공 변경
            release.set()
            first = work.result(timeout=3)
        self.assertEqual(first["status"], "retry")
        self.assertEqual(self.app.db.execute("SELECT status FROM analysis_jobs")[0][0], "pending")
        self.assertEqual(self.app.affect.list(), [])      # 첫 시도는 아무것도 반영하지 않았다
        second = self.app.process_next_analysis()
        self.assertEqual(second["status"], "completed")
        self.assertEqual(len(self.app.affect.list()), 1)  # 감정 사건은 한 번만
        self.assertEqual(len(calls), 2)
        self.assertIsNone(self.app.process_next_analysis())

    def test_conflict_retries_are_limited_to_three(self):
        seq = self.say("보리차가 좋아")
        memory = self.remember(seq)
        self.app.process_next_turn()
        flip = {"archived": False}
        def analyze(context, text):
            flip["archived"] = not flip["archived"]
            self.control("memory.archive" if flip["archived"] else "memory.restore", memory_id=memory["id"])
            return {"appraisals": [{"kind": "apology", "source_seq": seq}]}
        self.analyzer.analyze = analyze
        statuses = [self.app.process_next_analysis() for _ in range(4)]
        self.assertEqual([s["status"] for s in statuses], ["retry", "retry", "retry", "failed"])
        self.assertIn("stale_memory_revision", statuses[-1]["analysis"]["rejected"])
        self.assertEqual(self.app.db.execute("SELECT status FROM analysis_jobs")[0][0], "failed")
        self.assertEqual(self.app.affect.list(), [])
        self.assertIsNone(self.app.process_next_analysis())

    def test_retry_rereads_source_and_skips_deleted_text(self):
        seq = self.say("미안해, 보리차 마실래?")
        memory = self.remember(seq)
        self.app.process_next_turn()
        calls, entered, release = self.blocked_analysis(
            lambda: None, lambda: {"appraisals": [{"kind": "apology", "source_seq": seq}]})
        with ThreadPoolExecutor(max_workers=1) as pool:
            work = pool.submit(self.app.process_next_analysis)
            self.assertTrue(entered.wait(1))
            deleted = self.control("memory.delete", memory_id=memory["id"], redact_sources=True)
            reply = next(e["seq"] for e in self.app.engine.events() if e["type"] == "reply.completed")
            self.assertEqual(deleted["redacted_seqs"], [seq, reply])   # 원문과 그 직접 답변
            release.set()
            self.assertEqual(work.result(timeout=3)["status"], "retry")
        retried = self.app.process_next_analysis()
        self.assertEqual(retried["status"], "completed")
        self.assertEqual(len(calls), 1)               # 지워진 원문으로 분석기를 다시 부르지 않는다
        self.assertEqual(self.app.affect.list(), [])

    def test_late_result_with_redacted_source_is_rejected(self):
        seq = self.say("미안해")
        self.app.process_next_turn()
        def analyze(context, text):
            self.app.engine.redact(seq)        # 분석 중에 원문이 지워졌다
            return {"appraisals": [{"kind": "apology", "source_seq": seq}]}
        self.analyzer.analyze = analyze
        result = self.app.process_next_analysis()
        self.assertEqual(result["status"], "failed")
        self.assertIn("source_redacted", result["analysis"]["rejected"])
        self.assertEqual(self.app.affect.list(), [])

    def test_wipe_during_waiting_discards_instead_of_retrying(self):
        self.say("미안해")
        self.app.process_next_turn()
        calls, entered, release = self.blocked_analysis(
            lambda: None, lambda: {"appraisals": [{"kind": "apology", "source_seq": 1}]})
        with ThreadPoolExecutor(max_workers=1) as pool:
            work = pool.submit(self.app.process_next_analysis)
            self.assertTrue(entered.wait(1))
            self.control("data.wipe", confirm="DELETE_ALL")
            release.set()
            self.assertEqual(work.result(timeout=3)["status"], "discarded")
        self.assertEqual(self.app.affect.list(), [])
        self.assertIsNone(self.app.process_next_analysis())
        self.assertEqual(self.app._analysis_retries, {})


@needs_memlab
class MemoryLockTest(CompanionTestCase):
    def setUp(self):
        super().setUp()
        self.app.close()
        self.app = self.open(memory_factory=memlab_factory(self.tmp / "memory.sqlite3"))

    def hold_memory_lock(self):
        acquired, release = threading.Event(), threading.Event()
        def hold():
            with self.app.memory_lock:
                acquired.set()
                release.wait(5)
        thread = threading.Thread(target=hold, daemon=True)
        thread.start()
        self.assertTrue(acquired.wait(1))
        return thread, release

    def test_pending_control_does_not_block_events_or_input(self):
        thread, release = self.hold_memory_lock()
        try:
            with ThreadPoolExecutor(max_workers=3) as pool:
                control = pool.submit(self.control, "memory.list")
                time.sleep(0.2)
                self.assertFalse(control.done())
                read = pool.submit(self.app.handle, {"v": 1, "type": "events.read", "after_seq": 0})
                self.assertEqual(read.result(timeout=1)["type"], "events.page")
                receipt = pool.submit(self.app.handle, {
                    "v": 1, "type": "input.submit", "message_id": "m-wait", "text": "기억 대기 중 입력"})
                self.assertEqual(receipt.result(timeout=1)["status"], "accepted")
                self.assertFalse(control.done())
                release.set()
                self.assertEqual(control.result(timeout=3)["type"], "memory.list")
        finally:
            release.set()
            thread.join(2)

    def test_tick_waiting_for_memory_does_not_hold_global_lock(self):
        thread, release = self.hold_memory_lock()
        try:
            with ThreadPoolExecutor(max_workers=2) as pool:
                tick = pool.submit(self.app.tick)
                time.sleep(0.2)
                read = pool.submit(self.app.handle, {"v": 1, "type": "events.read", "after_seq": 0})
                self.assertEqual(read.result(timeout=0.5)["type"], "events.page")
                self.assertFalse(tick.result(timeout=4)["sent"])
        finally:
            release.set()
            thread.join(2)

    def test_close_waits_in_the_same_order_without_deadlock(self):
        thread, release = self.hold_memory_lock()
        with ThreadPoolExecutor(max_workers=2) as pool:
            closing = pool.submit(self.app.close)
            time.sleep(0.2)
            read = pool.submit(self.app.handle, {"v": 1, "type": "events.read", "after_seq": 0})
            self.assertEqual(read.result(timeout=0.5)["type"], "events.page")
            release.set()
            closing.result(timeout=3)
        thread.join(2)
        self.app = self.open()    # tearDown이 닫을 수 있는 인스턴스를 둔다


class LateProactiveTest(CompanionTestCase):
    def prepare(self):
        source = self.say("발표 끝나면 물어봐 줘.")
        self.turn()
        item = self.app.schedule.add("promise", self.clock().isoformat(), source,
                                     "발표가 어땠는지 묻기", self.app.engine.events())
        return item

    def run_tick_while(self, change):
        entered, release = threading.Event(), threading.Event()
        def generate(context):
            entered.set()
            self.assertTrue(release.wait(15))
            return "늦은 선제 메시지"
        self.responder.generate = generate
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(self.app.tick)
            self.assertTrue(entered.wait(10))
            change()
            release.set()
            return future.result(timeout=15)

    def sent(self):
        return [e for e in self.app.engine.events() if e["type"] == "proactive.sent"]

    def test_setting_change_during_generation_prevents_send(self):
        self.prepare()
        def change():
            reply = self.control("settings.update", changes={"proactive": {"max_per_day": 0}})
            self.assertEqual(reply["type"], "settings.state", reply)
        result = self.run_tick_while(change)
        self.assertEqual(result, {"sent": False, "reason": "policy_changed"})
        self.assertEqual(self.sent(), [])

    def test_disabled_during_generation_prevents_send(self):
        self.prepare()
        result = self.run_tick_while(lambda: self.control(
            "settings.update", changes={"proactive": {"enabled": False}}))
        self.assertEqual(result, {"sent": False, "reason": "policy_changed"})
        self.assertEqual(self.sent(), [])

    def test_candidate_no_longer_pending_prevents_send(self):
        item = self.prepare()
        result = self.run_tick_while(lambda: self.app.schedule.set_status(item["id"], "cancelled"))
        self.assertEqual(result, {"sent": False, "reason": "stale_candidate"})
        self.assertEqual(self.sent(), [])

    def test_wipe_during_generation_prevents_send(self):
        self.prepare()
        result = self.run_tick_while(lambda: self.control("data.wipe", confirm="DELETE_ALL"))
        self.assertEqual(result, {"sent": False, "reason": "stale_session"})
        self.assertEqual(self.sent(), [])

    def test_unchanged_candidate_is_still_sent(self):
        self.prepare()
        self.assertTrue(self.run_tick_while(lambda: None)["sent"])


class FailedModelMetricsTest(CompanionTestCase):
    def failing_stream(self, context):
        yield TextDelta("부분")
        error = ResponderError("codex_incomplete_response")
        error.usage = {"billing": "chatgpt_subscription", "requests": 1,
                       "timings_ms": {"initialize": 20.0, "setup": 120.0, "first_delta": 200.0, "failed": 300.0}}
        raise error

    def test_failed_request_keeps_connect_and_first_output_split(self):
        self.responder.stream = self.failing_stream
        self.say("실패 입력 원문")
        result = self.app.process_next_turn()
        self.assertEqual(result["outcome"], "failed")
        timings = result["metrics"]["model_timings_ms"]
        self.assertEqual(timings, {"connect_ready": 120.0, "first_delta": 200.0, "first_output_after_ready": 80.0})
        self.assertIsNotNone(result["metrics"]["ttft_ms"])
        metrics = self.app.pipeline_metrics()
        self.assertEqual(metrics["summary"]["model_connect_ready"]["p50_ms"], 120.0)
        self.assertEqual(metrics["summary"]["model_first_output_after_ready"]["p50_ms"], 80.0)
        self.assertNotIn("ttft", metrics["summary"])      # 실패 턴은 완료 지표에 섞지 않는다
        self.assertNotIn("실패 입력 원문", json.dumps(metrics, ensure_ascii=False))

    def test_codex_adapter_attaches_reached_stages_on_failure(self):
        events = [{"id": 1, "result": {}}, {"id": 2, "result": {"account": {"type": "chatgpt"}}},
                  {"id": 5, "result": {"config": {}}}, {"id": 3, "result": {"thread": {"id": "t"}}},
                  {"method": "item/agentMessage/delta", "params": {"itemId": "m", "delta": "부분"}}]
        process = Mock()
        process.stdin = io.StringIO()
        process.stdout = io.StringIO("".join(json.dumps(e) + "\n" for e in events))
        process.poll.return_value = None
        model = CodexSubscriptionModel(executable="mock", popen=Mock(return_value=process))
        with self.assertRaises(ResponderError) as caught:
            list(model.stream("안녕", "답해"))
        timings = caught.exception.usage["timings_ms"]
        self.assertTrue({"initialize", "setup", "first_delta", "failed"} <= set(timings))
        self.assertLessEqual(timings["setup"], timings["first_delta"])
        self.assertNotIn("부분", json.dumps(caught.exception.usage))

    def test_failure_before_connection_has_no_timings_but_still_records_turn(self):
        self.responder.fail_with = ResponderError("model_unavailable")
        self.say("입력")
        result = self.app.process_next_turn()
        self.assertEqual(result["metrics"]["model_timings_ms"], {})

    def test_turn_start_records_whether_postprocessing_was_running(self):
        entered, release = threading.Event(), threading.Event()
        def analyze(context, text):
            entered.set()
            self.assertTrue(release.wait(15))
            return {}
        self.analyzer.analyze = analyze
        self.say("첫 입력")
        first = self.app.process_next_turn()
        self.assertFalse(first["metrics"]["analysis_active_at_start"])
        with ThreadPoolExecutor(max_workers=1) as pool:
            work = pool.submit(self.app.process_next_analysis)
            self.assertTrue(entered.wait(1))
            self.say("둘째 입력")
            second = self.app.process_next_turn()
            release.set()
            work.result(timeout=3)
        self.assertTrue(second["metrics"]["analysis_active_at_start"])

    def test_postprocess_update_keeps_recent_turn_order(self):
        self.say("첫 입력")
        self.app.process_next_turn()
        self.say("둘째 입력")
        self.app.process_next_turn()
        order = lambda: [row[0] for row in self.app.db.execute(
            "SELECT turn_id FROM turn_metrics ORDER BY rowid DESC")]
        before = order()
        self.assertEqual(self.app.process_next_analysis()["status"], "completed")   # 첫 턴 후처리
        self.assertEqual(order(), before)
        recent = self.app.pipeline_metrics()["recent"]
        self.assertNotIn("postprocess", recent[0]["stages_ms"])   # 최신(둘째) 턴은 아직 후처리 전
        self.assertIn("postprocess", recent[1]["stages_ms"])


if __name__ == "__main__":
    unittest.main()
