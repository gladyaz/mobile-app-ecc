#!/usr/bin/env bash
# Builds and installs the Short Drama app onto the connected physical device,
# from THIS worktree.
#
# Building from this worktree is the point: every worktree of this repo builds
# the same application id, so an APK left over from another checkout installs
# over the top and is indistinguishable to adb. On success this writes a build
# stamp that the smokes verify before they trust the app on the phone.
set -euo pipefail
set -a; source "$(dirname "${BASH_SOURCE[0]}")/../config/qa-env.sh"; set +a
cd "$REPO_ROOT"

[[ -f .env.e2e ]] && { set -a; source .env.e2e; set +a; }

SERIAL="$("$ADB" devices | awk 'NR>1 && $2=="device" && $1 !~ /^emulator-/ {print $1; exit}')"
if [[ -z "$SERIAL" ]]; then
  echo "No physical Android device in state 'device'." >&2
  echo "Connect the phone by USB and approve the 'Allow USB debugging' prompt." >&2
  exit 1
fi

# --- QA build contract (see e2e/appium/README.md) --------------------------
# The phone is real hardware on the LAN, so 10.0.2.2 (the Android *emulator*
# loopback alias) would never resolve. The backend must be LAN-reachable.
: "${EXPO_PUBLIC_API_BASE_URL:=http://$(scutil --get LocalHostName).local:3000}"
export EXPO_PUBLIC_API_BASE_URL
export EXPO_PUBLIC_USE_MOCK_DATA=false
export EXPO_PUBLIC_HLS_PLAYBACK_ENABLED=true
export EXPO_PUBLIC_INCLUDE_QA_FIXTURES=false

if [[ "$EXPO_PUBLIC_API_BASE_URL" == *"10.0.2.2"* ]]; then
  echo "refusing to build: EXPO_PUBLIC_API_BASE_URL uses 10.0.2.2, the Android" >&2
  echo "emulator loopback alias, which is unreachable from a real phone." >&2
  exit 1
fi
if [[ "${EXPO_PUBLIC_DEMO_MODE:-}" == "true" ]]; then
  echo "refusing to build: EXPO_PUBLIC_DEMO_MODE=true strips the ads module and" >&2
  echo "swaps in offline demo auth - that is not the app we want to smoke." >&2
  exit 1
fi

echo "Verifying the phone reaches the backend before spending a build on it..."
"$(dirname "${BASH_SOURCE[0]}")/verify-backend.sh"

APP_PACKAGE="$(node -p "require('./app.json').expo.android.package")"

echo
echo "worktree : $REPO_ROOT ($(git rev-parse --short HEAD), $(git rev-parse --abbrev-ref HEAD))"
echo "device   : $SERIAL"
echo "package  : $APP_PACKAGE"
echo "backend  : $EXPO_PUBLIC_API_BASE_URL"
echo "build    : debug (expo run:android)"
echo

npx expo run:android --device "$SERIAL" "$@"

# Record what was installed, so the smokes can refuse a build they cannot
# attribute to this checkout.
node -e '
import("./e2e/appium/config/provenance.mjs").then((m) => {
  const path = m.writeBuildStamp({
    serial: process.argv[1],
    appPackage: process.argv[2],
    installedAt: new Date().toISOString(),
  });
  console.log(`\nbuild stamp written: ${path}`);
});
' "$SERIAL" "$APP_PACKAGE"
