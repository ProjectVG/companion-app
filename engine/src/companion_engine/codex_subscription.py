"""ChatGPT 로그인으로 인증된 로컬 Codex CLI를 사용하는 TextModel 어댑터."""
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from .ports import ModelText, ResponderError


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
    def __init__(self, *, executable=None, model=None, timeout=120, runner=subprocess.run):
        self.executable = executable
        self.model = model
        self.timeout = timeout
        self.runner = runner
        self.name = "codex-chatgpt" + (":" + model if model else "")

    def request(self, text, instruction):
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
