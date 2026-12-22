"""CompanionStorage의 SQLite 구현. SQL과 파일 경로는 이 모듈 안에서만 안다.

기존 Database·SqliteEventStore와 스키마(SCHEMA_VERSION=1)는 그대로 쓴다. runtime은 이 모듈이
돌려주는 연산만 호출하므로 SQL 문자열, 파일 삭제, 후처리 큐 테이블을 알지 못한다.
"""

import json
import os
from pathlib import Path

from .affect import AffectStore
from .memory import MemoryStore
from .native_memory import NativeMemory
from .proactive import Schedule
from .scenes import Scenes
from .store import Database, SqliteEventStore, dumps
from .telemetry import Telemetry
from .world.sns import SnsStore
from .world.store import WorldStore


class SqliteStorage:
    def __init__(self, db, path):
        self.db = db
        self.path = path
        self.events = SqliteEventStore(db)

    @classmethod
    def open(cls, db_path):
        return cls(Database(db_path), db_path)

    # 원자 구간

    def atomic(self):
        return self.db.transaction()

    # 설정

    def settings_get(self, key):
        rows = self.db.execute("SELECT value FROM settings WHERE key=?", (key,))
        return json.loads(rows[0][0]) if rows else None

    def settings_put(self, items):
        with self.db.transaction() as conn:
            for key, value in items.items():
                conn.execute("INSERT OR REPLACE INTO settings VALUES (?, ?)",
                             (key, dumps(value)))

    # 후처리 작업

    def jobs_recover(self):
        self.db.execute("UPDATE analysis_jobs SET status='pending' WHERE status='running'")

    def jobs_enqueue(self, turn_id, attempt, reply_seq):
        self.db.execute("INSERT OR IGNORE INTO analysis_jobs VALUES (?, ?, ?, 'pending')",
                        (turn_id, attempt, reply_seq))

    def jobs_claim_next(self):
        with self.db.transaction():
            rows = self.db.execute(
                "SELECT turn_id, attempt, reply_seq FROM analysis_jobs "
                "WHERE status='pending' ORDER BY reply_seq LIMIT 1")
            if not rows:
                return None
            turn_id, attempt, seq = rows[0]
            self.db.execute("UPDATE analysis_jobs SET status='running' "
                            "WHERE turn_id=? AND attempt=?", (turn_id, attempt))
            return turn_id, attempt, seq

    def jobs_requeue(self, key):
        self.jobs_finish(key, "pending")

    def jobs_finish(self, key, status):
        self.db.execute("UPDATE analysis_jobs SET status=? WHERE turn_id=? AND attempt=?",
                        (status, key[0], key[1]))

    def jobs_any_running(self):
        return bool(self.db.execute(
            "SELECT 1 FROM analysis_jobs WHERE status='running' LIMIT 1"))

    # 지표

    def metrics_save(self, key, body):
        # REPLACE는 행을 지우고 다시 넣어 최근 순서를 바꾼다. 같은 행을 갱신한다.
        with self.db.transaction() as conn:
            conn.execute("INSERT INTO turn_metrics VALUES (?, ?, ?) "
                         "ON CONFLICT(turn_id, attempt) DO UPDATE SET body=excluded.body",
                         (key[0], key[1], dumps(body)))

    def metrics_get(self, key):
        rows = self.db.execute("SELECT body FROM turn_metrics WHERE turn_id=? AND attempt=?",
                               (key[0], key[1]))
        return json.loads(rows[0][0]) if rows else None

    def metrics_recent(self, limit=100):
        return [json.loads(row[0]) for row in self.db.execute(
            "SELECT body FROM turn_metrics ORDER BY rowid DESC LIMIT ?", (limit,))]

    # 데이터 관리

    def export_rows(self):
        return {"turn_metrics": [json.loads(r[0]) for r in self.db.execute(
            "SELECT body FROM turn_metrics")]}

    def compact(self):
        self.db.compact()

    def close(self):
        self.db.close()

    def destroy(self):
        """파일과 journal·wal·shm을 지운다. close() 뒤에만 부른다."""
        if self.path == ":memory:":
            return
        base = Path(self.path)
        for candidate in (base, Path(str(base) + "-journal"),
                          Path(str(base) + "-wal"), Path(str(base) + "-shm")):
            if candidate.exists():
                os.remove(candidate)

    # 도메인 저장소

    def affect(self, clock):
        return AffectStore(self.db, clock)

    def schedule(self, clock):
        return Schedule(self.db, clock)

    def scenes(self, clock):
        return Scenes(self.db, clock)

    def telemetry(self, is_enabled, *, app_version, config_version):
        return Telemetry(self.db, is_enabled, app_version=app_version,
                         config_version=config_version)

    def world(self):
        return WorldStore(self.db)

    def sns(self):
        if getattr(self, "_sns", None) is None:
            self._sns = SnsStore(self.db)
        return self._sns

    def native_memory(self, clock):
        return NativeMemory(MemoryStore(self.db, clock), Scenes(self.db, clock))
