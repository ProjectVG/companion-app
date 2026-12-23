"""서하의 SNS(world-model 10절, engine-api L8): 게시물, 좋아요, 댓글, 서하의 답 댓글.

게시물이 들어오는 길은 둘이다.
- 팩의 feed/seed.json: 첫 실행과 전체 삭제 직후의 첫 글.
- 하루 계획의 posts: `Sns.add_planned`. 저장소에 world() 계획 표가 있으면 그 posts를 읽어 온다.
  캡션과 주변 사람 댓글은 계획 때 쓴 것이라 게시에는 모델 호출이 없다.
모델 호출은 서하의 답 댓글뿐이고, 한 게시물에 쌓인 사용자 댓글을 묶어 1회 부른다.
원문은 sns_* 표에만 두고 이벤트에는 id만 남긴다.
"""

import json
import logging
import threading
import zlib
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

from .. import affect as affect_model
from .. import pipeline
from ..proactive import TRANSCRIPT_WINDOW, WEEKDAYS_KO
from ..safety import CRISIS_REPLY, assess
from .pacing import Pacer
from ..character import fill_pack
from .photos import Photos
from .routine import BUSY_ASLEEP

log = logging.getLogger("companion_engine.world")

ACCOUNTS = ("shop", "personal")
UNLOCK_CLOSENESS = 0.3
MAX_PAGE = 30
MAX_COMMENT = 200
MAX_CAPTION = 200
MAX_POSTS_PER_DAY = 2
PLAN_DAYS = 7                       # 이 날수 안의 하루 계획에서만 게시물을 가져온다.
REPLY_ATTEMPTS = 3
REPLY_RETRY = (60, 300)             # 모델 호출이 실패한 뒤 다시 부르기까지(초)
REPLY_WAIT = 900                    # 설정·상한처럼 호출 전에 막힌 경우
REPLY_EXPIRY = timedelta(hours=24)
CONTEXT_WINDOW = timedelta(hours=24)
CONTEXT_LINES = 4
_WAIT_DETAILS = frozenset({"auth_failed", "missing_api_key", "quota_exceeded",
                           "daily_call_limit_reached", "model_not_found", "network"})


