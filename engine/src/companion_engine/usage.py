"""실사용 모델 호출의 날짜별 사용량 기록과 하루 호출 상한.

평가용 평생 상한(model.EvaluationBudget)과 파일을 나눈다. 시각·토큰·비용만 남기고 대화
원문은 남기지 않는다. 호출 수는 요청 전에 세므로 실패하거나 중단한 호출도 포함한다.
날짜는 PC의 현지 날짜다.
"""

from contextlib import contextmanager
from datetime import datetime
from decimal import Decimal
import sqlite3
from pathlib import Path

from .ports import ResponderError

DEFAULT_DAILY_CALL_LIMIT = 300


def _local_now():
    return datetime.now().astimezone()


def _totals(rows):
    """(input_tokens, output_tokens, total_tokens, cost_usd) 행들의 합계."""
    rows = list(rows)
    return {
        "calls": len(rows),
        "input_tokens": sum(row[0] or 0 for row in rows),
        "output_tokens": sum(row[1] or 0 for row in rows),
        "total_tokens": sum(row[2] or 0 for row in rows),
        "known_cost_usd": str(sum((Decimal(row[3]) for row in rows if row[3] is not None),
                                  Decimal(0))),
        "unknown_cost_calls": sum(row[3] is None for row in rows),
    }


class DailyUsageMeter:
    """daily_call_limit은 하루 호출 상한이며 0은 무제한이다."""

    def __init__(self, path, *, daily_call_limit=DEFAULT_DAILY_CALL_LIMIT, clock=_local_now):
        if type(daily_call_limit) is not int or daily_call_limit < 0:
            raise ValueError("invalid daily call limit")
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.path = str(path)
        self.daily_call_limit = daily_call_limit
        self._clock = clock
        with self.connection() as db:
            db.execute("CREATE TABLE IF NOT EXISTS calls (id INTEGER PRIMARY KEY, "
                       "day TEXT NOT NULL, input_tokens INTEGER, output_tokens INTEGER, "
                       "total_tokens INTEGER, cost_usd TEXT)")
            db.execute("CREATE INDEX IF NOT EXISTS calls_day ON calls (day)")

    @contextmanager
    def connection(self):
        db = sqlite3.connect(self.path, timeout=30)
        try:
            with db:
                yield db
        finally:
            db.close()

    def _today(self):
        return self._clock().date().isoformat()

    def reserve(self):
        """호출 하나를 센다. 오늘 상한에 닿았으면 세지 않고 실패한다."""
        day = self._today()
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            count = db.execute("SELECT COUNT(*) FROM calls WHERE day=?", (day,)).fetchone()[0]
            if self.daily_call_limit and count >= self.daily_call_limit:
                # 날짜가 바뀌거나 상한을 올리면 풀리므로 다시 시도할 수 있다.
                raise ResponderError("daily_call_limit_reached", retryable=True)
            return db.execute("INSERT INTO calls (day) VALUES (?)", (day,)).lastrowid

    def record_usage(self, reservation, *, input_tokens=None, output_tokens=None,
                     total_tokens=None, cost_usd=None):
        with self.connection() as db:
            db.execute("UPDATE calls SET input_tokens=?, output_tokens=?, total_tokens=?, "
                       "cost_usd=? WHERE id=?",
                       (input_tokens, output_tokens, total_tokens,
                        None if cost_usd is None else str(cost_usd), reservation))

    def _rows(self):
        with self.connection() as db:
            return db.execute("SELECT day, input_tokens, output_tokens, total_tokens, cost_usd "
                              "FROM calls ORDER BY day, id").fetchall()

    def summary(self):
        rows, days = self._rows(), {}
        for row in rows:
            days.setdefault(row[0], []).append(row[1:])
        return {"daily_call_limit": self.daily_call_limit, "today": self._today(),
                **_totals(row[1:] for row in rows),
                "days": [{"date": day, **_totals(items)} for day, items in days.items()]}

    def wipe(self):
        """전체 삭제(E9). 호출 기록을 지우고 파일을 다시 쓴다."""
        db = sqlite3.connect(self.path, timeout=30)
        try:
            with db:
                db.execute("DELETE FROM calls")
            db.execute("VACUUM")
        finally:
            db.close()

    def checkpoint(self):
        return self.summary()

    def since(self, checkpoint):
        current = self.summary()
        return {
            "api_calls": current["calls"] - checkpoint["calls"],
            "all_stages_known_cost_usd": str(
                Decimal(current["known_cost_usd"]) - Decimal(checkpoint["known_cost_usd"])),
            "unknown_cost_calls": current["unknown_cost_calls"] - checkpoint["unknown_cost_calls"],
        }
