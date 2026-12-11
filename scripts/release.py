"""Package the BeChat Node server and the amoCRM widget from release sources."""
import argparse
import hashlib
import io
import xml.etree.ElementTree as ET
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
TOP = (".env.example", ".dockerignore", "Dockerfile", "compose.yaml", "package.json", "package-lock.json", "README.md", "channel-icon.svg")

# Release containing the signed 1.2.3 APK (there is no separate sms-v1.2.3 tag).
SMS_SOURCE_TAG = "v2.0.0"
SMS_SHA256 = "a8ea09ccc9eb6fd358ddbde56310b3039c359b588011e9f3b2a308e422b6e4b2"

def check_versions():
    android = ET.parse(ROOT / "android/AndroidManifest.xml").getroot()
    sms = android.attrib["{http://schemas.android.com/apk/res/android}versionName"]
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    project = (ROOT / "ios/BeChat.xcodeproj/project.pbxproj").read_text(encoding="utf-8")
    if f"Подписанное приложение {sms} " not in readme or f"BeChat-Server-{VERSION}.zip" not in readme:
        raise ValueError("README release versions differ from package or Android manifest")
    if project.count(f"MARKETING_VERSION = {VERSION};") != 2:
        raise ValueError("Check iOS Debug and Release marketing versions")
    if json.loads((ROOT / "widget/manifest.json").read_bytes())["widget"]["version"] != VERSION:
        raise ValueError("Check widget version")
    return sms

def bundle(items):
    stream = io.BytesIO()
    with ZipFile(stream, "w", compression=ZIP_DEFLATED) as archive:
        for name, data in sorted(items):
            if (Path(name).suffix in {".md", ".txt", ".html", ".css", ".js", ".mjs", ".cjs", ".json", ".svg", ".sh", ".py", ".yaml", ".yml"}
                    or Path(name).name in {".env.example", ".dockerignore", "Dockerfile", "Caddyfile"}):
                data = data.replace(b"\r\n", b"\n")
            info = ZipInfo(name, (2026, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = (0o100755 if name.endswith(".sh") else 0o100644) << 16
            archive.writestr(info, data, compress_type=ZIP_DEFLATED)
    return stream.getvalue()

def files(directory):
    for path in (ROOT / directory).rglob("*"):
        if not path.is_file():
            continue
        if directory == "docs" and path.name.startswith("audit-"):
            # Audit evidence lives alongside the source tree, outside deployment.
            continue
        if directory == "personal" and (path.parent != ROOT / directory or path.suffix not in (".py", ".txt")):
            continue
        if directory == "dist" and (path.name.startswith("portrait-") or path.name in ("orbit.pdf", "orbit.jpg")):
            continue
        if directory == "server" and ((path.suffix != ".mjs" and path.name != "max-root.pem") or path.name == "user.mjs"):
            continue
        yield path.relative_to(ROOT).as_posix(), path.read_bytes()

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, default=ROOT / "build" / "release")
    parser.add_argument("--apk", type=Path, help="Include the signed BeChat SMS app as a download on the server")
    parser.add_argument("--official", action="store_true", help="Require the pinned official relay instead of a self-hosted build")
    parser.add_argument("--sms-tag", action="store_true", help="Print the relay release tag for CI")
    args = parser.parse_args()
    sms = check_versions()
    if args.sms_tag:
        print(SMS_SOURCE_TAG)
        return
    if args.official and not args.apk:
        parser.error("--official requires --apk")
    output = args.out.resolve()
    output.mkdir(parents=True, exist_ok=True)
    widget = bundle((name.removeprefix("widget/"), data) for name, data in files("widget"))
    public_entries = dict((name.removeprefix("widget/"), data) for name, data in files("widget"))
    manifest = json.loads(public_entries["manifest.json"])
    manifest["locations"].append("widget_page")
    manifest["left_menu"] = {
        "bechat": {"title":"advanced.title", "icon":"images/bechat.svg", "sort":{"after":"leads"}},
    }
    public_entries["manifest.json"] = json.dumps(manifest, ensure_ascii=False, indent=2).encode()
    public = bundle(public_entries.items())
    entries = [(name, (ROOT / name).read_bytes()) for name in TOP]
    for directory in ("server", "dist", "deploy", "docs", "tests", "personal"):
        entries.extend(files(directory))
    if args.apk:
        data = args.apk.read_bytes()
        if args.official and hashlib.sha256(data).hexdigest() != SMS_SHA256:
            raise ValueError(f"Expected the verified BeChat SMS {sms} artifact")
        with ZipFile(io.BytesIO(data)) as apk:
            if apk.testzip() or "classes.dex" not in apk.namelist():
                raise ValueError("Invalid SMS APK")
        entries.append(("dist/downloads/BeChat-SMS.apk", data))
    entries.append(("widget.zip", widget))
    server = bundle(entries)
    for name, data in [("widget.zip", widget), ("widget-public.zip", public), (f"BeChat-Server-{VERSION}.zip", server)]:
        with ZipFile(io.BytesIO(data)) as check:
            if check.testzip() or len(set(check.namelist())) != len(check.namelist()):
                raise ValueError(f"Invalid archive: {name}")
        (output / name).write_bytes(data)
        print(hashlib.sha256(data).hexdigest(), name)

if __name__ == "__main__":
    main()

