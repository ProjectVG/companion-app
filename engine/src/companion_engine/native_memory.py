"""기본 기억 백엔드: 기존 MemoryStore(수명·갱신)와 Scenes를 MemoryBackend 계약으로 감싼다.

수명·갱신(추가·정정·보관·삭제)은 MemoryStore를 그대로 쓰고, 회상(RAG)만 바꿔 끼울 수 있다.
ranker를 주지 않으면 기존 한국어 2-gram 겹침 정렬(MemoryStore.retrieve)을 쓴다.
ranker(text, candidates) -> list[dict]는 이미 걸러진 후보(보관·정정 이전·만료·다른 장면 기억
제외)를 점수순으로 돌려준다. 호출자는 RecallQuery/RecallResult만 안다.
"""

import time
from copy import deepcopy

from .ports import RecallResult

RECALL_LIMIT = 8


class NativeMemory:
    # 기억 추출은 분석기(모델)의 몫이다. consolidate는 할 일이 없다.
    extracts = False

    def __init__(self, store, scenes, *, ranker=None):
        self.store = store
        self.scenes = scenes
        self._ranker = ranker

    # 회상

    def prepare(self, events):
        return None

    def recall(self, query):
        timings = {}

        def timed(name, function):
            before = time.perf_counter()
            value = function()
            timings[name] = round((time.perf_counter() - before) * 1000, 3)
            return value

        scene = timed("scene", self.scenes.active)
        resumable = None if scene else timed("resumable_scene", self.scenes.latest_resumable)
        scene_id = scene["id"] if scene else None
        if self._ranker is None:
            cards = timed("memory_retrieve", lambda: self.retrieve(
                query.text, now=query.now_utc, active_scene_id=scene_id))
        else:
            cards = timed("memory_retrieve", lambda: self._rank(
                query.text, query.now_utc, scene_id))
        return RecallResult(scene, resumable, cards, timings)

    def retrieve(self, query, *, now, active_scene_id=None):
        """기존 검색 구현(2-gram 겹침). recall이 ranker 없이 쓸 때의 경로다."""
        return self.store.retrieve(query, now=now, active_scene_id=active_scene_id)

    def _rank(self, text, now, scene_id):
        candidates = []
        for record in self.store.list(include_inactive=False):
            if record["expires_at"] and record["expires_at"] <= now:
                continue
            if record["scope"] == "scene" and record["scene_id"] != scene_id:
                continue
            candidates.append(record)
        return [deepcopy(r) for r in self._ranker(text, candidates)[:RECALL_LIMIT]]

    # 후처리

    def consolidate(self, events, model_wait):
        return []

    def schedule_candidates(self, now, *, quiet_end="08:00"):
        return []

    # 수명·갱신

    def add_self(self, *, key, text, at, events):
        self.store.add_self(key=key, text=text, at=at)

    def add_manual(self, text, kind):
        return self.store.add_manual(text, kind)

    def add(self, *, events, **fields):
        return self.store.add(events=events, **fields)

    def correct(self, memory_id, new_text, *, source_seqs=(), events=None):
        return self.store.correct(memory_id, new_text, source_seqs=source_seqs,
                                  events=events)

    def list(self):
        return self.store.list()

    def get(self, memory_id):
        return self.store.get(memory_id)

    def set_archived(self, memory_id, archived):
        return self.store.set_archived(memory_id, archived)

    def delete(self, memory_id):
        return self.store.delete(memory_id)

    def tombstones(self):
        return self.store.tombstones()

    def invalidated_sources(self):
        return self.store.invalidated_sources()

    def export(self):
        return None

    def wipe(self):
        # 저장 파일 삭제는 CompanionStorage.destroy의 책임이다.
        return None

    def close(self):
        return None
