"""페르소나·기억·감정을 모델 요청으로 조립한다."""
import json
from .ports import ModelText, Reply, ResponderError, TextDelta, TextModel

MESSAGE_BREAK = "\n<message-break>\n"
BREAK_TAG = "<message-break>"
MAX_MESSAGES = 4


def limit_messages(parts):
    """5개 이상의 조각은 네 번째에 합쳐 확정이 실패하지 않게 한다."""
    if len(parts) <= MAX_MESSAGES:
        return list(parts)
    return list(parts[:MAX_MESSAGES-1]) + ["\n\n".join(parts[MAX_MESSAGES-1:])]


def split_messages(text, *, partial=False):
    """메시지 분리의 단일 구현. 태그만 경계이며 일반 새 줄은 경계가 아니다.

    줄바꿈 유무와 무관하게 태그를 인식하고 빈 조각은 버린다. partial이면 아직
    도착 중인 태그 접두사(`<`, `<mess` 등)를 화면에 노출하지 않는다.
    """
    if partial:
        for length in range(len(BREAK_TAG)-1, 0, -1):
            if text.endswith(BREAK_TAG[:length]):
                text = text[:-length]
                break
    return limit_messages([part.strip() for part in text.split(BREAK_TAG) if part.strip()])


def reply_messages(text):
    """모델이 명시한 메시지 경계만 사용한다. 문장·문단을 임의로 나누지 않는다."""
    parts = split_messages(text)
    if not parts:
        raise ResponderError("invalid_reply_messages", retryable=True)
    return parts


CORRECTION_RULE = "사용자가 정정한 사실은 이전 대화의 내용보다 우선한다."
CORRECTION_LABEL = "[사용자가 정정한 최신 사실] "


PROACTIVE_ON = ("너는 사용자가 허락한 시간대에 먼저 메시지를 보낼 수 있다. "
                "먼저 연락할 수 없다고 말하지 않는다.")
PROACTIVE_OFF = ("사용자가 먼저 말 걸기를 꺼 두었다. "
                 "원하면 설정에서 켤 수 있다고 안내할 수 있다.")


def _memory_line(card):
    """백엔드가 만든 날짜·근거 라벨 줄(rendered)을 쓰고, 사용자가 고친 값은 표시한다."""
    line = card.get("rendered") or card["text"]
    if card.get("evidence") != "user_edit":
        return line
    bullet = "- " if line.startswith("- ") else ""
    return bullet + CORRECTION_LABEL + line.removeprefix(bullet)


def default_prompt(context):
    """맥락을 모델 요청 (chat, instruction)으로 바꾼다. 교체 가능한 순수 함수다."""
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
    memory_text = "\n".join(map(_memory_line, context.get("memories", [])))
    messages = build_messages(
        persona, memory_text, datetime.fromisoformat(context["time"]["now"]),
        history, current, anchor=True)
    instructions = [message["content"] for message in messages if message["role"] == "system"]
    instructions.append(CORRECTION_RULE)
    proactive = context.get("capabilities", {}).get("proactive")
    if proactive is not None:
        instructions.append(PROACTIVE_ON if proactive["enabled"] else PROACTIVE_OFF)
    instructions.append(
        "다음 상태는 함께 겪은 사건에서 계산한 현재 감정과 관계다. "
        "캐릭터 소개의 초기 관계보다 현재의 거리감과 의향에 우선해서 반영한다. "
        "현재 질문의 화제가 달라져도 직전의 서운함을 갑자기 초기화하지 않는다. "
        "신뢰가 낮거나 서운함이 강하면 수락·제안·부탁의 방식에도 그 이유가 드러나야 한다. "
        "숫자나 분석 보고서를 말하지 말고 캐릭터 자신의 자연스러운 말로 반응한다. "
        "확인하지 않은 실제 날씨나 사용자의 미래 결과는 단정하지 않는다. " + json.dumps(
        {"affect": context["affect"], "instructions": context.get("instructions", [])},
        ensure_ascii=False))
    if context.get("channel_instruction"):
        instructions.append(context["channel_instruction"])
    chat = [{"role": message["role"], "text": message["content"]}
            for message in messages if message["role"] != "system"]
    if context["mode"] == "reply":
        instructions.append(
            "대화 흐름에 자연스러우면 답변을 1~4개의 별도 메시지로 보낼 수 있다. "
            "별도 메시지 사이에만 줄바꿈, <message-break>, 줄바꿈을 넣는다. "
            "하나면 구분자를 넣지 않는다. 메시지를 늘리려고 반복하지 않는다.")
    return chat, "\n".join(instructions)


class PersonaResponder:
    def __init__(self, model: TextModel, prompt_builder=None):
        self.model = model
        self.name = model.name
        self.prompt_builder = prompt_builder or default_prompt

    def generate(self, context):
        result = None
        for event in self.stream(context):
            if isinstance(event, Reply):
                result = event
        return result

    def stream(self, context):
        chat, instruction = self._request(context)
        stream = getattr(self.model, "stream", None)
        events = stream(chat, instruction) if callable(stream) else [self.model.request(chat, instruction)]
        for event in events:
            if isinstance(event, TextDelta):
                yield event
            elif isinstance(event, ModelText):
                parts = reply_messages(event.text)
                yield Reply("\n\n".join(parts), dict(event.usage), parts)
                return
            else:
                raise ResponderError("invalid_model_stream", retryable=True)
        raise ResponderError("incomplete_model_stream", retryable=True)

    def _request(self, context):
        built = self.prompt_builder(context)
        if (not isinstance(built, tuple) or len(built) != 2 or not isinstance(built[0], list)
                or not isinstance(built[1], str)):
            raise ResponderError("internal_error", retryable=True)
        return built
