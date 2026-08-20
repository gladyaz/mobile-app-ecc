#!/usr/bin/env bash
# Starts Metro for the smoke run.
#
# The debug APK carries no bundled JS (verified: no index.android.bundle in
# the archive), so the app fetches its JS from Metro at launch. Without this
# the app installs and starts but never renders a screen, and Smoke 1 would
# report "login screen not reached" for what is really a missing bundler.
#
# `adb reverse` here maps only Metro's port. The BACKEND is deliberately left
# on the LAN - tunnelling it over USB would hide real network failures, which
# is exactly what verify-backend.sh exists to catch.
set -euo pipefail
set -a; source "$(dirname "${BASH_SOURCE[0]}")/../config/qa-env.sh"; set +a
cd "$REPO_ROOT"

[[ -f .env.e2e ]] && { set -a; source .env.e2e; set +a; }
# Metro inlines EXPO_PUBLIC_* into the bundle it serves, so the bundler needs
# the same contract as the build. Without it the app renders with no backend.
set -a; source "$(dirname "${BASH_SOURCE[0]}")/../config/qa-build-env.sh"; set +a

METRO_PORT="${METRO_PORT:-8081}"
SERIAL="${ANDROID_SERIAL:-$("$ADB" devices | awk 'NR>1 && $2=="device" && $1 !~ /^emulator-/ {print $1; exit}')}"
[[ -n "$SERIAL" ]] || { echo "No physical Android device connected." >&2; exit 1; }

"$ADB" -s "$SERIAL" reverse "tcp:$METRO_PORT" "tcp:$METRO_PORT" >/dev/null
echo "adb reverse tcp:$METRO_PORT -> $SERIAL"
echo "backend     : $EXPO_PUBLIC_API_BASE_URL"
echo "Starting Metro on port $METRO_PORT (leave this running)."
exec npx expo start --port "$METRO_PORT"
