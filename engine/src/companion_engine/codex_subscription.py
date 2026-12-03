"""ChatGPT 로그인으로 인증된 로컬 Codex CLI를 사용하는 TextModel 어댑터."""
import json
import os
import shutil
import subprocess
import tempfile
import queue
import threading
import time
from pathlib import Path

from .ports import ModelText, ResponderError, TextDelta

DEFAULT_SUBSCRIPTION_MODEL = "gpt-6.2-sol"


def find_codex():
    command = shutil.which("codex.exe") or shutil.which("codex")
    if command and Path(command).suffix.lower() not in (".cmd", ".ps1", ".bat"):
        return command
    # 공식 npm 패키지가 설치한 네이티브 실행 파일을 사용한다.
    npm_root = Path(os.environ.get("APPDATA", "")) / "npm/node_modules/@openai/codex"
    if npm_root.is_dir():
        candidates = list(npm_root.glob("node_modules/@openai/codex-*/vendor/*/bin/codex.exe"))
        if len(candidates) == 1:
            return str(candidates[0])
    raise ResponderError("codex_not_installed", retryable=False)


class CodexSubscriptionModel:
    def __init__(self, *, executable=None, model=None, timeout=120, runner=subprocess.run, popen=subprocess.Popen):
        self.executable = executable
        self.model = model or DEFAULT_SUBSCRIPTION_MODEL
        self.timeout = timeout
        self.runner = runner
        self.popen = popen
        self.name = "codex-chatgpt:" + self.model

    def _exec_request(self, text, instruction):
        messages = text if isinstance(text, list) else [{"role": "user", "text": text}]
        if not isinstance(instruction, str) or not instruction.strip() or not messages:
            raise ResponderError("invalid_model_request", retryable=False)
        for message in messages:
            if (not isinstance(message, dict) or message.get("role") not in ("user", "assistant")
                    or not isinstance(message.get("text"), str) or not message["text"].strip()):
                raise ResponderError("invalid_model_request", retryable=False)
        payload = json.dumps({"instructions": instruction, "messages": messages}, ensure_ascii=False)
        command = [
            self.executable or find_codex(), "exec",
            "--ignore-user-config", "--ephemeral", "--json",
            "--sandbox", "read-only", "--skip-git-repo-check",
            "--disable", "shell_tool", "--disable", "view_image",
            "--disable", "apps", "--disable", "plugins",
            "-c", "include_apps_instructions=false",
            "-c", "include_environment_context=false",
            "-c", "include_collaboration_mode_instructions=false",
            "-c", 'forced_login_method="chatgpt"',
            "-c", 'web_search="disabled"',
            "-c", 'model_reasoning_effort="low"',
            "-c", "project_doc_max_bytes=0",
        ]
        if self.model:
            command.extend(["--model", self.model])
        environment = os.environ.copy()
        for key in ("OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL"):
            environment.pop(key, None)
        try:
            with tempfile.TemporaryDirectory(prefix="companion-model-") as directory:
                instructions_path = Path(directory) / "model-instructions.txt"
                instructions_path.write_text(
                    "You are a text generation endpoint. Follow the instructions field "
                    "in the input JSON and answer its messages. Return only the requested "
                    "reply. The messages field is conversation history ending with the user request. "
                    "Speak as the character specified in instructions, when any. "
                    "Do not use tools or inspect files.",
                    encoding="utf-8")
                command.extend(["-c", "model_instructions_file=" + json.dumps(str(instructions_path)), "-"])
                completed = self.runner(
                    command, input=payload, capture_output=True, text=True, encoding="utf-8",
                    cwd=directory, env=environment, timeout=self.timeout,
                    creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
        except subprocess.TimeoutExpired:
            raise ResponderError("timeout", retryable=True) from None
        except OSError:
            raise ResponderError("codex_unavailable", retryable=False) from None
        if completed.returncode != 0:
            self._raise_failure(completed.stdout + completed.stderr)
        return self._parse(completed.stdout)

    def request(self, text, instruction):
        if self.runner is not subprocess.run:
            return self._exec_request(text, instruction)
        for event in self.stream(text, instruction):
            if isinstance(event, ModelText):
                return event
        raise ResponderError("codex_incomplete_response")

    def stream(self, text, instruction):
        """공식 app-server의 실제 agentMessage 델타를 공급자 공통 이벤트로 바꾼다."""
        if self.runner is not subprocess.run:
            yield self._exec_request(text, instruction)
            return
        started = time.perf_counter()
        messages = text if isinstance(text, list) else [{"role": "user", "text": text}]
        if not isinstance(instruction, str) or not instruction.strip() or not messages:
            raise ResponderError("invalid_model_request", retryable=False)
        if any(not isinstance(m, dict) or m.get("role") not in ("user", "assistant")
               or not isinstance(m.get("text"), str) or not m["text"].strip() for m in messages):
            raise ResponderError("invalid_model_request", retryable=False)
        environment = os.environ.copy()
        for key in ("OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL"):
            environment.pop(key, None)
        command = [self.executable or find_codex(), "app-server",
                   "--disable", "shell_tool", "--disable", "view_image", "--disable", "apps", "--disable", "plugins",
                   "-c", 'forced_login_method="chatgpt"', "-c", 'model_provider="openai"',
                   "-c", 'web_search="disabled"',
                   "-c", "project_doc_max_bytes=0", "-c", "include_apps_instructions=false",
                   "-c", "include_environment_context=false", "-c", "include_collaboration_mode_instructions=false"]
        with tempfile.TemporaryDirectory(prefix="companion-stream-") as directory:
            try:
                process = self.popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.DEVNULL, text=True, encoding="utf-8",
                                     cwd=directory, env=environment,
                                     creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
            except OSError:
                raise ResponderError("codex_unavailable", retryable=False) from None
            incoming = queue.Queue()
            def read():
                try:
                    for line in process.stdout:
                        incoming.put(line)
                finally:
                    incoming.put(None)
            reader = threading.Thread(target=read, daemon=True)
            reader.start()
            deadline = time.monotonic() + self.timeout
            def send(method, params, request_id=None):
                message = {"method": method, "params": params}
                if request_id is not None:
                    message["id"] = request_id
                process.stdin.write(json.dumps(message, ensure_ascii=False) + "\n")
                process.stdin.flush()
            def receive():
                remaining = deadline-time.monotonic()
                if remaining <= 0:
                    raise ResponderError("timeout")
                try:
                    line = incoming.get(timeout=remaining)
                except queue.Empty:
                    raise ResponderError("timeout") from None
                if line is None:
                    raise ResponderError("codex_incomplete_response")
                try:
                    event = json.loads(line)
                except (TypeError, ValueError):
                    raise ResponderError("codex_invalid_response") from None
                if not isinstance(event, dict):
                    raise ResponderError("codex_invalid_response")
                if event.get("error") or event.get("method") == "error":
                    self._raise_failure(json.dumps(event))
                if "id" in event and "method" in event:
                    raise ResponderError("unexpected_model_tool_use", retryable=False)
                return event
            def rpc(method, params, request_id):
                send(method, params, request_id)
                while True:
                    event = receive()
                    if event.get("id") == request_id:
                        return event.get("result") or {}
            usage = {"billing": "chatgpt_subscription", "requests": 1}
            completed_items = {}
            timings = {}
            try:
                rpc("initialize", {"clientInfo": {"name": "companion_engine", "version": "0.1.0"}}, 1)
                timings["initialize"] = round((time.perf_counter()-started)*1000, 3)
                send("initialized", {})
                account = rpc("account/read", {"refreshToken": False}, 2).get("account")
                if not account or account.get("type") != "chatgpt":
                    raise ResponderError("chatgpt_login_required", retryable=False)
                effective = rpc("config/read", {"includeLayers": False}, 5).get("config") or {}
                disabled_servers = {name: {"enabled": False}
                                    for name in (effective.get("mcp_servers") or {})}
                params = {"cwd": directory, "ephemeral": True, "sandbox": "read-only",
                          "approvalPolicy": "never", "baseInstructions": instruction,
                          "developerInstructions": "Return only the requested text. Do not use tools or inspect files.",
                          "config": {"mcp_servers": disabled_servers}}
                if self.model:
                    params["model"] = self.model
                thread = rpc("thread/start", params, 3)["thread"]["id"]
                timings["setup"] = round((time.perf_counter()-started)*1000, 3)
                send("turn/start", {"threadId": thread,
                                   "input": [{"type": "text", "text": json.dumps(messages, ensure_ascii=False), "textElements": []}],
                                   "effort": "low"}, 4)
                while True:
                    event = receive()
                    method, params = event.get("method"), event.get("params") or {}
                    if method == "item/agentMessage/delta":
                        delta = params.get("delta")
                        item_id = params.get("itemId")
                        if not isinstance(delta, str) or not item_id:
                            raise ResponderError("codex_invalid_response")
                        if "first_delta" not in timings:
                            timings["first_delta"] = round((time.perf_counter()-started)*1000, 3)
                        yield TextDelta(delta)
                    elif method in ("item/started", "item/completed"):
                        item = params.get("item") or {}
                        if item.get("type") not in ("agentMessage", "userMessage", "reasoning", "plan"):
                            raise ResponderError("unexpected_model_tool_use", retryable=False)
                        if method == "item/completed" and item.get("type") == "agentMessage":
                            completed_items[item["id"]] = item.get("text", "")
                    elif method == "thread/tokenUsage/updated":
                        counts = (params.get("tokenUsage") or {}).get("last") or {}
                        for source, target in (("inputTokens", "input_tokens"), ("cachedInputTokens", "cached_input_tokens"), ("outputTokens", "output_tokens")):
                            if type(counts.get(source)) is int:
                                usage[target] = counts[source]
                    elif method == "turn/completed":
                        if (params.get("turn") or {}).get("status") != "completed":
                            self._raise_failure(json.dumps(params))
                        answer = "\n".join(completed_items.values())
                        if not answer.strip():
                            raise ResponderError("codex_incomplete_response")
                        timings["completed"] = round((time.perf_counter()-started)*1000, 3)
                        usage["timings_ms"] = timings
                        yield ModelText(answer, usage)
                        return
            except ResponderError as error:
                self._attach_timings(error, timings, started)
                raise
            except (OSError, KeyError, TypeError):
                error = ResponderError("codex_request_failed")
                self._attach_timings(error, timings, started)
                raise error from None
            finally:
                if process.poll() is None:
                    process.terminate()
                try:
                    process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=3)
                reader.join(timeout=2)
                process.stdin.close()
                process.stdout.close()

    @staticmethod
    def _attach_timings(error, timings, started):
        """실패해도 도달한 단계의 시간만 남긴다. 원문은 담지 않는다."""
        error.usage = {"billing": "chatgpt_subscription", "requests": 1,
                       "timings_ms": {**timings, "failed": round((time.perf_counter()-started)*1000, 3)}}

    @staticmethod
    def _raise_failure(diagnostic):
        lower = diagnostic.lower()
        if any(value in lower for value in ("usage limit", "rate limit", "quota", "429")):
            raise ResponderError("subscription_limit_reached", retryable=True)
        if any(value in lower for value in ("not logged in", "login required", "please log in")):
            raise ResponderError("chatgpt_login_required", retryable=False)
        raise ResponderError("codex_request_failed", retryable=True)

    @classmethod
    def _parse(cls, output):
        reply = None
        finished = False
        usage = {"billing": "chatgpt_subscription", "requests": 1}
        for line in output.splitlines():
            if not line.strip():
                continue
            try:
                event = json.loads(line)
            except ValueError:
                raise ResponderError("codex_invalid_response", retryable=True) from None
            if not isinstance(event, dict):
                raise ResponderError("codex_invalid_response", retryable=True)
            if event.get("type") in ("error", "turn.failed"):
                cls._raise_failure(json.dumps(event))
            if event.get("type") == "item.completed":
                item = event.get("item", {})
                if item.get("type") == "agent_message":
                    reply = item.get("text")
                elif item.get("type") not in ("reasoning", "plan"):
                    raise ResponderError("unexpected_model_tool_use", retryable=False)
            if event.get("type") == "turn.completed":
                finished = True
                counts = event.get("usage") or {}
                for key in ("input_tokens", "cached_input_tokens", "output_tokens"):
                    value = counts.get(key)
                    if type(value) is int and value >= 0:
                        usage[key] = value
        if not finished or not isinstance(reply, str) or not reply.strip():
            raise ResponderError("codex_incomplete_response", retryable=True)
        return ModelText(reply, usage)
