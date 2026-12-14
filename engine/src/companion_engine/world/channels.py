"""대화 채널(world-model 7절): 들어온 길에 따라 말투 지시와 문맥을 더한다.

channel이 없는 입력(direct)은 지금까지와 똑같이 처리한다.
"""

import json

CHANNELS = ("direct", "messenger", "overlay", "call", "visit", "sns")
MAX_CONTEXT_BYTES = 2048

_STYLE = {
    "messenger": "지금은 메신저로 주고받는다. 메신저처럼 짧게 1~3개 메시지로 답한다.",
    "overlay": "지금은 사용자 옆에 와서 앉아 있다. 옆에서 말하듯 짧게 답한다.",
    "call": "지금은 통화 중이다. 구어체로 맞장구를 치며 한 번에 1~2문장만 말한다.",
    "visit": "지금은 사용자가 놀러 와 있다. 그 장소의 물건·행동과 함께 말한다.",
    "sns": "지금은 SNS 댓글에 답한다. 아주 짧게 쓴다.",
}


def valid_channel(value):
    return isinstance(value, str) and value in CHANNELS


def valid_context(value):
    if not isinstance(value, dict):
        return False
    try:
        return len(json.dumps(value, ensure_ascii=False).encode("utf-8")) <= MAX_CONTEXT_BYTES
    except (TypeError, ValueError):
        return False


_SKY = {"clear": "맑음", "cloudy": "흐림", "rain": "비", "snow": "눈"}


def channel_instruction(channel, presence=None, *, woke=False, context=None, today=None,
                        photos=()):
    """채널 입력의 지시 문장. direct나 모르는 채널이면 빈 문자열."""
    style = _STYLE.get(channel)
    if not style:
        return ""
    parts = [style]
    if presence:
        parts.append(f"지금 너의 상황은 '{presence['label']}'이다. 이 상황과 어긋나는 말을 하지 않는다.")
    if today:
        sky = today["weather"]
        parts.append(f"오늘 날씨는 {_SKY.get(sky['sky'], sky['sky'])}, {sky['temp_c']}도다.")
        if today["happened"]:
            parts.append("오늘 너에게 실제로 있었던 일: " + "; ".join(
                item["text"] for item in today["happened"])
                + ". 오늘 일을 말할 때는 이 사실과 어긋나지 않게 말한다.")
    if photos:
        parts.append("네가 최근에 보낸 사진: " + "; ".join(photos) + ".")
    if woke:
        parts.append("자다가 급한 말에 깬 참이다. 졸린 티를 내며 바로 용건에 답한다.")
    if context:
        parts.append("화면 상황: " + json.dumps(context, ensure_ascii=False))
    return " ".join(parts)
