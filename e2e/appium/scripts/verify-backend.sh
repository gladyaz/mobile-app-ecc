#!/usr/bin/env bash
# Verifies the PHONE can reach the local backend, before anything is built.
#
# Deliberately does NOT use `adb reverse`: that tunnels through USB and would
# make an unreachable LAN look healthy, which is exactly the failure this
# check exists to catch.
set -euo pipefail
set -a; source "$(dirname "${BASH_SOURCE[0]}")/../config/qa-env.sh"; set +a
cd "$REPO_ROOT"

[[ -f .env.e2e ]] && { set -a; source .env.e2e; set +a; }

BACKEND_URL="${EXPO_PUBLIC_API_BASE_URL:-http://$(scutil --get LocalHostName).local:3000}"
HOST="$(printf '%s' "$BACKEND_URL" | sed -E 's#^https?://##; s#[:/].*$##')"
PORT="$(printf '%s' "$BACKEND_URL" | sed -E 's#^https?://[^:/]+:?##; s#/.*$##')"
PORT="${PORT:-3000}"

echo "backend : $BACKEND_URL"
echo "host    : $HOST   port: $PORT"

echo "--- from this Mac ---"
if curl -fsS --max-time 5 "$BACKEND_URL/health" >/dev/null 2>&1; then
  echo "  OK  $(curl -s --max-time 5 "$BACKEND_URL/health")"
else
  echo "  FAIL - the Mac itself cannot reach $BACKEND_URL/health"
  echo "  Start the backend, then re-run."
  exit 1
fi

SERIAL="$("$ADB" devices | awk 'NR>1 && $2=="device" && $1 !~ /^emulator-/ {print $1; exit}')"
if [[ -z "$SERIAL" ]]; then
  echo "--- from the phone ---"
  echo "  SKIPPED - no physical device connected."
  exit 2
fi

echo "--- from the phone ($SERIAL) ---"
# Try progressively weaker probes and report exactly what was proven, rather
# than claiming full reachability from a bare ping.
if "$ADB" -s "$SERIAL" shell "command -v curl" >/dev/null 2>&1; then
  CODE="$("$ADB" -s "$SERIAL" shell "curl -s -o /dev/null -w '%{http_code}' --max-time 5 $BACKEND_URL/health" | tr -d '\r')"
  if [[ "$CODE" == "200" ]]; then echo "  OK   HTTP $CODE from device curl (full HTTP reachability proven)"; exit 0; fi
  echo "  FAIL device curl returned HTTP '${CODE:-<none>}'"; exit 1
elif "$ADB" -s "$SERIAL" shell "command -v nc" >/dev/null 2>&1; then
  if "$ADB" -s "$SERIAL" shell "nc -z -w 5 $HOST $PORT" >/dev/null 2>&1; then
    echo "  OK   TCP $HOST:$PORT open from device (TCP proven; HTTP body NOT verified)"; exit 0
  fi
  echo "  FAIL device cannot open TCP $HOST:$PORT"; exit 1
elif "$ADB" -s "$SERIAL" shell "ping -c 1 -W 3 $HOST" >/dev/null 2>&1; then
  echo "  PARTIAL host $HOST pings from device (L3 only - port $PORT NOT verified)"
  echo "  Open $BACKEND_URL/health in the phone browser to confirm."
  exit 0
else
  echo "  FAIL device cannot reach $HOST at all."
  echo "  Put the phone and the Mac on the SAME Wi-Fi network and re-run."
  exit 1
fi
