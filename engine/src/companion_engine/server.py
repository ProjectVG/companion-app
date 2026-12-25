"""로컬 HTTP 서버(표준 라이브러리). 127.0.0.1에만 묶는다.

캐릭터마다(docs/desktop/design/characters.md 2.3절), <base> = /v1/characters/<id>
- POST <base>/conversation : 대화 계약 v1 요청 하나 → 응답 하나
- POST <base>/control      : 제어 API(설정·기억 통제·데이터 관리·관측)
- GET  <base>/events       : 확정 이벤트·휘발성 초안 SSE
- GET  <base>/metrics      : 원문 없는 최근 지연 지표
- GET  <base>/health       : 그 캐릭터의 상태(session_epoch)
공용
- POST /v1/roster          : 친구 목록·만들기·지우기·공용 설정
- GET  /v1/health          : 엔진 상태
CompanionServer(companion)으로 한 명만 띄우면 예전 주소(/v1/conversation 등)도 받는다(시험·검증 화면).
- GET  /                   : 검증용 최소 화면(M2 GUI가 아님). 토큰을 쓰면 끈다.

루프백에 묶어도 사용자가 연 웹페이지는 이 주소로 요청을 보낼 수 있으므로 모든 GET·POST를
검사한다. Host는 루프백 이름이어야 하고(DNS 리바인딩), Origin이 있으면 같은 출처여야 하며,
POST 본문은 application/json만 받는다(사전 요청 없는 교차 출처 POST 차단). token을 주면
Authorization: Bearer가 일치해야 한다.

캐릭터마다 배경 작업자(답하기, 분석)가 하나씩 있다. 대기 중인 턴을 처리하고 주기적으로 먼저 말 걸기 정책을 확인한다.
창(브라우저)이 닫혀 있어도 서버가 실행 중이면 먼저 온 메시지가 로그에 남는다.
운영 기록에는 메서드·경로·상태 코드만 남긴다(NFR-07).
"""

import hmac
import json
import logging
import re
import threading
import time
from urllib.parse import urlsplit, parse_qs
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .roster import Roster, SingleRoster

MAX_BODY = 1_000_000
ANALYSIS_POLL = 0.5     # 답이 확정되면 바로 깨우므로, 이 간격은 다시 대기한 작업만 본다.
_CHARACTER_PATH = re.compile(r"/v1/characters/([a-z0-9-]{1,40})/([a-z]+)")
_LEGACY_PATHS = {f"/v1/{name}": name for name in ("conversation", "control", "events", "metrics")}
_LOOPBACK_HOST = re.compile(r"(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?", re.IGNORECASE)
log = logging.getLogger("companion_engine.server")

PAGE = """<!doctype html><html lang="ko"><meta charset="utf-8">
<title>컴패니언 엔진 검증 화면</title>
<style>body{font:15px sans-serif;max-width:720px;margin:2em auto}
#log div{margin:.3em 0}.user{text-align:right}.sys{color:#888;font-size:13px}</style>
<p class="sys">M1 검증용 최소 화면입니다. 모델이 연결되지 않았으면 답변은 실패로 표시됩니다.</p>
<div id="log"></div>
<form id="f"><input id="t" style="width:80%" autocomplete="off"><button>보내기</button></form>
<script>
let cursor=0;const seen=new Set(),partial=new Map(),finished=new Set();
async function call(body){const r=await fetch('/v1/conversation',{method:'POST',
 headers:{'Content-Type':'application/json'},body:JSON.stringify({v:1,...body})});return r.json()}
function show(cls,text){const d=document.createElement('div');d.className=cls;d.textContent=text;
 document.getElementById('log').appendChild(d);return d}
function key(e){return e.turn_id+':'+e.attempt}
function removePartial(k){for(const d of partial.get(k)||[])d.remove();partial.delete(k)}
function apply(e){if(seen.has(e.seq))return;seen.add(e.seq);cursor=e.seq;
 if(e.type==='input.accepted'){const d=show('user',e.text??'(삭제됨)');d.dataset.seq=e.seq}
 else if(e.type==='reply.completed'){const k=key(e);finished.add(k);removePartial(k);
  for(const m of e.messages||[{text:e.text}]){const d=show('bot',e.redacted?'(삭제됨)':m.text);d.dataset.seq=e.seq}}
 else if(e.type==='proactive.sent'){const d=show('bot','[먼저 온 말] '+(e.text??'(삭제됨)'));d.dataset.seq=e.seq}
 else if(e.type==='turn.failed'){const k=key(e);finished.add(k);removePartial(k);show('sys','응답 실패: '+e.code)}
 else if(e.type==='history.redacted'){for(const d of document.querySelectorAll('[data-seq="'+e.target_seq+'"]'))d.textContent='(삭제됨)'}}
function reset(){cursor=0;seen.clear();partial.clear();finished.clear();document.getElementById('log').replaceChildren()}
const source=new EventSource('/v1/events?after_seq=0');
source.addEventListener('events',ev=>{const p=JSON.parse(ev.data);for(const e of p.events)apply(e)});
source.addEventListener('reset',reset);
source.addEventListener('delta',ev=>{const e=JSON.parse(ev.data),k=key(e);if(finished.has(k))return;
 let nodes=partial.get(k)||[];while(nodes.length<e.messages.length)nodes.push(show('bot',''));
 e.messages.forEach((text,i)=>nodes[i].textContent=text);partial.set(k,nodes)});
document.getElementById('f').onsubmit=async ev=>{ev.preventDefault();const t=document.getElementById('t');
 if(!t.value.trim())return;const text=t.value;t.value='';
 await call({type:'input.submit',message_id:crypto.randomUUID(),text})};
</script></html>"""


