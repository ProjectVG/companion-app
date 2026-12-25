"""기억 저장과 통제(MEM-03~06·08·11, CTRL-01·02·04).

기억을 '무엇을 기억할지' 고르는 일(추출)은 분석기(모델)의 몫이다. 이 모듈은 추출된
후보가 규칙을 지키는지 검사하고, 저장·열람·정정·보관·복원·삭제·검색을 맡는다.
검색은 한국어 글자 2-gram 겹침으로 정렬하는 기준선이며 회상률은 측정하지 않았다.
"""

import json
from copy import deepcopy

from .store import dumps

KINDS = frozenset({"stated", "agreed", "observed", "roleplay", "guess"})
SCOPES = frozenset({"user", "relationship", "character", "scene"})
# 사용자에 관한 사실로 쓸 수 있는 근거 종류(MEM-04).
FACT_KINDS = frozenset({"stated", "agreed", "observed"})
DELETED_SOURCES_KEY = "deleted_memory_sources"


class MemoryRuleError(ValueError):
    """규칙을 어긴 기억 요청. code는 대화 원문을 담지 않는다."""

    def __init__(self, code):
        super().__init__(code)
        self.code = code


def _bigrams(text):
    compact = "".join(text.split())
    return {compact[i : i + 2] for i in range(len(compact) - 1)} or {compact}


