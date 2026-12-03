"""구독 모델 속도 비교. 합성 입력만 전송하고 답변 원문은 저장하지 않는다."""
import json
import statistics
import sys
import time
from types import SimpleNamespace
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from companion_engine.character import default_character
from companion_engine.codex_subscription import CodexSubscriptionModel
from companion_engine.ports import ModelText, ResponderError, TextDelta
from companion_engine.response import PersonaResponder

MODELS = ("gpt-6.2-sol", "gpt-6.1-sol")
# 순서를 교대하고 동시에 실행하지 않아 두 모델의 요청끼리 경합하지 않는다.
ORDER = (MODELS, tuple(reversed(MODELS)), MODELS)
REPORT = Path(__file__).resolve().parents[2] / "local-data/evaluation/speed-comparison.json"

def request():
    context = {
        "mode": "reply", "character": default_character(),
        "time": {"now": "2026-12-02T10:00:00+09:00"},
        "transcript": [
            {"type": "input.accepted", "text": "오늘 발표 준비하느라 조금 피곤해."},
            {"type": "reply.completed", "text": "준비하느라 정신없었겠네. 잠깐 쉬고 있어?"},
            {"type": "input.accepted", "text": "응, 지금은 보리차 마시면서 쉬는 중이야."},
            {"type": "reply.completed", "text": "따뜻한 거 마시면서 조금 쉬어. 아까보다는 괜찮아?"}],
        "inputs": {"carried_over": [], "reply_to": [{"seq": 5, "text": "응, 좀 나아졌어. 너는 오늘 어떻게 지냈어?"}]},
        "memories": [{"text": "사용자는 보리차를 좋아한다."}],
        "affect": {}, "instructions": [],
    }
    chat, instruction = PersonaResponder(SimpleNamespace(name="prompt-only"))._request(context)
    instruction += "\n이번 응답은 짧은 한국어 두 문장, 전체 80자 이내로만 답한다."
    return chat, instruction

def main():
    chat, instruction = request()
    report = {"started_at": datetime.now(timezone.utc).isoformat(),
              "billing": "chatgpt_subscription", "effort": "low", "samples_per_model": 3,
              "conditions": "same full persona, fixed synthetic history and memory, <=80 Korean characters; new ephemeral app-server per request; sequential alternating order; no warmup",
              "prompt_bytes": len(json.dumps(chat, ensure_ascii=False).encode()) + len(instruction.encode()),
              "rows": []}
    REPORT.parent.mkdir(parents=True, exist_ok=True)
    for pair, models in enumerate(ORDER, 1):
        for model in models:
            start, first, count, result = time.perf_counter(), None, 0, None
            row = {"pair": pair, "model": model, "effort": "low"}
            try:
                for event in CodexSubscriptionModel(model=model, timeout=45).stream(chat, instruction):
                    if isinstance(event, TextDelta) and event.text:
                        first = first or time.perf_counter()
                        count += 1
                    elif isinstance(event, ModelText):
                        result = event
                if result is None:
                    raise ResponderError("incomplete_response")
                row.update(status="completed", ttft_ms=round((first-start)*1000, 3) if first else None,
                           total_ms=round((time.perf_counter()-start)*1000, 3), delta_count=count,
                           output_characters=len(result.text), usage=result.usage)
                timings = result.usage.get("timings_ms", {})
                if "first_delta" in timings and "setup" in timings:
                    row["model_first_output_wait_ms"] = round(timings["first_delta"]-timings["setup"], 3)
            except ResponderError as error:
                row.update(status="failed", error_code=error.code, total_ms=round((time.perf_counter()-start)*1000, 3))
            report["rows"].append(row)
            REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            print(json.dumps(row, ensure_ascii=True), flush=True)
    summary = {}
    for model in MODELS:
        rows = [r for r in report["rows"] if r["model"] == model and r["status"] == "completed"]
        summary[model] = {"successes": len(rows)}
        for field in ("ttft_ms", "total_ms", "model_first_output_wait_ms"):
            values = [r[field] for r in rows if r.get(field) is not None]
            if values:
                summary[model][field] = {"median": round(statistics.median(values), 3), "min": min(values), "max": max(values)}
    report["summary"] = summary
    REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"summary": summary}, ensure_ascii=True), flush=True)

if __name__ == "__main__":
    main()
