"""교체 가능한 알고리즘·프롬프트·사용자 단계가 고정 경계를 지키며 동작하는지 검증한다.

오프라인이다(SQLite·네트워크 없음). 응답 생성기·모델·정책은 모두 모의이며 품질의 증거가 아니다.
"""
import json
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from unittest.mock import patch

from fakes import InMemoryCase, KeywordMemory
from support import ScriptedAnalyzer, ScriptedResponder
from companion_engine import affect
from companion_engine import proactive
from companion_engine.character import default_character
from companion_engine.pipeline import DefaultAssembler
from companion_engine.ports import ModelText, Reply, TextDelta
from companion_engine.response import PersonaResponder
from companion_engine.runtime import Companion
from companion_engine.safety import CRISIS_REPLY

DEFAULT_CONTEXT_KEYS = ["mode", "character", "time", "turn", "inputs", "transcript",
                        "memories", "affect", "recent_affect_changes", "scene",
                        "resumable_scene", "open_promises", "safety", "instructions",
                        "capabilities", "session_epoch"]
METRIC_KEYS = {"outcome", "failure_code", "provider_failure_code", "stages_ms", "context_ms",
               "ttft_ms", "model_timings_ms", "analysis_active_at_start", "usage",
               "usage_scope", "config_version", "analysis_status"}
ALWAYS_TRIGGER = {"id": "check_in:always-1", "kind": "check_in", "schedule_id": None}


class StubEmotion:
    name = "stub-emotion"

    def compute(self, appraisals, now, character):
        return {"character_mood": {"joy": {"intensity": 0.9, "cause": "stub"}},
                "user_mood": None, "history": []}


class StubRelationship:
    name = "stub-relationship"

    def compute(self, appraisals, now, character):
        return {"relationship": {"trust": 0.9, "closeness": 0.8}}


class AlwaysPolicy:
    name = "always"

    def __init__(self):
        self.calls = 0

    def select(self, now, settings, events, schedule):
        self.calls += 1
        return dict(ALWAYS_TRIGGER), "always"


class RaisingPolicy:
    name = "raising"

    def select(self, now, settings, events, schedule):
        raise RuntimeError("비밀 정책 원문")


class FixedPolicy:
    name = "fixed"

    def __init__(self, result):
        self.result = result

    def select(self, now, settings, events, schedule):
        return self.result


class MemoryAssembler:
    name = "memory-assembler"

    def assemble(self, facts):
        context = DefaultAssembler().assemble(facts)
        return {**context, "memories": [{"text": "조립기가 넣은 기억"}]}


class RecordingModel:
    name = "recording-model"

    def __init__(self):
        self.calls = []

    def request(self, text, instruction):
        self.calls.append((text, instruction))
        return ModelText("응답")


def tag_stage(tag):
    def stage(context):
        return {**context, "trace": context.get("trace", []) + [tag]}
    stage.__name__ = f"stage_{tag}"
    return stage


def suffix_stage(tag):
    def stage(reply, context):
        return Reply(reply.text + tag, reply.usage, list(reply.messages))
    stage.__name__ = f"reply_stage_{tag}"
    return stage


class ExtensionCase(InMemoryCase):
    def complete(self, text="안녕"):
        self.say(text)
        return self.app.process_next_turn()

    def completed_texts(self):
        return [e["text"] for e in self.app.engine.events() if e["type"] == "reply.completed"]

    def last_failure(self):
        return next(e for e in reversed(self.app.engine.events()) if e["type"] == "turn.failed")

    def run_blocked(self, entered, release, action):
        """턴을 다른 스레드에서 돌리고, 생성·단계가 막힌 사이 action을 실행한다."""
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(self.app.process_next_turn)
            try:
                self.assertTrue(entered.wait(2))
                action()
            finally:
                release.set()
            return future.result(timeout=3)


