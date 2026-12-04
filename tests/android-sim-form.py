"""Exercise the setup form on the isolated APK without submitting SIM data."""

import re
import subprocess
import time
from xml.etree import ElementTree

APP = "ru.onbequick.bechat.sms"
DUMP = "/data/local/tmp/bechat-ui.xml"


def adb(*args):
    return subprocess.check_output(["adb", *args], text=True, encoding="utf-8")


def nodes():
    adb("shell", "uiautomator", "dump", DUMP)
    return list(ElementTree.fromstring(adb("exec-out", "cat", DUMP)).iter("node"))


def wait_node(text, attribute="text", scroll=False):
    for attempt in range(10):
        tree = nodes()
        for node in tree:
            if node.get("package") == APP and node.get(attribute) == text:
                return node
        if scroll and attempt % 2:
            left, top, right, bottom = map(int, re.findall(r"\d+", tree[0].get("bounds")))
            x = str((left + right) // 2)
            step = (bottom - top) // 4
            adb("shell", "input", "swipe", x, str(bottom - step), x, str(top + step), "280")
        time.sleep(0.4)
    raise AssertionError(f"Android UI did not expose {attribute}={text!r}")


def tap(text, attribute="text", scroll=False):
    bounds = wait_node(text, attribute, scroll).get("bounds")
    left, top, right, bottom = map(int, re.findall(r"\d+", bounds))
    adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))


def enter(text):
    adb("shell", "input", "text", text)
    adb("shell", "input", "keyevent", "KEYCODE_BACK")


def main():
    wait_node("Подключите телефон")
    tap("Ввести код вручную", scroll=True)
    tap("Код из BeQuick", "content-desc", scroll=True)
    enter("a" * 43)
    tap("Подключиться по коду", scroll=True)
    wait_node("Выберите рабочую SIM")
    tap("Название канала", "content-desc", scroll=True)
    enter("TestSIM")
    wait_node("TestSIM", scroll=True)
    adb("shell", "wm", "user-rotation", "lock", "1")
    try:
        # Wait for the new configuration before checking the restored field.
        for _ in range(20):
            window = adb("shell", "dumpsys", "window", "displays")
            if re.search(r"\bmRotation=ROTATION_90\b", window):
                break
            time.sleep(0.5)
        else:
            raise AssertionError("Android emulator did not rotate")
        wait_node("TestSIM", scroll=True)
        print("SIM form draft survived Android activity recreation")
    finally:
        adb("shell", "wm", "user-rotation", "free")


if __name__ == "__main__":
    main()

