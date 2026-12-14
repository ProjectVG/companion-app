"""전송 계층이 쓰는 공개 스트림 계약. 소켓 없이 프로세스 안에서 호출할 수 있다.

HTTP/SSE 어댑터(server.py)는 Last-Event-ID 파싱, SSE 프레이밍, keepalive, 라우팅만 한다.
커서·epoch 초기화(reset)·지난 시도의 초안 걸러내기·휘발성 큐 제한은 EventStream이 맡으므로
어댑터는 lock·epoch·engine을 직접 참조하지 않는다.

next(timeout)의 반환값:
- ("events", page, last_seq) : 확정 이벤트 페이지. last_seq가 새 커서다.
- ("delta", payload)         : 진행 중인 답변 초안(휘발성).
- ("reset", None)            : 클라이언트 사본을 비우고 처음부터 다시 읽어야 한다.
- ("presence", payload)      : 캐릭터의 지금 상태(휘발성, 로그에 없음).
- None                       : 보낼 것이 없다(keepalive 시점).

불변 조건: 페이지 읽기와 epoch 확인은 한 lock 구간에서 한다(source가 보장). 소켓 쓰기는
호출자가 lock 밖에서 한다.
"""

import queue
from collections import deque


class EventStream:
    def __init__(self, source, after_seq=0):
        """source는 subscribe/unsubscribe/read_stream_page/delta_is_current를 가진다."""
        self._source = source
        self._cursor = after_seq
        self._seen_epoch = None
        self._ready = deque()
        self._closed = False
        self._channel = source.subscribe()

    @property
    def cursor(self):
        return self._cursor

    def next(self, timeout=0.2):
        while True:
            if not self._ready:
                self._poll()
            if self._ready:
                return self._ready.popleft()
            try:
                update = self._channel.get(timeout=timeout)
            except queue.Empty:
                return None
            if update.get("type") == "presence":
                return ("presence", update)
            if (update.get("type") == "reply.delta"
                    and self._source.delta_is_current(update)):
                # 밑줄로 시작하는 키는 내부 정보다. SSE v1 페이로드에는 싣지 않는다.
                return ("delta", {k: v for k, v in update.items() if not k.startswith("_")})
            # 지난 시도·지난 epoch의 초안이나 초안이 아닌 알림은 걸러내고 다시 읽는다.

    def _poll(self):
        read = self._source.read_stream_page(self._cursor, self._seen_epoch)
        self._seen_epoch = read["epoch"]
        if read["reset"]:
            self._cursor = 0
            self._ready.append(("reset", None))
        page = read["page"]
        if page.get("code") == "cursor_ahead":
            self._cursor = 0
            self._ready.append(("reset", None))
            return
        if page.get("events"):
            self._cursor = page["last_seq"]
            self._ready.append(("events", page, self._cursor))

    def close(self):
        if not self._closed:
            self._closed = True
            self._source.unsubscribe(self._channel)
