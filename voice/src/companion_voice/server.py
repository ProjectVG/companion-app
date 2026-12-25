"""루프백 HTTP 서버. 접근 보호는 엔진(E1)과 같다: 루프백 Host, 같은 출처 Origin, 토큰, JSON 본문.

- GET  /v1/health
- POST /v1/tts         {stream_id, text} → 프레임 조각 전송(frames.py)
- POST /v1/tts/cancel  {stream_id} 또는 {all: true}
- POST /v1/listen      {session, pcm(base64 16kHz PCM16), speaking?, headphones?, ptt?, end?} → {events}
  밖에 보내 받아 적는 듣기(OpenAI)는 기다리지 않고 {"type":"pending"}을 준다. 앱이 빈 pcm으로 다시 물어
  말한 순서대로 결과를 받는다.
- POST /v1/listen/close {session}

듣기는 설계의 WebSocket 대신 짧은 POST를 차례로 보내고 응답으로 결과를 받는다(표준 라이브러리만 쓴다).

GPU 생성은 한 번에 하나만 돌린다(CUDA 그래프와 캐시는 공유 상태다).
운영 기록에 말한 글을 남기지 않는다.
"""

import base64
import binascii
import collections
import hmac
import json
import logging
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import frames
from .listen import Listener, recognize
from .tts import SAMPLE_RATE

MAX_BODY = 8192
MAX_LISTEN_BODY = 96_000        # 앱이 모아 보내는 2초 PCM(64,000바이트)의 base64와 나머지
MAX_TEXT = 120
MAX_LISTENERS = 4
_LOOPBACK_HOST = re.compile(r"(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?", re.IGNORECASE)
_STREAM_ID = re.compile(r"[\w.:-]{1,80}")
log = logging.getLogger("companion_voice.server")


def max_bytes(text):
    """말이 끝나지 않는 체크포인트 대비: 글자 수 × 250ms + 2s."""
    return int(SAMPLE_RATE * (len(text) * 0.25 + 2.0)) * 2


