"""기억·저장소 경계를 완전히 다른 구현으로 바꿔 끼워도 Companion이 같은 일을 하는지 검증한다.

- SQLite 없음: InMemoryStorage(dict). InMemoryCase가 sqlite3.connect를 막으므로 한 번이라도
  SQLite가 열리면 실패한다.
- memlab 없음: KeywordMemory(부분 문자열 검색)와 NativeMemory(검색만 교체).
- 모델 호출 없음: ScriptedResponder·ScriptedAnalyzer. 네트워크 접근 없음.

memlab 구성의 같은 경계 동작(양보·wipe 폐기·분석기 실패)은 test_pipeline.MemoryBackgroundTest가
memlab으로 확인하고, 여기서는 같은 시나리오를 KeywordMemory로 반복한다.
"""
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from fakes import InMemoryCase, InMemoryStorage, KeywordMemory
from support import CompanionTestCase
from companion_engine.memory import MemoryStore
from companion_engine.native_memory import NativeMemory
from companion_engine.ports import RecallQuery
from companion_engine.runtime import Companion
from companion_engine.scenes import Scenes
from companion_engine.storage import SqliteStorage
from companion_engine.store import Database

NOW = "2026-12-02T01:00:00+00:00"


def remember_analysis(seq):
    return {"memories": [{"text": "보리차를 좋아한다", "kind": "stated",
                          "scope": "user", "source_seqs": [seq]}]}


class StorageContractScenarios:
    """저장소·기억 구현과 무관한 시나리오. 믹스인이며 InMemoryCase 하위 클래스가 쓴다."""

    def recalled_texts(self):
        return [m["text"] for m in self.responder.last["memories"]]

    def test_turn_postprocess_and_next_turn_recall(self):
        seq = self.say("나는 보리차를 좋아해")
        self.assertEqual(self.app.process_next_turn()["outcome"], "completed")
        self.analyzer.push(remember_analysis(seq))
        self.assertEqual(self.app.process_next_analysis()["status"], "completed")
        self.assertEqual(len(self.memory.records), 1)
        self.say("보리차 마실래?")
        self.assertEqual(self.app.process_next_turn()["outcome"], "completed")
        self.assertTrue(any("보리차" in text for text in self.recalled_texts()))
        self.assertTrue(self.memory.recall_queries)   # 회상은 RecallQuery 경계를 지났다

    def test_running_job_recovers_after_restart(self):
        self.say("재시작 전 입력")
        self.assertEqual(self.app.process_next_turn()["outcome"], "completed")
        self.assertIsNotNone(self.storage.jobs_claim_next())      # 후처리 중 종료를 흉내 낸다
        self.assertEqual(set(self.storage.job_statuses().values()), {"running"})
        self.restart()
        self.assertEqual(set(self.storage.job_statuses().values()), {"pending"})
        self.assertEqual(self.app.process_next_analysis()["status"], "completed")
        self.assertIsNone(self.app.process_next_analysis())

    def test_wipe_returns_to_empty_and_stays_usable(self):
        seq = self.say("지울 대화")
        self.analyzer.push(remember_analysis(seq))
        self.turn()
        self.assertEqual(len(self.memory.records), 1)             # 지울 기억이 실제로 있었다
        self.assertEqual(self.control("data.wipe", confirm="DELETE_ALL")["type"], "data.wiped")
        self.assertEqual(self.app.engine.events(), [])
        self.assertEqual(self.storage.job_statuses(), {})
        self.assertEqual(self.memory.records, [])
        self.assertEqual(self.app.pipeline_metrics()["recent"], [])
        self.assertFalse(self.db_path.exists())                   # 파일을 만든 적이 없다
        self.say("초기화 뒤 새 입력")
        self.assertEqual(self.turn()["outcome"], "completed")

    def test_settings_and_metrics_survive_restart(self):
        self.control("settings.update", changes={"telemetry": {"enabled": True}})
        self.say("지표 입력")
        self.turn()
        self.restart()
        self.assertTrue(self.control("settings.get")["telemetry"]["enabled"])
        recent = self.app.pipeline_metrics()["recent"]
        self.assertEqual(len(recent), 1)
        self.assertIn("postprocess", recent[0]["stages_ms"])
        exported = self.control("data.export")
        self.assertEqual(len(exported["turn_metrics"]), 1)
        self.assertEqual(exported["memory_component"], {"memories": self.memory.list()})

    def test_commit_failure_rolls_back_events_and_jobs_and_public_view(self):
        self.say("원자성 확인")
        self.storage.faults["jobs_enqueue"] = OSError("injected")
        # 일시 장애: 답변·작업은 원자적으로 롤백되고, 시도는 retryable internal_error로 확정된다.
        result = self.app.process_next_turn()
        self.assertEqual(result["outcome"], "failed")
        self.assertEqual(result["metrics"]["failure_code"], "internal_error")
        page = self.app.handle({"v": 1, "type": "events.read", "after_seq": 0})
        types = [e["type"] for e in page["events"]]
        self.assertEqual(types, ["input.accepted", "turn.started", "turn.failed"])   # 답변은 없다
        self.assertEqual([e["type"] for e in self.app.engine.events()], types)
        self.assertEqual([e["type"] for e in self.storage.events.load()], types)
        self.assertEqual(self.storage.job_statuses(), {})
        last = self.app.engine.events()[-1]
        self.assertEqual((last["code"], last["retryable"]), ("internal_error", True))
        # 재시작 없이 다시 시도할 수 있다.
        retry = self.app.handle({"v": 1, "type": "turn.retry",
                                 "turn_id": last["turn_id"], "failed_attempt": 1})
        self.assertEqual(retry["status"], "accepted")
        self.assertEqual(self.turn()["outcome"], "completed")

    def test_postprocess_failure_rolls_back_every_applied_change(self):
        seq = self.say("미안해")
        self.app.process_next_turn()
        self.analyzer.push({"appraisals": [{"kind": "apology", "source_seq": seq}]})
        self.storage.faults["jobs_finish"] = OSError("injected")   # 반영 직후 원자 구간 안
        with self.assertLogs("companion_engine.runtime", level="WARNING"):
            result = self.app.process_next_analysis()
        self.assertEqual(result["status"], "failed")
        self.assertIn("postprocess_error", result["analysis"]["rejected"])
        self.assertEqual(self.app.affect.list(), [])                # 감정 사건도 함께 취소됐다
        self.assertEqual(set(self.storage.job_statuses().values()), {"failed"})

    def test_revision_conflict_waits_again_and_applies_once(self):
        seq = self.say("미안해, 보리차 마실래?")
        record = self.memory.add(events=self.app.engine.events(), text="보리차를 좋아한다",
                                 source_seqs=[seq])
        self.app.process_next_turn()
        calls, entered, release = [], threading.Event(), threading.Event()
        def analyze(context, text):
            calls.append(1)
            if len(calls) == 1:
                entered.set()
                self.assertTrue(release.wait(3))
            return {"appraisals": [{"kind": "apology", "source_seq": seq}]}
        self.analyzer.analyze = analyze
        with ThreadPoolExecutor(max_workers=1) as pool:
            work = pool.submit(self.app.process_next_analysis)
            self.assertTrue(entered.wait(1))
            self.control("memory.archive", memory_id=record["id"])   # 겹친 성공 변경
            release.set()
            first = work.result(timeout=3)
        self.assertEqual(first["status"], "retry")
        self.assertEqual(set(self.storage.job_statuses().values()), {"pending"})
        self.assertEqual(self.app.affect.list(), [])
        self.assertEqual(self.app.process_next_analysis()["status"], "completed")
        self.assertEqual(len(self.app.affect.list()), 1)
        self.assertEqual(len(calls), 2)


