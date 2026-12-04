"""Exercise the isolated QA APK using on-screen Android controls."""

import json
import re
import subprocess
import time
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path


QA = Path(__file__).resolve().parent
SCREENS = QA / "screens"
SCREENS.mkdir(exist_ok=True)
PACKAGE = "ru.onbequick.bechat.sms"
DUMP = "/data/local/tmp/bechat-ui.xml"
MARKS = {}


def adb(*args, binary=False, check=True):
    result = subprocess.run(["adb", *map(str, args)], capture_output=True, timeout=30)
    if check and result.returncode:
        raise RuntimeError(f"adb {args[0]} failed: {result.stderr.decode('utf-8', errors='replace').strip()}")
    return result.stdout if binary else result.stdout.decode("utf-8", errors="replace").strip()


def nodes():
    if DUMP not in adb("shell", "uiautomator", "dump", DUMP, check=False):
        return []
    try:
        return list(ET.fromstring(adb("shell", "cat", DUMP)).iter("node"))
    except ET.ParseError:
        return []


def labelled(label):
    expected = " ".join(label.split())
    return lambda node: any(" ".join(node.get(key, "").split()) == expected for key in ("text", "content-desc"))


def locate(*labels, timeout=25):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        for node in nodes():
            if any(labelled(label)(node) for label in labels):
                return node
        time.sleep(0.2)
    raise AssertionError(f"Not present: {labels}")


def bounds(node):
    return [int(number) for number in re.findall(r"\d+", node.get("bounds", ""))]


