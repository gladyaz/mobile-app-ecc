#!/usr/bin/env bash
# Builds (or reuses) and installs the Short Drama app onto the connected
# physical device, from THIS worktree, without any interactive picker.
#
# TWO DIFFERENT DEVICE IDENTITIES - do not conflate them:
#
#   adb serial   DYRC4DQOS84TIJ5T   adb -s ...,  Appium appium:udid
#   Expo name    25078RA3EY         expo run:android --device
#
# Expo's --device resolves through AndroidDeviceManager.resolveFromNameAsync(),
# an exact match on the device NAME, which Expo derives from the `model:` field
# of `adb devices -l`. Passing the adb serial there always fails with
# "Could not find device with name: <serial>". The name is derived at run time
# from the serial by resolveExpoDeviceName() so swapping phones needs no edit.
#
# On success this writes a build stamp the smokes verify before they trust the
# app on the phone.
set -euo pipefail
set -a; source "$(dirname "${BASH_SOURCE[0]}")/../config/qa-env.sh"; set +a
cd "$REPO_ROOT"

[[ -f .env.e2e ]] && { set -a; source .env.e2e; set +a; }

FORCE_BUILD=0
EXPO_ARGS=()
for arg in "$@"; do
  case "$arg" in
    --force-build) FORCE_BUILD=1 ;;
    *) EXPO_ARGS+=("$arg") ;;
  esac
done

# --- device identities -----------------------------------------------------
SERIAL="${ANDROID_SERIAL:-$("$ADB" devices | awk 'NR>1 && $2=="device" && $1 !~ /^emulator-/ {print $1; exit}')}"
if [[ -z "$SERIAL" ]]; then
  echo "No physical Android device in state 'device'." >&2
  echo "Connect the phone by USB and approve the 'Allow USB debugging' prompt." >&2
  exit 1
fi
EXPO_DEVICE_NAME="$(node -e '
import("./e2e/appium/config/device.mjs")
  .then((m) => process.stdout.write(m.resolveExpoDeviceName(process.argv[1])))
  .catch((e) => { console.error(e.message); process.exit(1); });
' "$SERIAL")"

# --- QA build contract (shared with the bundler) ---------------------------
set -a; source "$(dirname "${BASH_SOURCE[0]}")/../config/qa-build-env.sh"; set +a

echo "Verifying the phone reaches the backend before spending a build on it..."
"$(dirname "${BASH_SOURCE[0]}")/verify-backend.sh"

APP_PACKAGE="$(node -p "require('./app.json').expo.android.package")"
APK="android/app/build/outputs/apk/debug/app-debug.apk"

# --- rebuild only when something the APK is made of actually changed --------
BUILD_MODE="rebuilt"
if [[ "$FORCE_BUILD" -eq 0 && -f "$APK" ]]; then
  STALE="$(find src plugins app.json app.config.js package.json package-lock.json \
             android/app/src android/app/build.gradle android/build.gradle \
             -newer "$APK" 2>/dev/null | head -5)"
  if [[ -z "$STALE" ]]; then
    BUILD_MODE="reused"
  else
    echo "Rebuilding - these inputs are newer than the APK:"
    printf '  %s\n' $STALE
  fi
fi

echo
echo "worktree    : $REPO_ROOT ($(git rev-parse --short HEAD), $(git rev-parse --abbrev-ref HEAD))"
echo "adb serial  : $SERIAL"
echo "expo device : $EXPO_DEVICE_NAME"
echo "package     : $APP_PACKAGE"
echo "backend     : $EXPO_PUBLIC_API_BASE_URL"
echo "build       : debug ($BUILD_MODE)"
echo

# --no-bundler: this script's job is to get a verified binary onto the phone.
# Metro is started separately (npm run qa:appium:bundler) so installing does
# not block on a long-lived dev server.
if [[ "$BUILD_MODE" == "reused" ]]; then
  echo "Installing the existing APK (no gradle run - nothing it is built from changed)."
  npx expo run:android --device "$EXPO_DEVICE_NAME" --binary "$APK" --no-bundler "${EXPO_ARGS[@]+"${EXPO_ARGS[@]}"}"
else
  npx expo run:android --device "$EXPO_DEVICE_NAME" --no-bundler "${EXPO_ARGS[@]+"${EXPO_ARGS[@]}"}"
fi

# Record what was installed, so the smokes can refuse a build they cannot
# attribute to this checkout.
node -e '
import("./e2e/appium/config/provenance.mjs").then((m) => {
  const path = m.writeBuildStamp({
    serial: process.argv[1],
    appPackage: process.argv[2],
    apkPath: process.argv[3],
    buildMode: process.argv[4],
    installedAt: new Date().toISOString(),
  });
  console.log(`\nbuild stamp written: ${path}`);
});
' "$SERIAL" "$APP_PACKAGE" "$APK" "$BUILD_MODE"
