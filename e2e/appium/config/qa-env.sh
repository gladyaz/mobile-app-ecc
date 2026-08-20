#!/usr/bin/env bash
# Single source of truth for the Appium Android toolchain environment.
#
# Every QA script sources this instead of relying on the developer's shell
# profile. That is deliberate: this machine has no JAVA_HOME/ANDROID_HOME
# exported, so a script that assumed them would work only for whoever happened
# to have edited their ~/.zshrc. Resolving them here keeps the setup
# reproducible on a fresh checkout and keeps hidden machine state out of the
# test results.
#
# Usage:  set -a; source e2e/appium/config/qa-env.sh; set +a
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
export REPO_ROOT

# --- Android SDK -----------------------------------------------------------
if [[ -z "${ANDROID_HOME:-}" ]]; then
  if [[ -d "$HOME/Library/Android/sdk" ]]; then
    ANDROID_HOME="$HOME/Library/Android/sdk"
  else
    echo "qa-env: cannot locate the Android SDK. Install it via Android Studio" >&2
    echo "        or export ANDROID_HOME yourself, then re-run." >&2
    exit 1
  fi
fi
export ANDROID_HOME
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"

ADB="$ANDROID_HOME/platform-tools/adb"
if [[ ! -x "$ADB" ]]; then
  echo "qa-env: adb not found at $ADB" >&2
  exit 1
fi
export ADB

# --- JDK -------------------------------------------------------------------
# Prefer a real system JDK; fall back to the JetBrains Runtime that ships
# inside Android Studio. The JBR is a full JDK (it has bin/javac), which is
# what UiAutomator2 needs - this avoids a machine-global JDK install just to
# run the smoke test.
if [[ -z "${JAVA_HOME:-}" ]]; then
  if /usr/libexec/java_home >/dev/null 2>&1; then
    JAVA_HOME="$(/usr/libexec/java_home)"
  elif [[ -x "/Applications/Android Studio.app/Contents/jbr/Contents/Home/bin/javac" ]]; then
    JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
  else
    echo "qa-env: no JDK found. Install a JDK (e.g. 'brew install --cask temurin')" >&2
    echo "        or Android Studio, then re-run." >&2
    exit 1
  fi
fi
export JAVA_HOME
export PATH="$JAVA_HOME/bin:$PATH"

# --- Appium ----------------------------------------------------------------
# Project-local extension home so `appium driver install` never touches the
# machine-global ~/.appium and cannot break an unrelated Appium setup.
export APPIUM_HOME="$REPO_ROOT/.appium-home"
export APPIUM_HOST="${APPIUM_HOST:-127.0.0.1}"
export APPIUM_PORT="${APPIUM_PORT:-4723}"
# Appium 2+/3 serves at the root path. There is no /wd/hub any more.
export APPIUM_BASE_PATH="${APPIUM_BASE_PATH:-/}"

export QA_ARTIFACTS="$REPO_ROOT/e2e/appium/artifacts"
mkdir -p "$QA_ARTIFACTS"
