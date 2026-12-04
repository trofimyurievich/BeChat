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
    return lambda node: label in (node.get("text"), node.get("content-desc"))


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
    deadline = time.monotonic() + 40
    while adb("shell", "test -d /sdcard && echo mounted", check=False) != "mounted":
        if time.monotonic() >= deadline:
            raise RuntimeError("Android shared storage is not mounted after boot")
        time.sleep(0.5)
    adb("shell", "mkdir", "-p", "/sdcard/Download")
    adb("push",apk,"/sdcard/Download/BeChat.apk")
    adb("shell","am","start","-W","-a","android.intent.action.VIEW","-d",
        "content://com.android.externalstorage.documents/document/primary%3ADownload","-t","vnd.android.document/directory",check=False)

    for i in range(12):
        if adb("shell","pm","path",PACKAGE,check=False).startswith("package:"):
            break
        screen=nodes()
        print("Files install",i,[(n.get("text"),n.get("resource-id")) for n in screen if n.get("text")][:12],flush=True)
        screenshot("files-%02d"%i)
        def by_text(*options):
            return next((n for option in options for n in screen if n.get("text","").lower()==option),None)
        choice=by_text("install","settings","allow from this source","bechat.apk","bechat","downloads","continue","ok")
        if choice is None:
            time.sleep(1)
            continue
        if labelled("Allow from this source")(choice):
            toggle=next((n for n in screen if n.get("checkable")=="true"),None)
            if toggle is not None and toggle.get("checked")=="false":
                tap(toggle)
                time.sleep(1)
            adb("shell","input","keyevent",4)
        else:
            tap(choice)
        time.sleep(1)
    direct=adb("shell","pm","path",PACKAGE,check=False).startswith("package:")
    print("Installed from Files:",direct,flush=True)
    assert direct
    launch()
    tap(locate("Разрешить SMS"))
    def step(index,*labels):
        screen=nodes()
        print("Step",index,[(n.get("text"),n.get("content-desc")) for n in screen if n.get("text") or n.get("content-desc")][:24],flush=True)
        target=locate(*labels,timeout=7)
        screenshot(index,target)
        tap(target)
    step("01-denial","Close")
    assert not fixture_status()["stats"]
    permission_state()
    step("02-bechat","Открыть настройки")
    step("03-info","More options")
    step("04-menu","Allow restricted settings","Allow access to restricted settings")
    time.sleep(1.0)
    screen=nodes()
    print("Confirmation",[(n.get("text"),n.get("content-desc")) for n in screen if n.get("text") or n.get("content-desc")][:20],flush=True)
    for n in screen:
        if n.get("text","").lower() in ("allow","ok","confirm"):
            screenshot("05-confirm",n)
            tap(n)
            break
    step("06-app-permissions","Permissions")
    step("07-permissions","SMS")
    step("08-allow","Allow")
    time.sleep(0.8)
    adb("shell","input","keyevent",4)
    step("09-phone","Phone")
    step("10-allow","Allow")
    time.sleep(0.8)
    for _ in range(3):
        adb("shell","input","keyevent",4)
        time.sleep(0.7)
    state=permission_state()
    for x in ("SEND_SMS","RECEIVE_SMS","READ_PHONE_STATE"):
        assert "android.permission."+x+": granted=true" in state
    allowed=True
    assert not fixture_status()["stats"]
    print("Passed: Files install, system denial, Android Settings configuration, resume",flush=True)
    scan = locate("Отсканировать QR-код")
    print("Returning from Settings reached the QR step",flush=True)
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
    locate("На паузе")
    tap(locate("Возобновить"))
    locate("На связи с BeChat")
    status.update({"filesInstall":direct,"filesGranted":allowed,"filesDeniedInitially":True,"resumed":True})
    print("RESULTS",status,flush=True)
    (QA / "results.json").write_text(json.dumps(status, indent=2), encoding="utf-8")
    assert direct, "Installer flow did not finish"
    assert allowed, "The Files installer did not allow SMS on this Android image"
    assert camera_link, "Camera input required manual code. Backend and manual app flow passed."


if __name__ == "__main__":
    try:
        main()
    except Exception:
        screenshot("failure")
        print([(n.get("package"), n.get("text"), n.get("content-desc")) for n in nodes() if n.get("text") or n.get("content-desc")][:30])
        print(adb("logcat", "-b", "crash", "-d", "-t", 80, check=False))
        raise
