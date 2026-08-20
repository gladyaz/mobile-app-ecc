// SMOKE 1 - launch the Short Drama app and prove the login screen is
// automatable.
//
// Scope is deliberately narrow: launch, survive, reach /login, and LOCATE the
// three login controls. It never types credentials. The app auto-registers an
// account for any unknown email (see 'login.hint' in
// src/services/i18n/translations.ts), so submitting the form here would create
// real accounts as a side effect of a smoke test.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { remote } from 'webdriverio';

import { remoteOptions, resolveTargets, shortDramaCapabilities } from '../config/capabilities.mjs';
import { REPO_ROOT, readAppScheme } from '../config/device.mjs';
import { runSmoke } from '../config/run.mjs';
import { LOGIN_CONTROLS, locateControl } from '../config/selectors.mjs';

const ARTIFACTS = join(REPO_ROOT, 'e2e', 'appium', 'artifacts');
const ATTRIBUTES = ['resource-id', 'content-desc', 'class', 'text', 'password'];
const FOREGROUND_SETTLE_MS = 2500;
// A debug build fetches its JS from Metro on every cold start, so the first
// render is far slower than a bundled release build. Deep-linking before the
// router has mounted silently drops the intent and the app just sits on Home.
const APP_RENDER_TIMEOUT_MS = 90_000;
const LOGIN_SCREEN_TIMEOUT_MS = 20_000;

await runSmoke('SMOKE 1', async () => {
  const { device, appPackage, appActivity } = resolveTargets();

  console.log('--- SMOKE 1: Short Drama launch + login screen ---');
  console.log(`device      : ${device.manufacturer} ${device.model} (Android ${device.androidVersion})`);
  console.log(`appPackage  : ${appPackage}`);
  console.log(`appActivity : ${appActivity}`);

  const driver = await remote(
    remoteOptions(shortDramaCapabilities(device, { appPackage, appActivity }))
  );

  const audit = [];
  let missing = 0;

  try {
    // 1 + 2. App launched, and is still foregrounded a moment later.
    await driver.pause(FOREGROUND_SETTLE_MS);
    const foreground = await driver.getCurrentPackage();
    if (foreground !== appPackage) {
      throw new Error(
        `App is not in the foreground after launch (saw "${foreground}"). ` +
          'This usually means it crashed on startup.'
      );
    }
    console.log('[1/6] app launched                 OK');
    console.log('[2/6] no immediate native crash    OK');

    // Wait for React to actually mount before navigating. `getCurrentPackage`
    // only proves the process is foregrounded; the surface can still be blank.
    const anyText = await driver.$('android=new UiSelector().className("android.widget.TextView")');
    await anyText.waitForExist({ timeout: APP_RENDER_TIMEOUT_MS });

    // 3. Reach login by deep link rather than by tapping through the UI - no
    //    coordinates, and independent of the home screen's layout.
    //
    // THREE slashes. In `scheme://login` the URI parser reads "login" as the
    // authority and leaves an empty path, so expo-router matches nothing and
    // the app stays on the tab it was already showing - a silent no-op that
    // looks exactly like a missing login screen. `scheme:///login` leaves the
    // authority empty and gives the router the "/login" path it expects.
    await driver.execute('mobile: deepLink', {
      url: `${readAppScheme()}:///login`,
      package: appPackage,
    });

    const anyInput = await driver.$('android=new UiSelector().className("android.widget.EditText")');
    await anyInput.waitForExist({ timeout: LOGIN_SCREEN_TIMEOUT_MS });
    console.log('[3/6] login screen reached         OK');

    // 4-6. Locate the three controls, recording the tier each resolved at.
    for (const [index, control] of LOGIN_CONTROLS.entries()) {
      const step = `[${4 + index}/6]`;
      const result = await locateControl(driver, control);
      const entry = { control: control.name, ...toReport(result) };

      if (result.found) {
        const el = await driver.$(result.selector);
        entry.attributes = Object.fromEntries(
          await Promise.all(ATTRIBUTES.map(async (n) => [n, await safeAttr(el, n)]))
        );
        console.log(
          `${step} ${control.name.padEnd(18)} OK  via ${result.tier.label} ` +
            `(${result.tier.stability})`
        );
      } else {
        missing += 1;
        console.log(`${step} ${control.name.padEnd(18)} NOT FOUND`);
        console.log(`      tried: ${result.attempts.join('  |  ')}`);
      }
      audit.push(entry);
    }

    writeFileSync(join(ARTIFACTS, 'login-page-source.xml'), await driver.getPageSource());
  } finally {
    await driver.deleteSession();
  }

  writeFileSync(
    join(ARTIFACTS, 'login-selector-audit.json'),
    JSON.stringify({ device, appPackage, appActivity, controls: audit }, null, 2) + '\n'
  );

  const fragile = audit.filter((a) => a.stability?.startsWith('FRAGILE'));
  console.log(`\nartifacts: ${ARTIFACTS}`);

  if (missing > 0) {
    console.error(`\nSMOKE 1 FAIL - ${missing} control(s) could not be located.`);
    console.error('See e2e/appium/README.md "Missing login semantics" for the fix.');
    process.exitCode = 1;
  } else if (fragile.length > 0) {
    console.log(`\nSMOKE 1 PASS (DEGRADED) - ${fragile.length} control(s) resolved only via a`);
    console.log('fragile locator. Add testIDs to src/app/login.tsx to upgrade them;');
    console.log('see e2e/appium/README.md "Missing login semantics".');
  } else {
    console.log('\nSMOKE 1 PASS - all controls resolved via stable semantic selectors.');
  }
});

function toReport(result) {
  return {
    found: result.found,
    selector: result.selector,
    tier: result.tier?.label ?? null,
    stability: result.tier?.stability ?? null,
    rejected: result.attempts,
  };
}

async function safeAttr(el, name) {
  try {
    return await el.getAttribute(name);
  } catch {
    return null;
  }
}
