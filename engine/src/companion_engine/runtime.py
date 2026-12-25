"""엔진 실행 단위: 저장소·대화·기억·감정·장면·먼저 말 걸기·관측을 한데 묶는다.

모델은 포함하지 않는다. 두 자리에 꽂는다.
- Responder.generate(context) -> Reply | str : 답변·먼저 건 말의 문장
- Analyzer.analyze(context, reply_text) -> dict : 기억 후보, 평가 사건, 약속 일정, 장면 갱신
모델이 정해지지 않은 기본 상태(UnconfiguredResponder)에서는 턴이 model_unavailable로
실패하고 입력은 보존된다. EchoResponder는 배선 확인용 모의 응답이며 품질 증거가 아니다.

Companion의 역할은 잠금·세션 epoch 재확인과 단계 호출 순서다. 경계는 네 곳이다.
- 기억/RAG: ports.MemoryBackend (native_memory.NativeMemory, memlab_adapter.MemlabMemory)
- 저장소: ports.CompanionStorage (storage.SqliteStorage). SQL·파일 경로는 runtime에 없다.
- 대화 단계: pipeline.py의 함수들(명시적 입력 dataclass)
- 전송: service.EventStream. HTTP/SSE 어댑터는 lock·epoch·engine을 보지 못한다.

상태 스냅샷·확정은 잠금으로 보호한다. 조회 작업과 모델 생성은 잠금 밖에서 실행하고,
후처리는 별도 영속 큐 작업자가 처리하므로 생성·분석 중에도 새 입력을 받는다(CONV-02).
잠금 순서는 항상 memory_lock → lock이다.
"""

import logging
import queue
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from . import affect as affect_model
from . import images as photo_files
from . import defaults, history, modelgate, pipeline
from .character import fill_pack, FORMER_MAX, named, template_character, valid_name
from .conversation import ConversationEngine, _rejected, _response, truncate_messages
from .coordination import SessionGate
from .memory import MemoryRuleError
from .pipeline import (MAX_ANALYSIS_RETRIES, ContextDeps, PostprocessDeps,  # noqa: F401
                       PostprocessState)
from .ports import (Analyzer, ExtensionError, Reply, Responder,  # noqa: F401
                    ResponderError, UsageMeter)
from .proactive import (DEFAULT_SETTINGS, TRANSCRIPT_WINDOW, WEEKDAYS_KO,  # noqa: F401
                        PlannedProactive, ProactiveNow, SettingsError,
                        build_proactive_context, decide, guard, still_valid,
                        validate_settings)
from .response import default_prompt, split_messages
from .service import EventStream
from .shared import QUIET_KEYS, Warmup
from .telemetry import RATING_LABELS
from .world import Pacer, Routine, is_urgent, presence_at
from .world import dayplan, sessions
from .world.life import DayLife
from .world.photos import Photos
from .world import calls
from .world.channels import channel_instruction
from .world.sns import Sns, SnsError
from .world.visits import VisitControls

APP_VERSION = "0.1.0-dev"
log = logging.getLogger("companion_engine.runtime")

# 먼저 말 걸기 외의 설정 키와 기본값(engine-api 2절).
_SETTING_DEFAULTS = {
    "telemetry": {"enabled": False},
    "usage": {"daily_call_limit": 300, "price": None},
    "world": {"reply_pace": "realistic"},
    "calls": {"enabled": False, "from": "20:00", "to": "23:00", "video": False},
    "character": {"name": None, "former": []},      # name이 None이면 페르소나 파일의 이름
}
FEATURES = frozenset({"feed", "video"})      # 앱이 감추면 엔진도 쉬는 기능
_AVAILABILITY_FIELDS = ("dnd", "locked", "fullscreen", "voice_ready")
_OVERDUE = timedelta(minutes=10)    # 답할 시각을 이만큼 넘겼으면 꺼져 있던 것으로 본다.
RETRY_DELAYS = (60, 300, 900)       # 일시 실패 자동 재예약(초). 그 뒤로는 마지막 값을 되풀이한다.
MAX_SEARCH_HITS = 100
MEMORY_TEXT_MAX = 500
# 직접 적을 수 있는 종류(characters.md 3.2절의 칸).
MANUAL_KINDS = frozenset({"fact", "preference", "relationship", "promise", "instruction", "episode", "event"})
_HHMM = re.compile(r"([01][0-9]|2[0-3]):[0-5][0-9]")


def _valid_setting(key, value):
    if key in ("enabled", "video"):
        return type(value) is bool
    if key == "daily_call_limit":
        return type(value) is int and 0 <= value <= 100_000
    if key == "price":
        return value is None or (
            isinstance(value, dict)
            and set(value) == {"input_usd_per_mtok", "output_usd_per_mtok"}
            and all(type(v) in (int, float) and 0 <= v < float("inf") for v in value.values()))
    if key == "reply_pace":
        return value in ("realistic", "fast")
    if key in ("from", "to"):
        return isinstance(value, str) and bool(_HHMM.fullmatch(value))
    return False


class UnconfiguredResponder:
    """모델 미정 상태. 항상 재시도 가능한 model_unavailable로 실패한다."""

    name = "unconfigured"

    def generate(self, context):
        raise ResponderError("model_unavailable", retryable=True)


class EchoResponder:
    """배선 확인용 모의 응답. 대화 품질 평가에 쓰지 않는다."""

    name = "mock-echo"

    def generate(self, context):
        if context["mode"] == "proactive":
            return Reply(f"[모의 응답] 먼저 말 걸기 계기: {context['trigger']['kind']}")
        if any(e.get("images") for e in context["inputs"]["reply_to"]):
            raise ResponderError("image_unsupported", retryable=False)
        texts = [e["text"] for e in context["inputs"]["carried_over"]
                 + context["inputs"]["reply_to"]]
        return Reply("[모의 응답] 받은 말: " + " / ".join(texts), {"cost": 0})


def _local_now():
    return datetime.now().astimezone()


def _iso(moment):
    return moment.astimezone(timezone.utc).isoformat()


