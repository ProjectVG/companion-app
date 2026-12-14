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
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

from . import affect as affect_model
from . import defaults, pipeline
from .character import default_character
from .conversation import ConversationEngine, _rejected, _response
from .coordination import SessionGate
from .memory import MemoryRuleError
from .pipeline import (MAX_ANALYSIS_RETRIES, ContextDeps, PostprocessDeps,  # noqa: F401
                       PostprocessState)
from .ports import (Analyzer, ExtensionError, Reply, Responder,  # noqa: F401
                    ResponderError, UsageMeter)
from .proactive import (DEFAULT_SETTINGS, TRANSCRIPT_WINDOW, WEEKDAYS_KO,  # noqa: F401
                        PlannedProactive, ProactiveNow, SettingsError,
                        build_proactive_context, decide, still_valid,
                        validate_settings)
from .response import default_prompt, split_messages
from .service import EventStream
from .telemetry import RATING_LABELS

APP_VERSION = "0.1.0-dev"
log = logging.getLogger("companion_engine.runtime")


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
        texts = [e["text"] for e in context["inputs"]["carried_over"]
                 + context["inputs"]["reply_to"]]
        return Reply("[모의 응답] 받은 말: " + " / ".join(texts), {"cost": 0})


def _local_now():
    return datetime.now().astimezone()


