"""한 명짜리 데이터를 characters/liria/로 옮긴다(docs/desktop/design/characters.md 2.2절).

엔진이 데이터 폴더 잠금을 잡은 뒤, 저장소를 열기 전에 부른다. 어느 단계에서 꺼져도 다시 부르면
이어진다. 원본은 backup/before-characters/로 옮기고 14일 뒤 지운다(expire_backups).

- 복사는 characters/.migrating-liria/에 한다. 다 확인하고 character.json을 쓴 뒤 이름을 한 번에
  바꾼다. 그래서 characters/liria/는 완성된 것만 있고, 복사하다 만 폴더는 언제나 지워도 된다.
- memory.sqlite3은 WAL이라 본 파일만 옮기면 기억이 사라진다. 체크포인트가 끝나지 않으면 옮기지 않는다.
"""

import json
import logging
import os
import shutil
import sqlite3
from datetime import datetime, timedelta
from pathlib import Path

from .shared import SHARED_FILE, write_json
from .store import SCHEMA_VERSION, SchemaTooNew

log = logging.getLogger("companion_engine.migrate")

FIRST_ID = "liria"
DATABASES = ("companion.sqlite3", "memory.sqlite3")
_SIDECARS = ("", "-wal", "-shm", "-journal")
CACHE = "memlab-cache"
BACKUP = Path("backup") / "before-characters"
BACKUP_RECORD = "migrated.json"         # 언제 옮겼는지. 파일 시각은 복사·복원하면 바뀐다.
BACKUP_KEEP = timedelta(days=14)


class MigrationFailed(RuntimeError):
    """옮기지 못했다. 원본은 제자리에 그대로 있다."""


def _leftovers(root):
    return [root / (name + suffix) for name in DATABASES for suffix in _SIDECARS
            if (root / (name + suffix)).exists()] + ([root / CACHE] if (root / CACHE).exists() else [])


def _checkpoint(path):
    db = sqlite3.connect(path, timeout=5)
    try:
        busy = db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
        if busy and busy[0]:
            raise MigrationFailed("checkpoint_busy")
        version = None
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'").fetchone():
            row = db.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()
            version = row and int(row[0])
        if path.name == DATABASES[0] and version and version > SCHEMA_VERSION:
            raise SchemaTooNew()
    finally:
        db.close()


def _counts(db):
    tables = [row[0] for row in db.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
    return {table: db.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0] for table in tables}


def _copy(source, target):
    before, after = sqlite3.connect(source, timeout=5), sqlite3.connect(target)
    try:
        before.backup(after)
        if after.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise MigrationFailed("integrity")
        if _counts(before) != _counts(after):
            raise MigrationFailed("row_count")
    finally:
        after.close()
        before.close()


def _shared_from(path):
    """공용으로 올라가는 설정의 첫 값: 지금 리리아의 usage, telemetry, 조용한 시간."""
    values = {}
    if not path.exists():
        return values
    db = sqlite3.connect(path)
    try:
        stored = {key: json.loads(value) for key, value in db.execute("SELECT key, value FROM settings")}
    except (sqlite3.Error, ValueError):
        return values
    finally:
        db.close()
    for key in ("usage", "telemetry"):
        if stored.get(key):
            values[key] = stored[key]
    quiet = {key: value for key, value in (stored.get("proactive") or {}).items()
             if key in ("quiet_start", "quiet_end")}
    if quiet:
        values["quiet"] = quiet
    return values


def _record(folder, now):
    write_json(folder / BACKUP_RECORD, {"at": now.isoformat()})


def backup_leftovers(root, now=None):
    """옮긴 뒤 data 폴더에 남은 옛 파일을 백업으로 치운다. 이미 백업이 있으면 새 폴더에 둔다."""
    found = _leftovers(root)
    if not found:
        return
    target, number = root / BACKUP, 1
    while target.exists():
        number += 1
        target = root / f"{BACKUP}-{number}"
    target.mkdir(parents=True)
    _record(target, now or datetime.now().astimezone())
    for path in found:
        os.replace(path, target / path.name)


def expire_backups(root, now, *, everything=False):
    """옮기기 백업(before-characters*)을 14일 뒤에 지운다. everything이면 바로 지운다."""
    for folder in root.glob(f"{BACKUP.as_posix()}*"):
        if not everything:
            try:
                record = json.loads((folder / BACKUP_RECORD).read_text(encoding="utf-8"))
                if now - datetime.fromisoformat(record["at"]) < BACKUP_KEEP:
                    continue
            except (OSError, ValueError, KeyError, TypeError):
                _record(folder, now)        # 기록이 없으면 지금부터 센다.
                continue
        shutil.rmtree(folder, ignore_errors=True)


def migrate(data_dir, persona, *, step=lambda name: None):
    """옮길 것이 있으면 옮긴다. persona는 리리아의 character.json에 쓸 내용이다.

    step(name)은 단계 사이에서 불린다(강제 종료 시험용).
    """
    root = Path(data_dir)
    home = root / "characters" / FIRST_ID
    staging = root / "characters" / f".migrating-{FIRST_ID}"
    try:
        if staging.exists():
            shutil.rmtree(staging)
        if home.exists():
            # 완성된 뒤 원본을 치우다 꺼졌으면 마저 치운다. character.json이 없는 폴더는
            # 우리가 만든 것이 아니므로 건드리지 않는다(그 캐릭터만 "열 수 없음"이 된다).
            if (home / "character.json").is_file():
                moved_cache = root / CACHE
                if moved_cache.exists() and not (home / CACHE).exists():
                    os.replace(moved_cache, home / CACHE)
                backup_leftovers(root)
            return False
        sources = [root / name for name in DATABASES if (root / name).exists()]
        if not sources:
            return False
        for source in sources:
            _checkpoint(source)
        step("checkpointed")
        staging.mkdir(parents=True)
        for source in sources:
            _copy(source, staging / source.name)
            step("copied:" + source.name)
        if not (root / SHARED_FILE).exists():
            write_json(root / SHARED_FILE, _shared_from(root / DATABASES[0]))
        step("shared")
        write_json(staging / "character.json", persona)
        step("marked")
        os.replace(staging, home)
        step("renamed")
        # 검색 벡터 캐시는 리리아의 글에서 만든 것이라 리리아를 따라간다.
        if (root / CACHE).exists():
            os.replace(root / CACHE, home / CACHE)
        step("cache")
        backup_leftovers(root)
        log.info("data was moved to the first character")
        return True
    except (MigrationFailed, SchemaTooNew):
        raise
    except (OSError, sqlite3.Error) as error:
        log.warning("migration failed (%s)", type(error).__name__)
        raise MigrationFailed(type(error).__name__) from None
