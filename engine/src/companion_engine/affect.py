"""캐릭터의 감정과 관계 상태(EMO-01~03, REL-01·02·04).

상태는 저장하지 않고 '평가 사건(appraisal)' 목록에서 매번 다시 계산한다. 그래서
규칙(PARAMS)을 바꾸면 같은 기록으로 전후를 비교할 수 있다(NFR-02). 모든 변화는
근거 발화의 seq를 가진 사건에서만 일어난다(근거 없는 관계 변경 0건).

어떤 발화가 어떤 사건인지 판단하는 일(분류)은 분석기(모델)의 몫이며, 이 모듈은
분류 결과를 캐릭터 가치관에 비추어 상태로 바꾼다.

세 속도를 구분한다.
- 감정(기쁨·서운함·당혹): 사건 직후 크고 반감기로 누그러진다. 사과는 서운함을 빨리 푼다.
- 신뢰: 사건으로만 바뀌고 시간으로는 바뀌지 않는다. 깨진 약속이 지킨 약속보다 크게
  움직이고, 높아질수록 덜 오른다. 사과만으로는 거의 회복되지 않는다.
- 친밀감: 함께 겪은 일로 천천히 쌓인다.
"""

import json
import math
from copy import deepcopy
from datetime import datetime

from .ports import ExtensionError
from .store import dumps

PARAMS = {
    "version": "affect-v1",
    "half_life_hours": {"joy": 6.0, "hurt": 36.0, "dismay": 12.0},
    "initial": {"trust": 0.2, "closeness": 0.1},
    "kinds": {
        # value: 반응 크기를 정하는 캐릭터 가치. invert면 (1 - 가치)를 쓴다.
        "promise_kept": {"value": "reliability", "emotions": {"joy": 0.35},
                         "relief": {"hurt": 0.7}, "trust": 0.06, "closeness": 0.03},
        "promise_broken": {"value": "reliability", "emotions": {"hurt": 0.6},
                           "trust": -0.12, "closeness": -0.02},
        "apology": {"value": "reliability", "relief": {"hurt": 0.4},
                    "trust": 0.01},
        "care_received": {"value": "care", "emotions": {"joy": 0.3},
                          "trust": 0.02, "closeness": 0.05},
        "help_exchanged": {"value": "care", "emotions": {"joy": 0.2},
                           "trust": 0.03, "closeness": 0.04},
        "shared_good_news": {"value": "care", "emotions": {"joy": 0.45},
                             "closeness": 0.02},
        "refusal": {"value": "autonomy", "invert": True,
                    "emotions": {"hurt": 0.15}, "closeness": -0.01},
        "value_conflict": {"value": "honesty", "emotions": {"dismay": 0.3}},
    },
}

APPRAISAL_KINDS = frozenset(PARAMS["kinds"])
USER_MOOD_LABELS = frozenset(
    {"joy", "sadness", "anxiety", "anger", "tired", "excited", "neutral"}
)
ASSERT_CONFIDENCE = 0.7


