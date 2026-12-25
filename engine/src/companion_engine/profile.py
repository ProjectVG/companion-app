"""사용자가 적는 캐릭터 항목(docs/desktop/design/characters.md 4절): 검사와 페르소나로 바꾸기.

character.json은 캐릭터 파일(형식 3)에 사용자가 적은 값 "profile"을 더한 것이다. 실제 페르소나는
읽을 때 apply()로 만든다. 사용자가 쓴 글은 캐릭터 설정 칸에만 들어가고, 공통 대화 규칙은
persona_prompt가 언제나 뒤에 붙인다.
"""

from copy import deepcopy

from .character import valid_name

ITEM_MAX = 500
TOTAL_MAX = 8000
LIST_MAX = 20
EXAMPLES_MAX = 5
ADULT = 19

TEXT_FIELDS = ("intro", "relationship", "call_me", "job", "length", "greeting")
LIST_FIELDS = ("personality", "habits", "avoid", "background", "likes", "dislikes", "disagree")
FIELDS = frozenset({"name", "age", "register", "rhythm", "examples", *TEXT_FIELDS, *LIST_FIELDS})
REQUIRED = ("name", "intro", "relationship", "call_me", "age", "personality", "register")

REGISTERS = {"banmal": "반말을 쓴다.", "jondaet": "공손한 존댓말을 쓴다."}

_LINES = {
    "banmal": {
        "call_answer": "응, 말해.", "call_answer_asleep": "으음… 응, 듣고 있어.",
        "call_hold": "아, 잠깐만!", "call_hold_done": "기다렸지? 이제 괜찮아.",
        "call_incoming": "나야. 지금 통화 괜찮아?", "call_nudge": "듣고 있어?",
        "call_closing": "시간이 많이 늦었어. 이제 쉬는 게 어때?", "call_bye": "응, 잘 자.",
        "call_declined": "바빴구나. 편할 때 다시 불러.", "call_missed": "전화 못 받았네. 시간 나면 말해 줘."},
    "jondaet": {
        "call_answer": "네, 말씀하세요.", "call_answer_asleep": "으음… 네, 듣고 있어요.",
        "call_hold": "아, 잠시만요!", "call_hold_done": "기다리셨죠. 이제 괜찮아요.",
        "call_incoming": "저예요. 지금 통화 괜찮으세요?", "call_nudge": "듣고 계세요?",
        "call_closing": "시간이 많이 늦었어요. 이제 쉬시는 게 어때요?", "call_bye": "네, 편히 주무세요.",
        "call_declined": "바쁘셨군요. 편하실 때 다시 불러 주세요.",
        "call_missed": "전화를 못 받으셨네요. 시간 나실 때 말씀해 주세요."},
}
_SAY = {
    "banmal": {"greeting": "안녕, 반가워. 오늘은 무슨 얘기 할까?", "absent": "살아 있지?",
               "suggestions": ["안녕, {name}", "오늘 좀 피곤해", "지금 뭐 하고 있었어?"],
               "message": "갑자기 생각나서 말 걸어 봤어. 뭐 해?"},
    "jondaet": {"greeting": "안녕하세요, 반가워요. 오늘은 어떤 이야기를 나눌까요?", "absent": "잘 지내세요?",
                "suggestions": ["안녕, {name}", "오늘 좀 피곤해", "지금 뭐 하고 있었어?"],
                "message": "문득 생각나서 말 걸어 봤어요. 뭐 하고 계세요?"},
}

# 생활 리듬 셋: (일어나는 시각, [(시작, 끝, 활동)])
_RHYTHMS = {
    "morning": ("06:30", [("06:30", "09:00", "morning"), ("09:00", "18:00", "day"),
                          ("18:00", "22:30", "evening"), ("22:30", "06:30", "sleep")]),
    "evening": ("10:00", [("10:00", "12:00", "morning"), ("12:00", "19:00", "day"),
                          ("19:00", "02:00", "evening"), ("02:00", "10:00", "sleep")]),
    "always": ("06:00", [("06:00", "12:00", "morning"), ("12:00", "18:00", "day"),
                         ("18:00", "06:00", "evening")]),
}
_ACTIVITIES = {"morning": ("하루를 시작하는 중", "idle", "아침에 창문을 열고 잠깐 바람을 쐬었다"),
               "day": ("할 일을 하는 중", "busy", "하던 일이 생각보다 빨리 끝났다"),
               "evening": ("쉬는 중", "relaxed", "저녁을 먹고 잠깐 산책을 했다"),
               "sleep": ("자는 중", "sleep", None)}


class ProfileError(ValueError):
    def __init__(self, code, field=None):
        super().__init__(code)
        self.code, self.field = code, field


def _text(value, field):
    if not isinstance(value, str):
        raise ProfileError("invalid_value", field)
    value = value.strip()
    if len(value) > ITEM_MAX:
        raise ProfileError("too_long", field)
    # persona_prompt의 이름 표식 처리가 중괄호를 표식으로 읽는다.
    if "{" in value or "}" in value:
        raise ProfileError("braces_not_allowed", field)
    return value


