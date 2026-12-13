"""E-2: 모델을 뺀 엔진 오버헤드를 기억 수별로 잰다. 외부 API를 부르지 않는다.

지연 0의 가짜 스트리밍 모델을 꽂고 /v1/metrics와 같은 값(pipeline_metrics)을 읽는다.
--search local은 제품 구성(bge-m3 + reranker, 로컬 캐시 필요), --search bm25는 검색 모델 없이.
합성 문장만 쓰며 임시 폴더에 만들고 지운다. 답변 뒤의 후처리(추출)는 재지 않는다.

실행(engine 폴더): $env:HF_HUB_OFFLINE="1"; python -B eval/overhead.py --search local
"""

import argparse
import statistics
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from companion_engine.character import default_character  # noqa: E402
from companion_engine.memlab_adapter import MemlabMemory  # noqa: E402
from companion_engine.ports import ModelText, TextDelta  # noqa: E402
from companion_engine.response import PersonaResponder  # noqa: E402
from companion_engine.runtime import Companion  # noqa: E402
from companion_engine.storage import SqliteStorage  # noqa: E402
from memlab.engine import Config  # noqa: E402

KST = timezone(timedelta(hours=9))
PLACES = ["망원동", "한강", "도서관", "회사", "병원", "시장", "영화관", "체육관", "카페", "공원"]
ACTS = ["산책을 했어", "면접을 봤어", "친구를 만났어", "책을 읽었어", "밥을 먹었어",
        "운동을 했어", "발표를 준비했어", "선물을 골랐어", "고양이를 봤어", "비를 맞았어"]
# 표에 옮길 열: (이름, 지표 안 위치)
COLUMNS = [("queue", "stages_ms", "queue"), ("snapshot", "context_ms", "snapshot"),
           ("sync", "context_ms", "memory_sync"), ("retrieve", "context_ms", "memory_retrieve"),
           ("invalidated", "context_ms", "invalidated"),
           ("assemble", "context_ms", "recall_assemble"), ("context", "stages_ms", "context"),
           ("commit", "stages_ms", "persist"), ("ttft", None, "ttft_ms")]


class InstantModel:
    name = "instant-mock"

    def __init__(self):
        self.count = 0

    def stream(self, chat, instruction):
        self.count += 1
        text = f"응, {self.count}번째 얘기 잘 들었어."
        yield TextDelta(text)
        yield ModelText(text, {})


def sentence(number):
    return (f"{number // 10 % 28 + 1}일에 {PLACES[number % 10]}에서 "
            f"{ACTS[number // 7 % 10]} {number}번 기록")


def seed(path, count, started):
    """기억 count건과 그 근거 대화(입력·답변)를 로그에 만든다."""
    storage = SqliteStorage.open(path)
    events = []

    def add(kind, **fields):
        at = (started + timedelta(seconds=len(events))).isoformat()
        event = {"seq": len(events) + 1, "type": kind, "at": at, **fields}
        events.append(event)
        storage.events.append(event)

    with storage.atomic():
        for number in range(count):
            turn = f"turn-{number + 1}"
            add("input.accepted", message_id=f"seed-{number}", text=sentence(number))
            add("turn.started", turn_id=turn, attempt=1, reply_to=[f"seed-{number}"])
            add("reply.completed", turn_id=turn, attempt=1, reply_to=[f"seed-{number}"],
                text=f"그랬구나. {number}번 얘기 기억해 둘게.")
    storage.close()
    return events


