// Minimal W3C capabilities, built from facts read off the machine.
//
// Deliberately small. Every capability here is one Appium genuinely needs to
// find the device and the app; nothing is copied in "because tutorials have
// it". Legacy JSONWP keys (platformVersion as a bare key, browserName,
// newCommandTimeout tuning, etc.) are absent on purpose.
import {
  isAppInstalled,
  readAppPackage,
  requireSinglePhysicalDevice,
  resolveLaunchActivity,
} from './device.mjs';
import { checkBuildProvenance } from './provenance.mjs';

export const APPIUM_HOST = process.env.APPIUM_HOST ?? '127.0.0.1';
export const APPIUM_PORT = Number(process.env.APPIUM_PORT ?? 4723);
// Appium 2+/3 serves the W3C endpoints at '/'. '/wd/hub' was Appium 1.
export const APPIUM_PATH = process.env.APPIUM_BASE_PATH ?? '/';

export function remoteOptions(capabilities) {
  return {
    hostname: APPIUM_HOST,
    port: APPIUM_PORT,
    path: APPIUM_PATH,
    logLevel: 'error',
    capabilities,
  };
}

/**
 * Smoke 0 capabilities: attach to the device with no app at all.
 * This proves the Appium/UiAutomator2 stack works before any product code is
 * involved, so an infrastructure failure can never be misread as an app bug.
 */
export function bareDeviceCapabilities(device) {
  return {
    platformName: 'Android',
    'appium:automationName': 'UiAutomator2',
    'appium:deviceName': device.model,
    'appium:udid': device.serial,
  };
}

/** Smoke 1 capabilities: launch the Short Drama app itself. */
export function shortDramaCapabilities(device, { appPackage, appActivity }) {
  return {
    platformName: 'Android',
    'appium:automationName': 'UiAutomator2',
    'appium:deviceName': device.model,
    'appium:udid': device.serial,
    'appium:appPackage': appPackage,
    'appium:appActivity': appActivity,
  };
}

/** Gathers every runtime fact the smokes need, failing loudly if any is missing. */
export function resolveTargets() {
  const device = requireSinglePhysicalDevice();
  const appPackage = readAppPackage();

  if (!isAppInstalled(device.serial, appPackage)) {
    throw new Error(
      `App ${appPackage} is not installed on ${device.serial} (${device.model}).\n` +
        'Build and install it from THIS worktree first:  npm run qa:appium:install-app'
    );
  }

  // Every worktree of this repo builds the same application id, so "the
  // package is installed" says nothing about WHICH build is on the phone.
  const problems = checkBuildProvenance({ serial: device.serial, appPackage });
  if (problems.length > 0) {
    if (process.env.QA_ALLOW_UNVERIFIED_BUILD === '1') {
      console.warn('WARNING: running against a build of unverified provenance:');
      for (const p of problems) console.warn(`  - ${p}`);
      console.warn('  (QA_ALLOW_UNVERIFIED_BUILD=1 - results do not describe this checkout)\n');
    } else {
      throw new Error(
        'Refusing to smoke a build that cannot be attributed to this worktree:\n' +
          problems.map((p) => `  - ${p}`).join('\n') +
          '\n\nReinstall from here:  npm run qa:appium:install-app' +
          '\nOr set QA_ALLOW_UNVERIFIED_BUILD=1 to override (results will not describe this checkout).'
      );
    }
  }

  return {
    device,
    appPackage,
    appActivity: resolveLaunchActivity(device.serial, appPackage),
  };
}
