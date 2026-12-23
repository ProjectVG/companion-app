"""놀러 가기(screens.md 5절, engine-api L9). Companion에 섞어 쓴다.

- 가게가 열렸는지, 집에 갈 수 있는지, 서하가 있는지·자는지는 엔진이 일과와 관계로 정한다.
- 세션의 시작·끝은 runtime의 session.start/end가 맡는다(sessions.py). 여기서는 방문에만 있는
  것(들어갈 수 있는지, 인사·반응·배웅, 물건 행동, 10분 무활동 닫기, 문맥)을 더한다.
- 들어온 인사와 물건 반응은 요청 안에서 만들지 않는다. 자리 하나에 걸어 두고 작업자가
  process_visit()로 만든다. 연달아 누르면 마지막 것만 남는다(호출이 쌓이지 않게).
"""

import logging
from datetime import datetime, timedelta

from .. import affect as affect_model
from .. import pipeline
from ..conversation import _rejected, _response
from ..ports import ExtensionError
from ..proactive import build_proactive_context
from .channels import channel_instruction
from .routine import BUSY_ASLEEP
from ..character import fill_pack
from .scene_pack import PLACES, VERBS, load_scenes

log = logging.getLogger("companion_engine.world")

HOME_CLOSENESS = 0.5
IDLE_LIMIT = timedelta(minutes=10)
REGREET_AFTER = timedelta(minutes=10)
REMEMBERED_FOR = timedelta(hours=24)
PLACE_NAMES = {"shop": "가게", "home": "너의 집"}
FAREWELL = "또 와"
_DID = {"look": "보고 있다", "pet": "쓰다듬었다"}


def light_of(place, moment, *, open_, asleep):
    """배경 키(character-pack.md): day, late, evening, night."""
    if asleep or (place == "shop" and not open_):
        return "night"
    if 6 <= moment.hour < 16:
        return "day"
    if 16 <= moment.hour < 19:
        return "late"
    return "evening"