class DefaultConfigurationTest(ExtensionCase):
    def other_default_app(self, **options):
        app = Companion(self.tmp / "other.sqlite3", clock=self.clock,
                        responder=ScriptedResponder(), analyzer=ScriptedAnalyzer(),
                        storage_factory=self._storage_factory,
                        memory_factory=lambda clock: KeywordMemory(), **options)
        self.addCleanup(app.close)
        return app

    def test_default_config_version_and_metrics_keys_are_unchanged(self):
        expected = (f"scripted-mock+{affect.PARAMS['version']}"
                    f"+{self.app.character['version']}")
        self.assertEqual(self.app.config_version, expected)
        result = self.complete()
        self.assertEqual(result["outcome"], "completed")
        self.assertEqual(set(result["metrics"]), METRIC_KEYS)
        self.assertEqual(result["metrics"]["config_version"], expected)
        self.assertEqual(set(result["metrics"]["stages_ms"]),
                         {"queue", "context", "generate", "persist", "response_total"})
        self.assertEqual([e["type"] for e in self.app.engine.events()],
                         ["input.accepted", "turn.started", "reply.completed"])
        self.assertEqual(self.completed_texts(), ["모의 답변 1"])
        self.assertEqual(list(self.responder.last), DEFAULT_CONTEXT_KEYS)

    def test_explicit_default_components_behave_like_omitting_them(self):
        explicit = self.other_default_app(
            emotion_model=affect.DefaultEmotion(), relationship_model=affect.DefaultRelationship(),
            proactive_policy=proactive.DefaultPolicy(), context_assembler=DefaultAssembler(),
            turn_stages=(), reply_stages=())
        self.assertEqual(explicit.config_version, self.app.config_version)
        self.say("같은 입력")
        explicit.handle({"v": 1, "type": "input.submit", "message_id": "m-1-5",
                         "text": "같은 입력"})
        self.assertEqual(self.app.process_next_turn()["outcome"], "completed")
        self.assertEqual(explicit.process_next_turn()["outcome"], "completed")
        # session_epoch는 세션마다 무작위이므로 비교에서 뺀다.
        first = json.dumps({k: v for k, v in self.responder.last.items()
                            if k != "session_epoch"}, sort_keys=True, default=str)
        second = json.dumps({k: v for k, v in explicit.responder.last.items()
                             if k != "session_epoch"}, sort_keys=True, default=str)
        self.assertEqual(first, second)
        self.assertEqual([e["text"] for e in explicit.engine.events() if e.get("text")],
                         [e["text"] for e in self.app.engine.events() if e.get("text")])

    def test_default_path_computes_affect_once_per_context(self):
        self.say("한 번만 계산")
        with patch.object(affect, "compute", wraps=affect.compute) as compute:
            self.assertEqual(self.app.process_next_turn()["outcome"], "completed")
            self.assertEqual(compute.call_count, 1)
        with patch.object(affect, "compute", wraps=affect.compute) as compute:
            self.assertEqual(self.control("state.get")["type"], "state")
            self.assertEqual(compute.call_count, 1)

    def test_combine_of_defaults_equals_compute(self):
        character = default_character()
        appraisals = [{"id": "appr-1", "kind": "promise_broken", "source_seq": 1,
                       "at": "2026-12-01T00:00:00+00:00"},
                      {"id": "appr-2", "kind": "apology", "source_seq": 2,
                       "at": "2026-12-01T01:00:00+00:00"}]
        now = "2026-12-01T05:00:00+00:00"
        whole = affect.compute(appraisals, now, character)
        emotion = affect.DefaultEmotion().compute(appraisals, now, character)
        relationship = affect.DefaultRelationship().compute(appraisals, now, character)
        self.assertEqual(set(emotion), {"character_mood", "user_mood", "history"})
        self.assertEqual(set(relationship), {"relationship"})
        self.assertEqual(affect.combine(emotion, relationship), whole)
        self.assertEqual(list(affect.combine(emotion, relationship)), list(whole))


