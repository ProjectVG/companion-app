"""캐릭터 명단: 엔진 하나에 캐릭터마다 Companion 하나와 characters/<id>/ 폴더.

설계: docs/desktop/design/characters.md 2절. 공용으로 쓰는 것은 사용량 기록(usage.sqlite3), 공용 설정
(shared.json), 검색 모델, 모델 호출 문, 먼저 연락 한도다. 나머지는 모두 캐릭터 폴더 안에 있다.
"""

import json
import logging
import os
import re
import shutil
import threading
import uuid
from copy import deepcopy
from pathlib import Path

from . import character as character_model
from . import profile as profiles
from .migrate import CACHE, FIRST_ID, backup_leftovers, expire_backups
from .persona_prompt import character_prompt
from .runtime import Companion, _local_now
from .shared import MY_NAME_MAX, SHARED_FILE, Outreach, SharedSettings, Warmup, write_json
from .store import SchemaTooNew
from .world import Routine

log = logging.getLogger("companion_engine.roster")

ID_PATTERN = re.compile(r"[a-z0-9-]{1,40}")
CHARACTERS_MAX = 20
HISTORY_MAX = 10
_MESSAGE_TYPES = ("input.accepted", "reply.completed", "proactive.sent")


def valid_id(value):
    return isinstance(value, str) and bool(ID_PATTERN.fullmatch(value))


def _mood(value):
    """캐릭터 파일의 mood: 그림의 항목마다 어울리는 말 목록. 형식이 다른 것은 뺀다."""
    found = {}
    for key, words in (value.items() if isinstance(value, dict) else ()):
        kept = [word for word in words if isinstance(word, str) and word] if isinstance(words, list) else []
        if kept:
            found[key] = kept
    return found


def templates():
    """준비된 캐릭터 {id: 페르소나}. 리리아는 COMPANION_CHARACTER가 있으면 그 파일이다."""
    found = {}
    for path in sorted(character_model.PERSONA_PATH.parent.glob("*.json")):
        if path.name == "SOURCE.json":
            continue
        try:
            persona = json.loads(path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):       # 깨진 원본 하나 때문에 멈추지 않는다.
            log.warning("a character template cannot be read")
            continue
        if valid_id(persona.get("id")):
            found[persona["id"]] = persona
    override = os.environ.get(character_model.PERSONA_ENV)
    if override:
        found[FIRST_ID] = json.loads(Path(override).read_text(encoding="utf-8-sig"))
    return found


def read_character(character_id, folder):
    """character.json → (저장한 내용, Companion에 줄 캐릭터). 깨졌으면 예외."""
    stored = json.loads((folder / "character.json").read_text(encoding="utf-8-sig"))
    return stored, build_character(character_id, stored)


def build_character(character_id, stored):
    """저장한 내용(바탕 + 사용자가 적은 profile)으로 Companion에 줄 캐릭터를 만든다."""
    base = stored
    if character_id == FIRST_ID and os.environ.get(character_model.PERSONA_ENV):
        base = {**templates()[FIRST_ID], "profile": stored.get("profile")}
    persona = {key: value for key, value in base.items() if key != "profile"}
    persona = profiles.apply(persona, stored.get("profile"))
    built = deepcopy(character_model.DEFAULT_CHARACTER)
    built.update(name=persona["name"], version=persona["version"], persona=persona)
    character_model.named(built)        # 채우지 못하는 표식은 여기서 드러난다.
    return built


def _check_base(character):
    """새 원본을 저장하기 전 확인. 엔진은 깨진 일과표를 조용히 끄므로 여기서 걸러야 한다."""
    core = character["persona"].get("core")
    if not isinstance(core, list) or not core or not all(isinstance(line, str) for line in core):
        raise ValueError("core")
    character_prompt(character_model.named(character))
    if character["persona"].get("life"):
        Routine(character["persona"]["life"])


def _bases(character_id, folder):
    """열어 볼 저장 내용 [(내용, 새로 저장할지)]. 설치본의 원본이 바뀌었으면 새 바탕이 먼저다.

    사용자가 고친 것은 profile에 따로 있으므로 바탕만 바꾼다. 새 바탕으로 열지 못하면 옛것을 쓴다.
    """
    stored = json.loads((folder / "character.json").read_text(encoding="utf-8-sig"))
    found = [(stored, False)]
    fresh = templates().get(character_id)
    if fresh and fresh.get("id") == stored.get("id") and fresh.get("version") != stored.get("version"):
        kept = {"profile": stored["profile"]} if "profile" in stored else {}
        found.insert(0, ({**fresh, **kept}, True))
    return found


