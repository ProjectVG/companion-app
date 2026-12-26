"""경계가 실제 코드에서 지켜지는지 소스와 계약 이름을 대조한다.

주입 경계를 만들어 두기만 하고 쓰지 않는 구성을 막는 검사다. 실제로 바꿔 끼워 동작하는지는
test_replaceability와 test_service_stream이 확인하고, 여기서는 '우회 경로가 없는지'를 본다.
"""
import ast
import dataclasses
import inspect
import re
import tempfile
import unittest
from pathlib import Path

from fakes import InMemoryStorage, KeywordMemory
from companion_engine import pipeline, ports
from companion_engine.conversation import ConversationEngine
from companion_engine.native_memory import NativeMemory
from companion_engine.storage import SqliteStorage

SRC = Path(__file__).resolve().parents[1] / "src" / "companion_engine"


def source(name):
    return (SRC / name).read_text(encoding="utf-8")


def operations(protocol, extra=()):
    names = {name for name, value in vars(protocol).items()
             if not name.startswith("_") and callable(value)}
    return names | set(extra)


def accessed(text, owners):
    """소유자 이름(변수 `memory` 또는 속성 `.memory`)에서 읽은 속성 이름 집합."""
    names = set()
    for node in ast.walk(ast.parse(text)):
        if isinstance(node, ast.Attribute):
            value = node.value
            owner = (value.id if isinstance(value, ast.Name)
                     else value.attr if isinstance(value, ast.Attribute) else None)
            if owner in owners:
                names.add(node.attr)
    return names


MEMORY_OPS = operations(ports.MemoryBackend, extra=("extracts",))
STORAGE_OPS = operations(ports.CompanionStorage, extra=("events",))
SERVER_ALLOWED = {"handle", "control", "open_stream", "health", "pipeline_metrics",
                  "process_next_turn", "tick", "advance_world", "process_next_analysis", "process_visit",
                  "advance_feed", "advance_calls"}


class TransportBoundaryTest(unittest.TestCase):
    def test_server_uses_only_the_public_companion_api(self):
        text = source("server.py")
        self.assertIsNone(re.search(
            r"\.(lock|memory_lock|gate|engine|_epoch|_memory_revision|_storage|memory|db)\b",
            text))
        self.assertNotIn("_is_running", text)
        self.assertEqual(set(re.findall(r"companion\.(\w+)", text)) - SERVER_ALLOWED, set())
        self.assertIn("open_stream", text)

    def test_stream_state_machine_does_not_touch_internals(self):
        text = source("service.py")
        self.assertIsNone(re.search(r"\.(lock|memory_lock|gate|engine|_epoch|db)\b", text))

    def test_public_running_name_keeps_old_alias(self):
        self.assertIs(ConversationEngine._is_running, ConversationEngine.is_running)
        for name in ("runtime.py", "server.py", "service.py", "pipeline.py"):
            self.assertNotIn("_is_running", source(name))