def add_claims(memory, events):
    memory.prepare(events)
    for event in events:
        if event["type"] != "input.accepted":
            continue
        message = f"event-{event['seq']}"
        record = {"user_id": memory.user_id, "character_id": memory.character_id,
                  "scope": "relationship", "subject": "user", "kind": "fact",
                  "evidence": "stated", "text": "사용자는 " + event["text"],
                  "quote": event["text"], "source_msg": message, "q_start": 0,
                  "q_end": len(event["text"]), "status": "active", "created_by": "seed",
                  "created_ts": datetime.fromisoformat(event["at"]).timestamp()}
        claim = memory.store.insert_claim(record, [(message, 0, len(event["text"]))])
        memory.engine._index_claim(memory.store.claim(claim))
    pending = [m["id"] for m in memory.store.pending_messages(memory.user_id)]
    memory.store.mark_processed(pending, True)


def measure(count, turns, models):
    with tempfile.TemporaryDirectory(prefix="overhead-", ignore_cleanup_errors=True) as folder:
        folder = Path(folder)
        now = datetime(2026, 12, 1, 10, 0, tzinfo=KST)
        events = seed(folder / "companion.sqlite3", count, now - timedelta(days=2))
        embedder, reranker = models
        if embedder is None:
            config = Config(search_mode="bm25", tokenizer="kiwi", rerank=False)
        else:
            config = None
            texts = [e["text"] for e in events if e["type"] == "input.accepted"]
            if texts:   # 준비 시간을 줄이려고 묶어서 미리 임베딩한다.
                embedder.encode(texts, "passage")
                embedder.encode([f"사용자는 {t} {t}" for t in texts], "passage")
        memories = []

        def factory(clock):
            memory = MemlabMemory(folder / "memory.sqlite3", clock, "default", responder=None,
                                  embedder=embedder, reranker=reranker, config=config,
                                  persona=default_character()["persona"])
            memories.append(memory)
            return memory

        clock = [now]
        app = Companion(folder / "companion.sqlite3", responder=PersonaResponder(InstantModel()),
                        memory_factory=factory, clock=lambda: clock[0])
        try:
            add_claims(memories[0], events)
            for number in range(turns):
                clock[0] += timedelta(seconds=40)
                text = f"{PLACES[number % 10]}에서 {ACTS[number % 10]}던 거 기억나? ({number})"
                app.handle({"v": 1, "type": "input.submit",
                            "message_id": f"m-{number}", "text": text})
                result = app.process_next_turn()
                assert result["outcome"] == "completed", result["outcome"]
            rows = app.pipeline_metrics()["recent"]
        finally:
            app.close()
    return rows, len(events)


def value(row, group, key):
    return (row if group is None else row[group]).get(key)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--search", choices=("local", "bm25"), default="local")
    parser.add_argument("--sizes", type=int, nargs="+", default=[0, 300, 3000])
    parser.add_argument("--turns", type=int, default=50)
    args = parser.parse_args()

    models = (None, None)
    if args.search == "local":
        from memlab.embed import make_embedder
        from memlab.rerank import Reranker
        models = make_embedder("bge-m3"), Reranker()
        started = time.perf_counter()
        models[0].encode(["예열"], "query")
        models[1].score("예열", ["예열"])
        import torch
        print(f"warmup {time.perf_counter() - started:.1f}s, torch {torch.__version__}, "
              f"cuda {torch.cuda.is_available()}", flush=True)

    print(f"search={args.search}, turns={args.turns}, 값은 중앙값 ms (ttft는 p95도)")
    print("| 기억 | " + " | ".join(name for name, _, _ in COLUMNS) + " | ttft p95 |")
    print("|---" * (len(COLUMNS) + 2) + "|", flush=True)
    for count in args.sizes:
        rows, _ = measure(count, args.turns, models)
        cells = []
        for _, group, key in COLUMNS:
            values = [v for row in rows if (v := value(row, group, key)) is not None]
            cells.append(f"{statistics.median(values):.0f}" if values else "-")
        ttft = sorted(row["ttft_ms"] for row in rows)
        cells.append(f"{ttft[max(0, -(-len(ttft) * 95 // 100) - 1)]:.0f}")
        print(f"| {count:,} | " + " | ".join(cells) + " |", flush=True)


if __name__ == "__main__":
    main()
