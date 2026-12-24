"""기본 캐릭터 정의(CHAR-01).

기본 페르소나는 MIYOU의 리리아다(docs/desktop/design/miyou.md). 아래 수치는 감정 계산의 초기 제안이다. 이름·말투·가치관·경계의
실제 내용은 제품 소유자가 확정한다(설계 문서 참고). 감정 평가는 values의 가중치를
읽으므로, 내용을 바꿔도 키 이름은 유지한다.
"""

from copy import deepcopy
import json
import os
from pathlib import Path
import re
import unicodedata

PERSONA_PATH = Path(__file__).resolve().parents[2] / "characters" / "liria.json"
PERSONA_ENV = "COMPANION_CHARACTER"     # 다른 캐릭터 파일의 경로(개발·시험용). 앱(pack/character.ts)도 같은 값을 읽는다.

# 이름 규칙(docs/desktop/design/names.md 3.1절). 이름이 프롬프트에 들어가므로 앱(shared/names.ts)과
# 여기 양쪽에서 검사한다. 두 쪽은 같은 예제 표로 시험한다.
NAME_MAX = 12
_NAME = re.compile(r"[가-힣A-Za-z0-9]+(?: [가-힣A-Za-z0-9]+)*")

# 조사 짝: 앞이 받침 있을 때, 뒤가 없을 때다. 표식은 {name} 또는 {name:은/는}.
_PAIRS = ("은/는", "이/가", "을/를", "과/와", "이라고/라고", "이라는/라는", "이다/다", "으로/로", "으로서/로서")
_RIEUL_PAIRS = ("으로/로", "으로서/로서")     # ㄹ받침이면 뒤쪽을 쓴다.
_MARKER = re.compile(r"\{name(?::([^{}]*))?\}")
_DIGIT_JONG = {"0": 21, "1": 8, "3": 16, "6": 1, "7": 8, "8": 8}     # 영 일 삼 육 칠 팔의 끝소리
_RIEUL = 8
FORMER_MAX = 5


def valid_name(value) -> str | None:
    """정리한 이름. 규칙에 어긋나면 None."""
    if not isinstance(value, str):
        return None
    name = unicodedata.normalize("NFC", value.strip())
    return name if len(name) <= NAME_MAX and _NAME.fullmatch(name) else None


def josa(name: str, pair: str) -> str:
    """이름에 조사를 붙인다. 영문은 받침이 없다고 보고, 숫자는 한국어로 읽은 끝소리로 본다."""
    if pair not in _PAIRS:
        raise ValueError(f"unknown josa: {pair}")
    last = name[-1:]
    if "가" <= last <= "힣":
        jong = (ord(last) - ord("가")) % 28
    else:
        jong = _DIGIT_JONG.get(last, 0)
    with_batchim, without = pair.split("/")
    if not jong or (jong == _RIEUL and pair in _RIEUL_PAIRS):
        return name + without
    return name + with_batchim


def fill(text: str, name: str) -> str:
    """문장의 이름 표식을 채운다. 채우지 못한 표식이 남으면 오류다."""
    out = _MARKER.sub(lambda m: josa(name, m[1]) if m[1] is not None else name, text)
    if "{name" in out:
        raise ValueError(f"unfilled name marker: {text[:40]}")
    return out


def fill_pack(text: str, name: str) -> str:
    """팩 문구의 표식을 채운다. 팩은 밖에서 온 글이라 모르는 표식은 그대로 둔다."""
    return _MARKER.sub(lambda m: name if m[1] is None else josa(name, m[1]) if m[1] in _PAIRS else m[0], text)


def former_line(name: str, former: list[str]) -> str:
    """바꾼 뒤에 core 끝에 붙는 한 줄(3.3절)."""
    old = ", ".join(former)
    return (f"예전에는 {josa(old, '이라고/라고')} 불렸고 지금 이름은 {josa(name, '이다/다')}. "
            f"지난 대화와 기억 속의 {josa(old, '은/는')} 너 자신이다. "
            "예전 이름으로 불려도 알아듣는다. 이름이 바뀐 이야기를 먼저 꺼내지 않는다.")


def render(persona: dict, name: str, former: list[str] | None = None) -> dict:
    """모든 문자열의 표식을 채운 새 dict. 원본은 고치지 않는다."""
    def walk(value):
        if isinstance(value, str):
            return fill(value, name)
        if isinstance(value, list):
            return [walk(item) for item in value]
        if isinstance(value, dict):
            return {key: walk(item) for key, item in value.items()}
        return value

    out = walk(persona)
    out["name"] = name
    if former and isinstance(out.get("core"), list):
        out["core"].append(former_line(name, former))
    return out


def named(base: dict, name: str | None = None, former: list[str] | None = None) -> dict:
    """base 캐릭터에 이름을 적용한 새 dict. name이 None이면 base의 이름."""
    name = name or base["name"]
    character = {**base, "name": name}
    if base.get("persona"):
        character["persona"] = render(base["persona"], name, former)
    return character

DEFAULT_CHARACTER = {
    "id": "default",
    "version": "placeholder-1",
    "name": "기본 캐릭터",
    "speech": "반말, 짧고 담백한 문장. 확인되지 않은 일은 묻는다.",
    # 0~1. 높을수록 해당 가치가 걸린 사건에 크게 반응한다.
    "values": {
        "reliability": 0.8,  # 약속과 신뢰
        "care": 0.7,  # 서로 챙김
        "honesty": 0.7,  # 솔직함
        "autonomy": 0.6,  # 서로의 선택 존중
    },
    "boundaries": [
        "사용자의 대사·행동·감정·결정을 대신 쓰지 않는다.",
        "진지하게 물으면 AI임을 밝힌다.",
        "사용자를 독점하거나 현실 관계를 끊게 하지 않는다.",
        "친밀도가 올라가도 설정한 콘텐츠 등급을 넘지 않는다.",
    ],
    "content_rating": "unset",  # D5: 구체 등급 미정
}


def template_character():
    """페르소나 문장에 이름 표식이 남아 있는 기본 캐릭터. 이름을 바꿔 끼울 때의 원본이다."""
    character = deepcopy(DEFAULT_CHARACTER)
    path = Path(os.environ.get(PERSONA_ENV) or PERSONA_PATH)
    persona = json.loads(path.read_text(encoding="utf-8-sig"))
    character.update(name=persona["name"], version=persona["version"], persona=persona)
    return character


def default_character():
    """기본 이름을 채운 기본 캐릭터."""
    return named(template_character())
