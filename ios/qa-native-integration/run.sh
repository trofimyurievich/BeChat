#!/usr/bin/env bash
set -euo pipefail

out=$1
mkdir -p "$out/certificates"
certificates="$out/certificates"
cat > "$certificates/ca.conf" <<'EOT'
[ req ]
distinguished_name = name
x509_extensions = ca
prompt = no
[ name ]
CN = BeChat Simulator Fixture CA
[ ca ]
basicConstraints = critical,CA:TRUE
keyUsage = critical,keyCertSign,cRLSign
EOT
cat > "$certificates/server.ext" <<'EOT'
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = DNS:localhost,IP:127.0.0.1
EOT
openssl req -new -x509 -sha256 -newkey rsa:2048 -nodes -days 2 -config "$certificates/ca.conf" \
  -keyout "$certificates/ca.key" -out "$certificates/ca.pem" 2>/dev/null
openssl req -new -sha256 -newkey rsa:2048 -nodes -subj '/CN=localhost' \
  -keyout "$certificates/server.key" -out "$certificates/server.csr" 2>/dev/null
openssl x509 -req -sha256 -days 2 -in "$certificates/server.csr" -CA "$certificates/ca.pem" \
  -CAkey "$certificates/ca.key" -CAcreateserial -extfile "$certificates/server.ext" -out "$certificates/server.pem"
python3 -u ios/qa-native-integration/fixture.py "$certificates/server.pem" "$certificates/server.key" > "$out/fixture.log" 2>&1 &
fixture=$!
simulator=$(xcrun simctl list devices available -j | python3 -c '
import json,sys
for runtime, entries in reversed(list(json.load(sys.stdin)["devices"].items())):
    for device in entries:
        if ".iOS-" in runtime and device.get("isAvailable") and "iPhone" in device["name"]:
            print(device["udid"])
            raise SystemExit
raise SystemExit("iPhone Simulator unavailable")
')
finish() {
  result=$?
  if test -d "$out/result.xcresult"; then
    xcrun xcresulttool export attachments --path "$out/result.xcresult" --output-path "$out/attachments" || true
    xcrun xcresulttool get test-results summary --path "$out/result.xcresult" > "$out/summary.json" || true
  fi
  xcrun simctl io "$simulator" screenshot "$out/final.png" >/dev/null 2>&1 || true
  xcrun simctl shutdown "$simulator" || true
  kill "$fixture" 2>/dev/null || true
  cat "$out/fixture.log"
  exit "$result"
}
trap finish EXIT
curl -fsS --ipv4 --max-time 10 --retry 4 --retry-connrefused --cacert "$certificates/ca.pem" https://localhost:10443/ >/dev/null
xcrun simctl boot "$simulator"
xcrun simctl bootstatus "$simulator" -b
xcrun simctl keychain "$simulator" add-root-cert "$certificates/ca.pem"
xcrun simctl status_bar "$simulator" override --time "9:41" --dataNetwork wifi --wifiMode active --wifiBars 3 --batteryState charged --batteryLevel 100
xcodebuild test -project ios/BeChat.xcodeproj -scheme BeChat -configuration Debug \
  -destination "id=$simulator" -derivedDataPath "$out/DerivedData" \
  -parallel-testing-enabled NO -resultBundlePath "$out/result.xcresult"