class Companion:
    def __init__(self, db_path, *, responder: Responder | None = None, analyzer: Analyzer | None = None, character=None,
                 clock=_local_now, app_version=APP_VERSION, memory_factory=None, usage_meter: UsageMeter | None = None,
                 storage_factory=None, emotion_model=None, relationship_model=None,
                 proactive_policy=None, context_assembler=None, turn_stages=(), reply_stages=()):
        """memory_factory(clock) -> MemoryBackend, storage_factory(db_path) -> CompanionStorage.

        둘 다 주지 않으면 SQLite 파일 하나에 기본 기억(NativeMemory)을 둔다.
        emotion_model·relationship_model·proactive_policy·context_assembler는 알고리즘 교체 자리
        (기본 구현은 defaults.py)이고, turn_stages(context -> dict)와 reply_stages(Reply, context
        -> Reply)는 순서가 있는 사용자 단계다. 모두 기본값이면 지금과 같게 동작한다.
        """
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
        self.character = character or default_character()
        self._now = clock
        self.app_version = app_version
        self.gate = SessionGate()
        self._subscribers = set()
        self._pp = PostprocessState()
        self._read_pool = ThreadPoolExecutor(max_workers=3, thread_name_prefix="context")
        self._analysis_worker_lock = threading.Lock()
        self._warmup_done = threading.Event()   # 예열이 없으면 처음부터 끝난 상태다.
        self._warmup_done.set()
        self._memory_ready = True
        self._open()

    # 구성

    def _utc(self):
        return self._now().astimezone(timezone.utc).isoformat()

    def _open(self):
        self.gate.reset_epoch()
        self._storage = self._storage_factory(self.db_path)
        # 시작 순서: 실행 중이던 후처리를 되돌린 뒤 엔진을 만든다(실행 중 턴은 interrupted).
        self._storage.jobs_recover()
        self.memory = (self.memory_factory(self._utc) if self.memory_factory
                       else self._storage.native_memory(self._utc))
        self.affect = self._storage.affect(self._utc)
        self.schedule = self._storage.schedule(self._utc)
        self.scenes = self._storage.scenes(self._utc)
        self.telemetry = self._storage.telemetry(
            lambda: self._settings("telemetry")["enabled"],
            app_version=self.app_version, config_version=self.config_version)
        self.engine = ConversationEngine(
            store=self._storage.events, clock=self._utc,
            proactive_enabled=self._settings("proactive")["enabled"])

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

    def _settings(self, key):
        stored = self._storage.settings_get(key) or {}
        defaults = DEFAULT_SETTINGS if key == "proactive" else {"enabled": False}
        return {**defaults, **stored}

    def _day(self):
        return self._now().date().isoformat()

    # 대화 계약 경계

    def handle(self, request):
        with self.gate.lock:
            last_text = next((e for e in reversed(self.engine.events())
                              if e["type"] in ("input.accepted", "proactive.sent",
                                               "reply.completed")), None)
            response = self.engine.handle(request)
            if response.get("type") == "input.receipt" and response["status"] == "accepted":
                if last_text and last_text["type"] == "proactive.sent":
                    self.telemetry.record("proactive.replied", day=self._day())
            if response.get("type") == "retry.receipt" and response["status"] == "accepted":
                self.telemetry.record("turn.retried", day=self._day())
            return response

    # 전송 계약: 소켓 없이 쓰는 공개 스트림과 상태

    def health(self):
        with self.gate.lock:
            epoch = self.gate.epoch
        return {"ok": True, "config_version": self.config_version,
                "memory_ready": self._memory_ready, "session_epoch": epoch}

    def wait_ready(self, timeout=None):
        """예열이 끝날 때까지(성공·실패 모두) 기다린다. 시한 안에 끝나면 True."""
        return self._warmup_done.wait(timeout)

    def start_warmup(self, load):
        """검색 모델 같은 느린 준비를 백그라운드로 실행한다. 첫 턴은 끝날 때까지 기다린다.

        실패하면 memory_ready는 False로 남고 턴은 그대로 진행한다(백엔드의 대체 검색).
        """
        self._memory_ready = False
        self._warmup_done.clear()

        def run():
            try:
                load()
                self._memory_ready = True
            except Exception as error:  # noqa: BLE001
                log.warning("memory warmup failed (%s)", type(error).__name__)
            finally:
                self._warmup_done.set()

        threading.Thread(target=run, daemon=True, name="warmup").start()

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
                           proactive_settings=lambda: self._settings("proactive"))

    def _postprocess_deps(self):
        return PostprocessDeps(gate=self.gate, storage=self._storage, engine=self.engine,
                               memory=self.memory, analyzer=self.analyzer,
                               affect=self.affect, schedule=self.schedule,
                               scenes=self.scenes, telemetry=self.telemetry,
                               character=self.character, now=self._now)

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
        postprocess = pipeline.needs_postprocess(self.analyzer, memory)
        details = {}
        context = None
        post_context = None
        crisis = False
        outcome = pipeline.Generation()
        try:
            prepared = pipeline.prepare_context(context_deps, turn, details=details,
                                                algorithms=self._algorithms)
            prepared["session_epoch"] = epoch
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
                if engine.is_running(turn["turn_id"], turn["attempt"]):
                    self._publish({"type": "reply.delta", "turn_id": turn["turn_id"],
                                   "attempt": turn["attempt"], "session_epoch": epoch,
                                   "_memory_revision": gate.revision,
                                   "messages": self._partial_messages(partial)})
                return True

        if context is not None:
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
            if epoch != gate.epoch:
                return {"turn_id": turn["turn_id"], "outcome": "discarded"}
            if (stale_memory or gate.revision != started.revision) and not outcome.failure:
                # 기억이 바뀌어 옛 맥락이 된 응답은 확정·후처리하지 않고 재시도하게 한다.
                outcome = pipeline.Generation(
                    failure=("interrupted", True), usage=outcome.usage,
                    first_delta=outcome.first_delta)
            applied = pipeline.commit_turn(storage, engine, turn, outcome,
                                           postprocess=postprocess)
            if applied and postprocess and not outcome.failure:
                self._pp.contexts[(turn["turn_id"], turn["attempt"])] = post_context
            if not applied:
                return {"turn_id": turn["turn_id"], "outcome": "discarded"}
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

    @staticmethod
    def _partial_messages(text):
        # 확정 분리와 같은 구현. 빈 조각·도착 중인 태그 접두사는 숨긴다.
        return split_messages(text, partial=True)

    @staticmethod
    def _model_timings(usage):
        return pipeline.model_timings(usage)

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
            candidates = self.schedule.list() + memory_candidates
            used_triggers = {event.get("trigger", {}).get("id") for event in self.engine.events()
                             if event["type"] == "proactive.sent"}
            candidates = [item for item in candidates
                          if f"{item['kind']}:{item['id']}" not in used_triggers]
            trigger, reason = decide(self._now(), settings, events=self.engine.events(),
                                     schedule=candidates, policy=self._proactive_policy)
            if trigger is None:
                return {"sent": False, "reason": reason}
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
            sent = self.engine.send_proactive(trigger["id"], trigger["kind"], text)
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
    }

    def control(self, request):
        if not isinstance(request, dict):
            return _rejected("invalid_request")
        if type(request.get("v")) is not int or request["v"] != 1:
            return _rejected("unsupported_version")
        request_type = request.get("type")
        expected = self._CONTROL_FIELDS.get(request_type) if isinstance(
            request_type, str) else None
        if expected is None or set(request) != expected | {"v", "type"}:
            return _rejected("invalid_request")
        # 잠금 순서는 항상 memory_lock → lock이다. 기억 잠금 대기 중에는 전역 lock을
        # 잡지 않아 이벤트 읽기·사용자 입력이 막히지 않는다. 백엔드와 무관하게 같다.
        if request_type.startswith(("memory.", "data.")):
            with self.gate.memory_lock:
                with self.gate.lock:
                    return self._control_locked(request_type, request)
        with self.gate.lock:
            return self._control_locked(request_type, request)

    def _control_locked(self, request_type, request):
        try:
            response = getattr(self, "_c_" + request_type.replace(".", "_"))(request)
        except (MemoryRuleError, SettingsError) as error:
            return _rejected(error.code)
        # 성공한 기억 변경만 revision을 올린다. 거부·실패한 요청은 진행 중 후처리를 건드리지 않는다.
        if (request_type in ("memory.correct", "memory.archive", "memory.restore",
                             "memory.delete", "data.wipe")
                and response.get("type") != "rejected"):
            self.gate.bump_revision()
        return response

    def _c_settings_get(self, _):
        return _response("settings.state", proactive=self._settings("proactive"),
                         telemetry=self._settings("telemetry"))

    def _c_settings_update(self, request):
        changes = request["changes"]
        if not isinstance(changes, dict) or not changes or not set(changes) <= {
                "proactive", "telemetry"}:
            return _rejected("invalid_request")
        new = {}
        if "proactive" in changes:
            new["proactive"] = validate_settings(self._settings("proactive"),
                                                 changes["proactive"])
        if "telemetry" in changes:
            t = changes["telemetry"]
            if not isinstance(t, dict) or set(t) != {"enabled"} or type(
                    t["enabled"]) is not bool:
                return _rejected("invalid_value")
            new["telemetry"] = t
        self._storage.settings_put(new)
        self.engine.proactive_enabled = self._settings("proactive")["enabled"]
        return self._c_settings_get(request)

    def _c_memory_list(self, _):
        return _response("memory.list", memories=self.memory.list(),
                         deleted_count=len(self.memory.tombstones()))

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
                        if self.engine.redact(seq):
                            redacted.append(seq)
        except BaseException:
            # 롤백됐으면 인메모리 로그도 저장소 기준으로 되돌린다.
            self.engine.reload()
            raise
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

    def _c_state_get(self, _):
        try:
            state = affect_model.compute_state(
                self._algorithms.emotion, self._algorithms.relationship,
                self.affect.list(), self._utc(), self.character)
        except ExtensionError:
            return _rejected("internal_error")
        return _response("state", affect=state, scenes=self.scenes.list(),
                         schedule=self.schedule.list(),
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
            settings={"proactive": self._settings("proactive"),
                      "telemetry": self._settings("telemetry")},
            model_usage=(self.usage_meter.summary() if self.usage_meter else None),
            turn_metrics=rows["turn_metrics"],
            telemetry=self.telemetry.summary(),
        )

    def _c_data_wipe(self, request):
        """CTRL-07: 전부 지운다. 저장소를 파기하고 빈 저장소로 다시 연다."""
        if request["confirm"] != "DELETE_ALL":
            return _rejected("confirmation_required")
        self.memory.wipe()
        self.memory.close()
        self._storage.close()
        self._storage.destroy()
        self._pp.clear()
        self._open()
        self._publish({"type": "history.reset"})
        return _response("data.wiped")