class AlgorithmReplacementTest(ExtensionCase):
    def seed_relationship_change(self):
        seq = self.say("미안해")
        self.analyzer.push({"appraisals": [{"kind": "apology", "source_seq": seq}]})
        self.assertEqual(self.turn()["outcome"], "completed")
        self.assertTrue(self.app.affect.list())

    def reference_state(self):
        return affect.compute(self.app.affect.list(), self.app._utc(), self.app.character)

    def test_replacing_only_emotion_keeps_default_relationship(self):
        self.restart(emotion_model=StubEmotion())
        self.seed_relationship_change()
        state = self.control("state.get")["affect"]
        reference = self.reference_state()
        self.assertEqual(state["relationship"], reference["relationship"])
        self.assertEqual(state["character_mood"],
                         {"joy": {"intensity": 0.9, "cause": "stub"}})
        self.assertNotEqual(state["character_mood"], reference["character_mood"])
        self.assertEqual(state["params_version"], reference["params_version"])
        self.assertEqual(list(state), list(reference))
        self.assertTrue(self.app.config_version.endswith("+stub-emotion"))
        self.assertEqual(self.responder.last["affect"]["character_mood"],
                         {"joy": {"intensity": 0.9, "cause": "stub"}})

    def test_replacing_only_relationship_keeps_default_emotion(self):
        self.restart(relationship_model=StubRelationship())
        self.seed_relationship_change()
        state = self.control("state.get")["affect"]
        reference = self.reference_state()
        for key in ("character_mood", "user_mood", "history"):
            self.assertEqual(state[key], reference[key])
        self.assertEqual(state["relationship"], {"trust": 0.9, "closeness": 0.8})
        self.assertNotEqual(state["relationship"], reference["relationship"])
        self.assertTrue(self.app.config_version.endswith("+stub-relationship"))
        # 모델에 넘어가는 맥락에도 교체된 관계가 쓰인다(감정은 기본 구현).
        self.assertEqual(self.responder.last["affect"]["relationship"],
                         {"trust": 0.9, "closeness": 0.8})

    def test_replaced_model_failure_or_bad_shape_fails_turn_retryably(self):
        class Broken:
            name = "broken-emotion"

            def compute(self, appraisals, now, character):
                raise ValueError("비밀 감정 원문")

        class BadShape:
            name = "bad-shape"

            def compute(self, appraisals, now, character):
                return {"character_mood": {}}

        for model in (Broken(), BadShape()):
            with self.subTest(model=model.name):
                self.restart(emotion_model=model)
                with self.assertLogs("companion_engine.runtime", level="WARNING") as logs:
                    result = self.complete("감정 모델 실패")
                self.assertEqual(result["outcome"], "failed")
                self.assertEqual(self.last_failure()["code"], "internal_error")
                self.assertTrue(self.last_failure()["retryable"])
                self.assertNotIn("비밀", "\n".join(logs.output))
        self.assertEqual(self.responder.contexts, [])

    def test_unconditional_policy_still_blocked_by_fixed_guard(self):
        policy = AlwaysPolicy()
        self.restart(proactive_policy=policy)
        self.assertEqual(self.complete()["outcome"], "completed")
        self.assertTrue(self.app.config_version.endswith("+always"))

        self.control("settings.update", changes={"proactive": {"enabled": False}})
        self.assertEqual(self.app.tick(), {"sent": False, "reason": "disabled"})
        self.control("settings.update", changes={"proactive": {"enabled": True}})

        self.clock.set(2026, 12, 1, 23, 30)
        self.assertEqual(self.app.tick(), {"sent": False, "reason": "quiet_hours"})

        self.clock.set(2026, 12, 2, 10, 0)
        self.assertEqual(policy.calls, 0)          # guard 앞에서 막혀 정책을 부르지 않았다.
        sent = self.app.tick()
        self.assertTrue(sent["sent"], sent)
        self.assertGreaterEqual(policy.calls, 1)   # 생성 뒤 still_valid 재판정에서도 불린다.
        calls_after_send = policy.calls

        self.clock.advance(hours=4)                # 최소 간격은 지났고 답장은 아직 없다.
        self.assertEqual(self.app.tick(), {"sent": False, "reason": "awaiting_reply"})
        self.assertEqual(policy.calls, calls_after_send)

    def test_policy_error_is_reported_without_sending(self):
        bad_results = {
            "raises": RaisingPolicy(),
            "missing_keys": FixedPolicy(({"id": "check_in:x"}, "x")),
            "unknown_kind": FixedPolicy(({**ALWAYS_TRIGGER, "kind": "bogus"}, "x")),
            "unknown_schedule": FixedPolicy(({**ALWAYS_TRIGGER, "schedule_id": "sch-404"}, "x")),
            "not_a_pair": FixedPolicy("trigger"),
            "bad_reason": FixedPolicy((None, 3)),
        }
        self.restart(proactive_policy=RaisingPolicy())
        self.assertEqual(self.complete()["outcome"], "completed")
        self.clock.set(2026, 12, 2, 10, 0)
        for name, policy in bad_results.items():
            with self.subTest(name=name):
                self.restart(proactive_policy=policy)
                self.assertEqual(self.app.tick(), {"sent": False, "reason": "policy_error"})
        self.assertFalse([e for e in self.app.engine.events() if e["type"] == "proactive.sent"])

    def test_decide_keeps_signature_and_guard_precedes_select(self):
        now = self.clock()
        settings = dict(proactive.DEFAULT_SETTINGS)
        self.assertEqual(proactive.decide(now, settings, events=[], schedule=[]),
                         (None, "no_trigger"))
        self.assertIsNone(proactive.guard(now, settings, []))
        self.assertEqual(proactive.guard(now, {**settings, "enabled": False}, []), "disabled")
        policy = AlwaysPolicy()
        self.assertEqual(proactive.decide(now, {**settings, "enabled": False}, events=[],
                                          schedule=[], policy=policy), (None, "disabled"))
        self.assertEqual(policy.calls, 0)

    def test_assembler_and_prompt_builder_are_independent(self):
        model = RecordingModel()
        self.restart(responder=PersonaResponder(model), context_assembler=MemoryAssembler())
        self.assertEqual(self.complete("안녕하세요")["outcome"], "completed")
        chat, instruction = model.calls[-1]
        self.assertIn("조립기가 넣은 기억", instruction)          # 조립기 변경이 반영된다.
        self.assertEqual(chat, [{"role": "user", "text": "안녕하세요"}])  # 기본 프롬프트 유지
        self.assertIn("[대화 규칙]", instruction)
        self.assertTrue(self.app.config_version.endswith("+memory-assembler"))

        seen = []

        def builder(context):
            seen.append(context)
            return [{"role": "user", "text": "커스텀 채팅"}], "커스텀 지시"

        model = RecordingModel()
        self.restart(responder=PersonaResponder(model, prompt_builder=builder))
        self.assertEqual(self.complete("두 번째")["outcome"], "completed")
        self.assertEqual(model.calls, [([{"role": "user", "text": "커스텀 채팅"}], "커스텀 지시")])
        self.assertEqual(list(seen[0]), DEFAULT_CONTEXT_KEYS)    # 기본 조립 유지
        self.assertEqual(seen[0]["memories"], [])
        self.assertFalse(self.app.config_version.endswith("assembler"))

    def test_bad_prompt_builder_and_assembler_fail_turn_and_next_turn_recovers(self):
        calls = {"n": 0}

        def flaky(context):
            calls["n"] += 1
            return "잘못된 반환"

        self.restart(responder=PersonaResponder(RecordingModel(), prompt_builder=flaky))
        self.assertEqual(self.complete()["outcome"], "failed")
        self.assertEqual(self.last_failure()["code"], "internal_error")

        class Raising:
            name = "raising-assembler"

            def assemble(self, facts):
                raise RuntimeError("비밀 조립 원문")

        class NotDict:
            name = "notdict-assembler"

            def assemble(self, facts):
                return ["dict 아님"]

        for assembler in (Raising(), NotDict()):
            with self.subTest(assembler=assembler.name):
                self.restart(context_assembler=assembler)
                with self.assertLogs("companion_engine.runtime", level="WARNING") as logs:
                    self.assertEqual(self.complete("조립 실패")["outcome"], "failed")
                self.assertEqual(self.last_failure()["code"], "internal_error")
                self.assertTrue(self.last_failure()["retryable"])
                self.assertNotIn("비밀", "\n".join(logs.output))
        self.restart()                                  # 기본 조립기로 돌아오면 정상이다.
        self.assertEqual(self.complete("복구")["outcome"], "completed")

    def test_assembler_cannot_remove_safety(self):
        class Dropping:
            name = "dropping-assembler"

            def assemble(self, facts):
                context = DefaultAssembler().assemble(facts)
                context["safety"]["crisis"] = False   # 중첩 값 제자리 변경
                del context["mode"]
                context["instructions"] = []
                return context

        self.restart(context_assembler=Dropping())
        self.assertEqual(self.complete("죽고 싶어")["outcome"], "completed")
        self.assertEqual(self.completed_texts(), [CRISIS_REPLY])
        self.assertEqual(self.responder.contexts, [])


