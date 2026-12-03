#!/usr/bin/env bash
set -euo pipefail

out=$1
mkdir -p "$out"
simulator=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
devices = json.load(sys.stdin)["devices"]
for runtime, entries in reversed(list(devices.items())):
    for device in entries:
        if ".iOS-" in runtime and device.get("isAvailable") and "iPhone" in device["name"]:
            print(device["udid"])
            raise SystemExit
raise SystemExit("No hosted iPhone Simulator is available")
')
xcrun simctl boot "$simulator"
trap 'xcrun simctl shutdown "$simulator" || true' EXIT
xcodebuild -project ios/BeChat.xcodeproj -scheme BeChat -configuration Debug \
  -sdk iphonesimulator -destination "id=$simulator" \
  -derivedDataPath "$out/DerivedData" CODE_SIGNING_ALLOWED=NO build -quiet
xcrun simctl bootstatus "$simulator" -b
xcrun simctl install "$simulator" "$out/DerivedData/Build/Products/Debug-iphonesimulator/BeChat.app"
xcrun simctl status_bar "$simulator" override --time "9:41" --dataNetwork wifi --wifiMode active --wifiBars 3 --batteryState charged --batteryLevel 100
xcrun simctl launch "$simulator" ru.onbequick.bechat -workspace https://bechat.invalid -openedWorkspace NO
xcrun simctl io "$simulator" screenshot "$out/launch.png"
xcrun simctl terminate "$simulator" ru.onbequick.bechat
xcrun simctl launch "$simulator" ru.onbequick.bechat -workspace https://bechat.invalid -openedWorkspace NO
xcrun simctl io "$simulator" screenshot "$out/relaunch.png"
