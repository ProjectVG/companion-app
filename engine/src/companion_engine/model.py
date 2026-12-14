"""Gemini 대화 연결과 평가 예산 예약. 예약은 실패·종료 후에도 환급하지 않는다."""

from contextlib import contextmanager
from decimal import Decimal
import json
import sqlite3
from pathlib import Path

from .gemini import DEFAULT_MODEL, GeminiClient, GeminiError
from .ports import ModelText, ResponderError
from .response import PersonaResponder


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

    def checkpoint(self):
        return self.summary()

    def since(self, checkpoint):
        current = self.summary()
        return {
            "api_calls": current["reserved_calls"] - checkpoint["reserved_calls"],
            "all_stages_known_cost_usd": str(
                Decimal(current["known_cost_usd"]) - Decimal(checkpoint["known_cost_usd"])),
            "unknown_cost_calls": current["unknown_cost_calls"] - checkpoint["unknown_cost_calls"],
        }

    def record_usage(self, reservation, *, input_tokens=None, output_tokens=None,
                     total_tokens=None, cost_usd=None):
        """usage.DailyUsageMeter와 같은 호출 형태. 평가 예산은 비용만 남긴다."""
        if cost_usd is not None:
            self.record_cost(reservation, cost_usd)

    def record(self, reservation, usage):
        self.record_cost(reservation, usage.cost_usd)

    def record_cost(self, reservation, cost_usd):
        with self.connection() as db:
            db.execute("UPDATE reservations SET actual_usd=? WHERE id=?",
                       (str(cost_usd), reservation))


class GeminiModel:
    name = DEFAULT_MODEL

    def __init__(self, budget, *, client=None):
        self.budget = budget
        self.client = client or GeminiClient()
        if self.client.model != DEFAULT_MODEL:
            raise ValueError("evaluation pricing requires the pinned model")

    def request(self, text, instruction):
        messages = text if isinstance(text, list) else [{"role": "user", "text": text}]
        messages = [{"role": "model" if message["role"] == "assistant" else message["role"],
                     "text": message["text"]} for message in messages]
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
        return ModelText(result.text, {"cost_usd": str(result.usage.cost_usd),
                                       "tokens": result.usage.total_tokens})


class GeminiResponder(PersonaResponder):
    """기존 생성자 호출을 유지하는 호환 경계."""

    def __init__(self, budget, *, client=None):
        super().__init__(GeminiModel(budget, client=client))

    def request(self, text, instruction):
        return self.model.request(text, instruction)