class UserStageTest(ExtensionCase):
    def run_turn_with(self, **stages):
        self.restart(**stages)
        self.assertEqual(self.complete()["outcome"], "completed")
        return self.responder.last

    def test_turn_stages_can_be_inserted_replaced_reordered_and_removed(self):
        a, b, c = tag_stage("A"), tag_stage("B"), tag_stage("C")
        a2 = tag_stage("A2")
        self.assertEqual(self.run_turn_with(turn_stages=(a, b))["trace"], ["A", "B"])
        self.assertEqual(self.run_turn_with(turn_stages=(b, a))["trace"], ["B", "A"])
        self.assertEqual(self.run_turn_with(turn_stages=(a, c, b))["trace"], ["A", "C", "B"])
        self.assertEqual(self.run_turn_with(turn_stages=(a2, b))["trace"], ["A2", "B"])
        self.assertEqual(self.run_turn_with(turn_stages=(b,))["trace"], ["B"])
        self.assertNotIn("trace", self.run_turn_with(turn_stages=()))

    def test_reply_stages_apply_in_order_and_replace_the_final_message(self):
        a, b = suffix_stage("A"), suffix_stage("B")
        self.restart(reply_stages=(a, b))
        self.say("하나")
        first = self.app.process_next_turn()
        self.restart(reply_stages=(b, a))
        self.say("둘")
        second = self.app.process_next_turn()
        self.restart(reply_stages=(b,))
        self.say("셋")
        self.app.process_next_turn()
        self.restart(reply_stages=())
        self.say("넷")
        self.app.process_next_turn()
        self.assertEqual([first["outcome"], second["outcome"]], ["completed", "completed"])
        self.assertEqual(self.completed_texts(),
                         ["모의 답변 1AB", "모의 답변 2BA", "모의 답변 3B", "모의 답변 4"])
        first_event = [e for e in self.app.engine.events() if e["type"] == "reply.completed"][0]
        self.assertEqual([m["text"] for m in first_event["messages"]], ["모의 답변 1AB"])

    def test_stage_cannot_mutate_shared_character(self):
        def vandal(context):
            context["character"]["name"] = "바뀐 이름"
            return context

        name = self.app.character["name"]
        self.run_turn_with(turn_stages=(vandal,))
        self.assertEqual(self.app.character["name"], name)

    def test_stages_cannot_bypass_crisis_template(self):
        def replace_safety(context):
            return {**context, "safety": {"crisis": False, "ai_question": False}}

        def mutate_in_place(context):
            context["safety"]["crisis"] = False
            context["mode"] = "proactive"
            return context

        def delete_safety(context):
            return {key: value for key, value in context.items()
                    if key not in ("safety", "mode", "turn", "session_epoch")}

        def wipe_everything(context):
            return {}

        reply_marker = suffix_stage("!!")
        for stage in (replace_safety, mutate_in_place, delete_safety, wipe_everything):
            with self.subTest(stage=stage.__name__):
                self.restart(turn_stages=(stage,), reply_stages=(reply_marker,))
                before = len(self.completed_texts())
                self.assertEqual(self.complete("죽고 싶어")["outcome"], "completed")
                self.assertEqual(self.completed_texts()[before:], [CRISIS_REPLY])
                self.assertEqual(self.responder.contexts, [])   # 모델은 호출되지 않는다.

    def test_required_instructions_are_merged_back(self):
        def clear_instructions(context):
            return {**context, "instructions": ["extra_hint", 7]}

        self.restart(turn_stages=(clear_instructions,))
        self.assertEqual(self.complete("너 AI야?")["outcome"], "completed")
        instructions = self.responder.last["instructions"]
        self.assertIn("must_disclose_ai_if_asked_seriously", instructions)
        self.assertIn("extra_hint", instructions)
        self.assertNotIn(7, instructions)

    def test_stage_failures_are_retryable_and_next_input_succeeds(self):
        def boom_stage(context):
            raise ValueError("비밀 입력 원문")

        def not_a_dict(context):
            return "dict 아님"

        for stage in (boom_stage, not_a_dict):
            with self.subTest(stage=stage.__name__):
                self.restart(turn_stages=(stage,))
                with self.assertLogs("companion_engine.runtime", level="WARNING") as logs:
                    result = self.complete("단계 실패")
                output = "\n".join(logs.output)
                self.assertEqual(result["outcome"], "failed")
                self.assertEqual(result["metrics"]["failure_code"], "internal_error")
                failure = self.last_failure()
                self.assertEqual((failure["code"], failure["retryable"]),
                                 ("internal_error", True))
                self.assertIn(stage.__name__, output)
                self.assertNotIn("비밀", output)
                self.assertEqual(self.responder.contexts, [])
        calls = {"n": 0}

        def fails_once(context):
            calls["n"] += 1
            if calls["n"] == 1:
                raise ValueError("일시 실패")
            return context

        self.restart(turn_stages=(fails_once,))
        self.assertEqual(self.complete("처음")["outcome"], "failed")
        self.say("다음 입력")                             # 다음 입력은 성공한다.
        self.assertEqual(self.app.process_next_turn()["outcome"], "completed")
        self.assertEqual(len(self.responder.contexts), 1)

    def test_failed_stage_turn_can_be_retried(self):
        calls = {"n": 0}

        def fails_once(context):
            calls["n"] += 1
            if calls["n"] == 1:
                raise ValueError("일시 실패")
            return context

        self.restart(turn_stages=(fails_once,))
        self.assertEqual(self.complete("재시도")["outcome"], "failed")
        retry = self.app.handle({"v": 1, "type": "turn.retry", "turn_id": "turn-1",
                                 "failed_attempt": 1})
        self.assertEqual(retry["status"], "accepted")
        self.assertEqual(self.app.process_next_turn()["outcome"], "completed")

    def test_reply_stage_failures_are_retryable_and_next_input_succeeds(self):
        def boom_reply(reply, context):
            raise ValueError("비밀 답변 원문")

        def wrong_type(reply, context):
            return reply.text

        def empty_text(reply, context):
            return Reply("   ")

        for stage in (boom_reply, wrong_type, empty_text):
            with self.subTest(stage=stage.__name__):
                self.restart(reply_stages=(stage,))
                with self.assertLogs("companion_engine.runtime", level="WARNING") as logs:
                    result = self.complete("답변 단계 실패")
                self.assertEqual(result["outcome"], "failed")
                failure = self.last_failure()
                self.assertEqual((failure["code"], failure["retryable"]),
                                 ("internal_error", True))
                self.assertIn(stage.__name__, "\n".join(logs.output))
                self.assertNotIn("비밀", "\n".join(logs.output))
                self.assertFalse(self.completed_texts())
        self.restart(reply_stages=())
        self.assertEqual(self.complete("복구")["outcome"], "completed")

    def test_stage_that_drops_scene_does_not_break_commit_or_postprocess(self):
        def drop_scene(context):
            return {key: value for key, value in context.items() if key != "scene"}

        seen = []
        self.analyzer.analyze = lambda context, text: seen.append(
            (context["turn"], context["session_epoch"], text)) or {}
        self.restart(turn_stages=(drop_scene,), reply_stages=(suffix_stage("?"),))
        self.assertEqual(self.complete()["outcome"], "completed")
        self.assertEqual(self.app.process_next_analysis()["status"], "completed")
        self.assertEqual(len(seen), 1)
        self.assertEqual(seen[0][0], {"turn_id": "turn-1", "attempt": 1})
        self.assertEqual(seen[0][2], "모의 답변 1?")           # 확정된 텍스트가 후처리로 간다.


