"""하루 계획(world-model 4절): 서하의 하루마다 한 번 만드는 날씨·있었던 일·보낼 말.

계획을 만드는 길은 둘이다. 모델(ModelPlanner, 호출 1회)과 사람이 쓴 문장 목록(template_day)이다.
모델 결과는 검증해서 하나라도 어긋나면 그날은 문장 목록을 쓴다. 입력에는 사용자 대화를 넣지 않는다.
그래서 계획에는 지울 사용자 원문이 남지 않는다.
"""

import json
import random
import re
from datetime import date, datetime, time, timedelta

from .routine import BUSY_ASLEEP, day_set

CATCH_UP_DAYS = 7           # 이보다 오래 비우면 그 앞의 날은 만들지 않는다.
MAX_TEXT = 80
MAX_CAPTION = 200
MAX_POSTS = 2               # 하루. 따라잡기는 지난 날 전체에 CATCH_UP_POSTS개까지다.
CATCH_UP_POSTS = 3
ACCOUNTS = ("shop", "personal")
SKIES = ("clear", "cloudy", "rain", "snow")
_MONTH_TEMP = (-2, 1, 7, 13, 18, 23, 26, 27, 22, 15, 8, 1)
_USER_TALK = re.compile(r"사용자|네가|너의|너는|너도|너랑|너한테")
_YEAR = re.compile(r"(19|20)\d\d")
_HHMM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


def minutes(hhmm):
    hour, minute = hhmm.split(":")
    return int(hour) * 60 + int(minute)


def life_day(routine, now):
    """기상 시각에 바뀌는 서하의 날짜. 새벽 1시는 아직 어제다."""
    day = now.date()
    if now.hour * 60 + now.minute < routine.wake:
        day -= timedelta(days=1)
    return day