class _Handler(BaseHTTPRequestHandler):
    server_version = "CompanionEngine/0.1"

    def log_message(self, fmt, *args):  # 기본 로그(요청 줄 전체) 대신 최소 기록
        pass

    def _send(self, status, payload, content_type="application/json; charset=utf-8"):
        body = payload if isinstance(payload, bytes) else json.dumps(
            payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        log.info("%s %s %d", self.command, self.path.split("?")[0], status)

    def _refusal(self):
        """요청을 거부할 (상태, 코드). 통과하면 None. 헤더 값은 기록하지 않는다."""
        hosts = self.headers.get_all("Host", [])
        if len(hosts) != 1 or not _LOOPBACK_HOST.fullmatch(hosts[0]):
            return 403, "forbidden_host"
        origins = self.headers.get_all("Origin", [])
        if origins and (len(origins) != 1
                        or origins[0].lower() != "http://" + hosts[0].lower()):
            return 403, "forbidden_origin"
        token = self.server.token
        if token is not None:
            scheme, _, value = self.headers.get("Authorization", "").partition(" ")
            if scheme.lower() != "bearer" or not hmac.compare_digest(
                    value.strip().encode("utf-8"), token.encode("utf-8")):
                return 401, "unauthorized"
        return None

    def _reject(self, status, code):
        # 본문을 남긴 채 닫으면 Windows에서 응답 대신 연결 재설정이 갈 수 있어 읽고 버린다.
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if 0 < length <= MAX_BODY:
            self.rfile.read(length)
        self._send(status, {"v": 1, "type": "rejected", "code": code})

    def _target(self, path):
        """(캐릭터 항목, 기능) 또는 거부 (상태, 코드)."""
        roster = self.server.roster
        match = _CHARACTER_PATH.fullmatch(path)
        if match:
            character_id, name = match.groups()
        elif roster.legacy and path in _LEGACY_PATHS:
            character_id, name = "liria", _LEGACY_PATHS[path]
        else:
            return None, (404, "not_found")
        entry = roster.get(character_id)
        if entry is None:
            return None, (404, "unknown_character")
        if entry.companion is None:
            return None, (503, "character_unavailable")
        return (entry, name), None

    def do_GET(self):
        refusal = self._refusal()
        if refusal:
            return self._reject(*refusal)
        path = urlsplit(self.path).path
        if self.path == "/" and self.server.token is None:
            return self._send(200, PAGE.encode("utf-8"), "text/html; charset=utf-8")
        if path == "/v1/health":
            return self._send(200, self.server.roster.health())
        target, refused = self._target(path)
        if refused:
            return self._send(refused[0], {"v": 1, "type": "rejected", "code": refused[1]})
        entry, name = target
        if name == "events":
            self._stream_events(entry)
        elif name == "metrics":
            self._send(200, entry.companion.pipeline_metrics())
        elif name == "health":
            self._send(200, entry.companion.health())
        else:
            self._send(404, {"v": 1, "type": "rejected", "code": "not_found"})

    def _stream_events(self, entry):
        """Last-Event-ID 파싱, SSE 프레이밍, keepalive만 한다. 커서·reset·초안 판정은
        Companion.open_stream이 돌려주는 EventStream의 책임이다."""
        query = parse_qs(urlsplit(self.path).query)
        tail = None
        try:
            last_id = self.headers.get("Last-Event-ID")
            cursor = int(last_id or query.get("after_seq", ["0"])[0])
            # 처음 연결만 tail을 쓴다. 재연결은 Last-Event-ID가 우선한다.
            if not last_id and "tail" in query:
                tail = int(query["tail"][0])
            if cursor < 0 or (tail is not None and tail < 0):
                raise ValueError()
        except ValueError:
            return self._send(400, {"type": "rejected", "code": "invalid_request"})
        stream = entry.companion.open_stream(cursor, tail=tail)  # 헤더보다 먼저 구독한다.
        def send(kind, payload, event_id=None):
            frame = (f"id: {event_id}\n" if event_id is not None else "")
            frame += "event: " + kind + "\ndata: " + json.dumps(payload, ensure_ascii=False) + "\n\n"
            self.wfile.write(frame.encode("utf-8"))
            self.wfile.flush()
        try:
            self.connection.settimeout(5)
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()
            # 지운 캐릭터의 연결은 끊는다. 다시 붙는 쪽은 새 session_epoch를 보고 처음부터 읽는다.
            while not (self.server.stopping.is_set() or entry.retired.is_set()):
                item = stream.next(timeout=0.2)
                if item is None:
                    # HTTP 소켓 단절을 감지하고 중간 프록시의 유휴 종료를 방지한다.
                    self.wfile.write(b": keepalive\n\n")
                    self.wfile.flush()
                elif item[0] == "events":
                    send("events", item[1], item[2])
                elif item[0] == "reset":
                    send("reset", {}, 0)
                elif item[0] == "delta":
                    send("delta", item[1])
                elif item[0] == "presence":
                    send("presence", item[1])
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            stream.close()

    def do_POST(self):
        refusal = self._refusal()
        if refusal:
            return self._reject(*refusal)
        entry = name = None
        if self.path == "/v1/roster" and not self.server.roster.legacy:
            route = self.server.roster.handle
        else:
            target, refused = self._target(self.path)
            if refused:
                return self._reject(*refused)
            entry, name = target
            route = {"conversation": entry.companion.handle,
                     "control": entry.companion.control}.get(name)
            if route is None:
                return self._reject(404, "not_found")
        if self.headers.get_content_type() != "application/json":
            return self._reject(415, "unsupported_media_type")
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = -1
        if not 0 < length <= MAX_BODY:
            return self._send(400, {"v": 1, "type": "rejected",
                                    "code": "invalid_request"})
        try:
            request = json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return self._send(400, {"v": 1, "type": "rejected",
                                    "code": "invalid_request"})
        try:
            response = route(request)
        except Exception as error:  # noqa: BLE001 - 저장 실패 등: 결과 불명, 클라이언트는 재전송
            log.warning("request failed (%s)", type(error).__name__)
            return self._send(503, {"v": 1, "type": "error", "code": "unavailable"})
        status = 200 if response.get("type") != "rejected" else 400
        self._send(status, response)
        if name == "conversation":
            entry.wake.set()


class CompanionServer:
    def __init__(self, companion, *, host="127.0.0.1", port=8765, tick_seconds=30.0,
                 token=None):
        """companion은 Companion 하나 또는 명단(Roster)이다."""
        if host not in ("127.0.0.1", "localhost", "::1"):
            raise ValueError("local loopback only")
        self.companion = companion
        self.roster = companion if isinstance(companion, Roster) else SingleRoster(companion)
        self.httpd = ThreadingHTTPServer((host, port), _Handler)
        self.httpd.roster = self.roster
        self.httpd.token = token or None
        if self.roster.legacy:
            self.httpd.wake = self.roster.entries()[0].wake     # 작업자를 바로 깨운다.
        self.tick_seconds = tick_seconds
        self._stop = threading.Event()
        self.httpd.stopping = self._stop
        self._threads = []
        self._lock = threading.Lock()
        self._started = False

    @property
    def address(self):
        host, port = self.httpd.server_address[:2]
        return f"http://{host}:{port}"

    def _work(self, entry):
        next_tick = 0.0
        companion = entry.companion
        while not (self._stop.is_set() or entry.retired.is_set()):
            try:
                companion.advance_world(catch_up=False)    # 답에 오늘 일이 들어가도록 먼저.
                while not (self._stop.is_set() or entry.retired.is_set()) \
                        and companion.process_next_turn() is not None:
                    entry.analysis_wake.set()
                companion.process_visit()
                companion.advance_feed()
                companion.advance_calls()          # 30초 시한은 tick 간격보다 자주 본다.
                if time.monotonic() >= next_tick:
                    companion.tick()
                    next_tick = time.monotonic() + self.tick_seconds
            except Exception:  # noqa: BLE001 - 작업자는 멈추지 않는다.
                if not entry.retired.is_set():
                    log.warning("worker iteration failed")
            entry.wake.wait(0.5)
            entry.wake.clear()

    def _analyze(self, entry):
        while not (self._stop.is_set() or entry.retired.is_set()):
            try:
                if entry.companion.process_next_analysis() is not None:
                    continue
            except Exception:
                if not entry.retired.is_set():
                    log.warning("analysis worker iteration failed")
            entry.analysis_wake.wait(ANALYSIS_POLL)
            entry.analysis_wake.clear()

    def _spawn(self, target, *args):
        thread = threading.Thread(target=target, args=args, daemon=True)
        thread.start()
        self._threads.append(thread)

    def _add(self, entry):
        if entry.companion is None:
            return
        with self._lock:
            self._spawn(self._work, entry)
            self._spawn(self._analyze, entry)

    def _removed(self, entry):
        with self._lock:
            self._threads = [thread for thread in self._threads if thread.is_alive()]

    def start(self):
        self.roster.listeners.append((self._add, self._removed))
        self._spawn(self.httpd.serve_forever)
        for entry in self.roster.entries():
            self._add(entry)

    def stop(self, join_timeout=5):
        self._stop.set()
        for entry in self.roster.entries():
            entry.wake.set()
            entry.analysis_wake.set()
        self.httpd.shutdown()
        self.httpd.server_close()
        deadline = time.monotonic() + join_timeout
        for thread in list(self._threads):
            thread.join(timeout=max(0.0, deadline - time.monotonic()))