class SnsError(ValueError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


class SnsStore:
    """sns_posts는 게시물 한 건이 한 행이다. due는 다음에 할 일의 시각(없으면 NULL)."""

    def __init__(self, db):
        self.db = db
        db.execute("CREATE TABLE IF NOT EXISTS sns_posts (id TEXT PRIMARY KEY, account TEXT NOT NULL, "
                   "at TEXT NOT NULL, published INTEGER NOT NULL, due TEXT, body TEXT NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS sns_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")

    def meta(self, key):
        rows = self.db.execute("SELECT value FROM sns_meta WHERE key=?", (key,))
        return rows[0][0] if rows else None

    def set_meta(self, key, value):
        self.db.execute("INSERT OR REPLACE INTO sns_meta VALUES (?, ?)", (key, value))

    def put(self, post):
        times = [post["at"]] if not post["published"] else []
        times += [item["at"] for item in post["npc"]]
        if post["published"] and post["reply"]:
            times.append(post["reply"]["not_before"])
        self.db.execute("INSERT OR REPLACE INTO sns_posts VALUES (?, ?, ?, ?, ?, ?)",
                        (post["id"], post["account"], post["at"], int(post["published"]),
                         min(times) if times else None, json.dumps(post, ensure_ascii=False)))

    def get(self, post_id):
        rows = self.db.execute("SELECT body FROM sns_posts WHERE id=?", (post_id,))
        return json.loads(rows[0][0]) if rows else None

    def due(self, now):
        return [json.loads(row[0]) for row in self.db.execute(
            "SELECT body FROM sns_posts WHERE due IS NOT NULL AND due<=? ORDER BY at", (now,))]

    def published(self, account, before, limit):
        """account의 게시된 글을 최신순으로. before는 (at, id)."""
        where, values = "account=? AND published=1", [account]
        if before:
            where += " AND (at<? OR (at=? AND id<?))"
            values += [before[0], before[0], before[1]]
        return [json.loads(row[0]) for row in self.db.execute(
            f"SELECT body FROM sns_posts WHERE {where} ORDER BY at DESC, id DESC LIMIT ?",
            (*values, limit))]

    def all(self):
        return [json.loads(row[0]) for row in self.db.execute(
            "SELECT body FROM sns_posts ORDER BY at, id")]

    def ids(self, prefix):
        return [row[0] for row in self.db.execute(
            "SELECT id FROM sns_posts WHERE substr(id, 1, ?)=?", (len(prefix), prefix))]


def _utc(moment):
    return moment.astimezone(timezone.utc).isoformat()


def _parse(value):
    return datetime.fromisoformat(value)


def _text(value, limit):
    return value.strip() if isinstance(value, str) and 0 < len(value.strip()) <= limit else None


def _base_likes(post_id, account, given):
    """가게 글은 다른 손님 몫이 있는 그럴듯한 수, 개인 글은 0~5."""
    if type(given) is int and 0 <= given <= 999:
        return given if account == "shop" else min(given, 5)
    seed = zlib.crc32(post_id.encode("utf-8"))
    return 5 + seed % 30 if account == "shop" else seed % 6


def _people(character):
    names = set()
    for person in (character.get("persona") or {}).get("people", []):
        name = person.get("name", "") if isinstance(person, dict) else str(person).split(":", 1)[0]
        names.add(str(name).strip())
    return names - {""}


class Sns:
    def __init__(self, companion, pack_dir=None):
        self.companion = companion
        self.pack_dir = pack_dir
        self.photos = Photos.from_pack(pack_dir, companion.character["id"])
        self._busy = threading.Lock()

    def _store(self):
        factory = getattr(self.companion._storage, "sns", None)
        return factory() if factory else None

    def _event(self, kind, **fields):
        return self.companion.engine.record_sns(kind, **fields)

    # 게시물 들이기

    def seed(self):
        """팩의 첫 글을 한 번만 넣는다. 팩이 없으면 아무것도 하지 않는다."""
        store = self._store()
        if store is None or not self.pack_dir or store.meta("seeded"):
            return
        path = Path(self.pack_dir) / "feed" / "seed.json"
        try:
            items = json.loads(path.read_text(encoding="utf-8-sig"))
            if not isinstance(items, list):
                raise ValueError
        except FileNotFoundError:
            return
        except (OSError, ValueError):
            log.warning("feed seed is invalid; skipped")
            return
        now = self.companion._now()
        for item in items:
            if not isinstance(item, dict):
                continue
            post_id, account = _text(item.get("id"), 60), item.get("account")
            caption, days = _text(item.get("caption"), MAX_CAPTION), item.get("days_ago")
            if not (post_id and account in ACCOUNTS and caption and type(days) is int and days >= 0):
                log.warning("feed seed item was skipped")
                continue
            at = datetime.combine(now.date() - timedelta(days=days), time(12, 0), tzinfo=now.tzinfo)
            photo_ids = [p for p in item.get("photo_ids") or [] if p in self.photos.by_id][:4]
            post_id = "seed-" + post_id
            store.put({"id": post_id, "account": account, "at": _utc(min(at, now)), "published": True,
                       "caption": caption, "photo_ids": photo_ids, "photo_tag": None,
                       "likes": _base_likes(post_id, account, item.get("likes")),
                       "liked_at": None, "comments": [], "npc": [], "reply": None})
        store.set_meta("seeded", "1")

    def add_planned(self, life_day, posts, tz):
        """하루 계획의 posts(world-model 4절)를 예약한다. 같은 id는 다시 넣지 않는다.

        posts: [{id, at "HH:MM", account, photo_tag?, caption, likes?, npc_comments?: [{at, author, text}]}]
        자는 시간, 모르는 계정·인물, 빈 글은 버린다. 하루에 게시물은 2개까지.
        """
        store, routine = self._store(), self.companion.routine
        if store is None or routine is None or not isinstance(posts, list):
            return []
        day = date.fromisoformat(life_day)
        prefix = f"plan-{life_day}-"
        existing = set(store.ids(prefix))
        people = _people(self.companion.character)

        def moment(hhmm):
            hour, minute = (int(part) for part in str(hhmm).split(":"))
            on = day + timedelta(days=1) if hour * 60 + minute < routine.wake else day
            return datetime.combine(on, time(hour, minute), tzinfo=tz)

        added = []
        for index, item in enumerate(posts):
            if len(existing) >= MAX_POSTS_PER_DAY:
                break
            try:
                post_id = prefix + str(item.get("id") or index)[:20]
                account, caption = item["account"], _text(item["caption"], MAX_CAPTION)
                at = moment(item["at"])
                if (post_id in existing or account not in ACCOUNTS or caption is None
                        or routine.busy(at) >= BUSY_ASLEEP):
                    continue
                npc = []
                for comment in (item.get("npc_comments") or [])[:3]:
                    text, author = _text(comment.get("text"), MAX_COMMENT), comment.get("author")
                    if text is None or author not in people:
                        continue
                    when = max(moment(comment["at"]), at + timedelta(minutes=1))
                    npc.append({"at": _utc(when), "author": author, "text": text})
            except (AttributeError, KeyError, TypeError, ValueError):
                log.warning("planned post was skipped")
                continue
            tag = item.get("photo_tag")
            store.put({"id": post_id, "account": account, "at": _utc(at), "published": False,
                       "caption": caption, "photo_ids": [],
                       "photo_tag": tag if isinstance(tag, str) else None,
                       "likes": _base_likes(post_id, account, item.get("likes")),
                       "liked_at": None, "comments": [],
                       "npc": sorted(npc, key=lambda c: c["at"]), "reply": None})
            existing.add(post_id)
            added.append(post_id)
        return added

    def _pull_plans(self, now):
        factory = getattr(self.companion._storage, "world", None)
        if factory is None:
            return
        since = (now.date() - timedelta(days=PLAN_DAYS)).isoformat()
        for plan in factory().days(since=since):
            if plan.get("posts"):
                self.add_planned(plan["date"], plan["posts"], now.tzinfo)

    # 잠금(개인 계정)

    def _closeness(self):
        companion = self.companion
        try:
            state = affect_model.compute_state(
                companion._algorithms.emotion, companion._algorithms.relationship,
                companion.affect.list(), companion._utc(), companion.character)
            return float(state["relationship"]["closeness"])
        except Exception:  # noqa: BLE001
            return 0.0

    def unlocked(self, store):
        """친밀도가 넘으면 열고 다시 닫지 않는다. 처음 여는 순간 sns.unlocked 1회."""
        if store.meta("unlocked"):
            return True
        if self._closeness() < UNLOCK_CLOSENESS:
            return False
        store.set_meta("unlocked", "1")
        self._event("sns.unlocked", account="personal")
        return True

    # 진행

    def advance(self):
        """시각이 된 글·댓글을 게시하고, 답 댓글 차례가 오면 하나를 만든다. 작업자가 부른다."""
        if not self._busy.acquire(blocking=False):
            return
        try:
            with self.companion.gate.lock:
                job = self._publish_due()
            if job is not None:
                self._reply(job)
        finally:
            self._busy.release()

    def refresh(self):
        """하루 계획을 읽어 오고 개인 계정 잠금을 본다. 가끔(tick) 부른다."""
        with self.companion.gate.lock:
            store = self._store()
            if store is None:
                return
            self._pull_plans(self.companion._now())
            self.unlocked(store)

    def _publish_due(self):
        """게시 시각이 된 것을 올린다. 만들 답 댓글이 있으면 그 작업을 돌려준다."""
        store = self._store()
        if store is None:
            return None
        now = self.companion._now()
        stamp, job = _utc(now), None
        for post in store.due(stamp):
            visible = post["account"] == "shop" or self.unlocked(store)
            if not post["published"] and post["at"] <= stamp:
                post["published"] = True
                if post["photo_tag"] and not post["photo_ids"]:
                    post["photo_ids"] = self._pick_photo(store, post)
                if visible:
                    self._event("sns.posted", post_id=post["id"], account=post["account"])
            if post["published"]:
                while post["npc"] and post["npc"][0]["at"] <= stamp:
                    item = post["npc"].pop(0)
                    self._add_comment(post, item["author"], item["text"], item["at"], visible=visible)
                reply = post["reply"]
                if job is None and reply and reply["not_before"] <= stamp:
                    job = {"post": post["id"], "for": list(reply["for"]),
                           "epoch": self.companion.gate.epoch}
            store.put(post)
        return job

    def _pick_photo(self, store, post):
        """30일 안에 쓰지 않은 사진 중 태그에 맞는 것. 없으면 글만 올린다."""
        used = [{"type": "proactive.sent", "at": other["at"],
                 "attachments": [{"photo_id": p} for p in other["photo_ids"]]}
                for other in store.all() if other["published"]]
        when = _parse(post["at"]).astimezone(self.companion._now().tzinfo)
        picked = self.photos.pick(post["photo_tag"], when, None,
                                  self.companion.engine.events() + used)
        return [picked] if picked else []

    def _add_comment(self, post, author, text, at, *, visible=True, reply_to=None):
        number = post.get("comment_count", 0) + 1
        post["comment_count"] = number
        comment = {"id": f"{post['id']}:c{number}", "author": author, "text": text, "at": at,
                   **({"reply_to": reply_to} if reply_to else {})}
        if visible:
            comment["seq"] = self._event("sns.commented", post_id=post["id"],
                                         comment_id=comment["id"], author=author)["seq"]
        post["comments"].append(comment)
        return comment

    # 요청(control)

    def _visible_post(self, store, post_id):
        post = store.get(post_id) if isinstance(post_id, str) else None
        if (post is None or not post["published"]
                or (post["account"] == "personal" and not self.unlocked(store))):
            raise SnsError("unknown_post")
        return post

    @staticmethod
    def _view(post):
        return {"id": post["id"], "account": post["account"], "at": post["at"],
                "photo_ids": post["photo_ids"], "caption": post["caption"],
                "likes": post["likes"] + (1 if post["liked_at"] else 0),
                "liked_by_user": bool(post["liked_at"]),
                "comments": [dict(comment) for comment in post["comments"]]}

    def list(self, account, limit, before_id=None):
        store = self._store()
        if (store is None or account not in ACCOUNTS or type(limit) is not int
                or not 1 <= limit <= MAX_PAGE):
            raise SnsError("invalid_request")
        if account == "personal" and not self.unlocked(store):
            return {"locked": True, "posts": [], "has_more": False}
        before = None
        if before_id is not None:
            anchor = self._visible_post(store, before_id)
            before = (anchor["at"], anchor["id"])
        rows = store.published(account, before, limit + 1)
        return {"locked": False, "posts": [self._view(p) for p in rows[:limit]],
                "has_more": len(rows) > limit}

    def like(self, post_id, liked):
        store = self._store()
        if store is None or type(liked) is not bool:
            raise SnsError("invalid_request")
        post = self._visible_post(store, post_id)
        if bool(post["liked_at"]) != liked:
            post["liked_at"] = _utc(self.companion._now()) if liked else None
            store.put(post)
        view = self._view(post)
        return {"post_id": post_id, "likes": view["likes"], "liked_by_user": view["liked_by_user"]}

    def comment(self, post_id, text):
        store, text = self._store(), _text(text, MAX_COMMENT)
        if store is None or text is None:
            raise SnsError("invalid_request")
        post = self._visible_post(store, post_id)
        now = self.companion._now()
        comment = self._add_comment(post, "user", text, _utc(now))
        if post["reply"] is None:
            post["reply"] = {"for": [], "attempts": 0, "not_before": _utc(self._reply_time(now, text))}
        post["reply"]["for"].append(comment["id"])
        store.put(post)
        return {"comment_id": comment["id"]}

    def _reply_time(self, now, text):
        """사람 속도. 일과가 없거나 '빠르게'면 바로."""
        routine = self.companion.routine
        if routine is None:
            return now
        pacer = Pacer(routine, rng=self.companion.pacer.rng)
        return pacer.schedule(now, pace=self.companion._settings("world")["reply_pace"],
                              can_wake=False).not_before

    # 답 댓글

    def _reply_context(self, post, asked):
        companion = self.companion
        now = companion._now()
        state = affect_model.compute_state(
            companion._algorithms.emotion, companion._algorithms.relationship,
            companion.affect.list(), companion._utc(), companion.character)
        presence = companion.presence()
        instruction = ["지금은 네 SNS 글에 달린 댓글에 답 댓글을 단다. "
                       "한 줄, 아주 짧게 쓴다. 여러 메시지로 나누지 않고 '@이름'을 붙이지 않는다."]
        if presence:
            instruction.append(f"지금 너의 상황은 '{presence['label']}'이다.")
        others = [f"{c['author']}: {c['text']}" for c in post["comments"]
                  if c["id"] not in {a["id"] for a in asked} and c["text"]][-4:]
        instruction.append("네가 올린 글: " + json.dumps(
            {"caption": post["caption"], "photo": [fill_pack(self.photos.desc(p) or "", self.companion.character["name"])
                       for p in post["photo_ids"]],
             "earlier_comments": others}, ensure_ascii=False))
        transcript = companion.engine.transcript()
        return {
            "mode": "reply", "session_epoch": companion.gate.epoch, "character": companion.character,
            "time": {"now": now.isoformat(), "date": now.date().isoformat(),
                     "weekday": WEEKDAYS_KO[now.weekday()], "local_time": now.strftime("%H:%M")},
            "transcript": transcript[-TRANSCRIPT_WINDOW:],
            "inputs": {"carried_over": [],
                       "reply_to": [{"text": "(SNS 댓글) " + c["text"]} for c in asked]},
            "affect": {k: v for k, v in state.items() if k in ("character_mood", "relationship")},
            "channel": "sns", "channel_instruction": " ".join(instruction),
            "instructions": [], "memories": [],
        }

    def _reply(self, job):
        companion = self.companion
        with companion.gate.lock:
            if companion.gate.epoch != job["epoch"]:
                return
            store = self._store()
            post = store.get(job["post"])
            if post is None or post["reply"] is None:
                return
            asked = [c for c in post["comments"] if c["id"] in job["for"] and c["text"]]
            if not asked:
                post["reply"] = None
                store.put(post)
                return
            revision = companion.gate.revision
            crisis = any(assess(c["text"])["crisis"] for c in asked)
            context = None if crisis else self._reply_context(post, asked[-5:])
        text, failure = (CRISIS_REPLY, None) if crisis else (None, None)
        if context is not None:
            try:
                reply = companion.responder.generate(context)
                if isinstance(reply, str):
                    text = reply
                else:
                    text = (reply.messages or [reply.text])[0]
                text = text.strip().split("\n", 1)[0][:MAX_COMMENT]
                if not text:
                    raise ValueError("empty reply")
            except Exception as error:  # noqa: BLE001 - 원문을 남기지 않는다.
                log.warning("sns reply failed (%s)", type(error).__name__)
                (code, _), provider, _ = pipeline.failure_of(error, context_ready=True)
                failure = (code, pipeline.detail_of(provider))
        with companion.gate.lock:
            # 생성 중 전체 삭제·댓글 삭제가 있었으면 늦은 답을 버린다.
            if companion.gate.epoch != job["epoch"] or companion.gate.revision != revision:
                return
            store = self._store()
            post = store.get(job["post"])
            if post is None or post["reply"] is None:
                return
            now = companion._now()
            pending = post["reply"]
            if failure:
                code, detail = failure
                waiting = code == "model_unavailable" or detail in _WAIT_DETAILS
                if not waiting:
                    pending["attempts"] += 1
                oldest = min(_parse(c["at"]) for c in asked)
                if pending["attempts"] >= REPLY_ATTEMPTS or now - oldest >= REPLY_EXPIRY:
                    post["reply"] = None
                else:
                    delay = REPLY_WAIT if waiting else REPLY_RETRY[pending["attempts"] - 1]
                    pending["not_before"] = _utc(now + timedelta(seconds=delay))
            else:
                self._add_comment(post, "seoha", text, _utc(now), reply_to=asked[-1]["id"])
                rest = [i for i in pending["for"] if i not in job["for"]]
                post["reply"] = {"for": rest, "attempts": 0,
                                 "not_before": _utc(self._reply_time(now, ""))} if rest else None
            store.put(post)

    # 대화 문맥(DESK-15)

    def context_note(self):
        """최근 하루의 좋아요·댓글을 다음 대화에 알리는 문장. 없으면 빈 문자열."""
        store = self._store()
        if store is None:
            return ""
        since = _utc(self.companion._now() - CONTEXT_WINDOW)
        found = []
        for post in store.all():
            title = post["caption"][:30]
            if post["liked_at"] and post["liked_at"] >= since:
                found.append((post["liked_at"], f"사용자가 네 '{title}' 글에 좋아요를 눌렀다."))
            for comment in post["comments"]:
                if comment["author"] != "user" or comment["at"] < since or not comment["text"]:
                    continue
                answer = next((c["text"] for c in post["comments"]
                               if c["author"] == "seoha" and c.get("reply_to") == comment["id"]), None)
                line = f"사용자가 네 '{title}' 글에 '{comment['text'][:60]}'라고 댓글을 달았다."
                found.append((comment["at"], line + (f" 너는 '{answer[:60]}'라고 답했다." if answer else "")))
        if not found:
            return ""
        lines = [line for _, line in sorted(found, reverse=True)[:CONTEXT_LINES]]
        return ("최근 SNS에서 있었던 일(자연스러울 때만 가볍게 언급하고 매번 꺼내지 않는다): "
                + " ".join(lines))

    # 삭제·내보내기

    def is_user_comment_event(self, event):
        return event["type"] == "sns.commented" and event.get("author") == "user"

    def redact(self, targets):
        """사용자 댓글의 원문과 그에 대한 서하의 답을 지운다. targets는 sns.commented 이벤트 목록."""
        store = self._store()
        redacted = []
        for event in targets:
            post = store.get(event["post_id"])
            if post is None:
                continue
            comment = next((c for c in post["comments"] if c["id"] == event["comment_id"]), None)
            if comment is None:
                continue
            post["comments"] = [c for c in post["comments"]
                                if c is not comment and c.get("reply_to") != comment["id"]]
            if post["reply"]:
                post["reply"]["for"] = [i for i in post["reply"]["for"] if i != comment["id"]]
                if not post["reply"]["for"]:
                    post["reply"] = None
            store.put(post)
            self._event("history.redacted", target_seq=event["seq"])
            redacted.append(event["seq"])
        return redacted

    def export(self):
        store = self._store()
        return store.all() if store else []
