"""사진 목록(캐릭터 팩 photos/photos.json)에서 고른다(world-model 9절). 팩은 읽기만 한다.

검증 규칙은 desktop/src/shared/pack-schema.ts와 같다. 두 시험이 같은 예제 팩을 넣는다.
"""

import json
import logging
from datetime import timedelta
from pathlib import Path

log = logging.getLogger("companion_engine.world")

REUSE_DAYS = 30
_SEASONS = ("spring", "summer", "autumn", "winter")
_TIMES = ("morning", "noon", "afternoon", "evening", "night", "any")
_WEATHER = ("clear", "cloudy", "rain", "snow", "any")


class PackError(ValueError):
    """character-pack.md 5절의 오류 코드."""


def _read(root, relative):
    try:
        return json.loads((root / relative).read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        raise PackError(f"file_missing:{relative}") from None
    except (OSError, ValueError):
        raise PackError(f"schema:{relative}:json") from None


def _words(value, allowed=None):
    return (isinstance(value, list) and all(
        isinstance(item, str) and item and (allowed is None or item in allowed) for item in value))


def load_photos(pack_dir, character_id):
    """팩의 사진 목록. photos.json이 없으면 빈 목록, 잘못됐으면 PackError."""
    root = Path(pack_dir)
    if not (root / "pack.json").is_file():
        raise PackError("missing_pack_json")
    pack = _read(root, "pack.json")
    if not isinstance(pack, dict) or pack.get("format") != 1:
        raise PackError("format_unsupported")
    if pack.get("character_id") != character_id:
        raise PackError("character_mismatch")
    if not (root / "photos" / "photos.json").is_file():
        return []
    items = _read(root, "photos/photos.json")
    if not isinstance(items, list):
        raise PackError("schema:photos/photos.json:list")
    seen = set()
    for index, item in enumerate(items):
        where = f"schema:photos/photos.json:{index}"
        if not (isinstance(item, dict)
                and isinstance(item.get("id"), str) and item["id"] and item["id"] not in seen
                and isinstance(item.get("file"), str) and item["file"]
                and _words(item.get("tags")) and item["tags"]
                and _words(item.get("season", ["all"]), (*_SEASONS, "all"))
                and _words(item.get("time", ["any"]), _TIMES)
                and _words(item.get("weather", ["any"]), _WEATHER)
                and isinstance(item.get("desc"), str) and 0 < len(item["desc"]) <= 80):
            raise PackError(where)
        name = item["file"]
        if "/" in name or "\\" in name or ".." in name or ":" in name:
            raise PackError("path_escape")
        if not (root / "photos" / name).is_file():
            raise PackError(f"file_missing:photos/{name}")
        seen.add(item["id"])
    return items


def _season(month):
    return _SEASONS[(month - 3) % 12 // 3]


def _time_of_day(hour):
    if 6 <= hour < 11:
        return "morning"
    if 11 <= hour < 14:
        return "noon"
    if 14 <= hour < 18:
        return "afternoon"
    if 18 <= hour < 22:
        return "evening"
    return "night"


class Photos:
    def __init__(self, items=()):
        self.items = list(items)
        self.by_id = {item["id"]: item for item in self.items}

    @classmethod
    def from_pack(cls, pack_dir, character_id):
        """팩이 없거나 잘못되면 사진 없이 돈다."""
        if not pack_dir:
            return cls()
        try:
            return cls(load_photos(pack_dir, character_id))
        except PackError as error:
            log.warning("content pack is invalid; photos are off (%s)", error)
            return cls()

    @property
    def tags(self):
        return {tag for item in self.items for tag in item["tags"]}

    def desc(self, photo_id):
        item = self.by_id.get(photo_id)
        return item["desc"] if item else None

    def pick(self, tag, when, sky, events):
        """태그·계절·시간대·날씨에 맞고 30일 안에 안 쓴 사진. 없으면 None."""
        if not tag:
            return None
        since = when - timedelta(days=REUSE_DAYS)
        used = set()
        for event in events:
            if event["type"] == "proactive.sent" and event.get("attachments"):
                used.update(a.get("photo_id") for a in event["attachments"]
                            if _after(event["at"], since))
        season, part = _season(when.month), _time_of_day(when.hour)
        found = [item for item in self.items
                 if tag in item["tags"] and item["id"] not in used
                 and set(item.get("season", ["all"])) & {season, "all"}
                 and set(item.get("time", ["any"])) & {part, "any"}
                 and set(item.get("weather", ["any"])) & {sky, "any"}]
        return found[when.toordinal() % len(found)]["id"] if found else None


def _after(at, since):
    from datetime import datetime
    return datetime.fromisoformat(at) >= since
