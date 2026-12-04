"""Exercise the setup form on the isolated APK without submitting SIM data."""

import os
import re
import subprocess
import time
from pathlib import Path
from xml.etree import ElementTree

APP = "ru.onbequick.bechat.sms"
DUMP = "/data/local/tmp/bechat-ui.xml"


def adb(*args):
    return subprocess.check_output(["adb", *args], text=True, encoding="utf-8")


def nodes():
    result = adb("shell", "uiautomator", "dump", DUMP)
    if DUMP not in result:
        return []
    return list(ElementTree.fromstring(adb("exec-out", "cat", DUMP)).iter("node"))


def matches(node, value, attribute):
    if node.get("package") != APP:
        return False
    if attribute:
        return node.get(attribute) == value
    return node.get("class") == "android.widget.EditText" and (
        node.get("text") in value or node.get("content-desc") in value
    )


def bounds(node):
    return list(map(int, re.findall(r"\d+", node.get("bounds"))))


def wait_node(value, attribute="text", viewport=False, scroll=False):
    visible = []
    for attempt in range(12):
        tree = nodes()
        if not tree:
            time.sleep(0.5)
            continue
        left, top, right, bottom = bounds(tree[0])
        height = bottom - top
        for node in tree:
            if matches(node, value, attribute):
                _, start, _, end = bounds(node)
                if not viewport or (end - start > 10 and top + height * 0.06 < (start + end) / 2 < bottom - height * 0.09):
                    return node
        if scroll:
            x = str((left + right) // 2)
            step = height // 4
            adb("shell", "input", "swipe", x, str(bottom - step), x, str(top + step), "280")
        visible = [(node.get("class"), node.get("text"), node.get("content-desc"), node.get("bounds"))
                   for node in tree if node.get("package") == APP and (node.get("text") or node.get("content-desc"))]
        time.sleep(0.4)
    raise AssertionError(f"Android UI did not expose {attribute}={value!r}. Visible nodes: {visible}")


def tap(value, attribute="text", scroll=False):
    left, top, right, bottom = bounds(wait_node(value, attribute, viewport=True, scroll=scroll))
    adb("shell", "input", "touchscreen", "tap", str((left + right) // 2), str((top + bottom) // 2))


def keyboard_visible():
    state = adb("shell", "dumpsys", "input_method")
    shown = re.search(r"(?m)^\s*mInputShown=(true|false)\s*$", state)
    if not shown:
        raise AssertionError("Android did not report keyboard visibility")
    return shown[1] == "true"


def enter(text, labels):
    remaining = text
    for attempt in range(5):
        for start in range(0, len(remaining), 8):
            adb("shell", "input", "text", remaining[start:start + 8])
        field = wait_node(labels, None)
        value = field.get("text", "")
        if value == text:
            shown = keyboard_visible()
            if shown:
                adb("shell", "input", "keyevent", "KEYCODE_BACK")
                if wait_node(labels, None).get("text") != text:
                    raise AssertionError("Closing the Android keyboard changed the field value")
            print(f"Android text entry retained its value (soft keyboard visible: {shown})")
            return
        if value in labels:
            value = ""
        if not text.startswith(value):
            raise AssertionError("Android input produced an unexpected field value")
        remaining = text[len(value):]
        if attempt < 4:
            tap(labels, None, scroll=True)
            adb("shell", "input", "keyevent", "KEYCODE_MOVE_END")
    raise AssertionError("Android input missed part of the test value")


def shot(name):
    if "BECHAT_ANDROID_SHOTS" in os.environ:
        path = Path(os.environ["BECHAT_ANDROID_SHOTS"])
        path.mkdir(parents=True, exist_ok=True)
        (path / (name + ".png")).write_bytes(subprocess.check_output(["adb", "exec-out", "screencap", "-p"]))


def main():
    wait_node("Подключите телефон")
    shot("setup")
    tap("Ввести код вручную", scroll=True)
    code = ("Код из BeQuick", "Вставьте одноразовый код")
    tap(code, None, scroll=True)
    enter("a" * 43, code)
    tap("Подключиться по коду", scroll=True)
    wait_node("Выберите рабочую SIM")
    name = ("Название канала", "Например, «Отдел продаж»")
    tap(name, None, scroll=True)
    enter("TestSIM", name)
    wait_node("TestSIM", scroll=True)
    shot("sim-portrait")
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
        shot("sim-landscape")
        print("SIM form draft survived Android activity recreation")
    finally:
        adb("shell", "wm", "user-rotation", "free")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        shot("failure")
        print(adb("logcat", "-d", "-s", "AndroidRuntime:E"))
        raise