class VisitControls:
    """Companion의 engine·gate·routine·presence·affect를 쓴다."""

    _SESSION_FIELDS = {
        "visit.places": set(),
        "session.action": {"session_id", "object", "verb"},
    }

    def _init_visits(self, pack_dir):
        self.scene_pack = load_scenes(pack_dir, self.character["id"])
        self._visit_job = None      # 아직 만들지 않은 인사·반응 하나

    # 지금 상태

    def _closeness(self):
        try:
            state = affect_model.compute_state(
                self._algorithms.emotion, self._algorithms.relationship,
                self.affect.list(), self._utc(), self.character)
            return state["relationship"]["closeness"]
        except (ExtensionError, KeyError, TypeError):
            return 0.0

    def visit_places(self):
        """장소별 상태. 세계 기능이 꺼져 있으면 빈 목록."""
        if self.routine is None:
            return []
        now = self._now()
        row = self.routine.slot(now)
        asleep = int(row.get("busy", 1)) >= BUSY_ASLEEP
        label = (self.routine.activities.get(row["activity"]) or {}).get("label", row["activity"])
        closeness = self._closeness()
        found = []
        for place in PLACES:
            present = row.get("place") == place
            open_ = place != "shop" or (present and not asleep)
            found.append({
                "place": place, "open": open_, "present": present,
                "locked": place == "home" and closeness < HOME_CLOSENESS,
                "asleep": present and asleep,
                "light": light_of(place, now, open_=open_, asleep=present and asleep),
                "morning": 6 <= now.hour < 10, "label": label, "where": row.get("place"),
            })
        return found

    def _place_state(self, place):
        return next(item for item in self.visit_places() if item["place"] == place)

    def _scene_name(self, place):
        name = (self.scene_pack.get(place) or {}).get("name")
        return fill_pack(name, self.character["name"]) if name else PLACE_NAMES[place]

    def _object(self, place, object_id):
        return ((self.scene_pack.get(place) or {}).get("objects") or {}).get(object_id)

    def _started(self, session_id):
        """방문의 visit.started 이벤트."""
        return next(e for e in self.engine.events()
                    if e["type"] == "visit.started" and e["session_id"] == session_id)

    def _open_visit(self, session_id):
        opened = self.engine.open_sessions().get(session_id)
        return self._started(session_id) if opened and opened["kind"] == "visit" else None

    def _open_visits(self):
        return [(key, self._started(key)) for key, item in self.engine.open_sessions().items()
                if item["kind"] == "visit"]

    def _actions(self, session_id):
        return [e for e in self.engine.events()
                if e["type"] == "visit.action" and e["session_id"] == session_id]

    def _action_text(self, place, action):
        found = self._object(place, action["object"])
        who = self.character["name"]
        name = fill_pack(found["name"], who) if found else action["object"]
        desc = f"({fill_pack(found['desc'], who)})" if found else ""
        return f"‘{name}’{desc}을 {_DID[action['verb']]}"

    # 제어 요청(호출하는 쪽이 gate.lock을 잡고 있다)

    def _c_visit_places(self, _):
        open_ = [{"session_id": key, "place": started["place"]}
                 for key, started in self._open_visits()]
        presence = self.presence()
        return _response("visit.places", places=self.visit_places(),
                         session=open_[0] if open_ else None,
                         weather=presence["weather"] if presence else None)

    # session.start/end가 부르는 곳(runtime, gate.lock 안)

    def _visit_refusal(self, place):
        """들어갈 수 없는 이유 코드. 들어갈 수 있으면 None."""
        if self.routine is None:
            return "world_off"
        state = self._place_state(place)
        if not state["open"]:
            return "place_closed"
        return "place_locked" if state["locked"] else None

    def _visit_opened(self, session_id, place):
        """인사를 걸어 두면 True. 자고 있거나 없으면, 방금 다녀갔으면 인사하지 않는다."""
        self._visit_job = None
        state = self._place_state(place)
        greeting = (state["present"] and not state["asleep"]
                    and not self._visited_recently(place, self._now()))
        if greeting:
            self._visit_job = {"session_id": session_id, "kind": "visit_greeting",
                               "after": self.engine.last_seq}
        return greeting

    def _visit_farewell(self, session_id):
        """서하가 곁에 있고 깨어 있으면 인사말을 남기고 돌려준다."""
        self._visit_job = None
        place = self._started(session_id)["place"]
        state = self._place_state(place) if self.routine else None
        if not (state and state["present"] and not state["asleep"]):
            return None
        farewell = (self.character.get("persona") or {}).get("visit_farewell") or FAREWELL
        self.engine.say_in_session("visit_farewell", session_id, farewell, channel="visit",
                                   place=place)
        return farewell

    def _ended_visits(self):
        """(끝난 시각, 장소, session_id)를 최근 것부터."""
        places = {e["session_id"]: e["place"] for e in self.engine.events()
                  if e["type"] == "visit.started"}
        for event in reversed(self.engine.events()):
            if event["type"] == "visit.ended":
                yield (datetime.fromisoformat(event["at"]), places[event["session_id"]],
                       event["session_id"])

    def _visited_recently(self, place, now):
        ended = next((at for at, where, _ in self._ended_visits() if where == place), None)
        return ended is not None and now - ended < REGREET_AFTER

    def _c_session_action(self, request):
        object_id, verb = request["object"], request["verb"]
        if not (isinstance(object_id, str) and 0 < len(object_id) <= 60 and verb in VERBS):
            return _rejected("invalid_request")
        session_id = request["session_id"]
        started = self._open_visit(session_id)
        if started is None:
            return _rejected("unknown_session")
        place = started["place"]
        objects = (self.scene_pack.get(place) or {}).get("objects")
        if objects and (object_id not in objects or verb not in objects[object_id]["verbs"]):
            return _rejected("unknown_object")
        previous = self._actions(session_id)
        repeat = 0
        for action in reversed(previous):
            if action["object"] != object_id:
                break
            repeat += 1
        self._publish(self.engine.record(
            "visit.action", session_id=session_id, place=place, object=object_id, verb=verb))
        state = self._place_state(place)
        reacts = state["present"] and not state["asleep"]
        if reacts:
            self._visit_job = {"session_id": session_id, "kind": "visit_action",
                               "repeat": repeat, "after": self.engine.last_seq}
        return _response("session.ack", session_id=session_id, reacts=reacts)

    def close_idle_visits(self):
        """10분 넘게 아무 일 없는 방문을 마지막 활동 시각으로 닫는다. 통화·초대의 시한은 그 단계가 정한다."""
        with self.gate.lock:
            now = self._now()
            events = self.engine.events()
            for session_id, session in self.engine.open_sessions().items():
                if session["kind"] != "visit":
                    continue
                # 장면에서 나눈 말도 활동이다.
                talk = [e["at"] for e in events[self._started(session_id)["seq"]:]
                        if e.get("channel") == "visit"]
                last = max([session["last_at"], *talk], key=datetime.fromisoformat)
                if now - datetime.fromisoformat(last) < IDLE_LIMIT:
                    continue
                self._visit_job = None
                self._end_session(session_id, session, at=last)
                self._publish_session_presence()

    # 문맥

    def visit_note(self, turn):
        """채널 입력의 지시에 덧붙일 방문 사실. 없으면 빈 문자열. gate.lock 안에서 부른다."""
        events = self.engine.events()
        opened = self._open_visits()
        if turn.get("channel") == "visit":
            if not opened or self.routine is None:
                return ""
            session_id, started = opened[-1]
            return self._visit_facts(session_id, started["place"], reply=True)
        now = self._now()
        for ended, place, session_id in self._ended_visits():
            if now - ended > REMEMBERED_FOR:
                break
            done = [self._action_text(place, a).replace("보고 있다", "봤다")
                    for a in self._actions(session_id)][-3:]
            when = ended.astimezone(now.tzinfo)
            return (f"{when.month}월 {when.day}일 {when:%H:%M}에 사용자가 "
                    f"{self._scene_name(place)}에 놀러 왔다 갔다."
                    + (" 그때 사용자가 " + ", ".join(done) + "." if done else ""))
        return ""

    def _visit_facts(self, session_id, place, *, reply):
        parts = [f"지금 사용자가 {self._scene_name(place)}에 놀러 와 있다."]
        done = [self._action_text(place, a) for a in self._actions(session_id)][-3:]
        if done:
            parts.append("사용자가 방금 " + ", ".join(done) + ".")
        state = self._place_state(place)
        if not state["present"]:
            parts.append("너는 지금 그곳에 없다.")
        elif state["asleep"] and reply:
            started = self._started(session_id)
            answered = any(e["type"] == "reply.completed" and e.get("channel") == "visit"
                           for e in self.engine.events()[started["seq"]:])
            parts.append("너는 자다가 또 말을 들었다. '내일 얘기하자'는 뜻으로만 아주 짧게 말하고 다시 잔다."
                         if answered else
                         "너는 자다가 말소리에 깼다. '음… 뭐야' 같은 졸린 반응으로 아주 짧게 답한다.")
        return " ".join(parts)

    # 인사·반응 만들기(작업자)

    def process_visit(self):
        """걸어 둔 인사·반응이 있으면 만들어 남긴다. 남겼으면 그 이벤트."""
        gate = self.gate
        with gate.lock:
            job = self._visit_job
        if job is None:
            return None
        if not gate.memory_lock.acquire(timeout=1.0):
            return None     # 정정·삭제한 원문을 거를 수 없으면 다음에 다시 본다.
        try:
            invalidated = self.memory.invalidated_sources()
        finally:
            gate.memory_lock.release()
        with gate.lock:
            started = self._open_visit(job["session_id"])
            if self._visit_job is not job or started is None:
                return None
            if any(e["type"] == "input.accepted" for e in self.engine.events()[job["after"]:]):
                # 사용자가 먼저 말했으면 인사·반응보다 답이 먼저다. 늦은 말은 버린다.
                self._visit_job = None
                return None
            place = started["place"]
            actions = self._actions(job["session_id"])
            trigger = {"id": f"{job['kind']}:{job['session_id']}:{len(actions)}",
                       "kind": job["kind"]}
            epoch, revision = gate.epoch, gate.revision
            try:
                affect_state = affect_model.compute_state(
                    self._algorithms.emotion, self._algorithms.relationship,
                    self.affect.list(), self._utc(), self.character)
            except ExtensionError:
                self._visit_job = None
                return None
            context = build_proactive_context(
                now=self._now(), session_epoch=gate.epoch, character=self.character,
                trigger=trigger, item=None,
                transcript=pipeline.mask_transcript(
                    self.engine.transcript(),
                    pipeline.invalidated_events(invalidated, self.engine.events())),
                affect_state=affect_state)
            context["instructions"] = ["do_not_invent_outcomes"]
            context["channel"] = "visit"
            if job["kind"] == "visit_greeting":
                ask = "사용자가 방금 들어왔다. 하던 일을 잠깐 멈추고 한두 마디로 맞이한다."
            else:
                ask = "사용자가 방금 한 행동에 한두 마디로 반응한다."
                if job.get("repeat"):
                    ask += " 같은 것을 또 눌렀으니 전보다 훨씬 짧게 말한다."
            context["channel_instruction"] = " ".join((
                channel_instruction("visit", self.presence(), today=self.day_life.today()),
                self._visit_facts(job["session_id"], place, reply=False), ask))
        try:
            reply = self.responder.generate(context)
            text = reply if isinstance(reply, str) else reply.text
        except Exception as error:  # noqa: BLE001 - 반응이 없을 뿐이다. 원문은 남기지 않는다.
            log.warning("visit line failed (%s)", type(error).__name__)
            text = ""
        with gate.lock:
            if self._visit_job is not job:
                return None
            self._visit_job = None
            if (not text.strip() or epoch != gate.epoch or revision != gate.revision
                    or self._open_visit(job["session_id"]) is None
                    or any(e["type"] == "input.accepted"
                           for e in self.engine.events()[job["after"]:])):
                return None
            return self.engine.say_in_session(job["kind"], trigger["id"], text, channel="visit",
                                              place=place)
