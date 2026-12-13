"""기본 구현 조립. runtime은 구체 구현(SQLite 저장소, 기본 알고리즘)을 이 모듈로만 가져온다.

교체하려면 Companion의 kw 인자(storage_factory, emotion_model, relationship_model,
proactive_policy, context_assembler, turn_stages, reply_stages)에 다른 구현을 넣는다.
"""

from .affect import DefaultEmotion, DefaultRelationship
from .pipeline import Algorithms, DefaultAssembler
from .proactive import DEFAULT_POLICY, DefaultPolicy
from .storage import SqliteStorage

DEFAULT_TYPES = (DefaultEmotion, DefaultRelationship, DefaultPolicy, DefaultAssembler)


def open_storage(db_path):
    """기본 저장소: SQLite 파일 하나."""
    return SqliteStorage.open(db_path)


def build_algorithms(*, emotion=None, relationship=None, assembler=None):
    """주지 않은 자리는 기본 구현으로 채운 알고리즘 묶음."""
    return Algorithms(
        emotion=DefaultEmotion() if emotion is None else emotion,
        relationship=DefaultRelationship() if relationship is None else relationship,
        assembler=DefaultAssembler() if assembler is None else assembler)


def build_policy(policy=None):
    return DEFAULT_POLICY if policy is None else policy


def replaced_names(*parts):
    """기본 구현이 아닌 부품의 이름. config_version 꼬리표에 쓴다."""
    return [getattr(part, "name", type(part).__name__)
            for part in parts if type(part) not in DEFAULT_TYPES]