class Companion(VisitControls):
    def __init__(self, db_path, *, responder: Responder | None = None, analyzer: Analyzer | None = None, character=None,
                 clock=_local_now, app_version=APP_VERSION, memory_factory=None, usage_meter: UsageMeter | None = None,
                 storage_factory=None, emotion_model=None, relationship_model=None,
                 proactive_policy=None, context_assembler=None, turn_stages=(), reply_stages=(),
                 first_meeting=False, rng=None, planner=None, pack_dir=None, disabled=(),
                 shared=None, outreach=None, outreach_id=None, warmup=None, on_wipe=None,
                 on_forget=None, describer=None):
        """memory_factory(clock) -> MemoryBackend, storage_factory(db_path) -> CompanionStorage.

        둘 다 주지 않으면 SQLite 파일 하나에 기본 기억(NativeMemory)을 둔다.
        emotion_model·relationship_model·proactive_policy·context_assembler는 알고리즘 교체 자리
        (기본 구현은 defaults.py)이고, turn_stages(context -> dict)와 reply_stages(Reply, context
        -> Reply)는 순서가 있는 사용자 단계다. 모두 기본값이면 지금과 같게 동작한다.
        first_meeting=True면 대화가 없을 때(첫 실행·전체 삭제 직후) 캐릭터가 인사를 남긴다.
        rng는 사람 속도 시간을 뽑는 난수(시험용)다.
        pack_dir는 캐릭터 팩 폴더다(장면의 물건 설명, 사진 목록). 읽기만 하며, 없거나 잘못되면 사진 없이 돈다.
        disabled는 앱이 감춘 기능(FEATURES)이다. feed면 글을 만들지도 올리지도 말하지도 않고,
        video면 영상으로 전화하지 않는다. 이미 저장한 것은 지우지 않는다.
        planner.plan(brief)은 하루 계획을 만드는 모델 호출이고, 없으면 캐릭터의 문장 목록을 쓴다.

        shared(SharedSettings)·outreach(Outreach)·warmup은 캐릭터가 여럿일 때 명단(roster)이 함께 쓰는
        것이다. shared가 있으면 usage·telemetry·조용한 시간은 거기에 저장하고, 사용 기록은 이 캐릭터의
        것이 아니므로 지우지 않는다. on_wipe는 전체 삭제 뒤에, on_forget은 말이나 기억을
        지운 뒤에 부른다.
        """
        self.disabled = frozenset(disabled)
        if unknown := self.disabled - FEATURES:
            raise ValueError(f"unknown features: {sorted(unknown)}")
        self.usage_meter = usage_meter
        self.memory_factory = memory_factory
        self.db_path = db_path
        self._storage_factory = storage_factory or defaults.open_storage
        self._algorithms = defaults.build_algorithms(
            emotion=emotion_model, relationship=relationship_model, assembler=context_assembler)
        self._proactive_policy = defaults.build_policy(proactive_policy)
        self._turn_stages = tuple(turn_stages)
        self._reply_stages = tuple(reply_stages)
        self.responder = responder or UnconfiguredResponder()
        self.analyzer = analyzer
        self.describer = describer
        self.chat_photos = photo_files.PhotoFiles.beside(db_path)
        # 이름을 바꿔 끼울 원본. self.character는 고치지 않고 새 dict로 바꿔 낀다.
        self._base_character = character or template_character()
        self.character = named(self._base_character)
        self.routine = Routine.from_character(self.character)
        self.pacer = Pacer(self.routine, rng=rng)
        self._init_visits(pack_dir)
        self.photos = Photos.from_pack(pack_dir, self.character["id"])
        self.day_life = DayLife(self, planner=planner, photos=self.photos)
        self.sns = Sns(self, pack_dir)     # pack_dir는 캐릭터 팩 폴더(읽기 전용)
        self.first_meeting = first_meeting
        self.shared, self.outreach, self.outreach_id = shared, outreach, outreach_id
        self.on_wipe = on_wipe
        self.on_forget = on_forget
        self.availability = dict.fromkeys(_AVAILABILITY_FIELDS, False)
        self._presence_key = None
        self._drafts = {}       # (turn_id, attempt) -> 생성 중 초안 본문(끼어들기 확정용)
        self._now = clock
        self.app_version = app_version
        self.gate = SessionGate()
        self._subscribers = set()
        self._pp = PostprocessState()
        self._read_pool = ThreadPoolExecutor(max_workers=3, thread_name_prefix="context")
        self._analysis_worker_lock = threading.Lock()
        self._warmup = warmup or Warmup()
        self._open()

    # 구성

    @property
    def _warmup_done(self):
        return self._warmup.done

    @property
    def _memory_ready(self):
        return self._warmup.ready

    def _utc(self):
        return self._now().astimezone(timezone.utc).isoformat()

    def _open(self):
        self.gate.reset_epoch()
        self._storage = self._storage_factory(self.db_path)
        # 시작 순서: 실행 중이던 후처리를 되돌린 뒤 엔진을 만든다(실행 중 턴은 interrupted).
        self._storage.jobs_recover()
        self.memory = (self.memory_factory(self._utc) if self.memory_factory
                       else self._storage.native_memory(self._utc))
        self._apply_name()
        self.affect = self._storage.affect(self._utc)
        self.schedule = self._storage.schedule(self._utc)
        self.scenes = self._storage.scenes(self._utc)
        self.telemetry = self._storage.telemetry(
            lambda: self._settings("telemetry")["enabled"],
            app_version=self.app_version, config_version=self.config_version)
        self.engine = ConversationEngine(
            store=self._storage.events, clock=self._utc,
            proactive_enabled=self._settings("proactive")["enabled"])
        self._apply_usage_settings()
        self.chat_photos.sweep({i for e in self.engine.events() for i in photo_files.ids_of(e)})
        if self.outreach is not None:
            self.outreach.seed(self.outreach_id, self.engine.events())
        # 앱이 죽어 남은 세션은 마지막 활동 시각으로 닫는다(L9).
        for session_id, session in self.engine.open_sessions().items():
            self._end_session(session_id, session, at=session["last_at"])
        self._miss_ringing()            # 울리다 앱이 꺼진 전화는 부재중이다.
        if self.first_meeting and self.routine is not None:
            self.engine.send_greeting(self._greeting())
        self._visit_job = None
        if "feed" not in self.disabled:
            self.sns.seed()

    # SNS(L8)

    def advance_feed(self):
        """게시 시각이 된 글·댓글을 올리고 답 댓글을 만든다. 작업자가 부른다."""
        if "feed" in self.disabled:
            return
        try:
            self.sns.advance()
        except Exception as error:  # noqa: BLE001 - 피드가 실패해도 대화는 계속한다.
            log.warning("feed failed (%s)", type(error).__name__)

    def refresh_feed(self):
        if "feed" in self.disabled:
            return
        try:
            self.sns.refresh()
        except Exception as error:  # noqa: BLE001
            log.warning("feed refresh failed (%s)", type(error).__name__)

    def _add_feed_note(self, context, turn):
        """채널 입력에만 최근 좋아요·댓글을 덧붙인다. direct 맥락은 바꾸지 않는다."""
        if "feed" in self.disabled or not turn.get("channel") or "channel_instruction" not in context:
            return
        with self.gate.lock:
            note = self.sns.context_note()
        if note:
            context["channel_instruction"] += " " + note

    def _apply_name(self):
        """저장한 이름을 캐릭터와 기억 부품에 적용한다. 진행 중인 턴은 옛 dict를 계속 쓴다."""
        stored = self._settings("character")
        self.character = named(self._base_character, stored["name"], stored["former"])
        set_persona = getattr(self.memory, "set_persona", None)
        if set_persona is not None and self.character.get("persona"):
            set_persona(self.character["persona"])

    def set_base_character(self, character):
        """편집한 캐릭터로 바꿔 낀다. 만드는 중인 답은 옛 설정으로 끝나고 다음 말부터 새 설정이다."""
        with self.gate.memory_lock:
            with self.gate.lock:
                self._base_character = character
                self.routine = Routine.from_character(named(character))
                self.pacer = Pacer(self.routine)
                self._apply_name()
                self._presence_key = None

    def _character_setting(self):
        """settings.get이 주는 값: 실제로 쓰는 이름과 예전 이름."""
        return {"name": self.character["name"], "former": list(self._settings("character")["former"])}

    def _renamed(self, value):
        """character 변경 요청을 저장할 값으로. 거부하면 (None, 오류 코드)."""
        if not isinstance(value, dict) or set(value) != {"name"}:
            return None, "invalid_value"
        name = None
        if value["name"] is not None:
            name = valid_name(value["name"])
            if name is None:
                return None, "invalid_value"
            # "남동생 서준"처럼 관계가 붙은 항목은 낱말 하나만 같아도 같은 이름이다.
            if any(name == person or name in person.split()
                   for person in dayplan.people_names(self._base_character)):
                return None, "name_conflict"
        old, new = self.character["name"], name or self._base_character["name"]
        former = self._settings("character")["former"]
        if new != old:
            former = [item for item in former if item != new]
            # 첫 대화 전에 고치는 것은 개명이 아니다.
            if any(e["type"] == "input.accepted" for e in self.engine.events()):
                former = [*(item for item in former if item != old), old][-FORMER_MAX:]
        return {"name": name, "former": former}, None

    def _greeting(self):
        """지금 하는 일에 맞는 첫 인사. 없으면 캐릭터의 greeting."""
        persona = self.character.get("persona") or {}
        activity = self.routine.slot(self._now())["activity"]
        info = self.routine.activities.get(activity) or {}
        return info.get("greeting") or persona.get("greeting") or "왔어?"

    def _apply_usage_settings(self):
        meter = self.usage_meter
        stored = self._storage.settings_get("usage")
        # 캐릭터가 여럿이면 상한은 명단이 계량기 하나에 적용한다.
        if stored is None or meter is None or self.shared is not None:
            return
        if "daily_call_limit" in stored and hasattr(meter, "daily_call_limit"):
            meter.daily_call_limit = stored["daily_call_limit"]
        model = getattr(self.responder, "model", None)
        if "price" in stored and hasattr(model, "prices"):
            price = stored["price"]
            model.prices = None if price is None else (
                Decimal(str(price["input_usd_per_mtok"])),
                Decimal(str(price["output_usd_per_mtok"])))

    # 읽기 전용 호환 속성. 이 모듈 밖의 새 코드는 사용하지 않는다(기존 검사·도구용).

    @property
    def db(self):
        return getattr(self._storage, "db", None)

    @property
    def lock(self):
        return self.gate.lock

    @property
    def memory_lock(self):
        return self.gate.memory_lock

    @property
    def _epoch(self):
        return self.gate.epoch

    @property
    def _memory_revision(self):
        return self.gate.revision

    @property
    def _analysis_retries(self):
        return self._pp.retries

    @property
    def _analysis_contexts(self):
        return self._pp.contexts

    @property
    def config_version(self):
        responder = getattr(self.responder, "name", type(self.responder).__name__)
        base = (f"{responder}+{affect_model.PARAMS['version']}"
                f"+{self.character['version']}")
        replaced = defaults.replaced_names(
            self._algorithms.emotion, self._algorithms.relationship,
            self._proactive_policy, self._algorithms.assembler)
        tags = [f"+{name}" for name in replaced]
        # 기본값이면 붙이지 않는다. 이름만 쓰므로 같은 이름의 함수 본문이 바뀐 것은 구분하지 못한다.
        builder = getattr(self.responder, "prompt_builder", None)
        if builder is not None and builder is not default_prompt:
            tags.append(f"+prompt:{pipeline.stage_name(builder)}")
        if self._turn_stages:
            tags.append("+turn:" + "/".join(pipeline.stage_name(s) for s in self._turn_stages))
        if self._reply_stages:
            tags.append("+reply:" + "/".join(pipeline.stage_name(s) for s in self._reply_stages))
        return base + "".join(tags)

    def close(self):
        self._read_pool.shutdown(wait=True, cancel_futures=True)
        # 제어 경로와 같은 순서(memory_lock → lock)로 잡는다.
        with self.gate.memory_lock:
            with self.gate.lock:
                self.gate.invalidate()
                self.memory.close()
                self._storage.close()

    def _stored(self, key):
        """저장한 설정 값. 공용 설정은 명단의 것을 쓴다."""
        if self.shared is not None:
            if key in ("usage", "telemetry"):
                return self.shared.get(key) or {}
            if key == "proactive":
                return {**(self._storage.settings_get(key) or {}), **(self.shared.get("quiet") or {})}
        return self._storage.settings_get(key) or {}

    def _settings(self, key):
        stored = self._stored(key)
        base = DEFAULT_SETTINGS if key == "proactive" else _SETTING_DEFAULTS[key]
        if key == "world":      # 답장 속도의 기본값은 캐릭터가 정할 수 있다.
            life = (self.character.get("persona") or {}).get("life") or {}
            if life.get("reply_pace") in ("realistic", "fast"):
                base = {**base, "reply_pace": life["reply_pace"]}
        merged = {**base, **stored}
        if key == "usage" and "daily_call_limit" not in stored:
            merged["daily_call_limit"] = getattr(self.usage_meter, "daily_call_limit",
                                                 merged["daily_call_limit"])
        return merged

    def _day(self):
        return self._now().date().isoformat()

    # 대화 계약 경계

    def handle(self, request):
        if isinstance(request, dict) and request.get("v") == 1:
            if request.get("type") == "turn.cancel":
                return self._turn_cancel(request)
            if request.get("type") == "history.page":
                return self._history_page(request)
        with self.gate.lock:
            last_text = next((e for e in reversed(self.engine.events())
                              if e["type"] in ("input.accepted", "proactive.sent",
                                               "reply.completed")), None)
            refused = self._refuse_images(request)
            response = _rejected(refused) if refused else self.engine.handle(request)
            if response.get("type") == "input.receipt" and response["status"] == "accepted":
                if self.outreach is not None:
                    self.outreach.note_input(self.outreach_id, self._now())
                if request.get("channel") == "messenger":
                    self._pace(request["text"])
                if last_text and last_text["type"] == "proactive.sent":
                    self.telemetry.record("proactive.replied", day=self._day())
            if response.get("type") == "retry.receipt" and response["status"] == "accepted":
                self.telemetry.record("turn.retried", day=self._day())
            return response

    # 받은 사진(images.md 5절)

    @property
    def accepts_images(self):
        return self.chat_photos.root is not None and bool(getattr(self.responder, "supports_images", False))

    def _refuse_images(self, request):
        """사진이 든 새 입력을 받을 수 없으면 거절 코드. 받지 못할 사진은 로그에 남기지 않는다."""
        images = request.get("images") if isinstance(request, dict) else None
        if images is None or request.get("type") != "input.submit" or not photo_files.valid_ids(images):
            return None         # 모양 검사는 대화 계약이 한다.
        events = self.engine.events()
        if any(e["type"] == "input.accepted" and e["message_id"] == request.get("message_id") for e in events):
            return None         # 다시 보낸 것. 중복·충돌은 대화 계약이 판정한다.
        if not self.accepts_images:
            return "image_unsupported"
        used = {i for e in events for i in photo_files.ids_of(e)}
        if any(item["id"] in used or self.chat_photos.path(item["id"]) is None for item in images):
            return "invalid_image"
        return None

    # 사람 속도(L5)

    def _pace(self, text):
        """방금 접수한 메신저 말의 읽음·답 시작 시각을 정해 turn.scheduled로 남긴다."""
        engine = self.engine
        group = engine.pending_group()
        if self.routine is None or not group or group[0].get("channel") != "messenger":
            return
        turn_id = engine.next_turn_id()
        existing = engine.scheduled(turn_id)
        urgent = is_urgent(text)
        if existing is not None and not urgent:
            return              # 읽기 전에 더 보낸 말은 같이 읽는다.
        now = self._now()
        woke_today = any(
            e["type"] == "turn.scheduled" and e.get("woke")
            and datetime.fromisoformat(e["at"]).astimezone(now.tzinfo).date() == now.date()
            for e in engine.events())
        # 같이 있는 동안에는 옆에 있으니 바로 답한다(screens.md 6절).
        beside = sessions.current(engine.open_sessions()) == "invite"
        planned = self.pacer.schedule(
            now, urgent=urgent or any(is_urgent(e["text"]) for e in group),
            pace="fast" if beside else self._settings("world")["reply_pace"],
            can_wake=not woke_today, met_at=self._met_at())
        if existing is not None and planned.not_before >= datetime.fromisoformat(
                existing["not_before"]):
            return
        engine.schedule_turn(turn_id, read_at=_iso(planned.read_at),
                             not_before=_iso(planned.not_before), channel="messenger",
                             **({"woke": True} if planned.woke else {}))

    def _met_at(self):
        """첫 만남 인사를 남긴 시각(첫 실행·전체 삭제 직후). 없으면 None."""
        return next((datetime.fromisoformat(e["at"]) for e in self.engine.events()
                     if e["type"] == "proactive.sent"
                     and e.get("trigger", {}).get("kind") == "first_meeting"), None)

    def _add_channel(self, context, turn):
        """채널 입력에만 말투 지시와 지금 상태를 더한다. direct 맥락은 바꾸지 않는다(L4)."""
        channel = turn.get("channel")
        if not channel:
            return
        today, photos = self.day_life.today(), self._recent_photos()
        with self.gate.lock:
            scheduled = self.engine.scheduled(turn["turn_id"])
            inputs = self.engine.turn_inputs(turn["turn_id"])["reply_to"]
        context["channel"] = channel
        context["channel_instruction"] = channel_instruction(
            channel, self.presence(), woke=bool(scheduled and scheduled.get("woke")),
            context=inputs[-1].get("context") if inputs else None, today=today, photos=photos)
        with self.gate.lock:
            note = self.visit_note(turn)
        if note:
            context["channel_instruction"] += " " + note

    def _reschedule(self, turn, outcome):
        """메신저에서 일시 실패하면 잠시 뒤 스스로 다시 시도한다(읽음·쓰는 중 없이)."""
        if turn.get("channel") != "messenger" or outcome.failure is None:
            return
        code, retryable = outcome.failure
        detail = pipeline.detail_of(outcome.provider_failure)
        if not (pipeline.is_transient(code, detail) and (retryable or detail == "network")):
            return
        delay = RETRY_DELAYS[min(turn["attempt"], len(RETRY_DELAYS)) - 1]
        due = _iso(self._now() + timedelta(seconds=delay))
        scheduled = self.engine.scheduled(turn["turn_id"])
        self.engine.schedule_turn(
            turn["turn_id"], read_at=scheduled["read_at"] if scheduled else due,
            not_before=due, channel="messenger", auto_retry=True, attempt=turn["attempt"] + 1)

    def _recent_photos(self):
        """최근에 먼저 보낸 사진의 설명(L7). 사용자가 사진을 물으면 모델이 안다."""
        with self.gate.lock:
            events = self.engine.events()
        found = []
        for event in reversed(events):
            for item in event.get("attachments") or []:
                desc = self.photos.desc(item.get("photo_id"))
                if desc and len(found) < 3:
                    found.append(fill_pack(desc, self.character["name"]))
        return found

    # 서하의 하루(L2)

    def advance_world(self, *, catch_up=True):
        """하루 계획을 만들고 시각이 된 일을 남긴다. 작업자가 부른다."""
        try:
            self.day_life.advance(catch_up=catch_up)
        except Exception as error:  # noqa: BLE001 - 하루가 실패해도 대화는 계속한다.
            log.warning("day life failed (%s)", type(error).__name__)

    # 지금 상태(L3)

    def presence(self):
        """세계 기능이 꺼져 있으면 None."""
        if self.routine is None:
            return None
        with self.gate.lock:
            try:
                state = affect_model.compute_state(
                    self._algorithms.emotion, self._algorithms.relationship,
                    self.affect.list(), self._utc(), self.character)
                mood = {name: round(value["intensity"], 3)
                        for name, value in state["character_mood"].items()}
            except (ExtensionError, KeyError, TypeError):
                mood = {}
            today = self.day_life.today()
            return presence_at(self.routine, self._now(), mood=mood,
                               weather=today["weather"] if today else None,
                               in_session=sessions.current(self.engine.open_sessions()))

    def publish_presence(self):
        """일과가 바뀌었으면 구독자에게 presence를 보낸다. 작업자가 주기적으로 부른다."""
        if self.routine is None:
            return
        with self.gate.lock:
            row = self.routine.slot(self._now())
            today = self.day_life.today()
            key = (row["activity"], row.get("place"), row.get("outfit"),
                   today["weather"]["sky"] if today else None)
            if key == self._presence_key:
                return
            self._presence_key = key
            self._publish({"type": "presence", "at": self._utc(), **self.presence()})

    # 전송 계약: 소켓 없이 쓰는 공개 스트림과 상태

    def health(self):
        with self.gate.lock:
            epoch = self.gate.epoch
        warmup = ("ready" if self._memory_ready
                  else "failed" if self._warmup_done.is_set() else "loading")
        return {"ok": True, "config_version": self.config_version, "images": self.accepts_images,
                "memory_ready": self._memory_ready, "warmup": warmup, "session_epoch": epoch}

    def wait_ready(self, timeout=None):
        """예열이 끝날 때까지(성공·실패 모두) 기다린다. 시한 안에 끝나면 True."""
        return self._warmup_done.wait(timeout)

    def start_warmup(self, load):
        """검색 모델 같은 느린 준비를 백그라운드로 실행한다. 첫 턴은 끝날 때까지 기다린다.

        실패하면 memory_ready는 False로 남고 턴은 그대로 진행한다(백엔드의 대체 검색).
        """
        self._warmup.start(load)

    def open_stream(self, after_seq=0, *, tail=None):
        """확정 이벤트·휘발성 초안 스트림을 연다. 다 쓰면 close()를 부른다.

        tail을 주면 after_seq 대신 마지막 tail개 앞에서 시작한다(seq는 1부터 1씩 늘어난다).
        """
        if tail is not None:
            with self.gate.lock:
                after_seq = max(0, self.engine.last_seq - tail)
        return EventStream(self, after_seq)

    def read_stream_page(self, cursor, seen_epoch):
        """EventStream용. epoch 확인과 페이지 읽기를 한 lock 구간에서 한다."""
        with self.gate.lock:
            epoch = self.gate.epoch
            reset = seen_epoch is not None and seen_epoch != epoch
            if reset:
                cursor = 0
            # 읽기 전용이므로 Companion.handle의 전체 로그 복사(부수 경로)를 거치지 않는다.
            page = self.engine.handle({"v": 1, "type": "events.read", "after_seq": cursor})
        return {"epoch": epoch, "reset": reset, "page": page}

    def delta_is_current(self, update):
        """EventStream용. 같은 세션이고 아직 진행 중인 시도의 초안만 유효하다."""
        with self.gate.lock:
            # `_memory_revision`은 생성 경로가 넣는 내부 값이다. 없는 알림은 기존처럼 취급한다.
            return (update["session_epoch"] == self.gate.epoch
                    and update.get("_memory_revision", self.gate.revision) == self.gate.revision
                    and self.engine.is_running(update["turn_id"], update["attempt"]))

    def subscribe(self):
        """푸시 구독은 휘발성이다. 확정 이벤트는 events.read로 복구한다."""
        channel = queue.Queue(maxsize=32)
        with self.gate.lock:
            self._subscribers.add(channel)
        return channel

    def unsubscribe(self, channel):
        with self.gate.lock:
            self._subscribers.discard(channel)

    def _publish(self, event):
        if self.outreach is not None and event.get("type", "").startswith("call."):
            self.outreach.note_call(self.outreach_id, event["type"])
        for channel in tuple(self._subscribers):
            try:
                channel.put_nowait(event)
            except queue.Full:
                try:
                    channel.get_nowait()
                except queue.Empty:
                    pass
                channel.put_nowait(event)

    # 턴 처리

    def _context_deps(self):
        return ContextDeps(gate=self.gate, engine=self.engine, memory=self.memory,
                           affect=self.affect, schedule=self.schedule,
                           character=self.character, now=self._now,
                           read_pool=self._read_pool,
                           proactive_settings=lambda: self._settings("proactive"),
                           photos=self.chat_photos)

    def _postprocess_deps(self):
        return PostprocessDeps(gate=self.gate, storage=self._storage, engine=self.engine,
                               memory=self.memory, analyzer=self.analyzer,
                               affect=self.affect, schedule=self.schedule,
                               scenes=self.scenes, telemetry=self.telemetry,
                               character=self.character, now=self._now,
                               describer=self.describer, photos=self.chat_photos)

    def process_next_turn(self):
        """답변 확정까지만 처리한다. 후처리는 영속 큐의 별도 작업자가 맡는다."""
        gate = self.gate
        with gate.lock:
            engine, storage, memory = self.engine, self._storage, self.memory
            started = pipeline.begin_turn(gate, engine, storage, self._now)
            if started is None:
                return None
            context_deps = self._context_deps()
        warmup_ms = None
        if not self._warmup_done.is_set():
            # 예열 대기는 첫 출력·응답 시간에서 빼고 따로 남긴다. 맥락은 대기 뒤에 만든다.
            before = time.perf_counter()
            self._warmup_done.wait()
            waited = time.perf_counter() - before
            warmup_ms = round(waited * 1000, 3)
            started.t0 += waited
            with gate.lock:
                if gate.epoch == started.epoch:
                    started.revision = gate.revision
        turn, epoch = started.turn, started.epoch
        overdue = self._overdue(turn)
        postprocess = pipeline.needs_postprocess(self.analyzer, memory, self.describer)
        details = {}
        context = None
        post_context = None
        crisis = False
        outcome = pipeline.Generation()
        try:
            prepared = pipeline.prepare_context(context_deps, turn, details=details,
                                                algorithms=self._algorithms)
            prepared["session_epoch"] = epoch
            self._add_channel(prepared, turn)
            self._add_feed_note(prepared, turn)
            # 후처리에 넘길 값과 안전 값은 사용자 단계 전에 고정한다.
            post_context = {"scene": prepared.get("scene"), "session_epoch": epoch,
                            "turn": dict(prepared["turn"])}
            pinned = pipeline.pin_snapshot(prepared)
            crisis = bool(pinned["safety"]["crisis"])
            if self._turn_stages:
                prepared = pipeline.run_turn_stages(self._turn_stages, prepared, pinned)
            context = prepared
            t1 = time.perf_counter()
        except Exception as error:  # noqa: BLE001 - 준비 실패는 재시도 가능한 턴 실패다.
            outcome.failure, outcome.provider_failure, outcome.usage = pipeline.failure_of(
                error, context_ready=False)
            t1 = None

        stale_memory = []

        def on_delta(partial):
            """델타는 같은 세션·같은 기억 revision에서 현재 시도가 진행 중일 때만 게시한다."""
            with gate.lock:
                if epoch != gate.epoch:
                    return False
                if gate.revision != started.revision:
                    stale_memory.append(True)   # 옛 맥락의 응답. 확정 단계에서 interrupted 처리
                    return False
                if not engine.is_running(turn["turn_id"], turn["attempt"]):
                    return False        # turn.cancel로 이미 확정했다. 생성을 멈춘다.
                self._drafts[(turn["turn_id"], turn["attempt"])] = partial
                self._publish({"type": "reply.delta", "turn_id": turn["turn_id"],
                               "attempt": turn["attempt"], "session_epoch": epoch,
                               "_memory_revision": gate.revision,
                               **({"channel": turn["channel"]} if turn.get("channel") else {}),
                               "messages": self._partial_messages(partial)})
                return True

        if context is not None:
            with modelgate.foreground():
                outcome = pipeline.generate_reply(self.responder, context, on_delta)
            if outcome.discarded and not stale_memory:
                return {"turn_id": turn["turn_id"], "outcome": "discarded"}
            if self._reply_stages and outcome.reply is not None and not crisis:
                # 위기 템플릿은 고치지 않는다. 확정 직전 lock 구간이 epoch·revision을 다시 본다.
                pipeline.apply_reply_stages(outcome, self._reply_stages, context)
        t2 = time.perf_counter()
        if t1 is None:
            t1 = t2
        with gate.lock:
            self._drafts.pop((turn["turn_id"], turn["attempt"]), None)
            if epoch != gate.epoch:
                return {"turn_id": turn["turn_id"], "outcome": "discarded"}
            if (stale_memory or gate.revision != started.revision) and not outcome.failure:
                # 기억이 바뀌어 옛 맥락이 된 응답은 확정·후처리하지 않고 재시도하게 한다.
                outcome = pipeline.Generation(
                    failure=("interrupted", True), usage=outcome.usage,
                    first_delta=outcome.first_delta)
            applied = pipeline.commit_turn(storage, engine, turn, outcome,
                                           postprocess=postprocess, at=overdue)
            if applied and postprocess and not outcome.failure:
                self._pp.contexts[(turn["turn_id"], turn["attempt"])] = post_context
            if not applied:
                return {"turn_id": turn["turn_id"], "outcome": "discarded"}
            if outcome.failure:
                self._reschedule(turn, outcome)
            t3 = time.perf_counter()
            metrics = pipeline.build_metrics(
                started, outcome, details, t1=t1, t2=t2, t3=t3,
                config_version=self.config_version, postprocess=postprocess)
            if warmup_ms is not None:
                metrics["stages_ms"]["warmup"] = warmup_ms
            storage.metrics_save((turn["turn_id"], turn["attempt"]), metrics)
            self.telemetry.record("turn.failed" if outcome.failure else "turn.completed",
                                  day=self._day(), ms=(t3 - started.t0) * 1000)
            return {"turn_id": turn["turn_id"], "attempt": turn["attempt"],
                    "outcome": metrics["outcome"],
                    "analysis": {"status": metrics["analysis_status"]},
                    "metrics": metrics}

    def _overdue(self, turn):
        """꺼져 있어 답할 시각을 놓친 메신저 턴이면 그 시각(따라잡기). 아니면 None."""
        if turn.get("channel") != "messenger" or turn["attempt"] != 1:
            return None
        with self.gate.lock:
            scheduled = self.engine.scheduled(turn["turn_id"])
        if not scheduled:
            return None
        due = datetime.fromisoformat(scheduled["not_before"])
        return _iso(due) if self._now() - due > _OVERDUE else None

    @staticmethod
    def _partial_messages(text):
        # 확정 분리와 같은 구현. 빈 조각·도착 중인 태그 접두사는 숨긴다.
        return split_messages(text, partial=True)

    @staticmethod
    def _model_timings(usage):
        return pipeline.model_timings(usage)

    # 턴 취소(E17)와 이력(E15)

    def _turn_cancel(self, request):
        if set(request) != {"v", "type", "turn_id", "attempt", "spoken"}:
            return _rejected("invalid_request")
        turn_id, attempt, spoken = request["turn_id"], request["attempt"], request["spoken"]
        if not (isinstance(turn_id, str) and type(attempt) is int and isinstance(spoken, dict)
                and set(spoken) == {"message_index", "chars"}
                and all(type(v) is int and v >= 0 for v in spoken.values())):
            return _rejected("invalid_request")

        def receipt(status):
            return _response("cancel.receipt", turn_id=turn_id, status=status)

        with self.gate.lock:
            engine, storage = self.engine, self._storage
            events = engine.events()
            started = next((e for e in events if e["type"] == "turn.started"
                            and e["turn_id"] == turn_id), None)
            if started is None:
                return _rejected("unknown_turn")
            if not engine.is_running(turn_id, attempt):
                reply = next((e for e in events if e["type"] == "reply.completed"
                              and e["turn_id"] == turn_id and e["attempt"] == attempt), None)
                if reply and not reply.get("redacted"):
                    engine.truncate_reply(reply["seq"], spoken["message_index"], spoken["chars"])
                return receipt("already_done")
            draft = self._drafts.pop((turn_id, attempt), "")
            kept = truncate_messages(split_messages(draft, partial=True),
                                     spoken["message_index"], spoken["chars"])
            turn = {"turn_id": turn_id, "attempt": attempt, "channel": started.get("channel")}
            if kept:
                outcome = pipeline.Generation(reply=Reply("\n\n".join(kept), {}, kept))
            else:       # 한 글자도 말하지 않았으면 남길 답이 없다.
                outcome = pipeline.Generation(failure=("interrupted", False))
            pipeline.commit_turn(
                storage, engine, turn, outcome, truncated=True,
                postprocess=pipeline.needs_postprocess(self.analyzer, self.memory, self.describer))
            return receipt("cancelled")

    def _history_page(self, request):
        if not {"v", "type", "limit"} <= set(request) <= {"v", "type", "limit", "before_at"}:
            return _rejected("invalid_request")
        limit, before_at = request["limit"], request.get("before_at")
        if type(limit) is not int or not 1 <= limit <= history.MAX_PAGE:
            return _rejected("invalid_request")
        if before_at is not None:
            try:
                if datetime.fromisoformat(before_at).tzinfo is None:
                    raise ValueError
            except (TypeError, ValueError):
                return _rejected("invalid_request")
        with self.gate.lock:
            events, has_more = history.page(self.engine.events(), before_at=before_at, limit=limit)
        return _response("history.page", events=events, has_more=has_more)

    def pipeline_metrics(self):
        """최근 100회 메타데이터만 반환한다. 원문·프롬프트는 포함하지 않는다."""
        with self.gate.lock:
            rows = self._storage.metrics_recent(100)
        return pipeline.summarize_metrics(rows, self.config_version)

    def process_next_analysis(self):
        """완료 순서대로 후처리한다. 원문을 큐 테이블에 중복 저장하지 않는다."""
        if not self._warmup_done.is_set():
            return None         # 검색 모델을 두 곳에서 동시에 읽어 들이지 않는다.
        with self._analysis_worker_lock:
            with self.gate.lock:
                deps = self._postprocess_deps()
                job = pipeline.claim_postprocess(deps, self._pp)
            if job is None:
                return None
            return pipeline.run_postprocess(job, deps, self._pp, algorithms=self._algorithms)

    def build_context(self, turn, *, details=None):
        """입력 스냅샷 뒤 기억·장면 조회와 상태 계산을 병렬 실행한다."""
        with self.gate.lock:
            deps = self._context_deps()
        return pipeline.prepare_context(deps, turn, details=details,
                                        algorithms=self._algorithms)

    # 먼저 말 걸기

    def send_first(self, at, action):
        """먼저 연락 하나를 보낸다. 캐릭터가 여럿이면 모두 합친 한도 안에서만."""
        if self.outreach is None:
            return action()
        return self.outreach.send(self.outreach_id, at, action)

    def outreach_refusal(self, at):
        return None if self.outreach is None else self.outreach.refusal(at)

    def latest_spoken(self):
        """사용자가 가장 최근에 말한 캐릭터인지. 한 명뿐이면 언제나 참."""
        return self.outreach is None or self.outreach.latest_spoken(self.outreach_id)

    def dormant(self):
        """캐릭터가 여럿일 때, 오랫동안 사용자가 말하지 않은 캐릭터인지(2.5절)."""
        if self.outreach is None:
            return False
        with self.gate.lock:
            events = self.engine.events()
        last = next((e for e in reversed(events) if e["type"] == "input.accepted"),
                    events[0] if events else None)
        return last is not None and self._now() - datetime.fromisoformat(last["at"]) > self.outreach.DORMANT

    def _proactive_now(self, planned, candidates):
        gate = self.gate
        epoch = gate.epoch
        if epoch != planned.epoch:  # 세션이 바뀌었으면 새 저장소를 읽지 않는다.
            return ProactiveNow(epoch=epoch, settings=None, config=None,
                                revision=gate.revision, current_item=None,
                                current_trigger=None)
        settings = self._settings("proactive")
        item = planned.item
        current_trigger, _ = decide(self._now(), settings, events=self.engine.events(),
                                    schedule=candidates, policy=self._proactive_policy)
        return ProactiveNow(
            epoch=epoch, settings=settings, config=self.config_version,
            revision=gate.revision,
            current_item=(self.schedule.get(item["id"])
                          if item and not item["id"].startswith("memory:") else None),
            current_trigger=current_trigger)

    def tick(self):
        """정책이 허용하면 먼저 말을 건다. 결과와 이유 코드를 돌려준다."""
        self.advance_world()
        self.advance_calls()
        with self.gate.lock:
            if sessions.current(self.engine.open_sessions()) == "call":
                return {"sent": False, "reason": "in_call"}     # 통화 중에는 따로 말을 걸지 않는다.
        self.publish_presence()
        self.close_idle_visits()
        self.refresh_feed()
        self.advance_feed()
        result = self._tick_proactive()
        # 놀러 와 있으면 하루의 가벼운 말도 보내지 않는다(지금 함께 있다).
        if not result["sent"] and result["reason"] != "in_session":
            # 약속·안부 같은 계기가 없을 때에만 하루 계획의 가벼운 말을 건넨다.
            sent = self.day_life.send_due()
            if sent is not None:
                return {"sent": True, "reason": "daily_life", "event": sent}
        return result

    # 통화(L6·L9)

    def advance_calls(self):
        """울리는 전화의 시한, 말 없는 통화 끝내기, 서하가 거는 전화. 작업자가 자주 부른다."""
        try:
            with self.gate.lock:
                self._advance_calls()
        except Exception as error:  # noqa: BLE001 - 통화가 실패해도 대화는 계속한다.
            log.warning("calls failed (%s)", type(error).__name__)

    def _advance_calls(self):
        events = self.engine.view()
        now = self._now()
        waiting = calls.ringing(events)
        if waiting and now - datetime.fromisoformat(waiting["at"]) >= timedelta(seconds=calls.RING_SECONDS):
            self._miss_ringing()
        for session_id, session in self.engine.open_sessions().items():
            idle = session["kind"] == "call" and now - calls.last_activity(
                events, session["started_at"]) >= timedelta(minutes=calls.IDLE_MINUTES)
            if idle:
                self._end_session(session_id, session)
                self._publish_session_presence()
        self._follow_up_call(now)
        video = calls.should_ring(now, self._settings("calls"), events=self.engine.view(),
                                  availability=self.availability, routine=self.routine,
                                  closeness=self.sns._closeness)
        if video is not None and not self.dormant():
            video = video and "video" not in self.disabled

            def ring():
                self._publish(self.engine.record(
                    "call.ringing", session_id=f"s-{self.engine.last_seq + 1}", video=video,
                    reason="daily"))

            if self.outreach is None:
                ring()
            else:       # 통화는 앱 전체에서 하나다.
                self.outreach.ring(self.outreach_id, ring)

    def _follow_up_call(self, now):
        """거절·부재중 뒤의 말. 먼저 말 걸기의 조용한 시간·횟수·간격을 지킨다."""
        events = self.engine.view()
        due = calls.follow_up(now, events, (self.character.get("persona") or {}).get("lines"))
        if due is None:
            return
        settings = self._settings("proactive")
        if guard(now, settings, events) is not None:
            return
        self.engine.proactive_enabled = settings["enabled"]
        session_id, text = due
        sent = self.send_first(now, lambda: self.engine.send_proactive(
            f"call:{session_id}", "character_life", text, channel="messenger", at=_iso(now)))
        if sent is not None:
            self._publish(sent)
            self.telemetry.record("proactive.sent", day=self._day())

    def _c_call_list(self, request):
        limit = request["limit"]
        if type(limit) is not int or not 1 <= limit <= 200:
            return _rejected("invalid_request")
        return _response("call.list", calls=calls.records(self.engine.events(), limit))

    def _miss_ringing(self):
        waiting = calls.ringing(self.engine.events())
        if waiting:
            self._publish(self.engine.record("call.missed", session_id=waiting["session_id"]))

    def _c_call_answer(self, request):
        session_id, accept = request["session_id"], request["accept"]
        if not isinstance(session_id, str) or type(accept) is not bool:
            return _rejected("invalid_request")
        self._advance_calls()           # 시한이 지난 전화는 먼저 부재중으로 만든다.
        waiting = calls.ringing(self.engine.events())
        if waiting is None or waiting["session_id"] != session_id:
            return _rejected("call_expired")
        if not accept:
            self._publish(self.engine.record("call.declined", session_id=session_id))
            return _response("call.ack")
        if self.outreach is not None:
            other = self.outreach.other_call(self.outreach_id, active_only=True)
            if other is not None:
                return _rejected("call_busy")
        opened = self.engine.open_sessions()
        for ending in sessions.to_end(opened, "call"):
            self._end_session(ending, opened[ending])
        self._publish(self.engine.record("call.started", session_id=session_id, video=waiting["video"]))
        self._publish_session_presence()
        return _response("call.ack")

    def _tick_proactive(self):
        gate = self.gate
        # 기억 후보는 전역 lock 밖에서 읽는다(memory_lock → lock 순서). 잠금이 바쁘면
        # 이번 tick은 기억 후보 없이 진행하고 다음 tick에 다시 본다.
        memory_candidates, snapshot, invalidated = [], None, {}
        if gate.memory_lock.acquire(timeout=1.0):
            try:
                with gate.lock:
                    snapshot = gate.snapshot()
                    memory = self.memory
                    quiet_end = self._settings("proactive")["quiet_end"]
                memory_candidates = memory.schedule_candidates(self._now(), quiet_end=quiet_end)
                invalidated = memory.invalidated_sources()
            finally:
                gate.memory_lock.release()
        with gate.lock:
            if snapshot is not None and snapshot[0] != gate.epoch:
                return {"sent": False, "reason": "stale_session"}
            settings = self._settings("proactive")
            self.engine.proactive_enabled = settings["enabled"]
            if sessions.current(self.engine.open_sessions()) == "visit":
                return {"sent": False, "reason": "in_session"}      # 지금 함께 있다.
            candidates = self.schedule.list() + memory_candidates
            used_triggers = {event.get("trigger", {}).get("id") for event in self.engine.events()
                             if event["type"] == "proactive.sent"}
            candidates = [item for item in candidates
                          if f"{item['kind']}:{item['id']}" not in used_triggers]
            trigger, reason = decide(self._now(), settings, events=self.engine.events(),
                                     schedule=candidates, policy=self._proactive_policy)
            if trigger is None:
                return {"sent": False, "reason": reason}
            if self.routine is not None and self.routine.busy(self._now()) >= 3:
                return {"sent": False, "reason": "asleep"}
            limited = self.outreach_refusal(self._now())
            if limited is not None:     # 보내지 못할 말에 모델을 부르지 않는다.
                return {"sent": False, "reason": limited}
            # 오래 말이 없던 캐릭터는 약속처럼 근거가 있는 것만 말한다.
            if (trigger["kind"] not in ("promise", "anniversary") and self.dormant()):
                return {"sent": False, "reason": "dormant"}
            if snapshot is None:
                # 정정·삭제한 원문을 거를 수 없으면 생성하지 않고 다음 tick에 다시 본다.
                return {"sent": False, "reason": "memory_busy"}
            item = next((item for item in candidates
                         if item["id"] == trigger["schedule_id"]), None)
            planned = PlannedProactive(
                epoch=gate.epoch, settings=settings, config=self.config_version,
                revision=snapshot[1] if snapshot else gate.revision,
                item=item, trigger=trigger)
            try:
                affect_state = affect_model.compute_state(
                    self._algorithms.emotion, self._algorithms.relationship,
                    self.affect.list(), self._utc(), self.character)
            except ExtensionError:
                return {"sent": False, "reason": "generation_failed"}
            context = build_proactive_context(
                now=self._now(), session_epoch=gate.epoch, character=self.character,
                trigger=trigger, item=item,
                transcript=pipeline.mask_transcript(
                    self.engine.transcript(),
                    pipeline.invalidated_events(invalidated, self.engine.events())),
                affect_state=affect_state)
        if self.routine is not None:
            context["channel"] = "messenger"
            context["channel_instruction"] = channel_instruction(
                "messenger", self.presence(), today=self.day_life.today(),
                photos=self._recent_photos())
        try:
            reply = self.responder.generate(context)
            text = reply if isinstance(reply, str) else reply.text
        except Exception:  # noqa: BLE001 - 다음 tick에 다시 시도한다.
            return {"sent": False, "reason": "generation_failed"}
        with gate.lock:
            # 생성 중 세션·설정·모델 구성이 바뀌었거나, 기억 후보의 근거가 삭제·정정됐거나,
            # 일정이 더 이상 대기 상태가 아니면 늦은 후보를 보내지 않는다.
            rejected = still_valid(planned, self._proactive_now(planned, candidates))
            if rejected is not None:
                return {"sent": False, "reason": rejected}
            sent = self.send_first(self._now(), lambda: self.engine.send_proactive(
                trigger["id"], trigger["kind"], text,
                channel="messenger" if self.routine is not None else None))
            if sent is None:
                return {"sent": False, "reason": "blocked_by_contract"}
            if item and self.schedule.get(item["id"]) is not None:
                self.schedule.set_status(item["id"], "sent")
            self.telemetry.record("proactive.sent", day=self._day())
            return {"sent": True, "reason": reason, "event": sent}

    # 제어 API (설정·기억 통제·데이터 관리·관측)

    _CONTROL_FIELDS = {
        "settings.get": set(),
        "settings.update": {"changes"},
        "memory.list": set(),
        "memory.add": {"text", "kind"},
        "memory.correct": {"memory_id", "text"},
        "memory.archive": {"memory_id"},
        "memory.restore": {"memory_id"},
        "memory.delete": {"memory_id", "redact_sources"},
        "state.get": set(),
        "feedback.rate": {"seq", "label"},
        "telemetry.get": set(),
        "telemetry.delete": set(),
        "data.export": set(),
        "data.wipe": {"confirm"},
        "memory.delete_preview": {"memory_id"},
        "history.redact": {"seqs"},
        "history.search": {"q", "limit"},
        "history.days": set(),
        "presence.get": set(),
        "availability.set": set(_AVAILABILITY_FIELDS),
        "network.restored": set(),
        "session.start": {"kind"},
        "session.activity": {"session_id", "kind", "minutes"},
        "session.end": {"session_id"},
        "call.answer": {"session_id", "accept"},
        "call.list": {"limit"},
        **VisitControls._SESSION_FIELDS,
        "sns.list": {"account", "limit"},
        "sns.like": {"post_id", "liked"},
        "sns.comment": {"post_id", "text"},
    }
    _OPTIONAL_CONTROL_FIELDS = {"sns.list": {"before_id"}, "session.start": {"place", "video"}}

    def control(self, request):
        if not isinstance(request, dict):
            return _rejected("invalid_request")
        if type(request.get("v")) is not int or request["v"] != 1:
            return _rejected("unsupported_version")
        request_type = request.get("type")
        expected = self._CONTROL_FIELDS.get(request_type) if isinstance(
            request_type, str) else None
        if expected is None or not (expected | {"v", "type"} <= set(request)
                                    <= expected | {"v", "type"}
                                    | self._OPTIONAL_CONTROL_FIELDS.get(request_type, set())):
            return _rejected("invalid_request")
        # 잠금 순서는 항상 memory_lock → lock이다. 기억 잠금 대기 중에는 전역 lock을
        # 잡지 않아 이벤트 읽기·사용자 입력이 막히지 않는다. 백엔드와 무관하게 같다.
        if request_type.startswith(("memory.", "data.")) or request_type == "history.redact":
            with self.gate.memory_lock:
                with self.gate.lock:
                    return self._control_locked(request_type, request)
        with self.gate.lock:
            return self._control_locked(request_type, request)

    def _control_locked(self, request_type, request):
        try:
            response = getattr(self, "_c_" + request_type.replace(".", "_"))(request)
        except (MemoryRuleError, SettingsError, SnsError) as error:
            return _rejected(error.code)
        # 성공한 기억 변경만 revision을 올린다. 거부·실패한 요청은 진행 중 후처리를 건드리지 않는다.
        if (request_type in ("memory.add", "memory.correct", "memory.archive", "memory.restore",
                             "memory.delete", "data.wipe", "history.redact")
                and response.get("type") != "rejected"):
            self.gate.bump_revision()
        if (self.on_forget is not None and request_type in ("memory.delete", "history.redact")
                and response.get("type") != "rejected"):
            self.on_forget()
        return response

    def _public_settings(self):
        return {"proactive": self._settings("proactive"),
                **{key: self._settings(key) for key in _SETTING_DEFAULTS},
                "character": self._character_setting()}

    def _c_settings_get(self, _):
        return _response("settings.state", **self._public_settings())

    def _c_settings_update(self, request):
        changes = request["changes"]
        if not isinstance(changes, dict) or not changes or not set(changes) <= {
                "proactive", *_SETTING_DEFAULTS}:
            return _rejected("invalid_request")
        new = {}
        quiet = {}
        if "proactive" in changes:
            new["proactive"] = validate_settings(self._settings("proactive"),
                                                 changes["proactive"])
            quiet = {key: changes["proactive"][key] for key in QUIET_KEYS if key in changes["proactive"]}
        if "telemetry" in changes:
            t = changes["telemetry"]
            if not isinstance(t, dict) or set(t) != {"enabled"} or type(
                    t["enabled"]) is not bool:
                return _rejected("invalid_value")
            new["telemetry"] = t
        for key in ("usage", "world", "calls"):
            if key not in changes:
                continue
            value = changes[key]
            if not (isinstance(value, dict) and value and set(value) <= set(_SETTING_DEFAULTS[key])
                    and all(_valid_setting(k, v) for k, v in value.items())):
                return _rejected("invalid_value")
            new[key] = {**self._stored(key), **value}
        if "character" in changes:
            new["character"], error = self._renamed(changes["character"])
            if error:
                return _rejected(error)
        common = {}
        if self.shared is not None:
            common = {key: new.pop(key) for key in ("usage", "telemetry") if key in new}
            if quiet:
                common["quiet"] = {**(self.shared.get("quiet") or {}), **quiet}
        self._storage.settings_put(new)
        if common:
            self.shared.put(common)
        if "character" in new:
            self._apply_name()
        if "usage" in new:
            self._apply_usage_settings()
        self.engine.proactive_enabled = self._settings("proactive")["enabled"]
        return self._c_settings_get(request)

    def _c_memory_list(self, _):
        return _response("memory.list", memories=self.memory.list(),
                         deleted_count=len(self.memory.tombstones()))

    def _c_memory_add(self, request):
        """서랍에서 직접 적어 넣기. 근거 말이 없고, 대화에서 뽑은 기억보다 먼저 믿는다."""
        text, kind = request["text"], request["kind"]
        if not (isinstance(text, str) and text.strip() and len(text) <= MEMORY_TEXT_MAX):
            return _rejected("invalid_value")
        if kind not in MANUAL_KINDS:
            return _rejected("unknown_kind")
        add = getattr(self.memory, "add_manual", None)
        if add is None:
            return _rejected("unsupported")
        new = add(text.strip(), kind)
        return _response("memory.updated", memory=new)

    def _c_memory_correct(self, request):
        new = self.memory.correct(request["memory_id"], request["text"])
        self.telemetry.record("memory.corrected", day=self._day())
        return _response("memory.updated", memory=new)

    def _c_memory_archive(self, request):
        return _response("memory.updated",
                         memory=self.memory.set_archived(request["memory_id"], True))

    def _c_memory_restore(self, request):
        return _response("memory.updated",
                         memory=self.memory.set_archived(request["memory_id"], False))

    def _c_memory_delete(self, request):
        if type(request["redact_sources"]) is not bool:
            return _rejected("invalid_request")
        gone = []
        try:
            with self._storage.atomic():
                before = {m["id"] for m in self.memory.list()}
                sources = self.memory.delete(request["memory_id"])
                redacted = []
                if request["redact_sources"]:
                    removed = before - {m["id"] for m in self.memory.list()}
                    derived = pipeline.derived_seqs(
                        self.engine.events(), sources, self.schedule.list(), removed)
                    for seq in sorted(set(sources) | derived):
                        ids = photo_files.ids_of(self.engine.events()[seq - 1])
                        if self.engine.redact(seq):
                            redacted.append(seq)
                            gone += ids
        except BaseException:
            # 롤백됐으면 인메모리 로그도 저장소 기준으로 되돌린다.
            self.engine.reload()
            raise
        self.chat_photos.discard(gone)
        self._storage.compact()
        if redacted:
            # 원문 redaction을 기억 백엔드에도 즉시 반영한다(다음 턴을 기다리지 않는다).
            # 이벤트 로그와 기억 저장소는 별개 DB라 한 트랜잭션으로 묶을 수 없다. 로그는 이미
            # 확정됐으므로 여기서 실패해도 삭제는 성공으로 답하고, 다음 prepare/sync가 같은
            # redaction을 멱등하게 반영한다.
            try:
                self.memory.prepare(self.engine.events())
            except Exception as error:  # noqa: BLE001 - 원문은 로그에 남기지 않는다.
                log.warning("memory backend redaction sync failed (%s); retried on next sync",
                            type(error).__name__)
        self.telemetry.record("memory.deleted", day=self._day())
        return _response("memory.deleted", memory_id=request["memory_id"],
                         redacted_seqs=redacted)

    def _c_memory_delete_preview(self, request):
        memories = self.memory.list()
        target = next((m for m in memories if m["id"] == request["memory_id"]), None)
        if target is None:
            raise MemoryRuleError("unknown_memory")
        sources = set(target["source_seqs"])
        # 지울 때처럼 정정 앞뒤 판 전부를 한 기억으로 본다.
        chain, grown = {target["id"]}, True
        while grown:
            linked = {other for m in memories if m["id"] in chain
                      for other in (m.get("supersedes"), m.get("superseded_by")) if other}
            grown = not linked <= chain
            chain |= linked
        derived = pipeline.derived_seqs(self.engine.events(), sources, self.schedule.list(), chain)
        siblings = [m["id"] for m in memories
                    if m["id"] not in chain and sources.intersection(m.get("source_seqs", ()))]
        return _response("memory.delete_preview", memory_id=target["id"],
                         source_seqs=sorted(sources), derived_reply_seqs=sorted(derived),
                         sibling_memory_ids=siblings)

    def _c_history_redact(self, request):
        seqs = request["seqs"]
        events = self.engine.events()
        if isinstance(seqs, list) and 0 < len(seqs) <= history.MAX_PAGE and all(
                type(s) is int and 1 <= s <= len(events)
                and self.sns.is_user_comment_event(events[s - 1]) for s in seqs):
            redacted = self.sns.redact([events[s - 1] for s in sorted(set(seqs))])
            self._storage.compact()
            return _response("history.redact.receipt", redacted_seqs=redacted)
        if not (isinstance(seqs, list) and 0 < len(seqs) <= history.MAX_PAGE and all(
                type(s) is int and 1 <= s <= len(events)
                and events[s - 1]["type"] in history.PAGE_TYPES for s in seqs)):
            return _rejected("invalid_request")
        # 사진이 든 메시지면 그 사진에서 나온 기억(그 말이나 설명이 근거)도 지운다.
        with_photos = {s: photo_files.ids_of(events[s - 1]) for s in seqs if events[s - 1].get("images")}
        if with_photos:
            seen = set(with_photos) | {e["seq"] for e in events
                                       if e["type"] == "image.described" and e["target_seq"] in with_photos}
        try:
            with self._storage.atomic():
                if with_photos:
                    for item in list(self.memory.list()):
                        if (seen.intersection(item["source_seqs"])
                                and any(m["id"] == item["id"] for m in self.memory.list())):
                            self.memory.delete(item["id"])
                redacted = [seq for seq in sorted(set(seqs)) if self.engine.redact(seq)]
                self.schedule.forget_sources(set(redacted))
                if not self.memory.extracts:
                    # 근거가 모두 지워진 기억은 함께 지운다. 스스로 추출하는 백엔드는 prepare가 맡는다.
                    gone = {e["seq"] for e in self.engine.events() if e.get("redacted")}
                    for item in list(self.memory.list()):
                        if (set(item["source_seqs"]) <= gone
                                and any(m["id"] == item["id"] for m in self.memory.list())):
                            self.memory.delete(item["id"])
        except BaseException:
            self.engine.reload()
            raise
        self.chat_photos.discard(i for ids in with_photos.values() for i in ids)
        self._storage.compact()
        try:
            self.memory.prepare(self.engine.events())
        except Exception as error:  # noqa: BLE001 - 다음 sync가 같은 redaction을 반영한다.
            log.warning("memory backend redaction sync failed (%s)", type(error).__name__)
        return _response("history.redact.receipt", redacted_seqs=redacted)

    def _c_history_search(self, request):
        query, limit = request["q"], request["limit"]
        if not (isinstance(query, str) and query.strip() and len(query) <= 200
                and type(limit) is int and 1 <= limit <= MAX_SEARCH_HITS):
            return _rejected("invalid_request")
        return _response("history.search",
                         hits=history.search(self.engine.events(), query.strip(), limit=limit))

    def _c_history_days(self, _):
        return _response("history.days",
                         days=history.days(self.engine.events(), self._now().tzinfo))

    def _c_presence_get(self, _):
        return _response("presence", presence=self.presence())

    def _c_availability_set(self, request):
        if not all(type(request[name]) is bool for name in _AVAILABILITY_FIELDS):
            return _rejected("invalid_request")
        self.availability = {name: request[name] for name in _AVAILABILITY_FIELDS}
        return _response("availability.ack", ok=True)

    def _c_session_start(self, request):
        kind, place = request["kind"], request.get("place")
        video = request.get("video", False)
        if (kind not in sessions.KINDS or type(video) is not bool
                or (place is not None and place not in sessions.PLACES)
                or (kind == "visit") != (place is not None)):
            return _rejected("invalid_request")
        opened = self.engine.open_sessions()
        try:
            ending = sessions.to_end(opened, kind)
        except sessions.SessionError as error:
            return _rejected(error.code)
        if (kind == "call" and self.outreach is not None
                and self.outreach.other_call(self.outreach_id, active_only=True) is not None):
            return _rejected("call_busy")       # 통화 중인 친구는 roster.list의 in_call이 알려 준다.
        if kind == "visit":
            refused = self._visit_refusal(place)
            if refused:
                return _rejected(refused)
        for session_id in ending:
            self._end_session(session_id, opened[session_id])
        if kind == "call":
            self._miss_ringing()        # 사용자가 먼저 걸면 울리던 전화는 끝난다.
        session_id = f"s-{self.engine.last_seq + 1}"
        self._publish(self.engine.record(
            f"{kind}.started", session_id=session_id,
            **({"place": place} if kind == "visit" else {}),
            **({"video": video} if kind == "call" else {})))
        visiting = {"greeting": self._visit_opened(session_id, place)} if kind == "visit" else {}
        self._publish_session_presence()
        return _response("session.started", session_id=session_id, **visiting,
                         **({"ended_session_id": ending[0]} if ending else {}))

    def _c_session_activity(self, request):
        session = self.engine.open_sessions().get(request["session_id"])
        minutes = request["minutes"]
        if session is None:
            return _rejected("unknown_session")
        if (session["kind"] != "invite" or request["kind"] not in sessions.ACTIVITIES
                or type(minutes) is not int or not 0 <= minutes <= sessions.MAX_MINUTES):
            return _rejected("invalid_request")
        self._publish(self.engine.record(
            "invite.activity", session_id=request["session_id"], kind=request["kind"],
            minutes=minutes))
        return _response("session.ack")

    def _c_session_end(self, request):
        session = self.engine.open_sessions().get(request["session_id"])
        if session is None:
            return _rejected("unknown_session")
        visiting = ({"farewell": self._visit_farewell(request["session_id"])}
                    if session["kind"] == "visit" else {})
        self._end_session(request["session_id"], session)
        self._publish_session_presence()
        return _response("session.ack", **visiting)

    def _end_session(self, session_id, session, *, at=None):
        duration = {}
        if session["kind"] == "call":
            started = datetime.fromisoformat(session["started_at"])
            ended = datetime.fromisoformat(at or self._utc())
            duration = {"duration_s": max(0, int((ended - started).total_seconds()))}
        self._publish(self.engine.record(
            f"{session['kind']}.ended", session_id=session_id, at=at, **duration))

    def _publish_session_presence(self):
        self._presence_key = None
        self.publish_presence()

    def _c_sns_list(self, request):
        return _response("sns.list", **self.sns.list(
            request["account"], request["limit"], request.get("before_id")))

    def _c_sns_like(self, request):
        return _response("sns.like", **self.sns.like(request["post_id"], request["liked"]))

    def _c_sns_comment(self, request):
        return _response("sns.comment", **self.sns.comment(request["post_id"], request["text"]))

    def _c_network_restored(self, _):
        return _response("network.ack", retried=self.engine.hurry_auto_retry(self._now()))

    def _c_state_get(self, _):
        try:
            state = affect_model.compute_state(
                self._algorithms.emotion, self._algorithms.relationship,
                self.affect.list(), self._utc(), self.character)
        except ExtensionError:
            return _rejected("internal_error")
        return _response("state", affect=state, scenes=self.scenes.list(),
                         schedule=self.schedule.list(), world=self.day_life.today(),
                         character={"id": self.character["id"],
                                    "version": self.character["version"]},
                         config_version=self.config_version)

    def _c_feedback_rate(self, request):
        seq, label = request["seq"], request["label"]
        if label not in RATING_LABELS or type(seq) is not int:
            return _rejected("invalid_request")
        events = self.engine.events()
        if not (1 <= seq <= len(events)) or events[seq - 1]["type"] not in (
                "reply.completed", "proactive.sent"):
            return _rejected("invalid_request")
        recorded = self.telemetry.record("rating." + label, day=self._day())
        return _response("feedback.receipt", recorded=recorded)

    def _c_telemetry_get(self, _):
        return _response("telemetry.summary", enabled=self._settings(
            "telemetry")["enabled"], rows=self.telemetry.summary(),
            dropped=self.telemetry.dropped)

    def _c_telemetry_delete(self, _):
        self.telemetry.delete_all()
        return _response("telemetry.deleted")

    def _c_data_export(self, _):
        """CTRL-07: 사용자 데이터 전부. 관측 집계와 운영 지표도 포함한다."""
        # 즉시 redaction이 기억 백엔드에 반영되지 못했을 수 있으므로 내보내기 전에 동기화한다.
        # 실패하면 지운 원문이 섞일 수 있어 내보내지 않는다(오류에는 원문·예외 본문이 없다).
        try:
            self.memory.prepare(self.engine.events())
        except Exception as error:  # noqa: BLE001
            log.warning("memory backend sync failed before export (%s)", type(error).__name__)
            return _rejected("memory_sync_failed")
        rows = self._storage.export_rows()
        world = getattr(self._storage, "world", None)
        return _response(
            "data.export",
            exported_at=self._utc(),
            app_version=self.app_version,
            events=self.engine.events(),
            memories=self.memory.list(),
            memory_tombstones=self.memory.tombstones(),
            memory_component=self.memory.export(),
            appraisals=self.affect.list(),
            schedule=self.schedule.list(),
            scenes=self.scenes.list(),
            world_days=world().days() if world else [],
            settings=self._public_settings(),
            model_usage=(self.usage_meter.summary() if self.usage_meter else None),
            turn_metrics=rows["turn_metrics"],
            telemetry=self.telemetry.summary(),
            sns=self.sns.export(),
        )

    def _c_data_wipe(self, request):
        """CTRL-07: 전부 지운다. 저장소를 파기하고 빈 저장소로 다시 연다."""
        if request["confirm"] != "DELETE_ALL":
            return _rejected("confirmation_required")
        if self.engine.open_sessions():
            return _rejected("session_active")      # 앱이 먼저 세션을 끝낸다(E9)
        self.memory.wipe()
        self.memory.close()
        self._storage.close()
        self._storage.destroy()
        self.chat_photos.clear()
        self._pp.clear()
        self._drafts.clear()
        # 캐릭터가 여럿이면 사용 기록은 공용이라 남긴다. 모두 지우기(shared.wipe)가 지운다.
        if self.shared is None and hasattr(self.usage_meter, "wipe"):
            self.usage_meter.wipe()
        if self.on_wipe is not None:
            self.on_wipe()
        self._open()
        self._publish({"type": "history.reset"})
        return _response("data.wiped")
