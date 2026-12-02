import json
from pathlib import Path
import subprocess
import sys
import unittest


PERSONAL = Path(__file__).resolve().parents[1] / "personal"


class MaxContentTest(unittest.TestCase):
    def run_worker_code(self, code):
        lines = subprocess.check_output([sys.executable, "-B", "-c", code], cwd=PERSONAL)
        return [json.loads(line) for line in lines.splitlines()]

    def test_presence_preserves_exact_time_and_respects_hidden_time(self):
        events = self.run_worker_code("""
import sys
from types import SimpleNamespace
sys.modules["attachments"] = SimpleNamespace(MAX_DOMAINS=(), MAX_SIZE=0, read_document=None)
from clients import Max
Max.presence(77, {"seen": 1796160000})
Max.presence(77, {"seen": 1796160000000, "status": 0})
Max.presence(77, {"seen": 1796160000, "status": 2})
""")
        exact = {"type": "presence", "peer": "77", "kind": "offline", "at": 1796160000}
        self.assertEqual(events, [exact, exact, {"type": "presence", "peer": "77", "kind": "recently", "at": None}])

    def test_nested_keyboard_and_millisecond_call(self):
        events = self.run_worker_code("""
from types import SimpleNamespace as N
from content import max_content
from worker import emit
button=N(text="Открыть",url="https://example.com")
keyboard=N(type="INLINE_KEYBOARD",keyboard=N(buttons=[[button]]))
call=N(type="CALL",duration=192581,hangup_type=N(value="HUNGUP"),call_type=N(value="AUDIO"))
emit("test", content=max_content(keyboard,False)+max_content(call,False))
""")
        choice, call = events[0]["content"]
        self.assertEqual(choice, {"kind": "choice", "title": "Открыть", "detail": "", "url": "https://example.com"})
        self.assertEqual((call["duration"], call["durationUnit"]), (192, "seconds"))


if __name__ == "__main__":
    unittest.main()