def tap(node):
    left, top, right, bottom = bounds(node)
    adb("shell", "input", "tap", (left + right) // 2, (top + bottom) // 2)


def screenshot(name, *targets, image=None):
    if image is None:
        image = adb("exec-out", "screencap", "-p", binary=True)
    assert image[:8] == b"\x89PNG\r\n\x1a\n", f"No screenshot for {name}"
    (SCREENS / f"{name}.png").write_bytes(image)
    if targets:
        MARKS[name] = [bounds(target) if isinstance(target, ET.Element) else target for target in targets]
        (QA / "marks.json").write_text(json.dumps(MARKS, indent=2), encoding="utf-8")


def allow_until(final, camera=False):
    end = time.monotonic() + 38
    allowed = 0
    while time.monotonic() < end:
        screen = nodes()
        if any(labelled(final)(node) for node in screen):
            return allowed
        for node in screen:
            resource = node.get("resource-id", "").split("/")[-1]
            if resource in {"permission_allow_button", "permission_allow_foreground_only_button"}:
                if camera:
                    screenshot("camera-permission", node)
                else:
                    screenshot(f"sms-permission-{allowed + 1}", node)
                tap(node)
                allowed += 1
                if camera:
                    return allowed
                break
        time.sleep(0.15)
    if camera and not allowed:
        return allowed
    raise AssertionError(f"Permission workflow did not reach {final}")


def fixture_status():
    with urllib.request.urlopen("http://127.0.0.1:18792/status", timeout=4) as response:
        return json.load(response)


def wait_backend(predicate):
    end = time.monotonic() + 28
    while time.monotonic() < end:
        status = fixture_status()
        if predicate(status):
            return status
        time.sleep(0.75)
    raise AssertionError(f"Backend result incomplete: {fixture_status()}")


def main():
    adb("shell", "wm", "size", "1080x2424")
    adb("shell", "wm", "density", "420")
    adb("shell", "settings", "put", "global", "window_animation_scale", 0)
    adb("shell", "settings", "put", "global", "transition_animation_scale", 0)
    adb("shell", "settings", "put", "global", "animator_duration_scale", 0)
    adb("shell", "cmd", "uimode", "night", "no", check=False)
    adb("shell", "wm", "dismiss-keyguard", check=False)
    adb("shell", "input", "keyevent", 82)
    adb("emu", "gsm", "voice", "home", check=False)
    adb("emu", "gsm", "data", "home", check=False)
    print("Profile:", adb("shell","wm","size"), adb("shell","getprop","ro.build.version.release"), flush=True)
    apk = str(QA / "BeChat-SMS-qa.apk")
    def launch():
        adb("shell","am","start","-W","-n",PACKAGE + "/.MainActivity")
    def permission_state():
        state = adb("shell", "dumpsys", "package", PACKAGE)
        print([l.strip() for l in state.splitlines() if "granted=" in l and
               any(x in l for x in ("SEND_SMS","RECEIVE_SMS","READ_PHONE_STATE","READ_PHONE_NUMBERS"))],flush=True)
        return state
    apk_path = Path(apk)
    assert apk_path.is_file()
    assert "Success" in adb("install", "--no-incremental", "-g", apk_path)
    launch()
    state = permission_state()
    for permission in ("SEND_SMS", "RECEIVE_SMS", "READ_PHONE_STATE"):
        assert "android.permission." + permission + ": granted=true" in state
    assert not fixture_status()["stats"]
    print("Installed the isolated APK with explicit emulator permissions", flush=True)
    scan = locate("Отсканировать QR-код")
    print("The QR step is available after emulator installation",flush=True)
    screenshot("home", scan)
    tap(locate("Включить тёмную тему"))
    screenshot("home-dark", locate("Отсканировать QR-код"))
    tap(locate("Включить светлую тему"))
    tap(locate("Отсканировать QR-код"))
    allow_until("Сканирование QR-кода", camera=True)
    # The fixture camera video waits before exposing the QR, giving the app time to render the scan guide.
    time.sleep(0.6)
    scan_frame = adb("exec-out", "screencap", "-p", binary=True)
    scan_ui = nodes()
    if any(labelled("Сканирование QR-кода")(node) for node in scan_ui):
        screenshot("scanner", [145, 630, 935, 1510], image=scan_frame)

    camera_link = True
    try:
        locate("Выберите рабочую SIM")
    except AssertionError:
        camera_link = False
        screenshot("camera-frame", [146, 730, 933, 1518])
        tap(locate("Закрыть"))
        tap(locate("Ввести код вручную"))
        field = next(node for node in nodes() if node.get("class") == "android.widget.EditText"
                     and node.get("content-desc") == "Код из BeQuick")
        tap(field)
        adb("shell", "input", "text", (QA / "qr-payload.txt").read_text().strip())
        adb("shell", "input", "keyevent", 4)
        tap(locate("Подключиться по коду"))
        locate("Выберите рабочую SIM")
    number = locate("Номер рабочей SIM")
    number = next((node for node in nodes() if node.get("class") == "android.widget.EditText"
                   and node.get("content-desc") == "Номер рабочей SIM"), number)
    assert number.get("class") == "android.widget.EditText", "No Android SIM number field"
    if not re.fullmatch(r"\+?[0-9]{7,15}", number.get("text", "")):
        tap(number)
        adb("shell", "input", "text", "15555550101")
        adb("shell", "input", "keyevent", 4)
    button = locate("Подключить телефон")
    screenshot("sim", button)
    tap(button)
    # Android 13+ enables an optional system notification prompt after pairing.
    allow_until("На связи с BeChat")
    status_node = locate("На связи с BeChat")
    screenshot("connected", status_node)
    status = wait_backend(lambda result: result["stats"].get("/sms-device/pair 200") == 1
                          and result["stats"].get("/sms-device/sync 200", 0) >= 2
                          and len(result["simRoutes"]) == 1 and result["simRoutes"][0]["online"])
    assert status["messages"] == 0
    print(adb("emu", "sms", "send", "15555550199", "Test-sms-from-a-fixture"))
    status = wait_backend(lambda result: result["messages"] == 1)
    status["cameraLink"] = camera_link
    (QA / "results.json").write_text(json.dumps(status, indent=2), encoding="utf-8")
    print("Passed: runtime SMS permissions, both themes, pairing, heartbeat and emulator inbound SMS. Camera-linked:", camera_link)
    tap(locate("Поставить на паузу"))
    screenshot("paused", locate("На паузе"))
    end = time.monotonic() + 15
    while PACKAGE + "/.RelayService" in adb("shell", "dumpsys", "activity", "services", PACKAGE):
        if time.monotonic() >= end:
            raise AssertionError("BeChat SMS foreground service remained active while paused")
        time.sleep(0.5)
    queue_request = urllib.request.Request("http://127.0.0.1:18792/queue-outgoing", method="POST")
    with urllib.request.urlopen(queue_request, timeout=15) as result:
        assert json.load(result)["status"] == "queued"
    assert fixture_status()["outgoing"] == "queued"
    tap(locate("Возобновить"))
    locate("На связи с BeChat")
    status = wait_backend(lambda result: result.get("outgoing") in ("sent", "delivered"))
    assert status["messages"] == 2
    screenshot("activity", locate("Отправлено сегодня: 1\nПолучено сегодня: 1"))
    adb("shell", "input", "keyevent", "KEYCODE_HOME")
    end = time.monotonic() + 15
    while True:
        activities = adb("shell", "dumpsys", "activity", "activities")
        resumed = [line for line in activities.splitlines() if re.search(r"mResumedActivity|topResumedActivity", line)]
        if resumed and all(PACKAGE not in line for line in resumed):
            break
        if time.monotonic() >= end:
            raise AssertionError("BeChat SMS stayed in the foreground after Home")
        time.sleep(0.5)
    adb("emu", "sms", "send", "15555550199", "Test-sms-while-in-background")
    wait_backend(lambda result: result["messages"] == 3)
    launch()
    locate("На связи с BeChat")
    try:
        adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
        screenshot("offline", locate("Нет связи с BeChat. Повторяем подключение", timeout=40))
    finally:
        adb("shell", "cmd", "connectivity", "airplane-mode", "disable")
    locate("На связи с BeChat", timeout=40)
    adb("reboot")
    end = time.monotonic() + 150
    while adb("shell", "getprop", "sys.boot_completed", check=False) != "1":
        if time.monotonic() >= end:
            raise AssertionError("Android did not complete boot after reboot")
        time.sleep(1)
    adb("shell", "wm", "dismiss-keyguard", check=False)
    after_boot = fixture_status()["stats"]["/sms-device/sync 200"]
    heartbeat = wait_backend(lambda result: result["stats"]["/sms-device/sync 200"] > after_boot)
    assert heartbeat["stats"]["/sms-device/pair 200"] == 1
    assert heartbeat["messages"] == 3
    launch()
    screenshot("reboot", locate("Отправлено сегодня: 1\nПолучено сегодня: 2"))
    status = fixture_status()
    status.update({"installMode":"adb-emulator","resumed":True})
    status["cameraLink"] = camera_link
    status["receivedInBackground"] = True
    status["reconnectedAfterAirplaneMode"] = True
    status["heartbeatAfterReboot"] = True
    print("RESULTS",status,flush=True)
    (QA / "results.json").write_text(json.dumps(status, indent=2), encoding="utf-8")
    assert camera_link, "Camera input required manual code. Backend and manual app flow passed."


if __name__ == "__main__":
    try:
        main()
    except Exception:
        screenshot("failure")
        print([(n.get("package"), n.get("text"), n.get("content-desc")) for n in nodes() if n.get("text") or n.get("content-desc")][:30])
        print(adb("logcat", "-b", "crash", "-d", "-t", 80, check=False))
        raise