class InvalidationAndOrderTest(ExtensionCase):
    def stream_in_two_parts(self, entered, release):
        def stream(context):
            yield TextDelta("첫 조각")
            entered.set()
            release.wait(3)
            yield TextDelta(" 둘째 조각")
            yield Reply("첫 조각 둘째 조각")

        self.responder.stream = stream

    def test_wipe_during_stream_discards_and_invalidates_draft(self):
        entered, release = threading.Event(), threading.Event()
        self.stream_in_two_parts(entered, release)
        self.restart(reply_stages=(suffix_stage("!"),))
        channel = self.app.subscribe()
        self.say("스트리밍")
        result = self.run_blocked(
            entered, release, lambda: self.control("data.wipe", confirm="DELETE_ALL"))
        self.assertEqual(result["outcome"], "discarded")
        self.assertEqual(self.app.engine.events(), [])
        update = channel.get(timeout=1)
        self.assertEqual(update["type"], "reply.delta")
        self.assertFalse(self.app.delta_is_current(update))     # 지난 세션의 초안이다.
        self.app.unsubscribe(channel)

    def test_memory_change_during_stream_is_interrupted_and_retryable(self):
        entered, release = threading.Event(), threading.Event()
        self.stream_in_two_parts(entered, release)
        self.restart(reply_stages=(suffix_stage("!"),))
        record = self.memory.add(events=[], text="바뀔 기억")
        self.say("스트리밍")
        result = self.run_blocked(
            entered, release,
            lambda: self.assertEqual(
                self.control("memory.archive", memory_id=record["id"])["type"],
                "memory.updated"))
        self.assertEqual(result["outcome"], "failed")
        self.assertEqual(result["metrics"]["failure_code"], "interrupted")
        failure = self.last_failure()
        self.assertEqual((failure["code"], failure["retryable"]), ("interrupted", True))
        self.assertFalse(self.completed_texts())
        retry = self.app.handle({"v": 1, "type": "turn.retry", "turn_id": "turn-1",
                                 "failed_attempt": 1})
        self.assertEqual(retry["status"], "accepted")

    def test_wipe_while_reply_stage_runs_discards(self):
        entered, release = threading.Event(), threading.Event()

        def slow(reply, context):
            entered.set()
            release.wait(3)
            return reply

        self.restart(reply_stages=(slow,))
        self.say("느린 단계")
        result = self.run_blocked(
            entered, release, lambda: self.control("data.wipe", confirm="DELETE_ALL"))
        self.assertEqual(result["outcome"], "discarded")
        self.assertEqual(self.app.engine.events(), [])

    def test_memory_change_while_reply_stage_runs_is_interrupted(self):
        entered, release = threading.Event(), threading.Event()

        def slow(reply, context):
            entered.set()
            release.wait(3)
            return reply

        self.restart(reply_stages=(slow,))
        record = self.memory.add(events=[], text="바뀔 기억")
        self.say("느린 단계")
        # 단계는 lock 밖에서 실행되므로 제어 요청이 막히지 않는다.
        result = self.run_blocked(
            entered, release,
            lambda: self.assertEqual(
                self.control("memory.archive", memory_id=record["id"])["type"],
                "memory.updated"))
        self.assertEqual(result["metrics"]["failure_code"], "interrupted")
        self.assertFalse(self.completed_texts())

    def test_postprocess_order_follows_turn_order(self):
        order = []
        self.analyzer.analyze = lambda context, text: order.append(
            (context["turn"]["turn_id"], text)) or {}
        self.restart(turn_stages=(tag_stage("A"),), reply_stages=(suffix_stage("~"),))
        self.say("하나")
        self.assertEqual(self.app.process_next_turn()["outcome"], "completed")
        self.say("둘")
        self.assertEqual(self.app.process_next_turn()["outcome"], "completed")
        self.assertEqual(self.app.process_next_analysis()["status"], "completed")
        self.assertEqual(self.app.process_next_analysis()["status"], "completed")
        self.assertIsNone(self.app.process_next_analysis())
        self.assertEqual(order, [("turn-1", "모의 답변 1~"), ("turn-2", "모의 답변 2~")])