def _field(name, value):
    """한 항목을 검사해 저장할 값으로. 비웠으면 None."""
    if value is None:
        return None
    if name == "name":
        found = valid_name(value)
        if found is None:
            raise ProfileError("invalid_name", name)
        return found
    if name == "age":
        if type(value) is not int or not 0 <= value <= 200:
            raise ProfileError("invalid_value", name)
        if value < ADULT:
            raise ProfileError("underage", name)
        return value
    if name in ("register", "rhythm"):
        if value not in (REGISTERS if name == "register" else _RHYTHMS):
            raise ProfileError("invalid_value", name)
        return value
    if name in LIST_FIELDS:
        if not isinstance(value, list) or len(value) > LIST_MAX:
            raise ProfileError("invalid_value", name)
        return [item for item in (_text(item, name) for item in value) if item] or None
    if name == "examples":
        if not isinstance(value, list) or len(value) > EXAMPLES_MAX:
            raise ProfileError("invalid_value", name)
        pairs = []
        for pair in value:
            if not isinstance(pair, dict) or set(pair) != {"user", "reply"}:
                raise ProfileError("invalid_value", name)
            user, reply = _text(pair["user"], name), _text(pair["reply"], name)
            if not (user and reply):
                raise ProfileError("invalid_value", name)
            pairs.append({"user": user, "reply": reply})
        return pairs or None
    return _text(value, name) or None


def _length(value):
    if isinstance(value, str):
        return len(value)
    if isinstance(value, dict):
        return sum(map(_length, value.values()))
    if isinstance(value, list):
        return sum(map(_length, value))
    return 0


def merge(stored, changes, *, require=()):
    """저장한 항목에 바꿀 항목을 덮고 검사한다. 값이 None이면 그 항목을 지운다."""
    if not isinstance(changes, dict):
        raise ProfileError("invalid_value")
    unknown = sorted(set(changes) - FIELDS)
    if unknown:
        raise ProfileError("unknown_field", unknown[0])
    merged = dict(stored)
    for name, value in changes.items():
        checked = _field(name, value)
        if checked is None:
            merged.pop(name, None)
        else:
            merged[name] = checked
    for name in require:
        if name not in merged:
            raise ProfileError("missing_field", name)
    if _length(merged) > TOTAL_MAX:
        raise ProfileError("too_long")
    return merged


def life(rhythm, register):
    wake, rows = _RHYTHMS[rhythm]
    used = [row[2] for row in rows]
    greeting = _SAY[register]["greeting"]
    return {
        "wake": wake, "reply_pace": "fast",
        "weekly": [{"days": "*", "from": start, "to": end, "activity": activity, "place": "home",
                    "outfit": "home", "busy": 3 if activity == "sleep" else 0}
                   for start, end, activity in rows],
        "activities": {name: {"label": _ACTIVITIES[name][0], "props": [], "pose": _ACTIVITIES[name][1],
                              "greeting": greeting} for name in used},
        "templates": {
            "happenings": [{"activity": name, "text": _ACTIVITIES[name][2], "tags": []}
                           for name in used if _ACTIVITIES[name][2]],
            "messages": [{"activity": "evening", "text": _SAY[register]["message"]}],
            "absent": _SAY[register]["absent"],
        },
    }


def skeleton(character_id, profile):
    """새로 만든 캐릭터의 바탕. 적은 항목은 apply가 채운다."""
    register = profile["register"]
    return {
        "format": 3, "id": character_id, "name": profile["name"], "version": "1.0.0",
        "greeting": _SAY[register]["greeting"],
        "lines": {"suggestions": list(_SAY[register]["suggestions"]), **_LINES[register]},
        "life": life("morning", register),
        "core": ["너는 성인이다. 사용자와 대화하는 한 사람으로 지낸다."],
    }


def apply(persona, profile):
    """적은 항목을 덮은 새 페르소나. 적지 않은 항목은 바탕 그대로다."""
    out = deepcopy(persona)
    if not profile:
        return out
    register = profile.get("register")
    if "intro" in profile:
        out.setdefault("lines", {})["intro"] = profile["intro"]
    if register:
        out.setdefault("lines", {}).update(_LINES[register])
    core = []
    if "age" in profile:
        core.append(f"너의 나이는 {profile['age']}세다. 성인이다.")
    if "relationship" in profile:
        core.append("사용자와의 관계: " + profile["relationship"])
    if "call_me" in profile:
        core.append("사용자를 부르는 말: " + profile["call_me"])
    if "job" in profile:
        core.append("하는 일: " + profile["job"])
    if core:
        # 바탕의 설정과 다르면 사용자가 적은 것이 맞다.
        out["core"] = list(out.get("core") or []) + ["아래 항목이 위의 설명과 다르면 아래를 따른다."] + core
    if "personality" in profile:
        out["personality"] = list(profile["personality"])
    if "disagree" in profile:
        out["values"] = list(profile["disagree"])
    speech = dict(out.get("speech") or {})
    if register:
        speech["register"] = REGISTERS[register]
    for name in ("length", "habits", "avoid"):
        if name in profile:
            speech[name] = profile[name]
    if speech:
        out["speech"] = speech
    canon = dict(out.get("canon") or {})
    for name in ("background", "likes", "dislikes"):
        if name in profile:
            canon[name] = list(profile[name])
    if canon:
        out["canon"] = canon
    if "greeting" in profile:
        out["greeting"] = profile["greeting"]
        for activity in ((out.get("life") or {}).get("activities") or {}).values():
            activity["greeting"] = profile["greeting"]
    if "examples" in profile:
        out["examples"] = [{"situation": "", "turns": [{"user": pair["user"]}, {"char": pair["reply"]}]}
                           for pair in profile["examples"]]
    if "rhythm" in profile:
        out["life"] = life(profile["rhythm"], register or "jondaet")
        if "greeting" in profile:
            for activity in out["life"]["activities"].values():
                activity["greeting"] = profile["greeting"]
    return out
