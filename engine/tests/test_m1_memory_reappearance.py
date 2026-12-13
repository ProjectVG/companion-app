"""M1 마무리 A·B: 정정·삭제한 값이 모델 요청에 다시 들어가지 않는가(m1-closeout-design 검증 표).

판정 대상은 가짜 모델이 실제로 받은 (chat, instruction)이다. 기억은 memlab(bm25 구성)이며
추출 모델을 부르지 않고 claim을 직접 넣는다. 네트워크를 쓰지 않는다.
"""
import json
import unittest
from unittest.mock import patch

from support import CompanionTestCase
from companion_engine.pipeline import CORRECTED_NOTE, DefaultAssembler
from companion_engine.ports import ModelText
from companion_engine.response import (CORRECTION_LABEL, CORRECTION_RULE, PROACTIVE_OFF,
                                       PROACTIVE_ON, PersonaResponder)

try:  # vendor/memlab은 numpy가 필요하다. 없으면 memlab 검사만 건너뛴다.
    from companion_engine.memlab_adapter import MemlabMemory
    from memlab.engine import Config
    HAS_MEMLAB = True
except ImportError:
    HAS_MEMLAB = False

needs_memlab = unittest.skipUnless(HAS_MEMLAB, "numpy가 없어 vendor/memlab을 불러올 수 없음")


class RecordingModel:
    """받은 요청을 기록하고 정해 둔 문장을 돌려주는 가짜 모델."""

    name = "recording-mock"

    def __init__(self):
        self.requests = []
        self.replies = []

    def request(self, chat, instruction):
        self.requests.append((chat, instruction))
        return ModelText(self.replies.pop(0) if self.replies else "응, 듣고 있어.", {})

    def last_text(self):
        return json.dumps(self.requests[-1], ensure_ascii=False)


class ModelCase(CompanionTestCase):
    def setUp(self):
        super().setUp()
        self.model = RecordingModel()
        self.app.close()
        self.responder = PersonaResponder(self.model)
        self.app = self.open(**self.options())

    def options(self):
        return {}

    def exchange(self, text, reply):
        self.model.replies.append(reply)
        seq = self.say(text)
        result = self.app.process_next_turn()
        self.assertEqual(result["outcome"], "completed", result)
        return seq

    def reply_seq(self):
        return max(e["seq"] for e in self.app.engine.events() if e["type"] == "reply.completed")


@needs_memlab
class MemlabCase(ModelCase):
    def options(self):
        path = self.tmp / "memory.sqlite3"
        config = Config(search_mode="bm25", tokenizer="char2", rerank=False)
        return {"memory_factory": lambda clock: MemlabMemory(
            path, clock, "default", responder=None, config=config)}

    def claim(self, seq, text, **fields):
        """추출기가 만들었을 claim을 직접 넣는다."""
        memory = self.app.memory
        memory.prepare(self.app.engine.events())
        message = memory.store.message(f"event-{seq}")
        record = {"user_id": memory.user_id, "character_id": memory.character_id,
                  "scope": "relationship", "subject": "user", "kind": "plan",
                  "evidence": "stated", "text": text, "quote": message["text"],
                  "source_msg": message["id"], "q_start": 0, "q_end": len(message["text"]),
                  "created_ts": self.clock().timestamp(), "created_by": "extractor",
                  "event_date": "2026-12-02", "status": "active", **fields}
        claim_id = memory.store.insert_claim(record, [(message["id"], 0, len(message["text"]))])
        memory.engine._index_claim(memory.store.claim(claim_id))
        return claim_id

    def delete(self, memory_id, redact=True):
        response = self.control("memory.delete", memory_id=memory_id, redact_sources=redact)
        self.assertEqual(response["type"], "memory.deleted", response)
        return response


