"""비즈니스 계층이 사용하는 공급자 독립 계약.

모델 계약(Responder·Analyzer 등) 외에, 엔진 코어가 소유하는 두 경계도 여기에 둔다.
구현은 코어 바깥(storage.py, native_memory.py, memlab_adapter.py)에 있다.
- MemoryBackend: 기억 수명·갱신과 회상(RAG). 호출자는 RecallQuery/RecallResult만 안다.
- CompanionStorage: 대화 로그 밖의 영속 상태(설정·후처리 큐·지표)와 원자 구간.
"""
from dataclasses import dataclass, field
from typing import Callable, ContextManager, Iterator, Protocol


class ResponderError(Exception):
    def __init__(self, code, retryable=True):
        super().__init__(code)
        self.code = code
        self.retryable = retryable
        # 실패 전까지 얻은 원문 없는 측정값(예: 연결 준비·첫 델타 시간).
        self.usage = {}


@dataclass
class Reply:
    text: str
    usage: dict = field(default_factory=dict)
    messages: list[str] = field(default_factory=list)


@dataclass
class ModelText:
    text: str
    usage: dict = field(default_factory=dict)


@dataclass(frozen=True)
class TextDelta:
    """공급자의 실제 증분 텍스트. 완성된 응답을 잘라 흘려보내지 않는다."""
    text: str


class StreamingTextModel(Protocol):
    """stream은 TextDelta들을 내보낸 뒤 ModelText 하나로 성공을 확정한다.

    최종 결과 없이 끝나거나 예외가 나면 부분 응답은 실패다.
    """

    def stream(self, text: str | list[dict], instruction: str) -> Iterator[TextDelta | ModelText]: ...


class TextModel(Protocol):
    name: str

    def request(self, text: str | list[dict], instruction: str) -> ModelText: ...


class Responder(Protocol):
    name: str

    def generate(self, context: dict) -> Reply: ...


class StreamingResponder(Protocol):
    """증분은 초안이며, 마지막 Reply가 턴의 전체 결과다. 실패 시 초안을 버린다."""

    name: str

    def stream(self, context: dict) -> Iterator[TextDelta | Reply]: ...


class Analyzer(Protocol):
    def analyze(self, context: dict, reply_text: str) -> dict: ...


class UsageMeter(Protocol):
    def checkpoint(self) -> object: ...
    def since(self, checkpoint: object) -> dict: ...
    def summary(self) -> dict: ...


class ExtensionError(Exception):
    """교체된 알고리즘이나 사용자 단계가 실패했다. 이름만 남기고 원문·예외 본문은 남기지 않는다."""

    def __init__(self, name):
        super().__init__(name)
        self.name = name


# 교체 가능한 알고리즘. 아래 compute/select/assemble은 read_pool·후처리 스레드에서 동시에
# 불리므로 입력을 바꾸지 않고 전역 상태를 쓰지 않는 순수 함수여야 한다.

class EmotionModel(Protocol):
    def compute(self, appraisals: list, now: str, character: dict) -> dict:
        """character_mood·user_mood·history 키를 가진 dict."""


class RelationshipModel(Protocol):
    def compute(self, appraisals: list, now: str, character: dict) -> dict:
        """relationship({trust, closeness}) 키만 가진 dict."""


class ProactivePolicy(Protocol):
    def select(self, now, settings: dict, events: list, schedule: list) -> tuple:
        """(trigger | None, reason). trigger는 {id, kind, schedule_id} 모양이다."""


class ContextAssembler(Protocol):
    def assemble(self, facts) -> dict:
        """pipeline.ContextFacts로 모델에 넘길 맥락 dict를 만든다."""


class PromptBuilder(Protocol):
    def __call__(self, context: dict) -> tuple[list[dict], str]:
        """(chat, instruction). chat은 [{role, text}] 목록이다."""


TurnStage = Callable[[dict], dict]
ReplyStage = Callable[["Reply", dict], "Reply"]