class Entry:
    def __init__(self, character_id, folder):
        self.id = character_id
        self.folder = folder
        self.companion = None           # None이면 열 수 없는 캐릭터
        self.retired = threading.Event()
        self.wake = threading.Event()
        self.analysis_wake = threading.Event()


class SingleRoster:
    """시험과 검증 화면의 CompanionServer(companion): 한 명짜리 명단. 이때만 예전 주소를 받는다."""

    legacy = True

    def __init__(self, companion):
        self.companion = companion
        entry = Entry(FIRST_ID, None)
        entry.companion = companion
        self._entry = entry
        self.listeners = []

    def get(self, character_id):
        return self._entry if character_id == FIRST_ID else None

    def entries(self):
        return [self._entry]

    def health(self):
        return self.companion.health()

    def handle(self, request):
        return None


class Roster:
    legacy = False

    def __init__(self, data_dir, options, *, usage_meter=None, clock=_local_now, app_version=None,
                 first_meeting=False, price_model=None):
        """options(entry_id, folder, character) -> Companion에 더 줄 인자(responder, memory_factory 등)."""
        self.root = Path(data_dir)
        self.home = self.root / "characters"
        self.options = options
        self.usage_meter = usage_meter
        self.clock = clock
        self.app_version = app_version
        self.first_meeting = first_meeting
        self.price_model = price_model
        self.shared = SharedSettings(self.root / SHARED_FILE)
        self.shared.on_change = self._apply_shared
        self.outreach = Outreach()
        self.warmup = Warmup()
        self.listeners = []             # (on_added(entry), on_removed(entry))
        self._entries = {}
        self._lock = threading.RLock()
        # 저장한 값이 없을 때 돌아갈 실행 인자의 상한
        self._default_limit = getattr(usage_meter, "daily_call_limit", None)
        self._default_prices = getattr(price_model, "prices", None)

    # 열고 닫기

    def load(self):
        with self._lock:
            self.home.mkdir(parents=True, exist_ok=True)
            for leftover in self.home.glob(".removing-*"):
                shutil.rmtree(leftover, ignore_errors=True)
            for folder in self.home.iterdir():
                # 만들다 꺼져 아무것도 없는 폴더는 치운다.
                if folder.is_dir() and not (folder / "character.json").exists() \
                        and not any(folder.glob("*.sqlite3")):
                    shutil.rmtree(folder, ignore_errors=True)
            first_run = not self.shared.exists
            if first_run and not (self.home / FIRST_ID).exists():
                self._create(FIRST_ID, templates()[FIRST_ID])
            self._apply_shared({"usage"})
            for folder in sorted(self.home.iterdir()):
                if folder.is_dir() and valid_id(folder.name):
                    self._open(folder.name)
            if first_run:
                self.shared.save()      # 마지막에 쓴다. 중간에 꺼지면 첫 실행을 다시 한다.
            first = self._entries.get(FIRST_ID)
            if first is not None and first.companion is not None:    # 열리지 않으면 백업을 지키고 있는다.
                expire_backups(self.root, self.clock())

    def close(self):
        with self._lock:
            for entry in list(self._entries.values()):
                self._retire(entry)

    def _open(self, character_id):
        entry = Entry(character_id, self.home / character_id)
        try:
            bases = _bases(character_id, entry.folder)
            for stored, refreshed in bases:
                try:
                    character = build_character(character_id, stored)
                    if refreshed:
                        _check_base(character)
                    entry.companion = self._companion(entry, character)
                except SchemaTooNew:
                    raise               # 앱이 "새 버전의 데이터"라고 알려야 한다(E13).
                except Exception as error:  # noqa: BLE001
                    if not refreshed:
                        raise
                    log.warning("new character base cannot be used (%s)", type(error).__name__)
                    continue
                if refreshed:
                    write_json(entry.folder / "character.json", stored)
                break
        except SchemaTooNew:
            raise
        except Exception as error:  # noqa: BLE001 - 한 명이 깨져도 나머지는 연다.
            log.warning("character cannot be opened (%s)", type(error).__name__)
        self._entries[character_id] = entry
        for added, _ in self.listeners:
            added(entry)
        return entry

    def _companion(self, entry, character):
        character_id = entry.id
        extra = self.options(character_id, entry.folder, character)
        return Companion(
            entry.folder / "companion.sqlite3", character=character, clock=self.clock,
            usage_meter=self.usage_meter, first_meeting=self.first_meeting,
            shared=self.shared, outreach=self.outreach, outreach_id=character_id,
            warmup=self.warmup, on_wipe=lambda: self._wiped(character_id),
            on_forget=lambda: self._forgot(character_id),
            **({"app_version": self.app_version} if self.app_version else {}), **extra)

    def _retire(self, entry):
        entry.retired.set()
        entry.wake.set()
        entry.analysis_wake.set()
        self._entries.pop(entry.id, None)
        for _, removed in self.listeners:
            removed(entry)
        if entry.companion is not None:
            entry.companion.close()
        self.outreach.forget(entry.id)

    def get(self, character_id):
        with self._lock:
            return self._entries.get(character_id)

    def entries(self):
        with self._lock:
            return list(self._entries.values())

    def health(self):
        ready = self.warmup.ready
        warmup = "ready" if ready else "failed" if self.warmup.done.is_set() else "loading"
        first = next((e.companion for e in self.entries() if e.companion is not None), None)
        return {"ok": True, "config_version": first.config_version if first else "",
                "memory_ready": ready, "warmup": warmup,
                "session_epoch": first.health()["session_epoch"] if first else ""}

    def start_warmup(self, load):
        self.warmup.start(load)

    def wait_ready(self, timeout=None):
        return self.warmup.done.wait(timeout)

    # 공용 설정

    def _apply_shared(self, keys):
        """호출 상한과 단가는 계량기와 모델 하나에 한 번만 적용한다."""
        if "usage" not in keys:
            return
        stored = self.shared.get("usage") or {}
        meter = self.usage_meter
        if meter is not None and hasattr(meter, "daily_call_limit"):
            meter.daily_call_limit = stored.get("daily_call_limit", self._default_limit)
        model = self.price_model
        if model is not None and hasattr(model, "prices"):
            if "price" in stored:
                from decimal import Decimal
                price = stored["price"]
                model.prices = None if price is None else (
                    Decimal(str(price["input_usd_per_mtok"])), Decimal(str(price["output_usd_per_mtok"])))
            else:
                model.prices = self._default_prices

    def _wiped(self, character_id):
        """한 캐릭터의 대화를 지웠다. 그 대화가 남은 백업도 지운다."""
        shutil.rmtree(self.home / character_id / "backup", ignore_errors=True)
        if character_id == FIRST_ID:
            backup_leftovers(self.root)
            shutil.rmtree(self.root / "backup", ignore_errors=True)

    def _forgot(self, character_id):
        """말이나 기억을 지웠다. "완전히 지움"이 먼저이므로 옮기기 백업도 바로 지운다."""
        if character_id == FIRST_ID:
            backup_leftovers(self.root)
            expire_backups(self.root, self.clock(), everything=True)

    # 만들기·저장

    def _create(self, character_id, persona):
        folder = self.home / character_id
        folder.mkdir(parents=True, exist_ok=True)
        write_json(folder / "character.json", persona)     # 완성 표시는 마지막에 쓴다.

    def add(self, *, template=None, fields=None):
        with self._lock:
            if len(self._entries) >= CHARACTERS_MAX:
                raise profiles.ProfileError("roster_full")
            if template is not None:
                persona = templates().get(template) if valid_id(template) else None
                if persona is None:
                    raise profiles.ProfileError("unknown_template")
                character_id = template
                if character_id in self._entries or (self.home / character_id).exists():
                    raise profiles.ProfileError("already_added")
            else:
                stored = profiles.merge({}, fields, require=profiles.REQUIRED)
                character_id = str(uuid.uuid4())
                persona = {**profiles.skeleton(character_id, stored), "profile": stored}
            self._create(character_id, persona)
            self._open(character_id)
            return character_id

    def _save(self, entry, stored):
        """지난 판을 history/에 남기고 바꿔 끼운다."""
        path = entry.folder / "character.json"
        history = entry.folder / "history"
        history.mkdir(exist_ok=True)
        versions = sorted(history.glob("*.json"))
        number = int(versions[-1].stem) + 1 if versions else 1
        shutil.copy2(path, history / f"{number:06d}.json")
        for old in sorted(history.glob("*.json"))[:-HISTORY_MAX]:
            old.unlink()
        write_json(path, stored)

    def _reload(self, entry):
        _, character = read_character(entry.id, entry.folder)
        entry.companion.set_base_character(character)

    def update(self, entry, changes):
        stored, _ = read_character(entry.id, entry.folder)
        before = stored.get("profile") or {}
        require = profiles.REQUIRED if set(profiles.REQUIRED) <= set(before) else ()
        merged = profiles.merge(before, changes, require=require)
        if "name" in changes:
            # 이름의 주인은 엔진 설정이다. 예전 이름을 알아듣는 기능이 유지된다(names.md 3절).
            name = merged.pop("name", None)
            if "name" in before:
                merged["name"] = before["name"]
            response = entry.companion.control(
                {"v": 1, "type": "settings.update", "changes": {"character": {"name": name}}})
            if response.get("type") == "rejected":
                raise profiles.ProfileError(response["code"], "name")
        if merged != before:
            self._save(entry, {**stored, "profile": merged})
            self._reload(entry)

    def revert(self, entry):
        versions = sorted((entry.folder / "history").glob("*.json"))
        if not versions:
            raise profiles.ProfileError("no_history")
        # 사용자가 적은 것만 되돌린다. 바탕은 그동안 새 원본으로 바뀌었을 수 있다.
        previous = json.loads(versions[-1].read_text(encoding="utf-8-sig"))
        current, _ = read_character(entry.id, entry.folder)
        restored = {key: value for key, value in current.items() if key != "profile"}
        if "profile" in previous:
            restored["profile"] = previous["profile"]
        write_json(entry.folder / "character.json", restored)
        versions[-1].unlink()
        self._reload(entry)

    # 지우기

    def remove(self, entry):
        with self._lock:
            if entry.companion is not None and entry.companion.engine.open_sessions():
                raise profiles.ProfileError("session_active")
            self._retire(entry)
            # 이름을 먼저 바꿔 "지우는 중"으로 만든다. 중간에 꺼지면 다음에 켤 때 마저 지운다.
            doomed = self.home / f".removing-{entry.id}"
            shutil.rmtree(doomed, ignore_errors=True)
            os.replace(entry.folder, doomed)
            shutil.rmtree(doomed, ignore_errors=True)
            if entry.id == FIRST_ID:
                backup_leftovers(self.root)
                shutil.rmtree(self.root / "backup", ignore_errors=True)

    def wipe(self):
        """모두 지우기. 사용 기록까지 지우고 첫 실행 상태로 돌아간다."""
        with self._lock:
            entries = list(self._entries.values())
            if any(e.companion is not None and e.companion.engine.open_sessions() for e in entries):
                raise profiles.ProfileError("session_active")
            for entry in entries:
                self._retire(entry)
            # 설정 파일을 먼저 지운다. 중간에 꺼지면 다음에 켤 때 첫 실행으로 이어진다.
            self.shared.reset()
            backup_leftovers(self.root)
            for name in ("characters", "rooms", "backup", CACHE):
                shutil.rmtree(self.root / name, ignore_errors=True)
            if hasattr(self.usage_meter, "wipe"):
                self.usage_meter.wipe()
            self.outreach.reset()
            self.load()

    # 요청(POST /v1/roster)

    _FIELDS = {
        "roster.list": (set(), set()), "roster.templates": (set(), set()),
        "roster.add": (set(), {"template", "profile"}), "roster.get": ({"id"}, set()),
        "roster.update": ({"id", "changes"}, set()), "roster.revert": ({"id"}, set()),
        "roster.portrait": ({"id"}, set()),
        "roster.remove": ({"id", "confirm"}, set()), "shared.get": (set(), set()),
        "shared.update": ({"changes"}, set()), "shared.wipe": ({"confirm"}, set()),
    }

    def handle(self, request):
        def reject(code, **extra):
            return {"v": 1, "type": "rejected", "code": code, **extra}

        if not isinstance(request, dict):
            return reject("invalid_request")
        if type(request.get("v")) is not int or request["v"] != 1:
            return reject("unsupported_version")
        kind = request.get("type")
        if not isinstance(kind, str) or kind not in self._FIELDS:
            return reject("invalid_request")
        required, optional = self._FIELDS[kind]
        required = required | {"v", "type"}
        if not required <= set(request) <= required | optional:
            return reject("invalid_request")
        try:
            with self._lock:
                return {"v": 1, **getattr(self, "_r_" + kind.replace(".", "_"))(request)}
        except profiles.ProfileError as error:
            return reject(error.code, **({"field": error.field} if error.field else {}))

    def _find(self, request, *, open_only=True):
        entry = self._entries.get(request["id"]) if valid_id(request["id"]) else None
        if entry is None:
            raise profiles.ProfileError("unknown_character")
        if open_only and entry.companion is None:
            raise profiles.ProfileError("character_unavailable")
        return entry

    def _r_roster_list(self, _):
        found = []
        for entry in self._entries.values():
            item = {"id": entry.id, "ok": entry.companion is not None, "name": None, "intro": "", "lines": {},
                    "has_photo": (entry.folder / "photo.jpg").is_file(), "last": None}
            companion = entry.companion
            if companion is not None:
                persona = companion.character.get("persona") or {}
                item["name"] = companion.character["name"]
                item["lines"] = persona.get("lines") or {}       # 앱이 모델 없이 바로 말하는 문장
                item["intro"] = item["lines"].get("intro", "")
                with companion.gate.lock:
                    last = next((e for e in reversed(companion.engine.events())
                                 if e["type"] in _MESSAGE_TYPES and (e.get("text") or e.get("images"))), None)
                if last:
                    item["last"] = {"at": last["at"], "text": last["text"] or "사진"}
            item["in_call"] = self.outreach.other_call(None) == entry.id
            found.append(item)
        return {"type": "roster.list", "characters": found}

    def _r_roster_templates(self, _):
        return {"type": "roster.templates", "templates": [
            {"id": key, "name": persona["name"], "added": key in self._entries,
             "intro": character_model.fill_pack((persona.get("lines") or {}).get("intro", ""), persona["name"])}
            for key, persona in templates().items()]}

    def _r_roster_add(self, request):
        if ("template" in request) == ("profile" in request):
            raise profiles.ProfileError("invalid_request")
        character_id = self.add(template=request.get("template"), fields=request.get("profile"))
        return {"type": "roster.added", "id": character_id}

    def _r_roster_get(self, request):
        entry = self._find(request)
        stored, _ = read_character(entry.id, entry.folder)
        companion = entry.companion
        with companion.gate.memory_lock:
            with companion.gate.lock:
                counts = {"messages": sum(e["type"] in _MESSAGE_TYPES for e in companion.engine.events()),
                          "memories": len(companion.memory.list())}
        return {"type": "roster.character", "id": entry.id, "name": companion.character["name"],
                "profile": stored.get("profile") or {}, "counts": counts,
                "has_photo": (entry.folder / "photo.jpg").is_file(),
                "history": len(list((entry.folder / "history").glob("*.json")))}

    def _r_roster_portrait(self, request):
        """프로필 이미지를 만들 때 쓰는 캐릭터 설정. 이름·호칭·대화·기억은 넣지 않는다."""
        entry = self._find(request)
        stored, _ = read_character(entry.id, entry.folder)
        persona = entry.companion.character.get("persona") or {}
        traits = [item.get("trait", "") if isinstance(item, dict) else item for item in persona.get("personality") or []]
        intro = (persona.get("lines") or {}).get("intro", "")
        return {"type": "roster.portrait", "id": entry.id, "subject": {
            "appearance": str(persona.get("appearance") or ""), "outfit": str(persona.get("outfit") or ""),
            "base": str(persona.get("portrait_base") or ""), "age": (stored.get("profile") or {}).get("age"),
            "personality": [str(trait) for trait in traits if trait], "intro": intro.replace("{name}", ""),
            "mood": _mood(persona.get("mood"))}}

    def _r_roster_update(self, request):
        entry = self._find(request)
        self.update(entry, request["changes"])
        return {"type": "roster.updated", "id": entry.id}

    def _r_roster_revert(self, request):
        entry = self._find(request)
        self.revert(entry)
        return {"type": "roster.updated", "id": entry.id}

    def _r_roster_remove(self, request):
        if request["confirm"] != "DELETE":
            raise profiles.ProfileError("confirmation_required")
        entry = self._find(request, open_only=False)
        self.remove(entry)
        return {"type": "roster.removed", "id": entry.id}

    def _r_shared_get(self, _):
        return {"type": "shared.state", "usage": self.shared.get("usage") or {},
                "telemetry": self.shared.get("telemetry") or {}, "quiet": self.shared.get("quiet") or {},
                "my_name": self.shared.get("my_name") or ""}

    def _r_shared_update(self, request):
        changes = request["changes"]
        # usage·telemetry·조용한 시간은 캐릭터의 settings.update가 검사해 여기에 저장한다.
        if not isinstance(changes, dict) or set(changes) != {"my_name"}:
            raise profiles.ProfileError("invalid_value")
        name = changes["my_name"]
        if not isinstance(name, str) or len(name.strip()) > MY_NAME_MAX:
            raise profiles.ProfileError("invalid_value", "my_name")
        self.shared.put({"my_name": name.strip()})
        return self._r_shared_get(request)

    def _r_shared_wipe(self, request):
        if request["confirm"] != "DELETE_ALL":
            raise profiles.ProfileError("confirmation_required")
        self.wipe()
        return {"type": "shared.wiped"}