class RestartTest(ExtensionCase):
    def test_custom_storage_factory_and_algorithms_survive_restart(self):
        opened = []

        def factory(path):
            opened.append(path)
            return self._storage_factory(path)

        options = dict(storage_factory=factory, emotion_model=StubEmotion(),
                       relationship_model=StubRelationship(), proactive_policy=AlwaysPolicy(),
                       context_assembler=MemoryAssembler(),
                       turn_stages=(tag_stage("A"),), reply_stages=(suffix_stage("~"),))
        self.restart(**options)
        seq = self.say("미안해")
        self.analyzer.push({"appraisals": [{"kind": "apology", "source_seq": seq}]})
        self.assertEqual(self.turn()["outcome"], "completed")
        version = self.app.config_version
        self.assertTrue(version.endswith(
            "+stub-emotion+stub-relationship+always+memory-assembler"
            "+turn:stage_A+reply:reply_stage_~"))
        events = self.app.engine.events()

        self.restart(**options)
        self.assertEqual(opened, [self.db_path, self.db_path])  # 같은 저장소를 다시 열었다.
        self.assertEqual(self.app.config_version, version)
        self.assertEqual(self.app.engine.events(), events)
        self.assertEqual(len(self.app.affect.list()), 1)
        state = self.control("state.get")
        self.assertEqual(state["affect"]["relationship"], {"trust": 0.9, "closeness": 0.8})
        self.assertEqual(state["config_version"], version)

        self.say("다시 시작 뒤")
        self.assertEqual(self.app.process_next_turn()["outcome"], "completed")
        self.assertEqual(self.responder.last["trace"], ["A"])
        self.assertEqual(self.completed_texts()[-1], "모의 답변 2~")


def joined(event):
    return "\n\n".join(m["text"] for m in event["messages"])


