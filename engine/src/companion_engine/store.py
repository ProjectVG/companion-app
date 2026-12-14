"""엔진 영속성. Python 표준 라이브러리 sqlite3만 사용한다.

- 한 PC, 한 사용자, 한 프로세스를 가정한다. 호출 직렬화는 상위(runtime)의 잠금이 맡는다.
- 상태를 바꾸는 작업은 `Database.transaction()` 안에서 원자적으로 반영한다.
- 이벤트 로그는 append 전용이다. 예외는 사용자가 요청한 원문 삭제(redaction) 하나뿐이다.
"""

import json
import shutil
import sqlite3
import threading
from contextlib import contextmanager
from copy import deepcopy
from datetime import date
from pathlib import Path

SCHEMA_VERSION = 1
# {이전 버전: 다음 버전으로 올리는 SQL 문장 목록}. 버전을 올릴 때 여기에 더한다.
MIGRATIONS = {}


class SchemaTooNew(RuntimeError):
    """더 새 앱이 만든 데이터다. 덮어쓰지 않고 시작을 거부한다(E13)."""

_SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY,
    type TEXT NOT NULL,
    body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_type ON events(type);
CREATE TABLE IF NOT EXISTS memories (
    id TEXT PRIMARY KEY,
    body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memory_tombstones (
    id TEXT PRIMARY KEY,
    deleted_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS appraisals (
    id INTEGER PRIMARY KEY,
    body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS schedule (
    id TEXT PRIMARY KEY,
    body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scenes (
    id TEXT PRIMARY KEY,
    body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS turn_metrics (
    turn_id TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (turn_id, attempt)
);
CREATE TABLE IF NOT EXISTS telemetry (
    bucket TEXT NOT NULL,
    name TEXT NOT NULL,
    count INTEGER NOT NULL,
    total_ms REAL NOT NULL,
    PRIMARY KEY (bucket, name)
);
CREATE TABLE IF NOT EXISTS analysis_jobs (
    turn_id TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    reply_seq INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    PRIMARY KEY (turn_id, attempt)
);
"""


def dumps(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


class Database:
    """SQLite 파일 하나. path가 ':memory:'면 테스트용 휘발성 DB다."""

    def __init__(self, path):
        self.path = path if path == ":memory:" else Path(path)
        if self.path != ":memory:":
            self.path.parent.mkdir(parents=True, exist_ok=True)
        # 트랜잭션은 직접 연다(isolation_level=None). 서버 스레드에서 공유하므로
        # check_same_thread를 끄고, 접근은 _lock과 상위 잠금으로 직렬화한다.
        self._conn = sqlite3.connect(
            str(self.path), isolation_level=None, check_same_thread=False
        )
        self._lock = threading.RLock()
        self._depth = 0
        self._check_version()
        self._conn.execute("PRAGMA journal_mode=DELETE")
        self._conn.execute("PRAGMA synchronous=FULL")
        self._conn.execute("PRAGMA secure_delete=ON")
        with self.transaction():
            # executescript는 열린 트랜잭션을 커밋해 버리므로 문장 단위로 실행한다.
            for statement in _SCHEMA.split(";"):
                if statement.strip():
                    self._conn.execute(statement)
            row = self._conn.execute(
                "SELECT value FROM meta WHERE key='schema_version'"
            ).fetchone()
            if row is None:
                self._conn.execute(
                    "INSERT INTO meta VALUES ('schema_version', ?)",
                    (str(SCHEMA_VERSION),),
                )
            elif int(row[0]) != SCHEMA_VERSION:
                raise RuntimeError("unsupported schema version")

    def _check_version(self):
        """더 새 형식이면 거부하고, 더 옛 형식이면 backup/<날짜>.sqlite3로 복사한 뒤 올린다."""
        has_meta = self._conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'").fetchone()
        row = has_meta and self._conn.execute(
            "SELECT value FROM meta WHERE key='schema_version'").fetchone()
        if not row:
            return
        version = int(row[0])
        if version > SCHEMA_VERSION:
            self._conn.close()
            raise SchemaTooNew()
        if version == SCHEMA_VERSION or self.path == ":memory:":
            return
        backup = self.path.parent / "backup" / f"{date.today().isoformat()}.sqlite3"
        backup.parent.mkdir(exist_ok=True)
        if not backup.exists():
            shutil.copy2(self.path, backup)
        with self.transaction() as conn:
            for step in range(version, SCHEMA_VERSION):
                for statement in MIGRATIONS[step]:
                    conn.execute(statement)
            conn.execute("UPDATE meta SET value=? WHERE key='schema_version'",
                         (str(SCHEMA_VERSION),))

    @contextmanager
    def transaction(self):
        """중첩 가능한 원자 구간. 가장 바깥 구간이 끝날 때만 커밋한다."""
        with self._lock:
            outer = self._depth == 0
            if outer:
                self._conn.execute("BEGIN IMMEDIATE")
            self._depth += 1
            try:
                yield self._conn
            except BaseException:
                self._depth -= 1
                if outer:
                    self._conn.execute("ROLLBACK")
                raise
            else:
                self._depth -= 1
                if outer:
                    self._conn.execute("COMMIT")

    def execute(self, sql, params=()):
        with self._lock:
            return self._conn.execute(sql, params).fetchall()

    def compact(self):
        """삭제한 내용이 빈 페이지에 남지 않도록 파일을 다시 쓴다."""
        with self._lock:
            self._conn.execute("VACUUM")

    def close(self):
        with self._lock:
            self._conn.close()


class ListEventStore:
    """메모리 이벤트 저장소. 계약 참조 구현과 테스트용."""

    def __init__(self, events=()):
        self._events = deepcopy(list(events))

    def load(self):
        return deepcopy(self._events)

    def append(self, event):
        if event["seq"] != len(self._events) + 1:
            raise RuntimeError("seq gap")
        self._events.append(deepcopy(event))

    def replace(self, event):
        self._events[event["seq"] - 1] = deepcopy(event)


class SqliteEventStore:
    """이벤트 로그를 SQLite에 저장한다. append는 커밋된 뒤에 반환한다."""

    def __init__(self, db):
        self.db = db

    def transaction(self):
        return self.db.transaction()

    def load(self):
        rows = self.db.execute("SELECT seq, body FROM events ORDER BY seq")
        events = [json.loads(body) for _, body in rows]
        for expected, event in enumerate(events, 1):
            if event["seq"] != expected:
                raise RuntimeError("event log has a gap")
        return events

    def append(self, event):
        with self.db.transaction() as conn:
            conn.execute(
                "INSERT INTO events (seq, type, body) VALUES (?, ?, ?)",
                (event["seq"], event["type"], dumps(event)),
            )

    def replace(self, event):
        with self.db.transaction() as conn:
            updated = conn.execute(
                "UPDATE events SET body=? WHERE seq=?", (dumps(event), event["seq"])
            ).rowcount
            if updated != 1:
                raise RuntimeError("unknown seq")