class RuntimeBoundaryTest(unittest.TestCase):
    def test_runtime_has_no_sql_file_paths_or_memlab_internals(self):
        text = source("runtime.py")
        for token in ("SELECT ", "INSERT ", "UPDATE ", "DELETE FROM", "sqlite3", "os.remove",
                      "pathlib", "Path(", "import os", "memory.engine", "external_call",
                      "extract_fail", "last_recall_timings", "process_pending",
                      "latest_resumable_scene", "active_scene", "StaleMemoryWork"):
            self.assertNotIn(token, text, token)

    def test_memory_factory_is_read_in_exactly_one_branch(self):
        # 기억 백엔드 선택은 _open 한 곳뿐이다. 나머지는 모두 MemoryBackend 호출이다.
        self.assertEqual(len(re.findall(r"if\s+(not\s+)?self\.memory_factory",
                                        source("runtime.py"))), 1)

    def test_runtime_and_stages_call_only_contract_operations(self):
        # 코드의 실제 속성 접근(AST)만 본다. 문자열 리터럴(텔레메트리 이름 등)은 대상이 아니다.
        runtime, stages = source("runtime.py"), source("pipeline.py")
        for text in (runtime, stages):
            self.assertEqual(accessed(text, {"storage", "_storage"}) - STORAGE_OPS, set())
            self.assertEqual(accessed(text, {"memory"}) - MEMORY_OPS, set())
        # 검사가 비어 있지 않음을 확인한다(소유자 이름이 바뀌어 아무것도 못 보는 상황 방지).
        self.assertIn("atomic", accessed(runtime + stages, {"storage", "_storage"}))
        self.assertIn("recall", accessed(stages, {"memory"}))

    def test_contract_lists_every_operation_the_core_needs(self):
        self.assertTrue({"prepare", "recall", "consolidate", "schedule_candidates", "add",
                         "correct", "list", "set_archived", "delete", "tombstones", "export",
                         "wipe", "close", "extracts"} <= MEMORY_OPS)
        self.assertTrue({"atomic", "settings_get", "settings_put", "jobs_recover",
                         "jobs_enqueue", "jobs_claim_next", "jobs_requeue", "jobs_finish",
                         "jobs_any_running", "metrics_save", "metrics_get", "metrics_recent",
                         "export_rows", "compact", "close", "destroy", "affect", "schedule",
                         "scenes", "telemetry", "native_memory", "events"} <= STORAGE_OPS)

    def test_ports_do_not_import_implementations(self):
        self.assertIsNone(re.search(
            r"from \.(storage|native_memory|memlab_adapter|runtime|store)\b", source("ports.py")))

    def test_new_modules_do_not_depend_on_legacy_compat_attributes(self):
        legacy = (r"\._epoch\b|\._memory_revision\b|\._analysis_(retries|contexts)\b"
                  r"|\.memory_factory\b|from \.runtime|from \. import runtime|import runtime")
        for name in ("pipeline.py", "service.py", "coordination.py", "native_memory.py",
                     "storage.py", "proactive.py"):
            self.assertIsNone(re.search(legacy, source(name)), name)
        for name in ("pipeline.py", "service.py", "coordination.py", "native_memory.py"):
            self.assertIsNone(re.search(r"\.db\b", source(name)), name)


class StageInputTest(unittest.TestCase):
    def test_stages_take_explicit_inputs_not_the_companion(self):
        for function in (pipeline.begin_turn, pipeline.prepare_context, pipeline.generate_reply,
                         pipeline.commit_turn, pipeline.build_metrics, pipeline.claim_postprocess,
                         pipeline.run_postprocess, pipeline.apply_analysis):
            names = set(inspect.signature(function).parameters)
            self.assertFalse(names & {"self", "companion", "app"}, function.__name__)

    def test_dependency_records_list_each_responsibility(self):
        self.assertEqual({f.name for f in dataclasses.fields(pipeline.ContextDeps)},
                         {"gate", "engine", "memory", "affect", "schedule", "character",
                          "now", "read_pool", "proactive_settings", "photos"})
        self.assertEqual({f.name for f in dataclasses.fields(pipeline.PostprocessDeps)},
                         {"gate", "storage", "engine", "memory", "analyzer", "affect",
                          "schedule", "scenes", "telemetry", "character", "now", "describer", "photos"})

    def test_pipeline_has_no_generic_workflow_framework(self):
        text = source("pipeline.py")
        for token in ("register(", "Registry", "class Stage", "class Step", "Workflow"):
            self.assertNotIn(token, text, token)


class ContractImplementationTest(unittest.TestCase):
    def check_methods(self, target, names, label):
        missing = [name for name in names if not hasattr(target, name)]
        self.assertEqual(missing, [], label)

    def test_memory_backends_implement_the_contract(self):
        self.check_methods(NativeMemory, MEMORY_OPS, "NativeMemory")
        self.check_methods(KeywordMemory(), MEMORY_OPS, "KeywordMemory")
        try:  # numpy가 없으면 memlab 어댑터는 불러올 수 없다.
            from companion_engine.memlab_adapter import MemlabMemory
        except ImportError:
            return
        self.check_methods(MemlabMemory, MEMORY_OPS, "MemlabMemory")

    def test_storages_implement_the_contract(self):
        self.check_methods(SqliteStorage, STORAGE_OPS - {"events"}, "SqliteStorage")
        self.check_methods(InMemoryStorage("contract-check"), STORAGE_OPS, "InMemoryStorage")
        InMemoryStorage.volumes.clear()
        with tempfile.TemporaryDirectory() as directory:
            storage = SqliteStorage.open(Path(directory) / "contract.sqlite3")
            try:
                self.assertTrue(hasattr(storage, "events"))
            finally:
                storage.close()


if __name__ == "__main__":
    unittest.main()