class ReplyConsistencyTest(ExtensionCase):
    def reply_event(self):
        return [e for e in self.app.engine.events() if e["type"] == "reply.completed"][-1]

    def test_text_only_change_updates_messages_for_persona_replies(self):
        class TwoParts:
            name = "two-parts"

            def request(self, text, instruction):
                return ModelText("첫째\n<message-break>\n둘째")

        def bang(reply, context):
            return Reply(reply.text + "!", reply.usage, reply.messages)

        self.restart(responder=PersonaResponder(TwoParts()), reply_stages=(bang,))
        self.assertEqual(self.complete()["outcome"], "completed")
        event = self.reply_event()
        self.assertEqual(event["text"], "첫째\n\n둘째!")
        self.assertEqual(joined(event), event["text"])
        self.assertEqual([m["text"] for m in event["messages"]], ["첫째\n\n둘째!"])

    def test_text_change_with_break_tag_is_split_and_scripted_replies_match(self):
        def add_break(reply, context):
            return Reply(reply.text + "\n<message-break>\n덧붙임", reply.usage, reply.messages)

        self.restart(reply_stages=(add_break,))
        self.assertEqual(self.complete()["outcome"], "completed")
        event = self.reply_event()
        self.assertEqual([m["text"] for m in event["messages"]], ["모의 답변 1", "덧붙임"])
        self.assertEqual(event["text"], "모의 답변 1\n\n덧붙임")   # 태그는 본문에 남지 않는다.

    def test_messages_only_change_rebuilds_text(self):
        def rewrite(reply, context):
            return Reply(reply.text, reply.usage, ["하나", "둘"])

        self.restart(reply_stages=(rewrite,))
        self.assertEqual(self.complete()["outcome"], "completed")
        event = self.reply_event()
        self.assertEqual(event["text"], "하나\n\n둘")
        self.assertEqual(joined(event), event["text"])

    def test_mismatched_text_and_messages_are_rejected(self):
        def mismatch(reply, context):
            return Reply("본문", reply.usage, ["다른 메시지"])

        self.restart(reply_stages=(mismatch,))
        self.assertEqual(self.complete()["outcome"], "failed")
        failure = self.last_failure()
        self.assertEqual((failure["code"], failure["retryable"]), ("internal_error", True))
        self.assertFalse(self.completed_texts())

    def test_unchanged_stage_keeps_reply_as_is(self):
        self.restart(reply_stages=(lambda reply, context: reply,))
        self.assertEqual(self.complete()["outcome"], "completed")
        event = self.reply_event()
        self.assertEqual((event["text"], joined(event)), ("모의 답변 1", "모의 답변 1"))


class ReplyStageReproductionTest(ExtensionCase):
    """PM이 합성으로 재현한 사례. 모델 응답은 Reply("same", {}, ["same"])다."""

    def run_stages(self, *stages):
        self.responder.generate = lambda context: Reply("same", {}, ["same"])
        self.restart(reply_stages=stages)
        return self.complete()

    def assert_consistent(self, text):
        event = [e for e in self.app.engine.events() if e["type"] == "reply.completed"][-1]
        self.assertEqual(event["text"], text)
        self.assertEqual("\n\n".join(m["text"] for m in event["messages"]), event["text"])
        return event

    def assert_failed_retryable(self):
        failure = self.last_failure()
        self.assertEqual((failure["code"], failure["retryable"]), ("internal_error", True))
        self.assertFalse(self.completed_texts())

    def test_in_place_text_change_on_the_copy_is_detected(self):
        def mutate(r, context):
            r.text += "!"
            return r

        self.assertEqual(self.run_stages(mutate)["outcome"], "completed")
        event = self.assert_consistent("same!")
        self.assertEqual([m["text"] for m in event["messages"]], ["same!"])

    def test_text_only_new_reply_with_default_messages_follows_the_body(self):
        self.assertEqual(self.run_stages(lambda r, c: Reply("different"))["outcome"], "completed")
        self.assert_consistent("different")

    def test_emptying_messages_keeps_body_and_never_commits_empty_text(self):
        self.assertEqual(self.run_stages(lambda r, c: Reply("same", {}, []))["outcome"],
                         "completed")
        self.assert_consistent("same")
        self.assertEqual(self.run_stages(lambda r, c: Reply("  ", {}, []))["outcome"], "failed")

    def test_invalid_messages_type_fails_the_stage_instead_of_raising(self):
        self.assertEqual(self.run_stages(lambda r, c: Reply("same", {}, None))["outcome"],
                         "failed")
        self.assert_failed_retryable()
        self.assertEqual(self.run_stages(lambda r, c: Reply("same", {}, "same"))["outcome"],
                         "failed")
        self.assertEqual(self.run_stages(lambda r, c: Reply("same", {}, [3]))["outcome"],
                         "failed")

    def test_break_tag_only_body_is_a_failure(self):
        self.assertEqual(
            self.run_stages(lambda r, c: Reply("<message-break>"))["outcome"], "failed")
        self.assert_failed_retryable()
        self.assertEqual(
            self.run_stages(lambda r, c: Reply("<message-break>", {}, ["same"]))["outcome"],
            "failed")

    def test_composed_stages_keep_text_equal_to_joined_messages(self):
        def mutate(r, context):
            r.text += "!"
            return r

        def messages_only(r, context):
            return Reply(r.text, r.usage, ["x", "y"])

        def split_by_tag(r, context):
            return Reply(r.text + "\n<message-break>\n끝", r.usage, r.messages)

        def clear(r, context):
            return Reply(r.text, r.usage, [])

        self.assertEqual(self.run_stages(mutate, messages_only, split_by_tag, clear)["outcome"],
                         "completed")
        # 마지막 clear가 messages를 비웠으므로 본문 기준으로 다시 나뉜다(태그는 이미 사라졌다).
        event = self.assert_consistent("x\n\ny\n\n끝")
        self.assertEqual([m["text"] for m in event["messages"]], ["x\n\ny\n\n끝"])

    def test_composition_without_final_clear_keeps_tag_split(self):
        def split_by_tag(r, context):
            return Reply(r.text + "\n<message-break>\n끝", r.usage, r.messages)

        self.assertEqual(self.run_stages(split_by_tag)["outcome"], "completed")
        event = self.assert_consistent("same\n\n끝")
        self.assertEqual([m["text"] for m in event["messages"]], ["same", "끝"])


