#!/usr/bin/env bash
# Starts exactly one Appium server with the project-local extension home.
# Refuses to start a second one - competing servers on 4723 produce confusing,
# non-reproducible failures.
set -euo pipefail
set -a; source "$(dirname "${BASH_SOURCE[0]}")/../config/qa-env.sh"; set +a
cd "$REPO_ROOT"

if lsof -nP -iTCP:"$APPIUM_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "An Appium server is already listening on port $APPIUM_PORT."
  echo "Reusing it. Stop it first if you want a clean one."
  exit 0
fi

LOG="$QA_ARTIFACTS/appium-server.log"
echo "Appium home : $APPIUM_HOME"
echo "Listening   : http://$APPIUM_HOST:$APPIUM_PORT$APPIUM_BASE_PATH"
echo "Log         : $LOG"
exec npx --no-install appium \
  --address "$APPIUM_HOST" \
  --port "$APPIUM_PORT" \
  --base-path "$APPIUM_BASE_PATH" \
  --log "$LOG" \
  --log-timestamp \
  "$@"
