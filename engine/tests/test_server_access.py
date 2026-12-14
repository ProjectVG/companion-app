"""로컬 서버의 요청 검사(Host·Origin·Content-Type·토큰). 임시 데이터와 루프백만 쓴다."""
import json
import shutil
import tempfile
import unittest
from contextlib import redirect_stdout
from http.client import HTTPConnection
from io import StringIO
from pathlib import Path
from unittest.mock import patch

import support  # noqa: F401 - src 경로를 잡는다.
from companion_engine import __main__ as cli
from companion_engine.runtime import Companion, EchoResponder
from companion_engine.server import CompanionServer

TOKEN = "test-token-not-real"
WIPE = {"v": 1, "type": "data.wipe", "confirm": "DELETE_ALL"}
EXPORT = {"v": 1, "type": "data.export"}
SUBMIT = {"v": 1, "type": "input.submit", "message_id": "m-access-1", "text": "안녕"}


class ServerCase(unittest.TestCase):
    token = None

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="access-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.app = Companion(self.tmp / "companion.sqlite3", responder=EchoResponder())
        self.addCleanup(self.app.close)
        self.server = CompanionServer(self.app, port=0, tick_seconds=3600, token=self.token)
        self.server.start()
        self.addCleanup(self.server.stop)
        self.port = self.server.httpd.server_address[1]
        self.host = f"127.0.0.1:{self.port}"

    def request(self, method, path, body=None, headers=None, *, host=None):
        """headers는 보낸 그대로 전송한다. host=""이면 Host를 보내지 않는다."""
        connection = HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            connection.putrequest(method, path, skip_host=True, skip_accept_encoding=True)
            if host != "":
                connection.putheader("Host", host or self.host)
            data = None if body is None else json.dumps(body).encode("utf-8")
            if data is not None:
                connection.putheader("Content-Length", str(len(data)))
            for name, value in (headers or {}).items():
                connection.putheader(name, value)
            connection.endheaders(data)
            response = connection.getresponse()
            if response.headers.get_content_type() == "text/event-stream":
                return response.status, b""
            return response.status, response.read()
        finally:
            connection.close()

    def post(self, body, headers=None, *, path="/v1/control", host=None,
             content_type="application/json"):
        headers = dict(headers or {})
        if content_type is not None:
            headers["Content-Type"] = content_type
        status, raw = self.request("POST", path, body, headers, host=host)
        return status, json.loads(raw)

    def submitted(self):
        return [e for e in self.app.engine.events() if e["type"] == "input.accepted"]


class AccessTest(ServerCase):
    def assert_refused(self, result, status, code):
        self.assertEqual((result[0], result[1]["code"]), (status, code))

    def test_normal_requests_pass(self):
        status, body = self.post(SUBMIT, path="/v1/conversation",
                                 content_type="application/json; charset=utf-8")
        self.assertEqual(status, 200, body)
        self.assertEqual(self.request("GET", "/v1/health")[0], 200)
        self.assertEqual(self.request("GET", "/")[0], 200)

    def test_loopback_host_names(self):
        for host in (self.host, f"localhost:{self.port}", "LocalHost", f"[::1]:{self.port}"):
            self.assertEqual(self.request("GET", "/v1/health", host=host)[0], 200, host)

    def test_other_hosts_are_refused_for_get_and_post(self):
        for host in ("evil.example", f"evil.example:{self.port}", "127.0.0.1.evil.example",
                     "localhost.evil.example", "0.0.0.0", "192.168.0.10", "127.0.0.1:x", ""):
            self.assert_refused(self.post(EXPORT, host=host), 403, "forbidden_host")
            for path in ("/", "/v1/health", "/v1/metrics", "/v1/events?after_seq=0"):
                self.assertEqual(self.request("GET", path, host=host)[0], 403, (host, path))

    def test_cross_origin_is_refused_and_nothing_is_wiped(self):
        self.post(SUBMIT, path="/v1/conversation")
        for origin in ("http://evil.example", "null", "http://127.0.0.1:1",
                       f"https://{self.host}", f"http://localhost:{self.port}"):
            for body in (WIPE, EXPORT):
                self.assert_refused(self.post(body, {"Origin": origin}), 403, "forbidden_origin")
            self.assertEqual(self.request("GET", "/v1/events", headers={"Origin": origin})[0],
                             403, origin)
        self.assertEqual(len(self.submitted()), 1)

    def test_same_origin_verification_page_is_allowed(self):
        for host in (self.host, f"localhost:{self.port}"):
            status, _ = self.post(EXPORT, {"Origin": "http://" + host}, host=host)
            self.assertEqual(status, 200, host)

    def test_only_json_posts_are_accepted(self):
        self.post(SUBMIT, path="/v1/conversation")
        for content_type in ("text/plain", "text/plain;charset=UTF-8", None,
                             "application/x-www-form-urlencoded", "multipart/form-data"):
            for body in (WIPE, EXPORT):
                self.assert_refused(self.post(body, content_type=content_type),
                                    415, "unsupported_media_type")
        self.assertEqual(len(self.submitted()), 1)


class TokenTest(ServerCase):
    token = TOKEN

    def test_requests_without_the_token_are_refused(self):
        for headers in ({}, {"Authorization": "Bearer wrong"}, {"Authorization": TOKEN},
                        {"Authorization": "Basic " + TOKEN}, {"Authorization": "Bearer "}):
            status, body = self.post(EXPORT, headers)
            self.assertEqual((status, body["code"]), (401, "unauthorized"), headers)
            self.assertEqual(self.post(SUBMIT, headers, path="/v1/conversation")[0], 401)
            for path in ("/", "/v1/health", "/v1/metrics", "/v1/events?after_seq=0"):
                self.assertEqual(self.request("GET", path, headers=headers)[0], 401, path)
        self.assertEqual(self.submitted(), [])

    def test_token_grants_the_api_but_not_the_verification_page(self):
        headers = {"Authorization": "Bearer " + TOKEN}
        self.assertEqual(self.post(EXPORT, headers)[0], 200)
        self.assertEqual(self.request("GET", "/v1/health", headers=headers)[0], 200)
        self.assertEqual(self.request("GET", "/v1/events", headers=headers)[0], 200)
        self.assertEqual(self.request("GET", "/", headers=headers)[0], 404)

    def test_token_does_not_replace_the_other_checks(self):
        headers = {"Authorization": "Bearer " + TOKEN, "Origin": "http://evil.example"}
        self.assertEqual(self.post(EXPORT, headers)[0], 403)


class CommandLineTokenTest(unittest.TestCase):
    def test_token_comes_from_the_environment(self):
        for value, expected in ((TOKEN, TOKEN), ("", None)):
            with tempfile.TemporaryDirectory() as directory, \
                    patch.dict("os.environ", {"COMPANION_TOKEN": value}), \
                    patch.object(cli, "CompanionServer") as server, \
                    patch.object(cli.time, "sleep", side_effect=KeyboardInterrupt), \
                    redirect_stdout(StringIO()) as output:
                server.return_value.address = "http://127.0.0.1:0"
                cli.main(["serve", "--data-dir", directory])
            self.assertEqual(server.call_args.kwargs["token"], expected)
            self.assertNotIn(TOKEN, output.getvalue())


if __name__ == "__main__":
    unittest.main()