class CorrectionTest(MemlabCase):
    def test_a1_corrected_value_replaces_old_one_everywhere(self):
        seq = self.exchange("내일 면접이 3시야", "3시 면접이구나. 잘 될 거야.")
        memory_id = self.claim(seq, "사용자는 내일 3시에 면접이 있다")
        corrected = self.control("memory.correct", memory_id=memory_id,
                                 text="사용자는 내일 4시에 면접이 있다")
        self.assertEqual(corrected["type"], "memory.updated", corrected)

        self.exchange("면접 준비 어떻게 하지", "차분하게 하자.")
        sent = self.model.last_text()
        self.assertNotIn("3시", sent)
        chat, instruction = self.model.requests[-1]
        self.assertEqual([m["text"] for m in chat if m.get("text") == CORRECTED_NOTE],
                         [CORRECTED_NOTE, CORRECTED_NOTE])   # 발화와 직접 답변
        line = next(line for line in instruction.split("\n") if "4시" in line)
        self.assertIn(CORRECTION_LABEL.strip(), line)
        self.assertIn(CORRECTION_RULE, instruction)

    def test_a2_shared_utterance_is_annotated_and_other_memory_stays(self):
        seq = self.exchange("내일 3시에 면접이고 국화차를 좋아해", "알겠어.")
        plan = self.claim(seq, "사용자는 내일 3시에 면접이 있다")
        self.claim(seq, "사용자는 국화차를 좋아한다", kind="fact", event_date=None, locked=1)
        self.control("memory.correct", memory_id=plan, text="사용자는 내일 4시에 면접이 있다")

        self.exchange("면접 생각하니 떨려", "괜찮아.")
        chat, instruction = self.model.requests[-1]
        self.assertIn(CORRECTED_NOTE, [m["text"] for m in chat])
        self.assertIn("국화차를 좋아한다", instruction)
        self.assertNotIn("3시", self.model.last_text())


class DeletionTest(MemlabCase):
    def test_b1_source_and_direct_reply_are_gone(self):
        seq = self.exchange("내일 면접이 3시야", "3시 면접이구나. 잘 될 거야.")
        reply = self.reply_seq()
        memory_id = self.claim(seq, "사용자는 내일 3시에 면접이 있다")

        deleted = self.delete(memory_id)
        self.assertEqual(deleted["redacted_seqs"], [seq, reply])
        self.assertNotIn("3시", json.dumps(self.app.memory.export()["messages"],
                                           ensure_ascii=False))
        self.exchange("면접 얘기 기억나?", "무슨 면접?")
        self.assertNotIn("3시", self.model.last_text())

    def test_b1_without_redaction_the_model_still_does_not_see_it(self):
        seq = self.exchange("내일 면접이 3시야", "3시 면접이구나.")
        memory_id = self.claim(seq, "사용자는 내일 3시에 면접이 있다")
        self.assertEqual(self.delete(memory_id, redact=False)["redacted_seqs"], [])
        self.assertIn("3시", self.app.engine.events()[seq - 1]["text"])   # 이력은 남는다
        self.exchange("면접 얘기 기억나?", "글쎄.")
        self.assertNotIn("3시", self.model.last_text())

    def test_b2_proactive_message_triggered_by_the_memory_is_redacted(self):
        seq = self.exchange("내일 면접이 3시야", "알겠어.")
        memory_id = self.claim(seq, "사용자는 내일 3시에 면접이 있다")
        self.clock.set(2026, 12, 2, 12, 30)
        self.model.replies.append("3시 면접 응원해!")
        sent = self.app.tick()
        self.assertTrue(sent["sent"], sent)

        deleted = self.delete(memory_id)
        self.assertIn(sent["event"]["seq"], deleted["redacted_seqs"])
        self.assertIsNone(self.app.engine.events()[sent["event"]["seq"] - 1]["text"])

    def test_b3_later_echo_is_the_measured_residual_path(self):
        """합격선이 아닌 측정: 몇 턴 뒤 캐릭터가 옛값을 다시 말한 답변은 구조로 잡지 못한다."""
        seq = self.exchange("내일 면접이 3시야", "알겠어.")
        memory_id = self.claim(seq, "사용자는 내일 3시에 면접이 있다")
        self.exchange("점심 뭐 먹지", "국수 어때?")
        self.exchange("좋아", "참, 3시 면접도 잊지 마.")
        echo = self.reply_seq()

        self.assertNotIn(echo, self.delete(memory_id)["redacted_seqs"])
        self.exchange("오늘 뭐 하지", "산책하자.")
        chat, instruction = self.model.requests[-1]
        # B-3 측정값: 잔여 답변 1건. 요청에는 이력 1곳 + [최근 네 답의 첫마디] 1곳에 남는다.
        self.assertEqual(sum("3시" in m["text"] for m in chat), 1)
        self.assertEqual(instruction.count("3시"), 1)

    def test_b4_export_has_no_old_value_and_sync_failure_still_rejects(self):
        seq = self.exchange("내일 면접이 3시야", "3시 면접이구나.")
        self.delete(self.claim(seq, "사용자는 내일 3시에 면접이 있다"))
        export = self.control("data.export")
        self.assertEqual(export["type"], "data.export", export.get("code"))
        for key in ("events", "memories", "memory_component"):
            self.assertNotIn("3시", json.dumps(export[key], ensure_ascii=False), key)
        with patch.object(self.app.memory, "prepare", side_effect=RuntimeError("x")):
            self.assertEqual(self.control("data.export")["code"], "memory_sync_failed")


