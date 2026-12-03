"""세션 조정 상태: 잠금·세션 epoch·기억 revision.

runtime과 파이프라인 단계는 이 객체만으로 '지금 이 작업이 아직 유효한가'를 판단한다.

- 잠금 순서는 항상 memory_lock → lock이다. 기억 백엔드는 이 잠금들을 잡지 않는다.
- epoch는 데이터 초기화(data.wipe)·종료 때 바뀐다. 이전 epoch에서 시작한 작업의 결과는 버린다.
- revision은 성공한 memory.*·data.wipe 요청에서만 lock 안에서 올린다.
"""

import threading
import uuid
from contextlib import contextmanager

from .memory_errors import StaleMemoryWork


class SessionGate:
    def __init__(self):
        self.lock = threading.RLock()
        self.memory_lock = threading.RLock()
        self.epoch = None
        self.revision = 0
        self.reset_epoch()

    def reset_epoch(self):
        """새 세션을 연다. revision도 0으로 돌아간다."""
        self.epoch = uuid.uuid4().hex
        self.revision = 0

    def invalidate(self):
        """닫힌 세션. 어떤 epoch도 현재와 같지 않다."""
        self.epoch = None

    def snapshot(self):
        with self.lock:
            return self.epoch, self.revision

    def is_current(self, epoch, revision=None):
        with self.lock:
            return epoch == self.epoch and (revision is None or revision == self.revision)

    def bump_revision(self):
        with self.lock:
            self.revision += 1

    @contextmanager
    def model_wait(self, epoch, revision):
        """호출자는 memory_lock을 한 번 획득한 상태다. 외부 모델 대기에만 양보한다."""
        self.memory_lock.release()
        try:
            yield
        finally:
            self.memory_lock.acquire()
            if epoch != self.epoch or revision != self.revision:
                raise StaleMemoryWork()