class ProactiveTriggerMatchTest(ExtensionCase):
    def setUp(self):
        super().setUp()
        self.restart()
        self.assertEqual(self.complete()["outcome"], "completed")
        self.clock.set(2026, 12, 2, 10, 0)

    def add_item(self, hours_from_now):
        due = (self.clock() + timedelta(hours=hours_from_now)).isoformat()
        return self.app.schedule.add("promise", due, 1, "주제", self.app.engine.events())

    def tick_with(self, trigger):
        self.restart(proactive_policy=FixedPolicy((trigger, "fixed")))
        before = len(self.responder.contexts)
        result = self.app.tick()
        return result, len(self.responder.contexts) - before

    def test_valid_due_item_is_sent(self):
        item = self.add_item(-1)
        result, calls = self.tick_with(
            {"id": f"promise:{item['id']}", "kind": "promise", "schedule_id": item["id"]})
        self.assertTrue(result["sent"], result)
        self.assertEqual(calls, 1)

    def test_mismatched_or_not_due_items_are_rejected_before_generation(self):
        item = self.add_item(-1)
        future = self.add_item(5)
        cancelled = self.add_item(-2)
        self.app.schedule.set_status(cancelled["id"], "cancelled")
        cases = {
            "not_pending": {"id": f"promise:{cancelled['id']}", "kind": "promise",
                            "schedule_id": cancelled["id"]},
            "not_due_yet": {"id": f"promise:{future['id']}", "kind": "promise",
                            "schedule_id": future["id"]},
            "kind_mismatch": {"id": f"anniversary:{item['id']}", "kind": "anniversary",
                              "schedule_id": item["id"]},
            "id_mismatch": {"id": "promise:other", "kind": "promise",
                            "schedule_id": item["id"]},
            "blank_id": {"id": " ", "kind": "check_in", "schedule_id": None},
        }
        for name, trigger in cases.items():
            with self.subTest(name=name):
                result, calls = self.tick_with(trigger)
                self.assertEqual(result, {"sent": False, "reason": "policy_error"})
                self.assertEqual(calls, 0)          # 모델을 부르지 않았다.


class ObservationIsolationTest(ExtensionCase):
    def test_emotion_failure_in_observation_keeps_postprocess_results(self):
        class FailsWithAppraisals:
            name = "fails-after-appraisal"

            def compute(self, appraisals, now, character):
                if appraisals:
                    raise ValueError("비밀 감정 원문")
                return {"character_mood": {}, "user_mood": None, "history": []}

        self.restart(emotion_model=FailsWithAppraisals())
        seq = self.say("보리차를 좋아해")
        self.analyzer.push({
            "memories": [{"text": "보리차를 좋아한다", "source_seqs": [seq]}],
            "appraisals": [{"kind": "care_received", "source_seq": seq}]})
        self.assertEqual(self.app.process_next_turn()["outcome"], "completed")
        with self.assertLogs("companion_engine.runtime", level="WARNING") as logs:
            result = self.app.process_next_analysis()
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["analysis"]["applied"], 2)       # 롤백되지 않았다.
        self.assertEqual(len(self.app.affect.list()), 1)
        self.assertEqual([m["text"] for m in self.memory.list()], ["보리차를 좋아한다"])
        self.assertNotIn("비밀", "\n".join(logs.output))


class ConfigVersionTagTest(ExtensionCase):
    def test_prompt_builder_and_stages_get_name_only_tags(self):
        def terse(context):
            from companion_engine.response import default_prompt
            return default_prompt(context)

        plain = self.app.config_version
        self.restart(responder=PersonaResponder(RecordingModel(), prompt_builder=terse),
                     turn_stages=(tag_stage("A"), tag_stage("B")),
                     reply_stages=(suffix_stage("C"),))
        self.assertEqual(
            self.app.config_version,
            plain.replace("scripted-mock", "recording-model")
            + "+prompt:terse+turn:stage_A/stage_B+reply:reply_stage_C")
        self.restart(responder=PersonaResponder(RecordingModel()))
        self.assertEqual(self.app.config_version, plain.replace("scripted-mock", "recording-model"))


if __name__ == "__main__":
    unittest.main()