def moment(routine, day, hhmm, tz):
    """서하의 날짜와 시각을 실제 시각으로. 기상 전 시각은 다음 날 새벽이다."""
    at = minutes(hhmm)
    if at < routine.wake:
        day += timedelta(days=1)
    return datetime.combine(day, time(at // 60, at % 60), tzinfo=tz)


def awake_slots(routine, day, tz, step=30):
    """그날 깨어 있는 시각들 [(HH:MM, activity)]."""
    start = datetime.combine(day, time(routine.wake // 60, routine.wake % 60), tzinfo=tz)
    found = []
    for index in range(24 * 60 // step):
        probe = start + timedelta(minutes=step * index)
        row = routine.slot(probe)
        if int(row.get("busy", 1)) < BUSY_ASLEEP:
            found.append((probe.strftime("%H:%M"), row["activity"]))
    return found


def weather_for(day):
    """실제 날씨가 아니라 달에 맞는 그럴듯한 날씨. 같은 날짜는 같은 값이다."""
    rng = random.Random("weather:" + day.isoformat())
    temp = _MONTH_TEMP[day.month - 1] + rng.randint(-3, 3)
    weights = (45, 30, 20, 5) if day.month in (12, 1, 2) else (
        (30, 25, 45, 0) if day.month in (6, 7, 8) else (50, 30, 20, 0))
    sky = rng.choices(SKIES, weights=weights)[0]
    if sky == "snow" and temp > 2:
        sky = "rain"
    return {"sky": sky, "temp_c": temp}


def _templates(character):
    persona = character.get("persona") or {}
    life = persona.get("life") or {}
    return life.get("templates") or {}


def template_day(character, routine, day, tz, *, recent=(), happenings=2, message=None,
                 message_time=None, post=None):
    """문장 목록에서 그날의 계획을 고른다. message=None이면 가끔, True면 반드시 1개.

    message_time(HH:MM)이 있으면 그 조건을 만족하는 시각에만 말을 둔다.
    post=None이면 가끔 게시물 1개를 넣는다.
    """
    rng = random.Random("day:" + day.isoformat())
    templates = _templates(character)
    slots = awake_slots(routine, day, tz)
    times = {}
    for hhmm, activity in slots:
        times.setdefault(activity, []).append(hhmm)
    usable = [t for t in templates.get("happenings", []) if t.get("activity") in times
              and day.weekday() in day_set(t.get("days", "*"))]
    fresh = [t for t in usable if t["text"] not in recent] or usable
    chosen = rng.sample(fresh, min(happenings, len(fresh)))
    plan = {"date": day.isoformat(), "weather": weather_for(day), "source": "template",
            "happenings": _numbered(sorted(
                ({"at": rng.choice(times[t["activity"]]), "text": t["text"],
                  "tags": list(t.get("tags", []))} for t in chosen),
                key=lambda item: _order(routine, item["at"]))),
            "messages": [], "posts": []}
    sendable = {activity: [at for at in found if message_time is None or message_time(at)]
                for activity, found in times.items()}
    pool = [t for t in templates.get("messages", []) if sendable.get(t.get("activity"))]
    pool = [t for t in pool if t["text"] not in recent] or pool
    if pool and (message or (message is None and rng.random() < 0.6)):
        picked = rng.choice(pool)
        plan["messages"] = [{"at": rng.choice(sendable[picked["activity"]]), "text": picked["text"],
                             "photo_tag": picked.get("photo_tag"),
                             "min_closeness": picked.get("min_closeness", 0)}]
    posts = [t for t in templates.get("posts", []) if t.get("activity") in times]
    posts = [t for t in posts if t["caption"] not in recent] or posts
    if posts and (post or (post is None and rng.random() < 0.6)):
        picked = rng.choice(posts)
        at = rng.choice(times[picked["activity"]])
        later = (minutes(at) + 30) % (24 * 60)
        plan["posts"] = [{"id": "p1", "at": at, "account": picked["account"],
                          "photo_tag": picked.get("photo_tag"), "caption": picked["caption"],
                          "npc_comments": [{"at": f"{later // 60:02d}:{later % 60:02d}", **comment}
                                           for comment in picked.get("npc_comments", [])]}]
    return plan


def absent_message(character):
    """일주일 넘게 비웠을 때의 한마디."""
    return _templates(character).get("absent") or "살아 있지?"


def _order(routine, hhmm):
    """서하의 하루 안에서의 순서(새벽은 끝)."""
    return (minutes(hhmm) - routine.wake) % (24 * 60)


def _numbered(items):
    return [{"id": f"h{index}", **item} for index, item in enumerate(items, 1)]


def validate_day(raw, routine, day, tz, *, people, tags, min_happenings=2, max_happenings=5):
    """모델이 낸 하루를 검증한다. 어긋나면 ValueError."""
    if not isinstance(raw, dict):
        raise ValueError("not an object")
    awake = {hhmm[:2] for hhmm, _ in awake_slots(routine, day, tz)}

    def text(value, limit=MAX_TEXT):
        if not (isinstance(value, str) and value.strip() and len(value) <= limit):
            raise ValueError("bad text")
        return value.strip()

    def at(value):
        if not (isinstance(value, str) and _HHMM.match(value)) or value[:2] not in awake:
            raise ValueError("bad time")
        return value

    items = raw.get("happenings")
    if not isinstance(items, list) or not min_happenings <= len(items) <= max_happenings:
        raise ValueError("bad happening count")
    happenings = []
    for item in items:
        line = text(item.get("text"))
        if _USER_TALK.search(line) or _YEAR.search(line):
            raise ValueError("forbidden content")
        named = item.get("people") or []
        if not isinstance(named, list) or any(name not in people for name in named):
            raise ValueError("unknown person")
        happenings.append({"at": at(item.get("at")), "text": line,
                           "tags": [t for t in item.get("tags") or [] if isinstance(t, str)][:5]})
    messages = []
    raw_messages = raw.get("messages") or []
    if not isinstance(raw_messages, list) or len(raw_messages) > 1:
        raise ValueError("bad message count")
    for item in raw_messages:
        line = text(item.get("text"))
        if _YEAR.search(line):
            raise ValueError("forbidden content")
        closeness = item.get("min_closeness", 0)
        if type(closeness) not in (int, float) or not 0 <= closeness <= 1:
            raise ValueError("bad closeness")
        tag = item.get("photo_tag")
        messages.append({"at": at(item.get("at")), "text": line,
                         "photo_tag": tag if tag in tags else None, "min_closeness": closeness})
    posts = []
    raw_posts = raw.get("posts") or []
    if not isinstance(raw_posts, list):
        raise ValueError("bad posts")
    for index, item in enumerate(raw_posts[:MAX_POSTS], 1):
        caption = text(item.get("caption"), MAX_CAPTION)
        if item.get("account") not in ACCOUNTS:
            raise ValueError("unknown account")
        comments = []
        for comment in (item.get("npc_comments") or [])[:3]:
            author = comment.get("author")
            if author not in people:
                raise ValueError("unknown person")
            comments.append({"at": at(comment.get("at")), "author": author,
                             "text": text(comment.get("text"))})
        if any(_USER_TALK.search(line) or _YEAR.search(line)
               for line in (caption, *(c["text"] for c in comments))):
            raise ValueError("forbidden content")
        tag = item.get("photo_tag")
        posts.append({"id": f"p{index}", "at": at(item.get("at")), "account": item["account"],
                      "photo_tag": tag if tag in tags else None, "caption": caption,
                      "npc_comments": comments})
    happenings.sort(key=lambda item: _order(routine, item["at"]))
    return {"date": day.isoformat(), "weather": weather_for(day), "source": "model",
            "happenings": _numbered(happenings), "messages": messages, "posts": posts}


INSTRUCTION = """너는 캐릭터의 하루를 적는 기록자다. 입력의 days에 있는 날마다 그 하루를 만든다.
- happenings: 그날 캐릭터에게 실제로 있었던 작은 일. 개수는 입력의 min_happenings~max_happenings.
  시각 at(HH:MM)은 그날 awake 목록의 활동에 맞춘다. text는 한 문장(60자 안팎), 캐릭터 시점의 사실 서술.
- messages: 친구에게 먼저 보낼 만한 가벼운 말 0~1개. 캐릭터 말투의 text, photo_tag는 입력의 photo_tags 중 하나 또는 null,
  min_closeness는 0~1(친한 사이에만 할 말일수록 크게).
- posts: 그날 SNS에 올릴 글 0~max_posts개(대부분의 날은 0~1개). account는 가게 계정 "shop" 또는 개인 계정 "personal",
  caption은 캐릭터 말투의 짧은 글, photo_tag는 photo_tags 중 하나 또는 null. 그날의 happenings와 어긋나지 않는다.
  npc_comments는 0~2개이고 author는 people에 있는 이름만, at은 글보다 뒤의 깨어 있는 시각이다.
- days가 여러 날이면 posts는 모두 합쳐 max_posts_total개까지다.
- 새 사람, 새 장소 이름, 연도를 만들지 않는다. people에는 입력의 people에 있는 이름만 쓴다.
- 말을 받는 사람에 대해 아무것도 추측하지 않는다.
- recent에 있는 일과 겹치거나 비슷한 일을 반복하지 않는다. 극적인 사건을 만들지 않는다.
JSON만 반환한다: {"days": [{"date": "YYYY-MM-DD", "happenings": [{"at": "15:20", "text": "...", "people": [], "tags": []}],
"messages": [{"at": "13:05", "text": "...", "photo_tag": "lunch", "min_closeness": 0.2}],
"posts": [{"at": "12:10", "account": "shop", "caption": "...", "photo_tag": "new_books",
"npc_comments": [{"at": "12:40", "author": "지은", "text": "..."}]}]}]}"""


def build_brief(character, routine, days, tz, *, recent, tags, catch_up, posts=True):
    persona = character.get("persona") or {}
    return {
        "character": {key: persona.get(key) for key in
                      ("name", "core", "personality", "canon", "speech", "improvise") if persona.get(key)},
        "people": persona.get("people", []),
        "photo_tags": sorted(tags),
        "recent": list(recent),
        "min_happenings": 1 if catch_up else 2,
        "max_happenings": 2 if catch_up else 5,
        "max_posts": MAX_POSTS if posts else 0,
        "max_posts_total": (CATCH_UP_POSTS if catch_up else MAX_POSTS) if posts else 0,
        "days": [{"date": day.isoformat(), "weekday": "월화수목금토일"[day.weekday()],
                  "weather": weather_for(day),
                  "awake": _compact(awake_slots(routine, day, tz, step=60))} for day in days],
    }


def _compact(slots):
    """[(HH:MM, activity)] → "HH:MM activity" 구간의 시작만."""
    found, previous = [], None
    for hhmm, activity in slots:
        if activity != previous:
            found.append(f"{hhmm} {activity}")
            previous = activity
    return found


def people_names(character):
    """캐릭터 파일 people 절의 이름. 형식은 문자열 또는 {name}."""
    names = set()
    for person in (character.get("persona") or {}).get("people", []):
        if isinstance(person, dict):
            names.add(str(person.get("name", "")))
        else:
            names.add(re.split(r"[:(—-]", str(person), maxsplit=1)[0].strip())
    return names - {""}


class ModelPlanner:
    """모델 호출 1회로 여러 날을 만든다. 호출 상한은 모델의 사용량 기록이 지킨다."""

    def __init__(self, model):
        self.model = model

    def plan(self, brief):
        result = self.model.request(json.dumps(brief, ensure_ascii=False), INSTRUCTION)
        text = result.text.strip()
        if text.startswith("```"):
            text = "".join(text.splitlines(keepends=True)[1:-1]).strip()
        return json.loads(text)


def planned_days(raw, days):
    """모델 응답 {"days": [...]}를 날짜별로. 요청하지 않은 날짜는 버린다."""
    wanted = {day.isoformat(): day for day in days}
    items = raw.get("days") if isinstance(raw, dict) else None
    if not isinstance(items, list):
        raise ValueError("no days")
    return {wanted[item["date"]]: item for item in items
            if isinstance(item, dict) and item.get("date") in wanted}


def parse_day(value):
    return date.fromisoformat(value)
