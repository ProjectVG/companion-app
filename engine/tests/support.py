"""테스트 도우미. 여기의 응답 생성기·분석기는 '모의'이며 대화 품질의 증거가 아니다.

모의 분석기는 실제 모델이 할 분류(기억 추출·평가 사건·약속 일정)를 테스트가 정한
대로 돌려줄 뿐이다. 검증 대상은 그 결과를 엔진이 규칙대로 저장·적용·통제하는지다.
"""

import os
import shutil
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

# 엔진 시험은 일과·가게·게시물이 모두 있는 시험용 캐릭터로 돈다. 기본 캐릭터는 test_default_character가 본다.
os.environ["COMPANION_CHARACTER"] = str(
    Path(__file__).resolve().parent / "fixtures" / "characters" / "seoha.json")

from companion_engine.runtime import Companion, Reply  # noqa: E402

KST = timezone(timedelta(hours=9))


class FakeClock:
    def __init__(self, start=datetime(2026, 12, 1, 10, 0, tzinfo=KST)):  # 화요일
        self.now = start

    def __call__(self):
        return self.now

    def advance(self, **delta):
        self.now += timedelta(**delta)

    def set(self, *args):
        self.now = datetime(*args, tzinfo=KST)


class ScriptedResponder:
    """받은 맥락을 기록하고 정해진 문장을 돌려준다. 실패를 주입할 수 있다."""

    name = "scripted-mock"

    def __init__(self):
        self.contexts = []
        self.fail_with = None

    def generate(self, context):
        self.contexts.append(context)
        if self.fail_with is not None:
            raise self.fail_with
        if context["mode"] == "proactive":
            return Reply("모의 선제 메시지", {"cost": 0.0})
        return Reply(f"모의 답변 {len(self.contexts)}", {"cost": 0.001, "tokens": 10})

    @property
    def last(self):
        return self.contexts[-1]


class ScriptedAnalyzer:
    """다음 턴에 돌려줄 분석 결과를 큐로 받는다. seq는 함수로 늦게 정할 수 있다."""

    def __init__(self):
        self.queue = []

    def push(self, analysis):
        self.queue.append(analysis)

    def analyze(self, context, reply_text):
        if not self.queue:
            return {}
        analysis = self.queue.pop(0)
        return analysis(context) if callable(analysis) else analysis


class CompanionTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="companion-test-"))
        self.db_path = self.tmp / "companion.sqlite3"
        self.clock = FakeClock()
        self.responder = ScriptedResponder()
        self.analyzer = ScriptedAnalyzer()
        self.app = self.open()

    def tearDown(self):
        try:
            self.app.close()
        except Exception:  # noqa: BLE001
            pass
        shutil.rmtree(self.tmp, ignore_errors=True)

    def open(self, **options):
        options.setdefault("responder", self.responder)
        options.setdefault("analyzer", self.analyzer)
        return Companion(self.db_path, clock=self.clock, **options)

    def restart(self, **options):
        """프로세스 종료 후 같은 PC에서 재실행: DB 파일만 이어받는다."""
        self.app.close()
        self.app = self.open(**options)

    def say(self, text, message_id=None):
        message_id = message_id or f"m-{self.app.engine.last_seq + 1}-{len(text)}"
        receipt = self.app.handle(
            {"v": 1, "type": "input.submit", "message_id": message_id, "text": text})
        self.assertEqual(receipt["type"], "input.receipt", receipt)
        return receipt["seq"]

    def turn(self):
        result = self.app.process_next_turn()
        # 일반 상태 검사는 후처리 완료까지 기다린다. 동시성 검사는 각 단계를 직접 호출한다.
        analysis = self.app.process_next_analysis()
        if result and analysis:
            result["analysis"] = analysis["analysis"]
        return result

    def control(self, request_type, **fields):
        return self.app.control({"v": 1, "type": request_type, **fields})

    def texts(self, events):
        return [e.get("text") for e in events]
