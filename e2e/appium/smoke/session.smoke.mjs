// SMOKE 0 - prove the Appium stack itself, with zero product involvement.
//
// Runs before any Short Drama test so that an infrastructure failure (driver,
// server, USB, adb) can never be misdiagnosed as an app defect.
import { remote } from 'webdriverio';

import { APPIUM_HOST, APPIUM_PATH, APPIUM_PORT, bareDeviceCapabilities, remoteOptions }
  from '../config/capabilities.mjs';
import { requireSinglePhysicalDevice } from '../config/device.mjs';
import { runSmoke } from '../config/run.mjs';

await runSmoke('SMOKE 0', async () => {
  const device = requireSinglePhysicalDevice();

  console.log('--- SMOKE 0: raw Appium session ---');
  console.log(`device        : ${device.manufacturer} ${device.model}`);
  console.log(`serial        : ${device.serial}`);
  console.log(`android       : ${device.androidVersion} (SDK ${device.sdk})`);
  console.log(`appium server : http://${APPIUM_HOST}:${APPIUM_PORT}${APPIUM_PATH}`);

  let driver;
  try {
    driver = await remote(remoteOptions(bareDeviceCapabilities(device)));
  } catch (err) {
    throw new Error(
      `Could not create a session on http://${APPIUM_HOST}:${APPIUM_PORT}${APPIUM_PATH}\n` +
        'Is the Appium server running?  npm run qa:appium:server\n\n' +
        (err?.message ?? err)
    );
  }

  try {
    console.log(`sessionId     : ${driver.sessionId}`);
    console.log(`platformName  : ${driver.capabilities.platformName}`);
    console.log(`automationName: ${driver.capabilities.automationName ?? 'UiAutomator2'}`);
    console.log(`deviceApiLevel: ${driver.capabilities.deviceApiLevel ?? device.sdk}`);
    if (!driver.sessionId) throw new Error('Session created but no sessionId returned');
  } finally {
    await driver.deleteSession();
    console.log('session deleted');
  }

  console.log('SMOKE 0 PASS');
});
