// Proves the APK on the phone was built from THIS worktree.
//
// A package-name match is not evidence: every worktree of this repo builds
// com.anonymous.mobileappecc, so a stale APK from a different branch installs
// over the top and looks identical to adb. Without this check a green smoke
// could be reporting on code that is not the code under test.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { REPO_ROOT, getPackageLastUpdateTime } from './device.mjs';

const STAMP = join(REPO_ROOT, 'e2e', 'appium', 'artifacts', 'installed-build.json');

function git(args) {
  return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
}

export function currentCheckout() {
  return {
    worktree: REPO_ROOT,
    gitSha: git(['rev-parse', 'HEAD']),
    branch: git(['rev-parse', '--abbrev-ref', 'HEAD']),
  };
}

export function writeBuildStamp({ serial, appPackage, installedAt }) {
  writeFileSync(
    STAMP,
    JSON.stringify(
      {
        ...currentCheckout(),
        serial,
        appPackage,
        installedAt,
        deviceLastUpdateTime: getPackageLastUpdateTime(serial, appPackage),
      },
      null,
      2
    ) + '\n'
  );
  return STAMP;
}

/**
 * Returns a list of human-readable provenance problems. Empty means the build
 * on the device is accounted for.
 */
export function checkBuildProvenance({ serial, appPackage }) {
  if (!existsSync(STAMP)) {
    return [
      'No build stamp found. This APK was not installed by ' +
        'npm run qa:appium:install-app, so it cannot be attributed to this worktree.',
    ];
  }

  const stamp = JSON.parse(readFileSync(STAMP, 'utf8'));
  const now = currentCheckout();
  const problems = [];

  if (stamp.worktree !== now.worktree) {
    problems.push(`Installed from a different worktree: ${stamp.worktree}`);
  }
  if (stamp.gitSha !== now.gitSha) {
    problems.push(
      `Installed from ${stamp.gitSha.slice(0, 7)} (${stamp.branch}), ` +
        `but HEAD is now ${now.gitSha.slice(0, 7)} (${now.branch}).`
    );
  }
  if (stamp.serial !== serial) {
    problems.push(`Stamp is for device ${stamp.serial}, but this run targets ${serial}.`);
  }

  const live = getPackageLastUpdateTime(serial, appPackage);
  if (stamp.deviceLastUpdateTime && live && stamp.deviceLastUpdateTime !== live) {
    problems.push(
      `The APK was replaced after the stamp was written ` +
        `(lastUpdateTime ${stamp.deviceLastUpdateTime} -> ${live}).`
    );
  }

  return problems;
}