class VoiceState:
    """한 서버의 상태. 로드는 밖(__main__)에서 하고 결과만 반영한다."""

    def __init__(self, tts, *, stt=None, tier="voice", free_mb=None):
        self.tts = tts
        self.stt = stt
        self.remote = ThreadPoolExecutor(max_workers=2, thread_name_prefix="stt") if stt and stt.remote else None
        self.listeners = {}
        self.listen_lock = threading.Lock()         # 듣기 상태는 한 번에 하나씩 바꾼다.
        self.spoken = collections.deque(maxlen=4)   # 에코를 가리는 데 쓴다. 기록에는 남기지 않는다.
        self.tier = tier
        self.free_mb = free_mb
        self.phase = "loading"
        self.detail = None
        self.gpu_lock = threading.Lock()
        self._cancel_lock = threading.Lock()
        self._active = set()
        self._cancelled = set()

    def health(self):
        body = {"phase": self.phase, "tier": self.tier,
                "tts": {"speaker": self.tts.speaker, "sr": SAMPLE_RATE},
                "stt": {"engine": self.stt.engine, "compute_type": self.stt.compute_type} if self.stt else None,
                "gpu": {"vram_free_mb": self.free_mb}}
        if self.detail:
            body["detail"] = self.detail
        return body

    def begin(self, stream_id):
        with self._cancel_lock:
            if stream_id in self._active:
                return False
            self._active.add(stream_id)
            return True

    def finish(self, stream_id):
        with self._cancel_lock:
            self._active.discard(stream_id)
            self._cancelled.discard(stream_id)

    def cancel(self, stream_id=None):
        with self._cancel_lock:
            targets = set(self._active) if stream_id is None else {stream_id} & self._active
            self._cancelled |= targets
            return sorted(targets)

    def cancelled(self, stream_id):
        with self._cancel_lock:
            return stream_id in self._cancelled

    def listen(self, session, pcm, **flags):
        with self.listen_lock:
            listener = self.listeners.pop(session, None) or Listener(self.stt.vad())
            self.listeners[session] = listener          # 최근에 쓴 것이 뒤로 간다.
            while len(self.listeners) > MAX_LISTENERS:
                self.listeners.pop(next(iter(self.listeners)))
            # 빈 pcm은 받아 적기 결과만 묻는 요청이다(누르고 말하기를 새로 시작하지 않는다).
            events, utterance = listener.feed(pcm, **flags) if pcm or flags.get("end") else ([], None)
            result = [{"type": "vad", "state": state} for state in events]
            if utterance:
                echo, listener.echo_possible = listener.echo_possible, False
                job = (self.stt, utterance, echo, list(self.spoken))
                if self.remote:
                    listener.pending.append(self.remote.submit(recognize, *job))
                else:
                    with self.gpu_lock:
                        result.append(recognize(*job))
            while listener.pending and listener.pending[0].done():
                result.append(listener.pending.popleft().result())
            if listener.pending:
                result.append({"type": "pending"})
        return result

    def speak(self, stream_id, text, write):
        """생성 결과를 프레임으로 write에 넘긴다. 연결이 끊기면 OSError가 올라온다."""
        sent, limit, truncated = 0, max_bytes(text), False
        self.spoken.append(text)
        with self.gpu_lock:
            stream = self.tts.stream(text)
            try:
                for chunk in stream:
                    if self.cancelled(stream_id):
                        truncated = True
                        break
                    if sent + len(chunk) > limit:
                        chunk, truncated = chunk[:limit - sent], True
                    sent += len(chunk)
                    write(frames.pcm(chunk))
                    if truncated:
                        break
            finally:
                close = getattr(stream, "close", None)
                if close:
                    close()
        write(frames.end(chars=len(text), audio_ms=sent * 500 // SAMPLE_RATE, truncated=truncated))


class _Handler(BaseHTTPRequestHandler):
    server_version = "CompanionVoice/0.1"

    def log_message(self, fmt, *args):
        pass

    def _send(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _reject(self, status, code):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        # 본문을 남긴 채 닫으면 Windows에서 응답 대신 연결 재설정이 갈 수 있다.
        if 0 < length <= MAX_LISTEN_BODY:
            self.rfile.read(length)
        self._send(status, {"code": code})

    def _guard(self):
        hosts = self.headers.get_all("Host", [])
        if len(hosts) != 1 or not _LOOPBACK_HOST.fullmatch(hosts[0]):
            return 403, "forbidden_host"
        origins = self.headers.get_all("Origin", [])
        if origins and (len(origins) != 1 or origins[0].lower() != "http://" + hosts[0].lower()):
            return 403, "forbidden_origin"
        token = self.server.token
        if token is not None:
            scheme, _, value = self.headers.get("Authorization", "").partition(" ")
            if scheme.lower() != "bearer" or not hmac.compare_digest(
                    value.strip().encode("utf-8"), token.encode("utf-8")):
                return 401, "unauthorized"
        return None

    def do_GET(self):  # noqa: N802
        refused = self._guard()
        if refused:
            return self._reject(*refused)
        if self.path != "/v1/health":
            return self._reject(404, "not_found")
        self._send(200, self.server.state.health())

    def do_POST(self):  # noqa: N802
        refused = self._guard()
        if refused:
            return self._reject(*refused)
        if self.path not in ("/v1/tts", "/v1/tts/cancel", "/v1/listen", "/v1/listen/close"):
            return self._reject(404, "not_found")
        if self.headers.get_content_type() != "application/json":
            return self._reject(415, "unsupported_media_type")
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = -1
        if not 0 < length <= (MAX_LISTEN_BODY if self.path == "/v1/listen" else MAX_BODY):
            return self._reject(400, "invalid_request")
        try:
            body = json.loads(self.rfile.read(length))
        except (ValueError, UnicodeDecodeError):
            return self._send(400, {"code": "invalid_request"})
        if not isinstance(body, dict):
            return self._send(400, {"code": "invalid_request"})
        if self.path == "/v1/tts/cancel":
            return self._cancel(body)
        if self.path == "/v1/listen":
            return self._listen(body)
        if self.path == "/v1/listen/close":
            return self._close_listen(body)
        self._tts(body)

    def _listen(self, body):
        state = self.server.state
        session, encoded = body.get("session"), body.get("pcm")
        flags = {name: body.get(name, False) for name in ("speaking", "headphones", "ptt", "end")}
        if not (set(body) <= {"session", "pcm", *flags} and isinstance(session, str)
                and _STREAM_ID.fullmatch(session) and isinstance(encoded, str)
                and all(type(value) is bool for value in flags.values())):
            return self._send(400, {"code": "invalid_request"})
        try:
            pcm = base64.b64decode(encoded, validate=True)
        except (binascii.Error, ValueError):
            return self._send(400, {"code": "invalid_request"})
        if len(pcm) % 2:
            return self._send(400, {"code": "invalid_request"})
        if state.stt is None:
            return self._send(503, {"code": "no_stt"})
        if state.phase != "ready":
            return self._send(503, {"code": "not_ready"})
        try:
            events = state.listen(session, pcm, **flags)
        except Exception as error:  # noqa: BLE001 - 들은 말은 남기지 않는다.
            log.warning("stt failed (%s)", type(error).__name__)
            return self._send(500, {"code": "stt_failed"})
        self._send(200, {"events": events})

    def _close_listen(self, body):
        session = body.get("session")
        if set(body) != {"session"} or not isinstance(session, str):
            return self._send(400, {"code": "invalid_request"})
        with self.server.state.listen_lock:
            self.server.state.listeners.pop(session, None)
        self._send(200, {"closed": True})

    def _cancel(self, body):
        state = self.server.state
        if body == {"all": True}:
            return self._send(200, {"cancelled": state.cancel()})
        stream_id = body.get("stream_id")
        if set(body) != {"stream_id"} or not isinstance(stream_id, str):
            return self._send(400, {"code": "invalid_request"})
        self._send(200, {"cancelled": state.cancel(stream_id)})

    def _tts(self, body):
        state = self.server.state
        stream_id, text = body.get("stream_id"), body.get("text")
        if not (set(body) == {"stream_id", "text"} and isinstance(stream_id, str)
                and _STREAM_ID.fullmatch(stream_id) and isinstance(text, str)
                and 0 < len(text.strip()) <= MAX_TEXT):
            return self._send(400, {"code": "invalid_request"})
        if state.phase != "ready":
            return self._send(503, {"code": "not_ready"})
        if not state.begin(stream_id):
            return self._send(409, {"code": "duplicate_stream"})
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Connection", "close")   # 길이를 모른 채 보내고 닫아서 끝을 알린다.
            self.end_headers()
            self.close_connection = True

            def write(frame):
                self.wfile.write(frame)
                self.wfile.flush()

            try:
                state.speak(stream_id, text.strip(), write)
            except OSError:
                pass   # 앱이 연결을 끊었다.
            except Exception as error:  # noqa: BLE001 - 글은 남기지 않는다.
                log.warning("tts failed (%s)", type(error).__name__)
                try:
                    write(frames.error("tts_failed"))
                except OSError:
                    pass
        finally:
            state.finish(stream_id)


class VoiceServer:
    def __init__(self, state, *, port=0, token=None):
        self.httpd = ThreadingHTTPServer(("127.0.0.1", port), _Handler)
        self.httpd.daemon_threads = True
        self.httpd.state = state
        self.httpd.token = token
        self._thread = threading.Thread(target=self.httpd.serve_forever, daemon=True, name="voice-http")

    @property
    def port(self):
        return self.httpd.server_address[1]

    def start(self):
        self._thread.start()

    def close(self):
        self.httpd.state.cancel()
        if self.httpd.state.remote:
            self.httpd.state.remote.shutdown(wait=False, cancel_futures=True)
        self.httpd.shutdown()
        self.httpd.server_close()
