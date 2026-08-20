#!/usr/bin/env bash
# Runs smoke 0 (infrastructure) then smoke 1 (Short Drama), in that order.
set -euo pipefail
set -a; source "$(dirname "${BASH_SOURCE[0]}")/../config/qa-env.sh"; set +a
cd "$REPO_ROOT"
node e2e/appium/smoke/session.smoke.mjs
echo
node e2e/appium/smoke/launch.smoke.mjs
