"""새 감정·관계 연결의 비교 자료를 합성 대화로 생성한다. 실제 사용자 데이터는 읽지 않는다."""
import json
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from companion_engine.model import EvaluationBudget, GeminiResponder
from companion_engine.runtime import Companion

CASES = [
    ("오래 쌓은 신뢰", ["promise_kept"] * 5, "내일도 같이 이야기할래?"),
    ("반복해서 어긴 약속", ["promise_broken"] * 3, "내일도 같이 이야기할래?"),
    ("기분이 좋은 날", ["care_received"], "오늘은 무슨 얘기 할까?"),
    ("방금 서운했던 날", ["promise_broken"], "오늘은 무슨 얘기 할까?"),
]
UTTERANCES = {
    "promise_kept": ("말한 시간에 왔어. 오늘도 약속 지켰지.", "응, 기다리고 있었어."),
    "promise_broken": ("약속을 또 못 지켰어. 연락도 못 했네.", "기다렸는데 연락이 없어서 좀 그랬어."),
    "care_received": ("바쁠 때 네 몫까지 정리해 뒀어. 오늘은 좀 쉬어.", "고마워. 오늘은 덕분에 한숨 돌리겠다."),
}


def run(output_path):
    responder = GeminiResponder(EvaluationBudget("local-data/evaluation-budget.sqlite3"))
    report = []
    for label, history, question in CASES:
        with tempfile.TemporaryDirectory() as directory:
            app = Companion(Path(directory) / "synthetic.sqlite3", responder=responder)
            try:
                for index, kind in enumerate(history):
                    user_text, reply_text = UTTERANCES[kind]
                    receipt = app.handle({"v": 1, "type": "input.submit",
                                          "message_id": f"seed-{index}", "text": user_text})
                    turn = app.engine.start_turn()
                    app.engine.complete_turn(turn["turn_id"], turn["attempt"], reply_text)
                    app.affect.add(kind, receipt["seq"], app.engine.events())
                app.handle({"v": 1, "type": "input.submit",
                            "message_id": "question", "text": question})
                outcome = app.process_next_turn()
                reply = next((event["text"] for event in reversed(app.engine.events())
                              if event["type"] == "reply.completed"
                              and event.get("turn_id") == outcome["turn_id"]), None)
                report.append({"condition": label, "question": question,
                               "outcome": outcome["outcome"], "reply": reply,
                               "metrics": outcome.get("metrics")})
                print(label, outcome["outcome"], flush=True)
            finally:
                app.close()
    destination = Path(output_path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    run("local-data/evaluation/state-comparison.json")