@dataclass(frozen=True)
class RecallQuery:
    """회상 요청. events는 대화 로그 스냅샷(seq 순서)이다. 백엔드는 세션·revision을 모른다."""
    text: str
    now_utc: str
    events: list = field(default_factory=list)


@dataclass
class RecallResult:
    """회상 결과. timings 키는 답변 맥락의 context_ms에 그대로 실린다(원문 없음)."""
    scene: dict | None
    resumable_scene: dict | None
    cards: list
    timings: dict = field(default_factory=dict)


class MemoryBackend(Protocol):
    """기억 수명·갱신과 회상. 구현은 runtime 잠금을 잡지 않는다.

    호출 규약: consolidate와 recall은 호출자가 memory_lock을 깊이 1로 잡은 상태에서만 부른다.
    consolidate의 model_wait는 외부 모델을 기다리는 동안 memory_lock을 양보하는 컨텍스트
    관리자 팩토리이며, 양보 뒤 상태가 바뀌었으면 StaleMemoryWork를 일으킨다.
    """

    # True면 백엔드가 대화에서 기억을 스스로 추출한다. 분석기의 memories/corrections는 버려진다.
    extracts: bool

    def prepare(self, events: list) -> None: ...
    def recall(self, query: RecallQuery) -> RecallResult: ...
    def consolidate(self, events: list,
                    model_wait: Callable[[], ContextManager]) -> list[str]: ...
    def schedule_candidates(self, now, *, quiet_end: str = "08:00") -> list[dict]: ...
    # 정정·삭제로 무효가 된 대화 이벤트 {seq: "corrected"|"deleted"}. 원문은 반환하지 않는다.
    def invalidated_sources(self) -> dict[int, str]: ...
    def add(self, *, events: list, **fields) -> dict: ...
    def correct(self, memory_id: str, new_text: str, *,
                source_seqs=(), events: list | None = None) -> dict: ...
    def set_archived(self, memory_id: str, archived: bool) -> dict: ...
    def delete(self, memory_id: str) -> list[int]: ...
    def tombstones(self) -> list: ...
    def export(self) -> dict | None: ...
    def wipe(self) -> None: ...
    def close(self) -> None: ...
    # 주의: 클래스 본문에서 `list`를 메서드로 정의하면 이후 어노테이션의 `list[...]`가 이 메서드를
    # 가리킨다. 그래서 list는 반드시 마지막에 둔다.
    def list(self) -> list[dict]: ...


class CompanionStorage(Protocol):
    """대화 로그 밖의 영속 상태. 범용 SQL은 노출하지 않는다.

    불변 조건: atomic()은 중첩 가능하며 가장 바깥 구간에서만 확정한다. destroy()는
    close() 뒤에만 부른다.
    """

    events: object  # ConversationEngine이 쓰는 이벤트 저장소(load/append/replace)

    def atomic(self) -> ContextManager: ...
    def settings_get(self, key: str) -> dict | None: ...
    def settings_put(self, items: dict) -> None: ...
    def jobs_recover(self) -> None: ...
    def jobs_enqueue(self, turn_id: str, attempt: int, reply_seq: int) -> None: ...
    def jobs_claim_next(self) -> tuple[str, int, int] | None: ...
    def jobs_requeue(self, key: tuple[str, int]) -> None: ...
    def jobs_finish(self, key: tuple[str, int], status: str) -> None: ...
    def jobs_any_running(self) -> bool: ...
    def metrics_save(self, key: tuple[str, int], body: dict) -> None: ...
    def metrics_get(self, key: tuple[str, int]) -> dict | None: ...
    def metrics_recent(self, limit: int = 100) -> list[dict]: ...
    def export_rows(self) -> dict[str, list]: ...
    def compact(self) -> None: ...
    def close(self) -> None: ...
    def destroy(self) -> None: ...
    # 도메인 저장소 접근자. 기억 수명·감정·일정·장면·관측의 저장 방식은 구현이 정한다.
    def affect(self, clock): ...
    def schedule(self, clock): ...
    def scenes(self, clock): ...
    def telemetry(self, is_enabled, *, app_version, config_version): ...
    def native_memory(self, clock) -> MemoryBackend: ...
