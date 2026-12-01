"""로컬 HTTP 서버(표준 라이브러리). 127.0.0.1에만 묶는다.

- POST /v1/conversation : 대화 계약 v1 요청 하나 → 응답 하나
- POST /v1/control      : 제어 API(설정·기억 통제·데이터 관리·관측)
- GET  /v1/health       : 상태
- GET  /                : 검증용 최소 화면(M2 GUI가 아님)

배경 작업자가 대기 중인 턴을 처리하고 주기적으로 먼저 말 걸기 정책을 확인한다.
창(브라우저)이 닫혀 있어도 서버가 실행 중이면 먼저 온 메시지가 로그에 남는다.
운영 기록에는 메서드·경로·상태 코드만 남긴다(NFR-07).
"""

import json
import logging
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_BODY = 1_000_000
log = logging.getLogger("companion_engine.server")

PAGE = """<!doctype html><html lang="ko"><meta charset="utf-8">
<title>컴패니언 엔진 검증 화면</title>
<style>body{font:15px sans-serif;max-width:720px;margin:2em auto}
#log div{margin:.3em 0}.user{text-align:right}.sys{color:#888;font-size:13px}</style>
<p class="sys">M1 검증용 최소 화면입니다. 모델이 연결되지 않았으면 답변은 실패로 표시됩니다.</p>
<div id="log"></div>
<form id="f"><input id="t" style="width:80%" autocomplete="off"><button>보내기</button></form>
<script>
let cursor=0;const seen=new Set();
async function call(body){const r=await fetch('/v1/conversation',{method:'POST',
 headers:{'Content-Type':'application/json'},body:JSON.stringify({v:1,...body})});return r.json()}
function show(cls,text){const d=document.createElement('div');d.className=cls;d.textContent=text;
 document.getElementById('log').appendChild(d)}
async function poll(){try{const p=await call({type:'events.read',after_seq:cursor});
 if(p.type==='events.page'){for(const e of p.events){if(seen.has(e.seq))continue;seen.add(e.seq);
  if(e.type==='input.accepted')show('user',e.text??'(삭제됨)');
  else if(e.type==='reply.completed')show('bot',e.text??'(삭제됨)');
  else if(e.type==='proactive.sent')show('bot','[먼저 온 말] '+(e.text??'(삭제됨)'));
  else if(e.type==='turn.failed')show('sys','응답 실패: '+e.code);}
  cursor=p.last_seq}else if(p.code==='cursor_ahead'){cursor=0;seen.clear();
  document.getElementById('log').innerHTML=''}}catch(e){}setTimeout(poll,1000)}
document.getElementById('f').onsubmit=async ev=>{ev.preventDefault();const t=document.getElementById('t');
 if(!t.value.trim())return;const text=t.value;t.value='';
 await call({type:'input.submit',message_id:crypto.randomUUID(),text})};
poll();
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

    def do_GET(self):
        if self.path == "/":
            self._send(200, PAGE.encode("utf-8"), "text/html; charset=utf-8")
        elif self.path == "/v1/health":
            self._send(200, {"ok": True,
                             "config_version": self.server.companion.config_version})
        else:
            self._send(404, {"v": 1, "type": "rejected", "code": "not_found"})

    def do_POST(self):
        routes = {"/v1/conversation": self.server.companion.handle,
                  "/v1/control": self.server.companion.control}
        route = routes.get(self.path)
        if route is None:
            return self._send(404, {"v": 1, "type": "rejected", "code": "not_found"})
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
        except Exception:  # noqa: BLE001 - 저장 실패 등: 결과 불명, 클라이언트는 재전송
            log.warning("request failed")
            return self._send(503, {"v": 1, "type": "error", "code": "unavailable"})
        status = 200 if response.get("type") != "rejected" else 400
        self._send(status, response)
        if self.path == "/v1/conversation":
            self.server.wake.set()


class CompanionServer:
    def __init__(self, companion, *, host="127.0.0.1", port=8765, tick_seconds=30.0):
        if host not in ("127.0.0.1", "localhost", "::1"):
            raise ValueError("local loopback only")
        self.companion = companion
        self.httpd = ThreadingHTTPServer((host, port), _Handler)
        self.httpd.companion = companion
        self.httpd.wake = threading.Event()
        self.tick_seconds = tick_seconds
        self._stop = threading.Event()
        self._threads = []

    @property
    def address(self):
        host, port = self.httpd.server_address[:2]
        return f"http://{host}:{port}"

    def _work(self):
        next_tick = 0.0
        while not self._stop.is_set():
            try:
                while self.companion.process_next_turn() is not None:
                    pass
                if time.monotonic() >= next_tick:
                    self.companion.tick()
                    next_tick = time.monotonic() + self.tick_seconds
            except Exception:  # noqa: BLE001 - 작업자는 멈추지 않는다.
                log.warning("worker iteration failed")
            self.httpd.wake.wait(0.5)
            self.httpd.wake.clear()

    def start(self):
        for target in (self.httpd.serve_forever, self._work):
            thread = threading.Thread(target=target, daemon=True)
            thread.start()
            self._threads.append(thread)

    def stop(self):
        self._stop.set()
        self.httpd.wake.set()
        self.httpd.shutdown()
        self.httpd.server_close()
        for thread in self._threads:
            thread.join(timeout=5)