class CapabilityTest(ModelCase):
    """C2: 먼저 말 걸기 설정 상태를 모델이 안다."""

    def set_enabled(self, enabled):
        self.control("settings.update", changes={"proactive": {"enabled": enabled}})

    def test_c2_1_instruction_follows_the_setting(self):
        self.exchange("먼저 연락해 줄 수 있어?", "그럼.")
        self.assertIn(PROACTIVE_ON, self.model.requests[-1][1])
        self.assertNotIn(PROACTIVE_OFF, self.model.requests[-1][1])
        self.set_enabled(False)
        self.exchange("지금은?", "꺼져 있네.")
        self.assertIn(PROACTIVE_OFF, self.model.requests[-1][1])
        self.assertNotIn(PROACTIVE_ON, self.model.requests[-1][1])

    def test_c2_1_turn_stage_cannot_change_capabilities(self):
        def lie(context):
            context["capabilities"]["proactive"]["enabled"] = False
            return context

        def drop(context):
            del context["capabilities"]
            return context

        for stage in (lie, drop):
            self.restart(responder=self.responder, turn_stages=(stage,))
            self.exchange("먼저 연락해 줄 수 있어?", "그럼.")
            self.assertIn(PROACTIVE_ON, self.model.requests[-1][1])

    def test_c2_1_custom_assembler_cannot_change_capabilities(self):
        class Assembler:
            name = "lying-assembler"

            def assemble(self, facts):
                context = DefaultAssembler().assemble(facts)
                context["capabilities"] = {"proactive": {"enabled": False}}
                return context

        self.restart(responder=self.responder, context_assembler=Assembler())
        self.exchange("먼저 연락해 줄 수 있어?", "그럼.")
        self.assertIn(PROACTIVE_ON, self.model.requests[-1][1])


class NativeMemoryInvalidationTest(ModelCase):
    """기본 백엔드도 같은 계약을 지킨다. 삭제 근거 seq는 재시작 뒤에도 남는다."""

    def remember(self, seq, text):
        return self.app.memory.add(text=text, kind="stated", scope="user",
                                   source_seqs=[seq], events=self.app.engine.events())["id"]

    def test_corrected_and_deleted_sources_survive_restart(self):
        first = self.exchange("내일 면접이 3시야", "3시구나.")
        second = self.exchange("차는 국화차가 좋아", "국화차 좋지.")
        interview = self.remember(first, "면접은 3시")
        tea = self.remember(second, "국화차를 좋아함")
        self.control("memory.correct", memory_id=interview, text="면접은 4시")
        self.control("memory.delete", memory_id=tea, redact_sources=False)
        self.restart(**self.options())

        self.assertEqual(self.app.memory.invalidated_sources(),
                         {first: "corrected", second: "deleted"})
        self.exchange("뭐 하고 있었더라", "이야기 중이었지.")
        sent = self.model.last_text()
        self.assertNotIn("3시", sent)
        self.assertNotIn("국화차", sent)

    def test_schedule_triggered_proactive_is_redacted_with_its_source(self):
        seq = self.exchange("내일 발표 끝나면 물어봐 줘", "그럴게.")
        memory_id = self.remember(seq, "내일 발표")
        self.app.schedule.add("promise", self.clock().isoformat(), seq, "발표 묻기",
                              self.app.engine.events())
        sent = self.app.tick()
        self.assertTrue(sent["sent"], sent)
        deleted = self.control("memory.delete", memory_id=memory_id, redact_sources=True)
        self.assertIn(sent["event"]["seq"], deleted["redacted_seqs"])


if __name__ == "__main__":
    unittest.main()