class AffectRuleError(ValueError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def _parse(at):
    return datetime.fromisoformat(at)


def _decay(emotions, hours, half_lives):
    if hours <= 0:
        return
    for name in emotions:
        emotions[name] *= math.pow(0.5, hours / half_lives[name])


def compute(appraisals, now, character, params=PARAMS):
    """평가 사건 목록에서 현재 감정·관계와 변화 이력을 계산한다."""
    emotions = {name: 0.0 for name in params["half_life_hours"]}
    causes = {name: None for name in emotions}
    trust = params["initial"]["trust"]
    closeness = params["initial"]["closeness"]
    history = []
    user_mood = None
    last = None
    for item in sorted(appraisals,
                       key=lambda a: (a["at"], int(a["id"].split("-")[1]))):
        at = _parse(item["at"])
        if last is not None:
            _decay(emotions, (at - last).total_seconds() / 3600, params["half_life_hours"])
        last = at
        if item["kind"] == "user_mood":
            user_mood = item
            continue
        rule = params["kinds"][item["kind"]]
        value = character["values"].get(rule["value"], 0.5)
        weight = 0.5 + ((1 - value) if rule.get("invert") else value)
        before = {"trust": trust, "closeness": closeness, **emotions}
        for name, factor in rule.get("relief", {}).items():
            emotions[name] *= factor
        for name, amount in rule.get("emotions", {}).items():
            emotions[name] = min(1.0, emotions[name] + amount * weight)
            causes[name] = item["id"]
        delta = rule.get("trust", 0.0) * weight
        trust += delta * (1 - trust) if delta > 0 else delta
        trust = max(-1.0, min(1.0, trust))
        delta = rule.get("closeness", 0.0) * weight
        closeness += delta * (1 - closeness) if delta > 0 else delta
        closeness = max(0.0, min(1.0, closeness))
        after = {"trust": trust, "closeness": closeness, **emotions}
        history.append(
            {
                "appraisal_id": item["id"],
                "kind": item["kind"],
                "source_seq": item["source_seq"],
                "at": item["at"],
                "changes": {
                    k: round(after[k] - before[k], 4)
                    for k in after
                    if abs(after[k] - before[k]) > 1e-9
                },
            }
        )
    if last is not None:
        _decay(emotions, (_parse(now) - last).total_seconds() / 3600,
               params["half_life_hours"])
    mood = {
        name: {"intensity": round(level, 4), "cause": causes[name]}
        for name, level in emotions.items()
        if level >= 0.05
    }
    observed = None
    if user_mood is not None:
        observed = {
            "label": user_mood["label"],
            "confidence": user_mood["confidence"],
            "source_seq": user_mood["source_seq"],
            # 확신이 낮으면 단정하지 말고 확인하라는 신호(acceptance '자기다운 대화').
            "assert_allowed": user_mood["confidence"] >= ASSERT_CONFIDENCE,
        }
    return {
        "params_version": params["version"],
        "character_mood": mood,
        "relationship": {"trust": round(trust, 4), "closeness": round(closeness, 4)},
        "user_mood": observed,
        "history": history,
    }


class DefaultEmotion:
    """기본 감정 모델. compute를 감싸 감정 쪽 결과만 돌려준다(순수 함수)."""

    def compute(self, appraisals, now, character):
        full = compute(appraisals, now, character)
        return {k: full[k] for k in ("character_mood", "user_mood", "history")}


class DefaultRelationship:
    """기본 관계 모델. compute를 감싸 관계 쪽 결과만 돌려준다(순수 함수)."""

    def compute(self, appraisals, now, character):
        return {"relationship": compute(appraisals, now, character)["relationship"]}


def combine(emotion, relationship, params_version=PARAMS["version"]):
    """감정·관계 결과를 compute와 같은 모양의 dict로 합친다."""
    return {
        "params_version": params_version,
        "character_mood": emotion["character_mood"],
        "relationship": relationship["relationship"],
        "user_mood": emotion["user_mood"],
        "history": emotion["history"],
    }


def compute_state(emotion, relationship, appraisals, now, character):
    """감정·관계 모델로 현재 상태를 계산한다. 결과 모양은 compute와 같다.

    둘 다 기본 구현이면 compute를 한 번만 부른다(같은 계산을 두 번 하지 않는다).
    교체된 구현에는 입력 사본을 주고, 실패하거나 모양이 틀리면 ExtensionError를 낸다.
    """
    if type(emotion) is DefaultEmotion and type(relationship) is DefaultRelationship:
        return compute(appraisals, now, character)
    results = []
    for name, model in (("emotion", emotion), ("relationship", relationship)):
        try:
            if type(model) in (DefaultEmotion, DefaultRelationship):
                results.append(model.compute(appraisals, now, character))
            else:
                results.append(model.compute(deepcopy(appraisals), now, deepcopy(character)))
        except Exception:  # noqa: BLE001 - 원문을 남기지 않고 이름만 알린다.
            raise ExtensionError(name) from None
    try:
        state = combine(*results)
        if not (isinstance(state["character_mood"], dict) and isinstance(state["history"], list)
                and isinstance(state["relationship"], dict)):
            raise TypeError
        return state
    except (KeyError, TypeError):
        raise ExtensionError("emotion/relationship") from None


class AffectStore:
    """평가 사건 기록. 근거 발화가 사용자 입력인 사건만 받는다."""

    def __init__(self, db, clock):
        self.db = db
        self._clock = clock

    def add(self, kind, source_seq, events, *, label=None, confidence=None):
        source = next((e for e in events if e["seq"] == source_seq), None)
        if source is None or source["type"] != "input.accepted":
            raise AffectRuleError("invalid_source")
        record = {"kind": kind, "source_seq": source_seq, "at": self._clock()}
        if kind == "user_mood":
            if label not in USER_MOOD_LABELS:
                raise AffectRuleError("unknown_label")
            if not (isinstance(confidence, (int, float)) and 0 <= confidence <= 1):
                raise AffectRuleError("invalid_confidence")
            record.update(label=label, confidence=float(confidence))
        elif kind not in APPRAISAL_KINDS:
            raise AffectRuleError("unknown_kind")
        with self.db.transaction() as conn:
            count = conn.execute("SELECT COUNT(*) FROM appraisals").fetchone()[0]
            record["id"] = f"appr-{count + 1}"
            conn.execute(
                "INSERT INTO appraisals (id, body) VALUES (?, ?)",
                (count + 1, dumps(record)),
            )
        return deepcopy(record)

    def list(self):
        return [json.loads(b) for (b,) in self.db.execute(
            "SELECT body FROM appraisals ORDER BY id")]
