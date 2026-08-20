#!/usr/bin/env bash
# Runs the UiAutomator2 driver doctor with the resolved QA toolchain.
set -euo pipefail
set -a; source "$(dirname "${BASH_SOURCE[0]}")/../config/qa-env.sh"; set +a
cd "$REPO_ROOT"
exec npx --no-install appium driver doctor uiautomator2 "$@"
