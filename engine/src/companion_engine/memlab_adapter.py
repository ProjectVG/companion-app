"""고정 버전 memlab의 앱 연결. 검색·추출·삭제 규칙은 원본 부품에 위임한다."""

import json
import sys
from pathlib import Path

from .memory import MemoryRuleError

VENDOR = Path(__file__).resolve().parents[2] / "vendor" / "memlab"
sys.path.insert(0, str(VENDOR))

from memlab.engine import Config, MemoryEngine
from memlab.store import Store


class ModelBridge:
    """원문 캐시를 추가하지 않고 앱의 공통 API 예산을 사용한다."""

    cache = None

    def __init__(self, responder):
        self.responder = responder
        self.last_error = None

    def call_json(self, *, purpose, prompt_version, system, payload,
                  schema=None, message_ids=None, **options):
        from memlab.llm import LLMUnavailable
        try:
            result = self.responder.request(
                json.dumps(payload, ensure_ascii=False),
                system + "\nJSON 객체만 반환한다. 응답 스키마:\n" + json.dumps(schema, ensure_ascii=False))
            text = result.text.strip()
            if text.startswith("```"):
                text = "".join(text.splitlines(keepends=True)[1:-1]).strip()
            parsed = json.loads(text)
            if not isinstance(parsed, dict):
                raise ValueError("invalid result")
            return parsed
        except Exception as error:
            self.last_error = getattr(error, "code", type(error).__name__)
            raise LLMUnavailable("model_unavailable") from None


class MemlabMemory:
    def __init__(self, path, clock, character_id, *, responder, embedder=None,
                 reranker=None, config=None, persona=None):
        self.clock = clock
        self.user_id = "local-user"
        self.character_id = character_id
        self.store = Store(path)
        self.engine = MemoryEngine(self.store, ModelBridge(responder), embedder,
                                   config or Config(), reranker=reranker)
        if persona:
            from .persona_prompt import persona_facts
            self.engine.set_persona(character_id, {
                "name": persona["name"], "facts": persona_facts(persona)})

    def sync(self, events):
        # 이벤트 로그가 기준이다. 이미 기록한 ID는 원본 ingest가 중복 제거한다.
        for event in events:
            if event["type"] not in ("input.accepted", "reply.completed", "proactive.sent"):
                continue
            message_id = f"event-{event['seq']}"
            if not event.get("text"):
                if self.store.message(message_id):
                    self.engine.delete_message_evidence(message_id)
                continue
            self.engine.ingest({
                "id": message_id, "user_id": self.user_id,
                "character_id": self.character_id, "ts": event["at"],
                "speaker": "user" if event["type"] == "input.accepted" else "character",
                "text": event["text"],
            })

    def schedule_candidates(self, now):
        result = []
        for candidate in self.engine.triggers(self.user_id, self.character_id, now.isoformat()):
            kind = {"upcoming": "promise", "pending_outcome": "promise",
                    "anniversary": "anniversary", "char_life": "character_life"}.get(candidate["type"])
            if kind is None:
                continue
            memory = self.engine.lookup(candidate["memory_id"])
            if memory.get("deleted") or not memory.get("text"):
                continue
            evidence = candidate.get("evidence", [])
            source = next((int(ref.removeprefix("event-")) for ref in evidence
                           if ref.startswith("event-")), None)
            due = candidate.get("due", now.date().isoformat())
            result.append({
                "id": "memory:" + candidate["type"] + ":" + candidate["memory_id"],
                "kind": kind, "due_at": due + "T09:00:00" + now.strftime("%z")[:3] + ":" + now.strftime("%z")[3:],
                "source_seq": source, "topic": memory["text"], "status": "pending"})
        return result

    def active_scene(self):
        frame = self.store.frame(self.user_id, self.character_id)
        return {"id": frame["scene_id"], "source": "memlab"} if frame["scene_id"] else None

    def latest_resumable_scene(self):
        scenes = self.store.scenes(self.user_id, self.character_id)
        return {"id": scenes[-1]["scene_id"], "source": "memlab"} if scenes else None

    def process_pending(self):
        return self.engine.process_pending(user_id=self.user_id)

    def retrieve(self, query, *, now, active_scene_id=None):
        result = self.engine.recall({
            "user_id": self.user_id, "character_id": self.character_id,
            "text": query, "now": now, "scene": active_scene_id, "budget_tokens": 700,
        })
        return result["cards"]

    @staticmethod
    def _mapped(memory):
        result = dict(memory)
        result["source_seqs"] = [
            int(source["message_id"].removeprefix("event-"))
            for source in memory.get("sources", [])
            if source["message_id"].startswith("event-")]
        return result

    def list(self):
        return [self._mapped(memory) for memory in
                self.engine.list_memories(self.user_id, self.character_id)]

    def _find(self, memory_id):
        found = next((memory for memory in self.list() if memory["id"] == memory_id), None)
        if found is None:
            raise MemoryRuleError("unknown_memory")
        return found

    def correct(self, memory_id, new_text, **options):
        self._find(memory_id)
        if not isinstance(new_text, str) or not new_text.strip():
            raise MemoryRuleError("empty_text")
        new_id = self.engine.edit(memory_id, new_text, ts=self.clock())
        return self._find(new_id)

    def set_archived(self, memory_id, archived):
        self._find(memory_id)
        operation = self.engine.archive if archived else self.engine.restore
        operation(memory_id, ts=self.clock())
        return self._find(memory_id)

    def delete(self, memory_id):
        memory = self._find(memory_id)
        self.engine.delete(memory_id, ts=self.clock())
        return memory["source_seqs"]

    def tombstones(self):
        # 비가역 삭제의 원문·주장은 반환하지 않는다.
        return []

    def add(self, **options):
        raise MemoryRuleError("use_memlab_extraction")

    def export(self):
        return self.engine.export(self.user_id)

    def wipe(self):
        self.engine.delete_user(self.user_id)

    def close(self):
        self.store.conn.close()
