"""캐릭터 이름 바꾸기(docs/desktop/design/names.md 3절)."""
import json
import unittest

from support import CompanionTestCase, ScriptedResponder
from companion_engine import defaults
from companion_engine.character import (default_character, former_line, josa, template_character,
                                        valid_name)
from companion_engine.persona_prompt import build_messages, persona_facts

# 조사 표. desktop/tests/unit/names.test.ts와 같은 예제다.
JOSA = [
    ("서하", "은/는", "서하는"), ("지훈", "은/는", "지훈은"),
    ("서하", "이/가", "서하가"), ("지훈", "이/가", "지훈이"),
    ("서하", "을/를", "서하를"), ("지훈", "을/를", "지훈을"),
    ("서하", "과/와", "서하와"), ("지훈", "과/와", "지훈과"),
    ("서하", "이라고/라고", "서하라고"), ("지훈", "이라고/라고", "지훈이라고"),
    ("서하", "이라는/라는", "서하라는"), ("지훈", "이라는/라는", "지훈이라는"),
    ("서하", "이다/다", "서하다"), ("지훈", "이다/다", "지훈이다"),
    ("서하", "으로/로", "서하로"), ("지훈", "으로/로", "지훈으로"), ("하늘", "으로/로", "하늘로"),
    ("지훈", "으로서/로서", "지훈으로서"), ("하늘", "으로서/로서", "하늘로서"), ("하늘", "은/는", "하늘은"),
    ("Mina", "은/는", "Mina는"), ("Paul", "으로/로", "Paul로"),
    ("미나2", "은/는", "미나2는"), ("미나3", "은/는", "미나3은"), ("미나1", "으로/로", "미나1로"),
    ("미나0", "으로/로", "미나0으로"), ("미나7", "이/가", "미나7이"), ("미나9", "이/가", "미나9가"),
]
# 이름 규칙: (입력, 정리한 값 또는 None)
NAMES = [
    ("지호", "지호"), ("  지호  ", "지호"), ("Min Ji", "Min Ji"), ("가" * 12, "가" * 12),
    ("\u1100\u1161", "가"), ("R2", "R2"),
    ("", None), ("   ", None), ("가" * 13, None), ("지  호", None), ("지\n호", None),
    ("지호(가명)", None), ("지호!", None), ("[지호]", None), ("ㅋㅋ", None), ("지호\u200b", None),
]


def prompt(app, history=()):
    messages = build_messages(app.character["persona"], "", app._now(), list(history), "안녕", anchor=True)
    return "\n".join(m["content"] for m in messages)


class NameRuleTest(unittest.TestCase):
    def test_josa_table(self):
        for name, pair, expected in JOSA:
            with self.subTest(name=name, pair=pair):
                self.assertEqual(josa(name, pair), expected)

    def test_name_rules(self):
        for value, expected in NAMES:
            with self.subTest(value=value):
                self.assertEqual(valid_name(value), expected)
        self.assertIsNone(valid_name(3))

    def test_default_character_has_no_marker(self):
        self.assertNotIn("{name", json.dumps(default_character(), ensure_ascii=False))
        self.assertIn("{name", json.dumps(template_character(), ensure_ascii=False))


class RenameTest(CompanionTestCase):
    def rename(self, name):
        return self.control("settings.update", changes={"character": {"name": name}})

    def test_settings_report_the_name_in_use(self):
        self.assertEqual(self.control("settings.get")["character"], {"name": "서하", "former": []})
        self.assertEqual(self.rename("  지호 ")["character"], {"name": "지호", "former": []})
        self.assertEqual(self.app.character["name"], "지호")

    def test_rejections_leave_the_name(self):
        for changes in ({"name": "지호!"}, {"name": "지호", "former": []}, {"former": []}, {}, "지호"):
            with self.subTest(changes=changes):
                result = self.control("settings.update", changes={"character": changes})
                self.assertEqual(result["code"], "invalid_value", result)
        for taken in ("지은", "서준", "남동생 서준"):
            with self.subTest(taken=taken):
                self.assertEqual(self.rename(taken)["code"], "name_conflict")
        self.assertEqual(self.app.character["name"], "서하")
        self.assertEqual(self.rename("하늘")["character"]["name"], "하늘")

    def test_rename_before_first_talk_leaves_no_trace(self):
        self.rename("지호")
        self.assertEqual(self.control("settings.get")["character"]["former"], [])
        self.assertNotIn("서하", prompt(self.app))

    def test_rename_after_talk_keeps_old_name_in_one_line(self):
        self.say("안녕")
        self.turn()
        self.rename("지호")
        self.assertEqual(self.control("settings.get")["character"]["former"], ["서하"])
        line = former_line("지호", ["서하"])
        self.assertEqual(line.count("서하"), 2)
        text = prompt(self.app)
        self.assertIn(line, text)
        self.assertNotIn("서하", text.replace(line, ""))
        self.assertIn(line, persona_facts(self.app.character["persona"]))

    def test_former_reverts_and_keeps_five(self):
        self.say("안녕")
        for name in ["지호", "서하"]:
            self.rename(name)
        self.assertEqual(self.control("settings.get")["character"]["former"], ["지호"])
        for name in ["하나", "두리", "세나", "네오", "다온", "여울"]:
            self.rename(name)
        self.assertEqual(self.control("settings.get")["character"]["former"],
                         ["하나", "두리", "세나", "네오", "다온"])

    def test_same_name_again_does_not_add_former(self):
        self.say("안녕")
        self.rename("지호")
        self.rename("지호")
        self.assertEqual(self.control("settings.get")["character"]["former"], ["서하"])

    def test_null_returns_to_default(self):
        self.rename("지호")
        self.assertEqual(self.rename(None)["character"]["name"], "서하")

    def test_survives_restart_and_wipe_resets(self):
        self.say("안녕")
        self.rename("지호")
        self.restart()
        self.assertEqual(self.app.character["name"], "지호")
        self.assertIn(former_line("지호", ["서하"]), self.app.character["persona"]["core"])
        self.assertEqual(self.control("data.export")["settings"]["character"],
                         {"name": "지호", "former": ["서하"]})
        self.assertEqual(self.control("data.wipe", confirm="DELETE_ALL")["type"], "data.wiped")
        self.assertEqual(self.control("settings.get")["character"], {"name": "서하", "former": []})

    def test_rename_while_replying_finishes_with_old_name(self):
        test, seen = self, []

        class Renaming(ScriptedResponder):
            def generate(self, context):
                seen.append(context["character"]["name"])
                test.rename("지호")
                seen.append(context["character"]["name"])
                return super().generate(context)

        self.restart(responder=Renaming())
        self.say("안녕")
        self.turn()
        self.assertEqual(seen, ["서하", "서하"])
        self.responder = self.app.responder
        self.say("또 안녕")
        self.turn()
        self.assertEqual(seen[2], "지호")

    def test_memory_backend_gets_the_new_persona(self):
        received = []

        def factory(clock):
            memory = defaults.open_storage(self.tmp / "memory.sqlite3").native_memory(clock)
            memory.set_persona = lambda persona: received.append(persona["name"])
            return memory

        self.restart(memory_factory=factory)
        self.rename("지호")
        self.assertEqual(received, ["서하", "지호"])


if __name__ == "__main__":
    unittest.main()
