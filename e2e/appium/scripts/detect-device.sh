#!/usr/bin/env bash
# Prints the single physical Android device this suite will target.
set -euo pipefail
set -a; source "$(dirname "${BASH_SOURCE[0]}")/../config/qa-env.sh"; set +a
cd "$REPO_ROOT"
exec node -e '
import("./e2e/appium/config/device.mjs").then(async (m) => {
  const d = m.requireSinglePhysicalDevice();
  console.log(`serial  : ${d.serial}`);
  console.log(`model   : ${d.manufacturer} ${d.model}`);
  console.log(`android : ${d.androidVersion} (SDK ${d.sdk})`);
  const pkg = m.readAppPackage();
  const installed = m.isAppInstalled(d.serial, pkg);
  console.log(`package : ${pkg}`);
  console.log(`installed: ${installed ? "yes" : "NO - run npm run qa:appium:install-app"}`);
  if (installed) console.log(`activity: ${m.resolveLaunchActivity(d.serial, pkg)}`);
}).catch((e) => { console.error(e.message); process.exit(1); });
'
