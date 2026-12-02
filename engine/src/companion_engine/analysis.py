"""감정·관계 사건 제안만 처리한다. 기억 추출은 원본 memlab이 소유한다."""
import json

from .affect import PARAMS, USER_MOOD_LABELS
from .ports import ResponderError, TextModel


class EventAnalyzer:
    def __init__(self, responder: TextModel):
        self.responder = responder

    def analyze(self, context, reply_text):
        inputs = context["inputs"]["carried_over"] + context["inputs"]["reply_to"]
        sources = {item["seq"]: item["text"] for item in inputs}
        prompt = (
            "현재 사용자 발화에서 캐릭터와 실제로 함께 겪은 감정·관계 사건만 분석한다. "
            "기억을 추출하지 않는다. JSON 객체의 appraisals 배열만 반환한다. "
            "항목 필드는 kind, source_seq, quote. quote는 해당 발화를 정확히 인용한다. "
            "추측과 가상 장면을 현실의 관계 사건으로 확정하지 않는다. "
            "사건이 없으면 빈 배열. kind 허용값은 "
            + ", ".join(PARAMS["kinds"]) + ", user_mood. "
            "user_mood는 사용자가 직접 표현한 감정만 label과 confidence(0~1)도 포함한다. "
            "label은 " + ", ".join(sorted(USER_MOOD_LABELS)) + " 중 하나다."
        )
        result = self.responder.request(
            json.dumps({"inputs": inputs, "scene": context["scene"]}, ensure_ascii=False),
            prompt)
        text = result.text.strip()
        if text.startswith("```"):
            text = "".join(text.splitlines(keepends=True)[1:-1]).strip()
        try:
            proposed = json.loads(text)
        except ValueError:
            raise ResponderError("invalid_analysis", retryable=False) from None
        if not isinstance(proposed, dict) or not isinstance(proposed.get("appraisals"), list):
            raise ResponderError("invalid_analysis", retryable=False)
        accepted = []
        for item in proposed["appraisals"][:10]:
            if not isinstance(item, dict):
                continue
            seq, quote = item.get("source_seq"), item.get("quote")
            if type(seq) is not int or seq not in sources:
                continue
            if not isinstance(quote, str) or not quote.strip() or quote not in sources[seq]:
                continue
            kind = item.get("kind")
            if kind in PARAMS["kinds"]:
                accepted.append({"kind": kind, "source_seq": seq})
            elif kind == "user_mood":
                confidence = item.get("confidence")
                if (item.get("label") in USER_MOOD_LABELS
                        and type(confidence) in (int, float) and 0 <= confidence <= 1):
                    accepted.append({"kind": kind, "source_seq": seq,
                                     "label": item["label"], "confidence": confidence})
        return {"appraisals": accepted}

# 기존 호출자가 사용하는 이름을 유지한다.
GeminiAnalyzer = EventAnalyzer
