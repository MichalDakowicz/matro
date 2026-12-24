#!/bin/sh
# Builds the Android app for a release, not signed: the home server runs this without any key and signs afterwards (docs/releasing.md).
# Needs `npm ci` before it, JAVA_HOME (JDK 17), ANDROID_HOME and apps/mobile/google-services.json, which is not in the repo.
# Leaves apps/mobile/android/app/build/outputs/apk/release/app-release-unsigned.apk
set -eu
cd "$(dirname "$0")/../apps/mobile"
# Without it the app builds fine and never gets a push alert.
[ -f google-services.json ] || { echo 'apps/mobile/google-services.json is missing' >&2; exit 1; }
rm -rf android
EXPO_NO_TELEMETRY=1 node ../../node_modules/expo/bin/cli prebuild --platform android --no-install
cd android
# The template signs releases with a public debug key. Without that line Gradle names the file app-release-unsigned.apk.
sed -i '/signingConfig signingConfigs\.debug/d' app/build.gradle
# arm64-v8a alone crashes on x86_64 devices.
sh ./gradlew --no-daemon --console=plain :app:assembleRelease -PreactNativeArchitectures=arm64-v8a,x86_64
test -f app/build/outputs/apk/release/app-release-unsigned.apk
