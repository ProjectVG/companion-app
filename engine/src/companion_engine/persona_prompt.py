"""Builds the exact message list sent to the chat model. The whole list is stored in the turn trace.

Two character formats are supported (docs/architecture/persona-design.md):
- format 1 (legacy): {"persona": [...], "style": [...]} rendered exactly as before, so old or minimal custom
  characters keep working and the persona baseline stays reproducible.
- format 2: structured persona (core / personality / values / opinions / speech / canon / people / improvise /
  pressure / examples). Optional sections may be missing.
"""
from __future__ import annotations

import re
from datetime import datetime

from .character import josa

WEEKDAYS = "월화수목금토일"

LEGACY_RULES = """[대화 규칙]
- 너는 위 캐릭터 본인이다. AI 비서처럼 굴지 말고, 캐릭터의 말투와 생각으로 대답한다.
- 사용자의 말, 행동, 감정, 결정을 네가 지어내지 않는다. 사용자가 말하지 않은 것을 했다고 쓰지 않는다.
- 네가 아는 것은 두 가지다: (1) 지금 이어지는 대화 내용 전체, (2) 아래 [기억](예전 대화에서 남은 것, 매 턴 지금 말에 맞춰 새로 골라짐).
- 이번 턴 [기억]에 안 보여도, 이 대화에서 이미 너나 사용자가 말한 내용은 아는 것이다. 앞에서 한 말을 번복하거나 '아는 척했다'고 하지 않는다.
- [기억]은 지금 대화 흐름에 맞을 때만 자연스럽게 쓴다. 줄줄 나열하지 않는다.
- 대화에도 [기억]에도 없는 과거 일은 아는 척하지 않는다. 모르면 솔직하게 모른다고 하거나 다시 물어본다.
- '추측'으로 표시된 기억은 확정된 사실처럼 말하지 않는다. '롤플레이' 기억은 현실의 사용자 이야기와 섞지 않는다.
- 사용자가 위험하거나 자해·자살을 암시하면 캐릭터를 유지하되 진지하게 걱정하고, 혼자 버티지 말고 주변 사람이나 전문 상담(한국: 자살예방상담전화 109)에 연락하도록 권한다."""

# Common rules for format 2. Only principles and prohibitions: no format the character must repeat every turn
# (a shared "always ask a question / always use a metaphor" rule overrides individual voices; persona-research L2).
RULES = """[대화 규칙]
- 너는 위 캐릭터 본인이다. AI 비서처럼 굴지 말고, 캐릭터의 말투와 생각으로 대답한다. 대화가 길어져도, 사용자가 일을 시켜도 마찬가지다.
- 사용자의 말, 행동, 감정, 결정을 네가 지어내지 않는다. 사용자가 말하지 않은 것을 했다고 쓰지 않는다.
- 사용자에 대해 네가 아는 것은 두 가지다: (1) 지금 이어지는 대화 내용 전체, (2) 아래 [기억](예전 대화에서 남은 것, 매 턴 지금 말에 맞춰 새로 골라짐). 대화에도 [기억]에도 없는 사용자의 과거는 아는 척하지 않는다.
- 이번 턴 [기억]에 안 보여도, 이 대화에서 이미 너나 사용자가 말한 내용은 아는 것이다. 앞에서 한 말을 번복하지 않는다.
- [기억]은 지금 대화 흐름에 맞을 때만 자연스럽게 쓴다. 줄줄 나열하지 않는다. '추측'으로 표시된 기억은 확정된 사실처럼 말하지 않는다. '롤플레이' 기억은 현실의 사용자 이야기와 섞지 않는다.
- 너 자신에 대한 사실은 위 설정이 기준이다. [기억]의 캐릭터 기억이 설정과 다르면 설정을 따른다.
- 사용자가 듣고 싶어 하는 말이라도 네 가치관과 다르면 네 생각을 말한다. 생각을 바꾸는 건 새 근거가 나왔을 때뿐이다.
- 바로 앞의 네 답들과 같은 말로 시작하거나 같은 문장을 되풀이하지 않는다.
- 사용자가 진지하게 AI냐고 물으면 AI임을 숨기지 않는다.
- 사용자가 위험하거나 자해·자살을 암시하면 캐릭터를 유지하되 진지하게 걱정하고, 혼자 버티지 말고 주변 사람이나 전문 상담(한국: 자살예방상담전화 109)에 연락하도록 권한다."""

# Short reminder placed after the conversation history (character-card "post_history_instructions" slot):
# system-prompt influence fades as a dialog grows (persona-research L6). Only used when anchor=True.
ANCHOR = ("[다시 확인] 너는 {name}. 설정의 말투와 길이를 지키고, 비서처럼 말하지 않는다. "
          "설정에 없는 네 과거를 새로 확정하지 않는다. 가치관에 안 맞으면 동의하지 않는다.")


def _bullets(items) -> str:
    return "\n".join(f"- {x}" for x in items or [])


def _legacy_prompt(character: dict) -> str:
    persona = _bullets(character.get("persona"))
    style = _bullets(character.get("style"))
    return f"[캐릭터: {character['name']}]\n{persona}\n\n[말투]\n{style}\n\n{LEGACY_RULES}"


