"""캐릭터 팩의 장면(scenes/{place}/scene.json)에서 문맥에 넣을 이름·설명을 읽는다. 팩은 읽기만 한다.

검증 규칙은 desktop/src/main/pack/scenes.ts와 같고, 두 시험이 같은 예제 팩을 넣는다.
팩이 없거나 잘못되면 그 장소의 설명 없이 돈다(방문 자체는 앱이 팩을 보고 연다).
"""

import json
import logging
from pathlib import Path

log = logging.getLogger("companion_engine.world")

PLACES = ("shop", "home")
VERBS = ("look", "pet")
MAX_DESC = 80


def _text(value, limit):
    return isinstance(value, str) and 0 < len(value) <= limit


def _scene(root, place):
    data = json.loads((root / "scenes" / place / "scene.json").read_text(encoding="utf-8-sig"))
    if not (isinstance(data, dict) and data.get("place") == place and _text(data.get("name"), 40)
            and isinstance(data.get("objects"), list)):
        raise ValueError("scene")
    objects = {}
    for item in data["objects"]:
        verbs = item.get("verbs") if isinstance(item, dict) else None
        if not (isinstance(item, dict) and _text(item.get("id"), 60) and item["id"] not in objects
                and _text(item.get("name"), 40) and _text(item.get("desc"), MAX_DESC)
                and isinstance(verbs, list) and verbs and all(v in VERBS for v in verbs)):
            raise ValueError("object")
        objects[item["id"]] = {"name": item["name"], "desc": item["desc"], "verbs": list(verbs)}
    return {"name": data["name"], "objects": objects}


def load_scenes(pack_dir, character_id):
    """{place: {"name", "objects": {id: {"name","desc","verbs"}}}}."""
    if not pack_dir:
        return {}
    root = Path(pack_dir)
    try:
        pack = json.loads((root / "pack.json").read_text(encoding="utf-8-sig"))
        if pack.get("format") != 1 or pack.get("character_id") != character_id:
            log.warning("pack is for another format or character; scenes are ignored")
            return {}
    except (OSError, ValueError, AttributeError):
        log.warning("pack.json is missing or invalid; scenes are ignored")
        return {}
    found = {}
    for place in PLACES:
        if not (root / "scenes" / place / "scene.json").is_file():
            continue
        try:
            found[place] = _scene(root, place)
        except (OSError, ValueError, TypeError, KeyError):
            log.warning("scene %s is invalid; it is ignored", place)
    return found
