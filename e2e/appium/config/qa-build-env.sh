#!/usr/bin/env bash
# The QA build contract, shared by the installer and the bundler.
#
# This lives in one file because a debug build gets its JS from Metro at run
# time, and EXPO_PUBLIC_* values are inlined by Metro when it builds the
# bundle - NOT baked into the APK. Applying the contract only when installing
# produced an app that rendered "EXPO_PUBLIC_API_BASE_URL is not set.", i.e. a
# smoke that would have been testing an app with no backend at all.
#
# Source AFTER qa-env.sh and after any .env.e2e.
: "${EXPO_PUBLIC_API_BASE_URL:=http://$(scutil --get LocalHostName).local:3000}"
export EXPO_PUBLIC_API_BASE_URL
export EXPO_PUBLIC_USE_MOCK_DATA=false
export EXPO_PUBLIC_HLS_PLAYBACK_ENABLED=true
export EXPO_PUBLIC_INCLUDE_QA_FIXTURES=false

# The phone is real hardware on the LAN, so 10.0.2.2 (the Android *emulator*
# loopback alias) would never resolve.
if [[ "$EXPO_PUBLIC_API_BASE_URL" == *"10.0.2.2"* ]]; then
  echo "refusing: EXPO_PUBLIC_API_BASE_URL uses 10.0.2.2, the Android emulator" >&2
  echo "loopback alias, which is unreachable from a real phone." >&2
  exit 1
fi
if [[ "${EXPO_PUBLIC_DEMO_MODE:-}" == "true" ]]; then
  echo "refusing: EXPO_PUBLIC_DEMO_MODE=true strips the ads module and swaps in" >&2
  echo "offline demo auth - that is not the app we want to smoke." >&2
  exit 1
fi
