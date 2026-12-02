"""페르소나·기억·감정을 모델 요청으로 조립한다."""
import json
from .ports import Reply, ResponderError, TextModel


class PersonaResponder:
    def __init__(self, model: TextModel):
        self.model = model
        self.name = model.name

    def generate(self, context):
        from datetime import datetime
        from .persona_prompt import build_messages
        history = [
            {"speaker": "user" if event["type"] == "input.accepted" else "character",
             "text": event["text"]}
            for event in context["transcript"] if event.get("text")]
        if context["mode"] == "proactive":
            current = "너의 관점에서 먼저 말을 건다. " + json.dumps(context["trigger"], ensure_ascii=False)
        else:
            inputs = context["inputs"]["carried_over"] + context["inputs"]["reply_to"]
            current = "\n".join(item["text"] for item in inputs if item.get("text"))
        persona = context["character"].get("persona")
        if persona is None:
            raise ResponderError("persona_missing", retryable=False)
        memory_text = "\n".join(card["text"] for card in context.get("memories", []))
        messages = build_messages(
            persona, memory_text, datetime.fromisoformat(context["time"]["now"]),
            history, current, anchor=True)
        instructions = [message["content"] for message in messages if message["role"] == "system"]
        instructions.append(
            "다음 상태는 함께 겪은 사건에서 계산한 현재 감정과 관계다. "
            "캐릭터 소개의 초기 관계보다 현재의 거리감과 의향에 우선해서 반영한다. "
            "현재 질문의 화제가 달라져도 직전의 서운함을 갑자기 초기화하지 않는다. "
            "신뢰가 낮거나 서운함이 강하면 수락·제안·부탁의 방식에도 그 이유가 드러나야 한다. "
            "숫자나 분석 보고서를 말하지 말고 캐릭터 자신의 자연스러운 말로 반응한다. "
            "확인하지 않은 실제 날씨나 사용자의 미래 결과는 단정하지 않는다. " + json.dumps(
            {"affect": context["affect"], "instructions": context.get("instructions", [])},
            ensure_ascii=False))
        chat = [{"role": message["role"], "text": message["content"]}
                for message in messages if message["role"] != "system"]
        result = self.model.request(chat, "\n".join(instructions))
        return Reply(result.text, dict(result.usage))
