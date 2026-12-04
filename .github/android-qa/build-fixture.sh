#!/usr/bin/env bash
set -euo pipefail

qa="$(cd -- "$(dirname -- "$0")" && pwd)"
repo="$(cd -- "$qa/../.." && pwd)"
stage="$(mktemp -d "$qa/copy.XXXXXX")"
mkdir -p "$stage/scripts"
cp -r "$repo/android" "$stage/android"
cp "$repo/scripts/android-release.mjs" "$stage/scripts/"
mkdir -p "$stage/android/res/xml" "$stage/android/res/raw"
cp "$qa/bechat_qa.pem" "$stage/android/res/raw/bechat_qa.pem"
cat > "$stage/android/res/xml/qa_trust.xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="false">
        <trust-anchors><certificates src="@raw/bechat_qa" /></trust-anchors>
    </base-config>
</network-security-config>
XML
sed -i 's/<application /<application android:networkSecurityConfig="@xml\/qa_trust" /' "$stage/android/AndroidManifest.xml"
export BECHAT_APK_PASSWORD="$(node -p "require('node:crypto').randomBytes(18).toString('hex')")"
"${JAVA_HOME:?}/bin/keytool" -genkeypair -alias fixture -keyalg RSA -keysize 2048 -validity 2 \
    -dname 'CN=BeChat QA signing' -storetype PKCS12 -keystore "$stage/fixture-signing.p12" -storepass:env BECHAT_APK_PASSWORD
node "$stage/scripts/android-release.mjs" "${QA_ZXING_JAR:-$qa/zxing-core-3.5.4.jar}" \
    "$stage/fixture-signing.p12" fixture "$qa/BeChat-SMS-qa.apk" 'https://10.0.2.2:18791'