class InMemoryNonExtractingTest(StorageContractScenarios, InMemoryCase):
    """SQLite 없음 + 추출하지 않는 기억(분석기가 기억을 넘긴다)."""
    extracts = False


class InMemoryExtractingTest(StorageContractScenarios, InMemoryCase):
    """SQLite 없음 + 스스로 추출하는 기억(분석기의 memories는 버려진다)."""
    extracts = True

    def test_analyzer_memories_are_dropped_for_extracting_backend(self):
        seq = self.say("나는 보리차를 좋아해")
        self.app.process_next_turn()
        self.analyzer.push(remember_analysis(seq))
        self.assertEqual(self.app.process_next_analysis()["status"], "completed")
        self.assertEqual([r["text"] for r in self.memory.records], ["나는 보리차를 좋아해"])

    def test_backend_error_code_is_reported(self):
        self.say("나는 보리차를 좋아해")
        self.app.process_next_turn()
        self.memory.fail_extract = True
        result = self.app.process_next_analysis()
        self.assertEqual(result["status"], "failed")
        self.assertIn("memory_extraction_error", result["analysis"]["rejected"])


class KeywordMemoryBackgroundTest(InMemoryCase):
    """test_pipeline.MemoryBackgroundTest의 세 시나리오를 memlab 없이 반복한다."""
    extracts = True

    def blocked(self):
        entered, release = threading.Event(), threading.Event()
        self.memory.block.append((entered, release))
        return entered, release

    def test_memory_model_wait_does_not_block_next_recall(self):
        entered, release = self.blocked()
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

    def test_wipe_during_extraction_discards_and_leaves_new_state_empty(self):
        entered, release = self.blocked()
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
        self.assertEqual(self.memory.records, [])
        self.assertEqual(self.storage.job_statuses(), {})

    def test_correction_during_extraction_waits_again(self):
        entered, release = self.blocked()
        self.say("나는 보리차를 좋아해")
        record = self.memory.add(events=self.app.engine.events(), text="옛 기억", source_seqs=[1])
        self.app.process_next_turn()
        with ThreadPoolExecutor(max_workers=1) as pool:
            work = pool.submit(self.app.process_next_analysis)
            try:
                self.assertTrue(entered.wait(1))
                self.control("memory.correct", memory_id=record["id"], text="새 기억")
            finally:
                release.set()
            self.assertEqual(work.result(timeout=3)["status"], "retry")
        self.assertEqual(self.app.process_next_analysis()["status"], "completed")
        self.assertEqual(self.memory.consolidate_calls, 2)

    def test_analyzer_failure_does_not_skip_extraction(self):
        self.analyzer.analyze = lambda *args: (_ for _ in ()).throw(ValueError())
        self.say("나는 보리차를 좋아해")
        self.app.process_next_turn()
        with self.assertLogs("companion_engine.runtime", level="WARNING"):
            result = self.app.process_next_analysis()
        self.assertEqual(self.memory.consolidate_calls, 1)
        self.assertIn("analyzer_error", result["analysis"]["rejected"])
        self.assertEqual(len(self.memory.records), 1)