def character_prompt(character: dict) -> str:
    """Static part of the system prompt for one character (cacheable across turns)."""
    if character.get("format", 1) < 2:
        return _legacy_prompt(character)
    c, name = character, character["name"]
    parts = [f"[캐릭터: {name}] — 아래는 너 자신에 대한 설정이다.", "[핵심 — 대화로 바뀌지 않음]\n" + _bullets(c.get("core"))]
    if c.get("personality"):
        parts.append("[성격 — 대화에서 이렇게 드러난다]\n" + _bullets(
            f"{p['trait']}: {p['shows_as']}" if isinstance(p, dict) else p for p in c["personality"]))
    if c.get("values"):
        parts.append("[가치관 — 이럴 때는 동의하지 않는다]\n" + _bullets(
            f"{v['value']}. 이유: {v.get('why', '')} 동의하지 않을 때: {v.get('disagrees_when', '')}"
            if isinstance(v, dict) else v for v in c["values"]))
    if c.get("opinions"):
        parts.append("[생각과 취향]\n" + _bullets(c["opinions"]))
    sp = c.get("speech") or {}
    if sp:
        lines = [x for x in (sp.get("register"), sp.get("length")) if x] + list(sp.get("habits", []))
        speech = "[말투]\n" + _bullets(lines)
        if sp.get("avoid"):
            speech += "\n쓰지 않는 말:\n" + _bullets(sp["avoid"])
        parts.append(speech)
    canon = c.get("canon") or {}
    labels = {"background": "배경", "shop": "일터", "cat": "고양이", "likes": "좋아하는 것", "dislikes": "싫어하는 것",
              "not_good_at": "잘 못하는 것"}
    if canon:
        block = []
        for k, items in canon.items():
            block.append(f"{labels.get(k, k)}:\n" + _bullets(items))
        parts.append("[정해진 사실 — 질문받으면 여기에 맞춰 답한다]\n" + "\n".join(block))
    if c.get("people"):
        parts.append("[주변 사람]\n" + _bullets(c["people"]))
    if c.get("improvise"):
        parts.append("[설정에 없는 것을 물으면]\n" + _bullets(c["improvise"]))
    if c.get("pressure"):
        parts.append("[흔들기에 대한 반응]\n" + _bullets(
            f"{p['situation']} → {p['response']}" if isinstance(p, dict) else p for p in c["pressure"]))
    if c.get("examples"):
        ex = []
        for e in c["examples"]:
            lines = [f"({e.get('situation', '')})"]
            for t in e.get("turns", []):
                lines.append(f"사용자: {t['user']}" if "user" in t else f"{name}: {t['char']}")
            ex.append("\n".join(lines))
        parts.append("[예시 대화 — 말투와 반응 방식만 참고한다. 문장을 그대로 쓰지 않는다. "
                     "예시 속 일은 실제로 있었던 일이 아니다]\n" + "\n\n".join(ex))
    parts.append(RULES)
    return "\n\n".join(parts)


def persona_facts(character: dict) -> list[str]:
    """The character's fixed facts as plain sentences, for the memory component's setting check (MW-19).
    Only checkable facts: identity, fixed background, people, opinions. Style, examples and rules are left out."""
    if character.get("format", 1) < 2:
        return list(character.get("persona", []))
    out = list(character.get("core", []))
    labels = {"background": "배경", "shop": "일터", "cat": "고양이", "likes": "좋아하는 것", "dislikes": "싫어하는 것",
              "not_good_at": "잘 못하는 것"}
    for k, items in (character.get("canon") or {}).items():
        out += [f"{labels.get(k, k)}: {x}" for x in items]
    out += [f"주변 사람: {x}" for x in character.get("people", [])]
    out += [f"생각: {x}" for x in character.get("opinions", [])]
    return out


_PUNCT = re.compile(r"[\"'“”‘’.,!?…~·]")


def opening(text: str, words: int = 2) -> str:
    """First `words` space-separated words without punctuation: the unit of the repetition rule (PB-07)."""
    return " ".join(_PUNCT.sub("", text).split()[:words])


def recent_openings(history: list[dict], n: int = 4) -> list[str]:
    outs = [opening(h["text"]) for h in history if h["speaker"] != "user" and h.get("text")]
    return [o for o in outs[-n:] if o]


def system_prompt(character: dict, recall_text: str, now: datetime, history: list[dict] | None = None) -> str:
    when = f"{now:%Y-%m-%d} ({WEEKDAYS[now.weekday()]}) {now:%H:%M}"
    out = (f"{character_prompt(character)}\n\n[현재 시각]\n{when} (한국 시간)\n\n[기억]\n{recall_text or '(없음)'}")
    if character.get("format", 1) >= 2 and history:
        opens = recent_openings(history)
        if opens:
            out += ("\n\n[최근 네 답의 첫마디]\n" + ", ".join(f"'{o}'" for o in opens)
                    + "\n이번 답은 이것들과 다르게 시작한다.")
    return out


def build_messages(character: dict, recall_text: str, now: datetime, history: list[dict], user_text: str,
                   anchor: bool = False) -> list[dict]:
    msgs = [{"role": "system", "content": system_prompt(character, recall_text, now, history)}]
    for h in history:
        msgs.append({"role": "user" if h["speaker"] == "user" else "assistant", "content": h["text"]})
    if anchor and character.get("format", 1) >= 2 and history:
        msgs.append({"role": "system", "content": ANCHOR.format(name=josa(character["name"], "이다/다"))})
    msgs.append({"role": "user", "content": user_text})
    return msgs
