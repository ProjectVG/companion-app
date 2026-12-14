"""세계 상태 저장(world_* 표). 대화 로그와 같은 SQLite 파일에 둔다."""

import json


class WorldStore:
    def __init__(self, db):
        self.db = db
        db.execute("CREATE TABLE IF NOT EXISTS world_days "
                   "(life_day TEXT PRIMARY KEY, body TEXT NOT NULL)")

    def get(self, life_day):
        rows = self.db.execute("SELECT body FROM world_days WHERE life_day=?", (life_day,))
        return json.loads(rows[0][0]) if rows else None

    def put(self, life_day, body):
        self.db.execute("INSERT OR REPLACE INTO world_days VALUES (?, ?)",
                        (life_day, json.dumps(body, ensure_ascii=False)))

    def days(self, *, since=""):
        """since 이후의 계획(날짜 순)."""
        return [json.loads(row[0]) for row in self.db.execute(
            "SELECT body FROM world_days WHERE life_day>=? ORDER BY life_day", (since,))]

    def last_before(self, life_day):
        rows = self.db.execute("SELECT MAX(life_day) FROM world_days WHERE life_day<?", (life_day,))
        return rows[0][0] if rows else None
