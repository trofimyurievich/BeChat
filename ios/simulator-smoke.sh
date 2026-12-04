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
xcrun swiftc ios/verify-launch.swift -o "$out/verify-launch"
capture_workspace() {
  local screenshot=$1
  local label=${2:-открыть bechat}
  local view=${3:-workspace}
  for attempt in {1..35}; do
    xcrun simctl io "$simulator" screenshot "$screenshot" >/dev/null 2>&1
    if "$out/verify-launch" "$screenshot" "$label" "$view"; then
      echo "BeChat workspace screen verified in $(basename "$screenshot")"
      return 0
    fi
    sleep 1
  done
  echo "The BeChat workspace screen did not appear" >&2
  return 1
}
xcrun simctl launch "$simulator" ru.onbequick.bechat -workspace https://bechat.invalid -openedWorkspace NO
capture_workspace "$out/launch.png"
xcrun simctl terminate "$simulator" ru.onbequick.bechat
xcrun simctl launch "$simulator" ru.onbequick.bechat -workspace https://bechat.invalid -openedWorkspace NO
capture_workspace "$out/relaunch.png"

xcrun simctl terminate "$simulator" ru.onbequick.bechat
xcrun simctl launch "$simulator" ru.onbequick.bechat -workspace https://bechat.invalid -openedWorkspace YES
capture_workspace "$out/connection-error.png" "повторить подключение"

# Public entry only. The simulator never grants access or signs in to amoCRM.
curl -fsS --max-time 12 https://bechat.onbequick.ru/healthz >/dev/null
xcrun simctl terminate "$simulator" ru.onbequick.bechat
xcrun simctl launch "$simulator" ru.onbequick.bechat -workspace https://bechat.onbequick.ru -openedWorkspace YES
capture_workspace "$out/wkwebview-sign-in.png" "войти через amocrm" web
