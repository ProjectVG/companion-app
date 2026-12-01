"""Gemini 대화 연결과 평가 예산 예약. 예약은 실패·종료 후에도 환급하지 않는다."""

from contextlib import contextmanager
from decimal import Decimal
import json
import sqlite3
from pathlib import Path

from .gemini import DEFAULT_MODEL, GeminiClient, GeminiError
from .runtime import Reply, ResponderError


class EvaluationBudget:
    """1만 원 예산 중 8천 원까지, 호출당 200원을 보수적으로 예약한다."""

    def __init__(self, path):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.path = str(path)
        with self.connection() as db:
            db.execute("CREATE TABLE IF NOT EXISTS reservations (id INTEGER PRIMARY KEY, actual_usd TEXT)")

    @contextmanager
    def connection(self):
        db = sqlite3.connect(self.path, timeout=30)
        try:
            with db:
                yield db
        finally:
            db.close()

    def reserve(self):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            count = db.execute("SELECT COUNT(*) FROM reservations").fetchone()[0]
            if count >= 40:
                raise ResponderError("evaluation_budget_exhausted", retryable=False)
            return db.execute("INSERT INTO reservations DEFAULT VALUES").lastrowid

    def summary(self):
        with self.connection() as db:
            rows = db.execute("SELECT actual_usd FROM reservations").fetchall()
        known = sum((Decimal(row[0]) for row in rows if row[0] is not None), Decimal(0))
        return {"reserved_calls": len(rows), "reserved_krw": len(rows) * 200,
                "reservation_limit_krw": 8000, "approved_limit_krw": 10000,
                "known_cost_usd": str(known),
                "unknown_cost_calls": sum(row[0] is None for row in rows)}

    def record(self, reservation, usage):
        with self.connection() as db:
            db.execute("UPDATE reservations SET actual_usd=? WHERE id=?",
                       (str(usage.cost_usd), reservation))


class GeminiResponder:
    name = DEFAULT_MODEL

    def __init__(self, budget, *, client=None):
        self.budget = budget
        self.client = client or GeminiClient()
        if self.client.model != DEFAULT_MODEL:
            raise ValueError("evaluation pricing requires the pinned model")

    def generate(self, context):
        from datetime import datetime
        from .persona_prompt import build_messages
        history = [
            {"speaker": "user" if event["type"] == "input.accepted" else "character",
             "text": event["text"]}
            for event in context["transcript"] if event.get("text")]
        if context["mode"] == "proactive":
            current = "너의 관점에서 먼저 말을 건다. " + json.dumps(context["trigger"], ensure_ascii=False)
        else:
            inputs = context["inputs"]["carried_over"] + context["inputs"]["reply_to"]
            current = "\n".join(item["text"] for item in inputs if item.get("text"))
        persona = context["character"].get("persona")
        if persona is None:
            raise ResponderError("persona_missing", retryable=False)
        memory_text = "\n".join(card["text"] for card in context.get("memories", []))
        messages = build_messages(
            persona, memory_text, datetime.fromisoformat(context["time"]["now"]),
            history, current, anchor=True)
        instructions = [message["content"] for message in messages if message["role"] == "system"]
        instructions.append("현재 감정과 관계를 표현에 반영한다. " + json.dumps(
            {"affect": context["affect"], "instructions": context.get("instructions", [])},
            ensure_ascii=False))
        chat = [{"role": "model" if message["role"] == "assistant" else "user",
                 "text": message["content"]}
                for message in messages if message["role"] != "system"]
        result = self.request(chat, "\n".join(instructions))
        return Reply(result.text, {"cost_usd": str(result.usage.cost_usd),
                                 "tokens": result.usage.total_tokens})

    def request(self, text, instruction):
        messages = text if isinstance(text, list) else [{"role": "user", "text": text}]
        serialized = json.dumps(messages, ensure_ascii=False) + instruction
        if len(serialized.encode("utf-8")) > 32000:
            raise ResponderError("context_too_large", retryable=False)
        # 인증 실패는 비용 예약 이전에 확인한다.
        self.client._api_key()
        reservation = self.budget.reserve()
        try:
            result = self.client.generate(
                messages,
                max_output_tokens=1024, system_instruction=instruction)
        except GeminiError as error:
            if error.usage is not None:
                self.budget.record(reservation, error.usage)
            raise ResponderError(error.code, retryable=error.code != "missing_api_key") from None
        self.budget.record(reservation, result.usage)
        if result.finish_reason == "MAX_TOKENS":
            raise ResponderError("output_truncated", retryable=True)
        return result
