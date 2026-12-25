"""캐릭터들이 함께 쓰는 것: 공용 설정(shared.json), 모두 합친 먼저 연락 한도, 검색 모델 예열.

설계: docs/desktop/design/characters.md 2.4·2.5절.
"""

import json
import logging
import os
import threading
from copy import deepcopy
from datetime import datetime, timedelta
from pathlib import Path

log = logging.getLogger("companion_engine.shared")

SHARED_FILE = "shared.json"
QUIET_KEYS = ("quiet_start", "quiet_end")
MY_NAME_MAX = 30


def write_json(path, value):
    """임시 파일에 쓰고 바꿔치기한다. 중간에 꺼져도 옛 판이나 새 판 중 하나만 남는다."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + ".tmp")
    with open(temp, "w", encoding="utf-8") as handle:
        json.dump(value, handle, ensure_ascii=False, indent=2)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temp, path)


class SharedSettings:
    """usage·telemetry·조용한 시간(quiet)·화면용 내 이름. 저장한 값만 갖고 기본값은 쓰는 쪽이 채운다."""

    def __init__(self, path):
        self.path = Path(path)
        self._lock = threading.RLock()
        self.on_change = None       # (바뀐 키 집합) -> None
        self._data = self._read()

    def _read(self):
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {}
        except (OSError, ValueError):
            log.warning("shared settings are unreadable; defaults are used")
            return {}
        return data if isinstance(data, dict) else {}

    @property
    def exists(self):
        """첫 실행을 마쳤는지. 캐릭터를 모두 지워도 남는다."""
        return self.path.is_file()

    def get(self, key):
        with self._lock:
            value = self._data.get(key)
            return deepcopy(value) if value is not None else None

    def put(self, items):
        with self._lock:
            data = {**self._data, **deepcopy(items)}
            write_json(self.path, data)
            self._data = data
        if self.on_change is not None:
            self.on_change(set(items))

    def save(self):
        self.put({})

    def reset(self):
        """모두 지우기. 파일을 지우고 빈 설정이 된다."""
        with self._lock:
            self.path.unlink(missing_ok=True)
            self._data = {}


class Warmup:
    """검색 모델 같은 느린 준비. 예열이 없으면 처음부터 끝난 상태다."""

    def __init__(self):
        self.done = threading.Event()
        self.done.set()
        self.ready = True

    def start(self, load):
        self.ready = False
        self.done.clear()

        def run():
            try:
                load()
                self.ready = True
            except Exception as error:  # noqa: BLE001
                logging.getLogger("companion_engine.runtime").warning(
                    "memory warmup failed (%s)", type(error).__name__)
            finally:
                self.done.set()

        threading.Thread(target=run, daemon=True, name="warmup").start()


def counts_as_contact(event):
    """모두 합친 한도에 세는 먼저 연락. 첫 만남 인사와 방문 중의 말은 세지 않는다."""
    return (event["type"] == "proactive.sent"
            and event.get("trigger", {}).get("kind") != "first_meeting"
            and event.get("channel") != "visit")


class Outreach:
    """캐릭터들의 먼저 연락과 통화를 한데 센다.

    다른 캐릭터의 잠금은 잡지 않는다(교착). 보낸 시각과 통화 상태를 여기 따로 갖고, 캐릭터가
    열릴 때 자기 이벤트로 채운다. 잠금 순서는 언제나 캐릭터의 gate.lock → 여기다.
    """

    PER_DAY = 4
    MIN_INTERVAL = timedelta(minutes=60)
    DORMANT = timedelta(days=7)     # 이만큼 사용자가 말하지 않은 캐릭터는 근거 없이 먼저 말하지 않는다.

    def __init__(self):
        self._lock = threading.RLock()
        self._sent = []             # [(시각, 캐릭터)]
        self._calls = {}            # 캐릭터 -> "ringing" | "active"
        self._spoke = {}            # 캐릭터 -> 사용자가 마지막으로 말한 시각

    def seed(self, character, events):
        with self._lock:
            self._sent = [item for item in self._sent if item[1] != character]
            self._sent += [(datetime.fromisoformat(e["at"]), character)
                           for e in events if counts_as_contact(e)]
            self._spoke.pop(character, None)
            said = next((e for e in reversed(events) if e["type"] == "input.accepted"), None)
            if said is not None:
                self._spoke[character] = datetime.fromisoformat(said["at"])

    def note_input(self, character, at):
        with self._lock:
            self._spoke[character] = at

    def latest_spoken(self, character):
        """사용자가 가장 최근에 말한 캐릭터인지."""
        with self._lock:
            return character in self._spoke and self._spoke[character] == max(self._spoke.values())

    def forget(self, character):
        """지운 캐릭터의 통화 상태를 푼다. 오늘 이미 보낸 횟수는 남긴다."""
        with self._lock:
            self._calls.pop(character, None)
            self._spoke.pop(character, None)

    def reset(self):
        with self._lock:
            self._sent.clear()
            self._calls.clear()
            self._spoke.clear()

    def refusal(self, at):
        """at에 누구든 먼저 연락하면 안 되는 이유 코드. 괜찮으면 None."""
        with self._lock:
            day = at.date()
            if sum(sent.astimezone(at.tzinfo).date() == day for sent, _ in self._sent) >= self.PER_DAY:
                return "shared_daily_limit"
            if any(abs(at - sent) < self.MIN_INTERVAL for sent, _ in self._sent):
                return "shared_interval"
            return None

    def send(self, character, at, action):
        """한도 확인과 보내기를 한 번에 한다. 막혔거나 action이 None을 주면 None."""
        with self._lock:
            if self.refusal(at) is not None:
                return None
            sent = action()
            if sent is not None:
                self._sent.append((at, character))
            return sent

    # 통화는 앱 전체에서 하나

    def note_call(self, character, event_type):
        with self._lock:
            if event_type == "call.ringing":
                self._calls[character] = "ringing"
            elif event_type == "call.started":
                self._calls[character] = "active"
            elif event_type in ("call.ended", "call.missed", "call.declined"):
                self._calls.pop(character, None)

    def other_call(self, character, *, active_only=False):
        """통화 중(벨 포함)인 다른 캐릭터의 id. 없으면 None."""
        with self._lock:
            return next((other for other, state in self._calls.items()
                         if other != character and (state == "active" or not active_only)), None)

    def ring(self, character, action):
        """다른 통화가 없을 때에만 action(벨 울리기)을 한다."""
        with self._lock:
            if self.other_call(character) is not None:
                return None
            return action()
