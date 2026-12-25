"""서하의 하루를 진행한다(engine-api L2·L7): 계획 만들기, 지난 일 확정, 먼저 보내는 말, 따라잡기.

Companion의 작업자가 부른다. 모델 호출은 잠금 밖에서 하고, 적용할 때 세션이 그대로인지 다시 본다.
잠금 순서는 memory_lock → lock이다.
"""

import logging
import threading
from datetime import datetime, timedelta, timezone

from .. import affect as affect_model
from ..proactive import guard, in_quiet_hours
from . import dayplan
from .routine import BUSY_ASLEEP

log = logging.getLogger("companion_engine.world")

ON_TIME = timedelta(hours=2)        # 이 안이면 지금 보내고, 넘으면 지난 말로 다룬다.
LATE_HAPPENING = timedelta(minutes=10)


def _utc(moment):
    return moment.astimezone(timezone.utc).isoformat()


def _lines(plan):
    """반복을 피하려고 다음 계획에 알려 주는 있었던 일과 게시물 글."""
    return ([item["text"] for item in plan["happenings"]]
            + [post["caption"] for post in plan.get("posts", [])])


class DayLife:
    def __init__(self, companion, *, planner=None, photos=None):
        self.companion = companion
        self.planner = planner
        self.photos = photos
        self._busy = threading.Lock()

    @property
    def routine(self):
        return self.companion.routine

    def _store(self):
        factory = getattr(self.companion._storage, "world", None)
        return factory() if factory else None

    # 읽기

    def today(self):
        """지금 서하의 하루: {life_day, weather, happened}. 계획이 없으면 None."""
        companion = self.companion
        if self.routine is None:
            return None
        with companion.gate.lock:
            store = self._store()
            if store is None:
                return None
            now = companion._now()
            day = dayplan.life_day(self.routine, now)
            plan = store.get(day.isoformat())
        if not plan or plan.get("status") == "planning":
            return None
        happened = []
        for item in plan["happenings"]:
            at = dayplan.moment(self.routine, day, item["at"], now.tzinfo)
            if at <= now:
                happened.append({"id": item["id"], "at": _utc(at), "text": item["text"]})
        return {"life_day": plan["date"], "weather": plan["weather"], "happened": happened}

    # 진행

    def advance(self, *, catch_up=True):
        """계획이 없으면 만들고, 시각이 된 일을 남기고, 꺼져 있던 동안의 말을 남긴다.

        catch_up=False면 지난 말도 남기지 않는다(답할 말이 밀려 있을 때 먼저 끼어들지 않도록).
        """
        if self.routine is None or not self.companion._warmup_done.is_set():
            return
        if not self._busy.acquire(blocking=False):
            return
        try:
            self._plan()
            self._happen()
            if catch_up:
                self._send_late()
        finally:
            self._busy.release()

    def _plan(self):
        companion = self.companion
        with companion.gate.lock:
            store = self._store()
            if store is None:
                return
            epoch = companion.gate.epoch
            now = companion._now()
            today = dayplan.life_day(self.routine, now)
            existing = store.get(today.isoformat())
            if existing is not None and existing.get("status") != "planning":
                return
            last = store.last_before(today.isoformat())
            missed = []
            if last is not None:
                first = max(dayplan.parse_day(last) + timedelta(days=1),
                            today - timedelta(days=dayplan.CATCH_UP_DAYS))
                missed = [first + timedelta(days=i) for i in range((today - first).days)]
            long_absence = last is not None and (today - dayplan.parse_day(last)).days > dayplan.CATCH_UP_DAYS
            recent = [line for plan in store.days(since=(today - timedelta(days=3)).isoformat())
                      if plan.get("status") != "planning" for line in _lines(plan)]
            # 호출 전에 표시해 둔다. 생성 중에 꺼지면 다시 켤 때 모델을 또 부르지 않는다.
            interrupted = {day for day in (*missed, today)
                           if (store.get(day.isoformat()) or {}).get("status") == "planning"}
            for day in (*missed, today):
                store.put(day.isoformat(), {"date": day.isoformat(), "status": "planning"})
        quiet = companion.dormant()     # 오래 말이 없던 캐릭터의 하루는 모델 없이 만든다.
        plans = {}
        if missed:      # 따라잡기: 지난 날 전체를 호출 1회로 만든다.
            plans.update(self._make(missed, now.tzinfo, recent, catch_up=True,
                                    ask=not quiet and not interrupted.intersection(missed)))
            # 보낼 말은 마지막 날의 1개만 남긴다(답 없이 연달아 먼저 말하지 않는다).
            for plan in plans.values():
                plan["messages"] = []
                plan["backfilled"] = True
            last_day = missed[-1]
            # 지난 게시물은 가장 최근 것부터 모두 합쳐 3개까지만 남긴다.
            room = dayplan.CATCH_UP_POSTS
            for day in reversed(missed):
                plans[day]["posts"] = plans[day]["posts"][:room]
                room -= len(plans[day]["posts"])
            # 지난 말은 사용자의 조용한 시간을 피한 시각에 둔다.
            with companion.gate.lock:
                settings = companion._settings("proactive")
            sample = dayplan.template_day(
                companion.character, self.routine, last_day, now.tzinfo, recent=recent, message=True,
                message_time=lambda hhmm: not in_quiet_hours(
                    dayplan.moment(self.routine, last_day, hhmm, now.tzinfo), settings))
            plans[last_day]["messages"] = sample["messages"]
            if long_absence and plans[last_day]["messages"]:
                plans[last_day]["messages"][0].update(
                    text=dayplan.absent_message(companion.character), photo_tag=None, min_closeness=0,
                    absent=True)
            recent = recent + [line for plan in plans.values() for line in _lines(plan)]
        plans.update(self._make([today], now.tzinfo, recent, catch_up=False,
                                ask=not quiet and today not in interrupted))
        # 처음 켠 날은 지나간 말을 지난 말로 만들지 않는다. 오래 비웠다 돌아온 날은 인사 1개만 남긴다.
        if last is None or long_absence:
            for message in plans[today]["messages"]:
                if now - dayplan.moment(self.routine, today, message["at"], now.tzinfo) > ON_TIME:
                    message["done"] = True
        with companion.gate.lock:
            if companion.gate.epoch != epoch:
                return
            store = self._store()
            for day, plan in plans.items():
                store.put(day.isoformat(), plan)
            companion.engine.record_life(
                "life.day_planned", life_day=today.isoformat(), weather=plans[today]["weather"],
                happening_count=len(plans[today]["happenings"]), post_count=len(plans[today]["posts"]),
                **({"backfilled_days": len(missed)} if missed else {}))
            companion._presence_key = None      # 날씨가 생겼으니 presence를 다시 보낸다.
        companion.publish_presence()

    def _make(self, days, tz, recent, *, catch_up, ask):
        """{날짜: 계획}. 모델이 없거나 실패하거나 어긋난 날은 문장 목록으로 채운다."""
        companion = self.companion
        answered = {}
        if ask and self.planner is not None:
            tags = self.photos.tags if self.photos else set()
            try:
                brief = dayplan.build_brief(companion.character, self.routine, days, tz,
                                            recent=recent, tags=tags, catch_up=catch_up,
                                            posts="feed" not in companion.disabled)
                raw = dayplan.planned_days(self.planner.plan(brief), days)
            except Exception as error:  # noqa: BLE001 - 오프라인·상한·형식 오류. 원문을 남기지 않는다.
                log.warning("day plan generation failed (%s)", type(error).__name__)
                raw = {}
            people = dayplan.people_names(companion.character)
            for day, item in raw.items():
                try:
                    answered[day] = dayplan.validate_day(
                        item, self.routine, day, tz, people=people, tags=tags,
                        min_happenings=brief["min_happenings"], max_happenings=brief["max_happenings"])
                except (ValueError, TypeError, AttributeError) as error:
                    log.warning("day plan was rejected (%s)", error if type(error) is ValueError
                                else type(error).__name__)
        plans, used = {}, list(recent)
        for day in days:
            plan = answered.get(day) or dayplan.template_day(
                companion.character, self.routine, day, tz, recent=used,
                happenings=1 if catch_up else 2, message=False if catch_up else None)
            if "feed" in companion.disabled:
                plan["posts"] = []
            used += _lines(plan)
            plans[day] = plan
        return plans

    def _open_days(self, now):
        since = (dayplan.life_day(self.routine, now) - timedelta(days=dayplan.CATCH_UP_DAYS))
        store = self._store()
        if store is None:
            return []
        return [plan for plan in store.days(since=since.isoformat())
                if plan.get("status") != "planning"]

    def _happen(self):
        """시각이 지난 있었던 일을 이벤트와 서하 자신의 기억으로 남긴다."""
        companion = self.companion
        gate = companion.gate
        if not gate.memory_lock.acquire(timeout=1.0):
            return
        try:
            with gate.lock:
                now = companion._now()
                due = []
                for plan in self._open_days(now):
                    day = dayplan.parse_day(plan["date"])
                    for item in plan["happenings"]:
                        at = dayplan.moment(self.routine, day, item["at"], now.tzinfo)
                        if at <= now and not item.get("done"):
                            due.append((at, plan, item))
                add_self = getattr(companion.memory, "add_self", None)
                for at, plan, item in sorted(due, key=lambda entry: entry[0]):
                    companion.engine.record_life(
                        "life.happened", at=_utc(at), happening_id=f"{plan['date']}:{item['id']}",
                        text=item["text"],
                        **({"backfilled": True} if now - at > LATE_HAPPENING else {}))
                    if add_self is not None:
                        try:
                            add_self(key=f"life:{plan['date']}:{item['id']}", text=item["text"],
                                     at=_utc(at), events=companion.engine.events())
                        except Exception as error:  # noqa: BLE001 - 기억 실패로 하루를 멈추지 않는다.
                            log.warning("self memory failed (%s)", type(error).__name__)
                    item["done"] = True
                    self._store().put(plan["date"], plan)
        finally:
            gate.memory_lock.release()

    def _closeness(self):
        companion = self.companion
        try:
            state = affect_model.compute_state(
                companion._algorithms.emotion, companion._algorithms.relationship,
                companion.affect.list(), companion._utc(), companion.character)
            return float(state["relationship"]["closeness"])
        except Exception:  # noqa: BLE001
            return 0.0

    def _pending(self, now):
        """시각이 지났는데 아직 처리하지 않은 말 [(시각, 계획, 말)], 시각 순."""
        found = []
        for plan in self._open_days(now):
            day = dayplan.parse_day(plan["date"])
            for message in plan.get("messages", []):
                at = dayplan.moment(self.routine, day, message["at"], now.tzinfo)
                if at <= now and not message.get("done"):
                    found.append((at, plan, message))
        return sorted(found, key=lambda entry: entry[0])

    def _send_late(self):
        """꺼져 있던 시각의 말은 가장 최근 것 하나만 그 시각으로 남긴다. 나머지는 버린다."""
        with self.companion.gate.lock:
            store = self._store()
            if store is None:
                return
            now = self.companion._now()
            late = []
            for at, plan, message in self._pending(now):
                if now - at <= ON_TIME:
                    continue
                if not message.get("seen"):     # 본 적이 있으면 규칙에 막혔던 말이다.
                    late.append((at, plan, message))
                message["done"] = True
                store.put(plan["date"], plan)
            if late:
                at, plan, message = late[-1]
                self._deliver(plan, message, at, backfilled=True)

    def send_due(self):
        """지금 보낼 때가 된 말 하나. 보냈으면 그 이벤트(약속 같은 계기가 먼저다)."""
        if self.routine is None:
            return None
        with self.companion.gate.lock:
            store = self._store()
            if store is None:
                return None
            now = self.companion._now()
            for at, plan, message in self._pending(now):
                if now - at > ON_TIME:
                    continue
                message["seen"] = True
                sent = self._deliver(plan, message, now, backfilled=False)
                message["done"] = bool(sent)
                store.put(plan["date"], plan)
                if sent:
                    return sent
        return None

    def _deliver(self, plan, message, at, *, backfilled):
        """먼저 말 걸기 규칙(꺼짐·조용한 시간·횟수·간격·답 대기)과 친밀도를 지켜 보낸다."""
        companion = self.companion
        # 오래 비운 뒤의 한마디는 모델을 쓰지 않으므로 휴면이어도 나간다. 다만 마지막에 말한
        # 한 명만이다. 답이 없으면 guard가 다시 보내지 못하게 한다.
        if message.get("absent"):
            if not companion.latest_spoken():
                return None
        elif companion.dormant():
            return None
        settings = companion._settings("proactive")
        events = companion.engine.events()
        if backfilled:
            spoken = [e for e in events if e["type"] in ("input.accepted", "reply.completed",
                                                         "proactive.sent")]
            if spoken and max(datetime.fromisoformat(e["at"]) for e in spoken) >= at:
                return None
        if guard(at, settings, events) is not None or self.routine.busy(at) >= BUSY_ASLEEP:
            return None
        if self._closeness() < message.get("min_closeness", 0):
            return None
        photo = None
        if self.photos is not None:
            photo = self.photos.pick(message.get("photo_tag"), at, plan["weather"]["sky"], events)
        companion.engine.proactive_enabled = settings["enabled"]
        sent = companion.send_first(at, lambda: companion.engine.send_proactive(
            f"plan:{plan['date']}", "character_life", message["text"], channel="messenger",
            at=_utc(at), backfilled=backfilled,
            attachments=[{"type": "photo", "photo_id": photo}] if photo else None))
        if sent is None:
            return None
        companion.telemetry.record("proactive.sent", day=companion._day())
        return sent
