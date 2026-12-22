"""서하의 세계: 일과(routine) → 지금 상태(presence), 메신저의 사람 속도(pacing), 채널(channels).

설계: docs/desktop/design/world-model.md, engine-api.md L1·L3·L4·L5.
캐릭터 파일에 life 절이 없으면 세계 기능은 꺼진다(presence 없음, 모든 채널 즉시 처리).
"""

from .pacing import Pacer, is_urgent
from .presence import presence_at
from .routine import Routine

__all__ = ["Pacer", "Routine", "is_urgent", "presence_at"]
