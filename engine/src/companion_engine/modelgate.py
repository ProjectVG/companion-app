"""모델 호출이 지나는 공용 문(docs/desktop/design/characters.md 2.4절).

사용자가 기다리는 답은 동시에 2개, 뒤에서 하는 일(분석·기억 추출·먼저 말 걸기·하루 계획)은 1개다.
기다리는 답이 밀려 있으면 뒤의 일은 새로 시작하지 않는다. 답을 만드는 스레드만 foreground()로
표시하므로 모델을 부르는 코드는 자기가 어느 쪽인지 몰라도 된다.
"""

import threading
from contextlib import contextmanager

_local = threading.local()


@contextmanager
def foreground():
    """이 스레드의 모델 호출은 사용자가 기다리는 답이다."""
    before = getattr(_local, "foreground", False)
    _local.foreground = True
    try:
        yield
    finally:
        _local.foreground = before


class ModelGate:
    def __init__(self, *, waiting_slots=2, background_slots=1):
        self._limits = {True: waiting_slots, False: background_slots}
        self._running = {True: 0, False: 0}
        self._queued = 0            # 자리를 기다리는 foreground 호출
        self._changed = threading.Condition()

    @contextmanager
    def slot(self):
        first = getattr(_local, "foreground", False)
        with self._changed:
            if first:
                self._queued += 1
                try:
                    self._changed.wait_for(lambda: self._running[True] < self._limits[True])
                finally:
                    self._queued -= 1
            else:
                self._changed.wait_for(lambda: self._running[False] < self._limits[False]
                                       and not self._queued)
            self._running[first] += 1
        try:
            yield
        finally:
            with self._changed:
                self._running[first] -= 1
                self._changed.notify_all()


class GatedModel:
    """TextModel을 문 뒤에 둔다. 다른 속성(name, prices 등)은 안의 모델을 그대로 읽고 쓴다."""

    def __init__(self, model, gate):
        object.__setattr__(self, "_model", model)
        object.__setattr__(self, "_gate", gate)

    def request(self, text, instruction):
        with self._gate.slot():
            return self._model.request(text, instruction)

    def __getattr__(self, name):
        value = getattr(self._model, name)
        if name != "stream" or not callable(value):
            return value

        def stream(text, instruction):
            with self._gate.slot():
                yield from value(text, instruction)

        return stream

    def __setattr__(self, name, value):
        setattr(self._model, name, value)
