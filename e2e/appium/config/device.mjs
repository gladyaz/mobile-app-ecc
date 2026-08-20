// Resolves real device + app facts from adb and app.json.
//
// Nothing here is hardcoded: the serial, model, Android version, application
// id and launcher activity are all read back from the machine at run time.
// A capability file with a baked-in serial rots the moment a different phone
// is plugged in, and silently targets the wrong device.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = join(HERE, '..', '..', '..');

function resolveAndroidHome() {
  const fromEnv = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;

  const fallback = join(process.env.HOME ?? '', 'Library', 'Android', 'sdk');
  if (existsSync(fallback)) return fallback;

  throw new Error(
    'Android SDK not found. Export ANDROID_HOME or install it via Android Studio.'
  );
}

export const ADB = join(resolveAndroidHome(), 'platform-tools', 'adb');

export function adb(args, { serial } = {}) {
  const argv = serial ? ['-s', serial, ...args] : args;
  return execFileSync(ADB, argv, { encoding: 'utf8', timeout: 30_000 }).trim();
}

/**
 * Requires exactly one *physical* Android device in state `device`.
 *
 * Emulators are rejected on purpose: this foundation is explicitly a
 * one-physical-device setup, and silently falling back to an emulator would
 * make a green run prove nothing about real hardware.
 */
export function requireSinglePhysicalDevice() {
  const lines = adb(['devices', '-l'])
    .split('\n')
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean);

  const entries = lines.map((line) => {
    const [serial, state] = line.split(/\s+/);
    return { serial, state, raw: line };
  });

  const physical = entries.filter((e) => !e.serial.startsWith('emulator-'));
  const emulators = entries.filter((e) => e.serial.startsWith('emulator-'));

  if (physical.length === 0) {
    const hint = emulators.length
      ? ` Only emulator(s) found: ${emulators.map((e) => e.serial).join(', ')}. ` +
        'This smoke targets physical hardware only.'
      : '';
    throw new Error(
      `No physical Android device detected over adb.${hint}\n` +
        'Connect the phone by USB and approve the "Allow USB debugging" prompt.'
    );
  }

  const unauthorized = physical.filter((e) => e.state === 'unauthorized');
  if (unauthorized.length && !physical.some((e) => e.state === 'device')) {
    throw new Error(
      `Device ${unauthorized[0].serial} is UNAUTHORIZED. Unlock the phone and tap ` +
        '"Allow" on the USB debugging prompt, then re-run.'
    );
  }

  const ready = physical.filter((e) => e.state === 'device');
  if (ready.length === 0) {
    throw new Error(
      `Physical device found but not ready: ${physical.map((e) => `${e.serial}=${e.state}`).join(', ')}`
    );
  }
  if (ready.length > 1) {
    throw new Error(
      `Expected exactly one physical device, found ${ready.length}: ` +
        `${ready.map((e) => e.serial).join(', ')}. Unplug the others or set ANDROID_SERIAL.`
    );
  }

  const { serial } = ready[0];
  const prop = (name) => adb(['shell', 'getprop', name], { serial });

  return {
    serial,
    model: prop('ro.product.model'),
    manufacturer: prop('ro.product.manufacturer'),
    androidVersion: prop('ro.build.version.release'),
    sdk: prop('ro.build.version.sdk'),
  };
}

/** The application id, read from the Expo config - never invented. */
export function readAppPackage() {
  const appJson = JSON.parse(readFileSync(join(REPO_ROOT, 'app.json'), 'utf8'));
  const pkg = appJson?.expo?.android?.package;
  if (!pkg) throw new Error('app.json has no expo.android.package');
  return pkg;
}

export function isAppInstalled(serial, pkg) {
  const out = adb(['shell', 'pm', 'list', 'packages', pkg], { serial });
  return out.split('\n').some((l) => l.trim() === `package:${pkg}`);
}

/** Asks the device which activity actually handles LAUNCHER for this package. */
export function resolveLaunchActivity(serial, pkg) {
  const out = adb(
    ['shell', 'cmd', 'package', 'resolve-activity', '--brief', '-c',
      'android.intent.category.LAUNCHER', pkg],
    { serial }
  );
  const line = out.split('\n').map((l) => l.trim()).filter(Boolean).pop();
  if (!line || !line.includes('/')) {
    throw new Error(`Could not resolve a LAUNCHER activity for ${pkg}. adb said: ${out}`);
  }
  return line.split('/')[1];
}

/** The deep-link scheme, read from the Expo config. */
export function readAppScheme() {
  const appJson = JSON.parse(readFileSync(join(REPO_ROOT, 'app.json'), 'utf8'));
  const scheme = appJson?.expo?.scheme;
  if (!scheme) throw new Error('app.json has no expo.scheme');
  return Array.isArray(scheme) ? scheme[0] : scheme;
}

/** When the package was last (re)installed on the device, in epoch millis. */
export function getPackageLastUpdateTime(serial, pkg) {
  const out = adb(['shell', 'dumpsys', 'package', pkg], { serial });
  const match = out.match(/lastUpdateTime=(.+)/);
  return match ? match[1].trim() : null;
}

/**
 * The name Expo's `--device` flag expects for a given adb serial.
 *
 * These are two DIFFERENT identities and conflating them is what broke the
 * first installer. Expo's resolveDeviceAsync() calls
 * AndroidDeviceManager.resolveFromNameAsync(value), which does an exact match
 * on `device.name` - and for an authorised physical device Expo builds that
 * name from the `model:` field of `adb devices -l`, NOT from the serial
 * (see @expo/cli build/src/start/platforms/android/adb.js). Passing the adb
 * serial therefore always fails with "Could not find device with name: ...".
 *
 * adb serial   DYRC4DQOS84TIJ5T   <- adb -s, Appium appium:udid
 * Expo name    25078RA3EY         <- expo run:android --device
 *
 * The name is derived here rather than hardcoded, so swapping phones needs no
 * edit. Two devices of the same model are rejected: Expo would silently take
 * the first match and could install to the wrong handset.
 */
export function resolveExpoDeviceName(serial) {
  const parsed = adb(['devices', '-l'])
    .split('\n')
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const props = line.split(/\s+/).filter(Boolean);
      const [pid, state] = props;
      const model = props.find((p) => p.startsWith('model:'));
      // Mirrors Expo: authorised devices are named by model, others by serial.
      const name = state === 'device' && model ? model.slice('model:'.length) : `Device ${pid}`;
      return { pid, state, name };
    });

  const target = parsed.find((d) => d.pid === serial);
  if (!target) {
    throw new Error(`adb serial ${serial} is not attached. Saw: ${parsed.map((d) => d.pid).join(', ') || '(none)'}`);
  }

  const clashes = parsed.filter((d) => d.name === target.name);
  if (clashes.length > 1) {
    throw new Error(
      `Ambiguous Expo device name "${target.name}" - ${clashes.length} attached devices share it ` +
        `(${clashes.map((d) => d.pid).join(', ')}). Expo matches by name and would pick one ` +
        'arbitrarily. Unplug the others and re-run.'
    );
  }

  return target.name;
}
