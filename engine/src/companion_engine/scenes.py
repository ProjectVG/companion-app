"""롤플레이 장면(RP-01·02). 장면의 장소와 마지막 사건을 저장해 나중에 이어 간다.

장면 속 사실은 memory의 scope='scene' 기억으로 남기며, 활성 장면이 아닐 때는 검색되지
않는다. 장면을 시작·갱신하는 판단은 분석기(모델)나 사용자 명령이 한다.
"""

import json
from copy import deepcopy

from .store import dumps

STATUSES = frozenset({"active", "paused", "ended"})


class SceneError(ValueError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


class Scenes:
    def __init__(self, db, clock):
        self.db = db
        self._clock = clock

    def start(self, title, place, source_seq, events):
        self._check_source(source_seq, events)
        if not all(isinstance(v, str) and v.strip() for v in (title, place)):
            raise SceneError("empty_field")
        with self.db.transaction() as conn:
            for scene in self.list():
                if scene["status"] == "active":
                    self._save({**scene, "status": "paused"})
            count = conn.execute("SELECT COUNT(*) FROM scenes").fetchone()[0]
            scene = {"id": f"scene-{count + 1}", "title": title, "place": place,
                     "last_event": None, "status": "active",
                     "source_seqs": [source_seq], "updated_at": self._clock()}
            conn.execute("INSERT INTO scenes (id, body) VALUES (?, ?)",
                         (scene["id"], dumps(scene)))
        return deepcopy(scene)

    def update(self, scene_id, source_seq, events, *, place=None, last_event=None,
               status=None):
        self._check_source(source_seq, events)
        if status is not None and status not in STATUSES:
            raise SceneError("unknown_status")
        with self.db.transaction():
            scene = self.get(scene_id)
            if scene is None:
                raise SceneError("unknown_scene")
            if status == "active":
                for other in self.list():
                    if other["status"] == "active" and other["id"] != scene_id:
                        self._save({**other, "status": "paused"})
            for key, value in (("place", place), ("last_event", last_event),
                               ("status", status)):
                if value is not None:
                    scene[key] = value
            scene["source_seqs"] = sorted(set(scene["source_seqs"]) | {source_seq})
            scene["updated_at"] = self._clock()
            self._save(scene)
        return deepcopy(scene)

    def active(self):
        return next((s for s in self.list() if s["status"] == "active"), None)

    def latest_resumable(self):
        """가장 최근에 멈춘 장면(이어 하기 후보)."""
        paused = [s for s in self.list() if s["status"] in ("active", "paused")]
        return max(paused, key=lambda s: s["updated_at"], default=None)

    def get(self, scene_id):
        rows = self.db.execute("SELECT body FROM scenes WHERE id=?", (scene_id,))
        return json.loads(rows[0][0]) if rows else None

    def list(self):
        items = [json.loads(b) for (b,) in self.db.execute("SELECT body FROM scenes")]
        return sorted(items, key=lambda s: int(s["id"].split("-")[1]))

    def _save(self, scene):
        with self.db.transaction() as conn:
            conn.execute("UPDATE scenes SET body=? WHERE id=?",
                         (dumps(scene), scene["id"]))

    @staticmethod
    def _check_source(source_seq, events):
        if not any(e["seq"] == source_seq and e["type"] in (
                "input.accepted", "reply.completed") for e in events):
            raise SceneError("invalid_source")