class MemoryStore:
    def __init__(self, db, clock):
        self.db = db
        self._clock = clock

    # 기록

    def add(self, *, text, kind, scope, source_seqs, events, scene_id=None,
            expires_at=None, supersedes=None):
        """events는 대화 로그(seq 순서). 근거 규칙을 어기면 MemoryRuleError."""
        if not (isinstance(text, str) and text.strip()):
            raise MemoryRuleError("empty_text")
        if kind not in KINDS:
            raise MemoryRuleError("unknown_kind")
        if scope not in SCOPES:
            raise MemoryRuleError("unknown_scope")
        if (scope == "scene") != bool(scene_id):
            raise MemoryRuleError("scene_scope_mismatch")
        if kind == "roleplay" and scope != "scene":
            raise MemoryRuleError("roleplay_outside_scene")  # RP-02
        self._check_fact_sources(kind, scope, source_seqs, events)
        return self._insert(
            {
                "text": text,
                "kind": kind,
                "scope": scope,
                "scene_id": scene_id,
                "source_seqs": sorted(set(source_seqs)),
                "supersedes": supersedes,
                "expires_at": expires_at,
            },
            "created",
        )

    def correct(self, memory_id, new_text, *, source_seqs=(), events=None):
        """정정(MEM-08). 새 기억이 옛 기억을 대신하고 옛 기억은 검색되지 않는다.

        사용자가 관리 화면에서 고치면 source_seqs 없이 원래 근거를 이어받는다.
        대화 중 정정이면 정정 발화의 seq를 근거에 더한다.
        """
        if not (isinstance(new_text, str) and new_text.strip()):
            raise MemoryRuleError("empty_text")
        with self.db.transaction():
            old = self._get(memory_id)
            if old is None:
                raise MemoryRuleError("unknown_memory")
            if old["status"] == "superseded":
                raise MemoryRuleError("already_superseded")
            sources = set(old["source_seqs"])
            if source_seqs:
                self._check_fact_sources(old["kind"], old["scope"], source_seqs, events)
                sources |= set(source_seqs)
            new = self._insert(
                {
                    "text": new_text,
                    "kind": old["kind"],
                    "scope": old["scope"],
                    "scene_id": old["scene_id"],
                    "source_seqs": sorted(sources),
                    "supersedes": memory_id,
                    "expires_at": old["expires_at"],
                },
                "created_by_correction",
            )
            old.update(status="superseded", superseded_by=new["id"])
            self._touch(old, "superseded")
        return new

    def set_archived(self, memory_id, archived):
        with self.db.transaction():
            record = self._get(memory_id)
            if record is None:
                raise MemoryRuleError("unknown_memory")
            if record["status"] == "superseded":
                raise MemoryRuleError("already_superseded")
            record["status"] = "archived" if archived else "active"
            self._touch(record, "archived" if archived else "restored")
        return deepcopy(record)

    def delete(self, memory_id):
        """영구 삭제(CTRL-04). 정정 이전 판까지 함께 지우고 ID만 묘비로 남긴다.

        지운 기억들의 근거 seq 목록을 돌려준다(원문 삭제 여부는 호출자가 정한다).
        """
        with self.db.transaction() as conn:
            record = self._get(memory_id)
            if record is None:
                raise MemoryRuleError("unknown_memory")
            chain = self._chain(record)
            sources = sorted({s for r in chain for s in r["source_seqs"]})
            # 지운 뒤에는 근거를 알 수 없으므로 seq만 남긴다(원문 없음). 기존 meta 표를 쓴다.
            conn.execute(
                "INSERT OR REPLACE INTO meta VALUES (?, ?)",
                (DELETED_SOURCES_KEY, dumps(sorted(self._deleted_sources() | set(sources)))),
            )
            now = self._clock()
            for r in chain:
                conn.execute("DELETE FROM memories WHERE id=?", (r["id"],))
                conn.execute(
                    "INSERT OR REPLACE INTO memory_tombstones VALUES (?, ?)",
                    (r["id"], now),
                )
        return sources

    def invalidated_sources(self):
        """정정 이전 판과 삭제한 기억의 근거 seq. 삭제가 정정보다 우선한다."""
        result = {seq: "corrected" for record in self.list()
                  if record["status"] == "superseded" for seq in record["source_seqs"]}
        result.update({seq: "deleted" for seq in self._deleted_sources()})
        return result

    def _deleted_sources(self):
        rows = self.db.execute("SELECT value FROM meta WHERE key=?", (DELETED_SOURCES_KEY,))
        return set(json.loads(rows[0][0])) if rows else set()

    # 열람과 검색

    def add_manual(self, text, category):
        """사용자가 직접 적은 기억. 근거 발화가 없고 정정한 값처럼 먼저 믿는다."""
        return self._insert({"text": text, "kind": "stated", "scope": "user", "scene_id": None,
                             "source_seqs": [], "supersedes": None, "expires_at": None,
                             "evidence": "user_edit", "category": category,
                             "created_by": "user_add"}, "created")

    def add_self(self, *, key, text, at):
        """서하 자신에게 있었던 일(L2). 대화가 아니라 근거 발화가 없다. key로 한 번만 넣는다."""
        if any(record.get("key") == key for record in self.list()):
            return
        self._insert({"text": text, "kind": "observed", "scope": "character", "scene_id": None,
                      "source_seqs": [], "supersedes": None, "expires_at": None, "key": key,
                      "evidence": "char_self", "happened_at": at}, "created")

    def list(self, *, include_inactive=True):
        """CTRL-01: 저장된 기억 전부(보관·정정 이전 판 포함)를 근거와 함께."""
        records = [json.loads(b) for (b,) in self.db.execute("SELECT body FROM memories")]
        records.sort(key=lambda r: int(r["id"].split("-")[1]))
        if not include_inactive:
            records = [r for r in records if r["status"] == "active"]
        return records

    def get(self, memory_id):
        return deepcopy(self._get(memory_id))

    def tombstones(self):
        return [row[0] for row in self.db.execute("SELECT id FROM memory_tombstones")]

    def retrieve(self, query, *, now, active_scene_id=None, limit=8):
        """답변 맥락에 넣을 기억. 보관·정정 이전·만료·다른 장면 기억은 제외한다."""
        q = _bigrams(query) if query and query.strip() else set()
        candidates = []
        for record in self.list(include_inactive=False):
            if record["expires_at"] and record["expires_at"] <= now:
                continue
            if record["scope"] == "scene" and record["scene_id"] != active_scene_id:
                continue
            score = len(q & _bigrams(record["text"])) if q else 0
            candidates.append((score, record["created_at"], record))
        candidates.sort(key=lambda item: (item[0], item[1]), reverse=True)
        return [deepcopy(r) for _, _, r in candidates[:limit]]

    # 내부

    def _check_sources(self, source_seqs, events):
        if not source_seqs:
            raise MemoryRuleError("no_source")  # MEM-03
        if events is None:
            raise MemoryRuleError("no_source")
        by_seq = {e["seq"]: e for e in events}
        sources = []
        for seq in source_seqs:
            event = by_seq.get(seq)
            if event is None or event["type"] not in (
                "input.accepted", "reply.completed", "proactive.sent"
            ):
                raise MemoryRuleError("invalid_source")
            sources.append(event)
        return sources

    def _check_fact_sources(self, kind, scope, source_seqs, events):
        sources = self._check_sources(source_seqs, events)
        if kind in FACT_KINDS and scope in ("user", "relationship"):
            # MEM-05: 캐릭터 발화만으로는 사용자 사실이 되지 않는다.
            if not any(e["type"] == "input.accepted" for e in sources):
                raise MemoryRuleError("no_user_source")

    def _insert(self, fields, action):
        with self.db.transaction() as conn:
            count = conn.execute("SELECT COUNT(*) FROM memories").fetchone()[0]
            tombs = conn.execute("SELECT COUNT(*) FROM memory_tombstones").fetchone()[0]
            now = self._clock()
            record = {
                "id": f"mem-{count + tombs + 1}",
                **fields,
                "status": "active",
                "superseded_by": None,
                "created_at": now,
                "updated_at": now,
                "history": [{"at": now, "action": action}],
            }
            conn.execute(
                "INSERT INTO memories (id, body) VALUES (?, ?)",
                (record["id"], dumps(record)),
            )
        return deepcopy(record)

    def _get(self, memory_id):
        rows = self.db.execute("SELECT body FROM memories WHERE id=?", (memory_id,))
        return json.loads(rows[0][0]) if rows else None

    def _chain(self, record):
        chain, current = [record], record
        while current.get("supersedes"):
            current = self._get(current["supersedes"])
            if current is None:
                break
            chain.append(current)
        current = record
        while current.get("superseded_by"):
            current = self._get(current["superseded_by"])
            if current is None:
                break
            chain.append(current)
        return chain

    def _touch(self, record, action):
        now = self._clock()
        record["updated_at"] = now
        record["history"].append({"at": now, "action": action})
        with self.db.transaction() as conn:
            conn.execute(
                "UPDATE memories SET body=? WHERE id=?", (dumps(record), record["id"])
            )