class NativeRecallBoundaryTest(unittest.TestCase):
    """기억 수명·갱신은 기존 MemoryStore를 쓰고, 검색만 RecallQuery 뒤에서 바꾼다."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db = Database(Path(self.tmp.name) / "native.sqlite3")
        self.addCleanup(self.db.close)
        clock = lambda: NOW
        self.store = MemoryStore(self.db, clock)
        self.scenes = Scenes(self.db, clock)
        self.events = [{"seq": 1, "type": "input.accepted", "at": NOW, "text": "근거"}]
        for text in ("보리차를 좋아한다", "고양이를 키운다"):
            self.store.add(text=text, kind="stated", scope="user", source_seqs=[1],
                           events=self.events)
        self.query = RecallQuery(text="보리차 이야기", now_utc=NOW, events=self.events)

    def test_default_and_swapped_search_share_lifecycle(self):
        default = NativeMemory(self.store, self.scenes)
        seen = []
        def ranker(text, candidates):
            seen.append((text, len(candidates)))
            return [c for c in candidates if "고양이" in c["text"]]
        swapped = NativeMemory(self.store, self.scenes, ranker=ranker)
        self.assertEqual(default.recall(self.query).cards[0]["text"], "보리차를 좋아한다")
        result = swapped.recall(self.query)
        self.assertEqual([c["text"] for c in result.cards], ["고양이를 키운다"])
        self.assertEqual(seen, [("보리차 이야기", 2)])
        self.assertIn("memory_retrieve", result.timings)
        # 수명·갱신은 같은 MemoryStore다: 보관한 기억은 어느 검색에서도 후보가 아니다.
        cat = next(m for m in swapped.list() if "고양이" in m["text"])
        swapped.set_archived(cat["id"], True)
        self.assertEqual(swapped.recall(self.query).cards, [])
        self.assertEqual(seen[-1], ("보리차 이야기", 1))

    def test_native_backend_contract_defaults(self):
        memory = NativeMemory(self.store, self.scenes)
        self.assertFalse(memory.extracts)
        self.assertEqual(memory.consolidate(self.events, lambda: None), [])
        self.assertEqual(memory.schedule_candidates(None), [])
        self.assertIsNone(memory.export())
        result = memory.recall(self.query)
        self.assertIsNone(result.scene)
        self.assertIsNone(result.resumable_scene)


class RankedSqliteStorage(SqliteStorage):
    """기본 SQLite 저장소에서 기억 검색만 바꾼 구성(기억 수명·갱신은 그대로)."""
    calls = []

    def native_memory(self, clock):
        def ranker(text, candidates):
            RankedSqliteStorage.calls.append(text)
            return sorted(candidates, key=lambda c: c["text"])
        return NativeMemory(MemoryStore(self.db, clock), Scenes(self.db, clock),
                            ranker=ranker)


class CompanionWithSwappedSearchTest(CompanionTestCase):
    def open(self, **options):
        RankedSqliteStorage.calls = []
        options.setdefault("storage_factory", RankedSqliteStorage.open)
        return super().open(**options)

    def test_companion_turn_uses_swapped_search_and_keeps_existing_database(self):
        seq = self.say("나는 보리차를 좋아해")
        self.app.process_next_turn()
        self.analyzer.push(remember_analysis(seq))
        self.assertEqual(self.app.process_next_analysis()["status"], "completed")
        self.restart()                          # 같은 DB 파일을 이어받는다
        self.say("보리차 마실래?")
        self.assertEqual(self.app.process_next_turn()["outcome"], "completed")
        self.assertEqual([m["text"] for m in self.responder.last["memories"]],
                         ["보리차를 좋아한다"])
        self.assertTrue(RankedSqliteStorage.calls)

    def test_default_factory_is_plain_sqlite(self):
        plain = Companion(self.tmp / "plain.sqlite3", clock=self.clock)
        try:
            self.assertIsInstance(plain.memory, NativeMemory)
            self.assertIsNotNone(plain.db)
        finally:
            plain.close()


if __name__ == "__main__":
    unittest.main()
