import fs from 'node:fs';
import path from 'node:path';

/**
 * Environment/config resolution for the Playwright Web QA suite.
 *
 * Precedence is `process.env` -> the repo-root `.env` -> a safe default.
 * The `.env` fallback exists so a QA operator only has to configure the app
 * once: the same file Expo Web already reads (`EXPO_PUBLIC_API_BASE_URL`)
 * is what the suite reads its backend URL from, instead of a second copy
 * that can silently drift from the app under test.
 *
 * `.env` is gitignored (see .gitignore), which is also where QA credentials
 * belong. NOTHING in this module ever logs a credential value - only whether
 * one is present - so a failing run cannot leak a password into a report.
 */

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const ENV_FILE = path.join(REPO_ROOT, '.env');

function readDotEnvFile(): Readonly<Record<string, string>> {
  if (!fs.existsSync(ENV_FILE)) {
    return {};
  }

  const parsed: Record<string, string> = {};

  for (const rawLine of fs.readFileSync(ENV_FILE, 'utf8').split('\n')) {
    const line = rawLine.trim();

    if (!line || line.startsWith('#')) {
      continue;
    }

    const separatorIndex = line.indexOf('=');

    if (separatorIndex === -1) {
      continue;
    }

    const key = line.slice(0, separatorIndex).trim();
    const rawValue = line.slice(separatorIndex + 1).trim();
    const isQuoted =
      (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
      (rawValue.startsWith("'") && rawValue.endsWith("'"));

    parsed[key] = isQuoted ? rawValue.slice(1, -1) : rawValue;
  }

  return parsed;
}

const dotEnv = readDotEnvFile();

function readEnv(name: string, fallback: string): string {
  const fromProcess = process.env[name];

  if (fromProcess !== undefined && fromProcess !== '') {
    return fromProcess;
  }

  const fromFile = dotEnv[name];

  return fromFile !== undefined && fromFile !== '' ? fromFile : fallback;
}

function readFlag(name: string): boolean {
  return readEnv(name, 'false') === 'true';
}

/** Where the Expo Web app under test is served. Matches the manual QA port. */
export const WEB_BASE_URL = readEnv('E2E_BASE_URL', 'http://localhost:8082');

/**
 * The backend the app talks to. Defaults to whatever the app itself is
 * configured with, so the suite's read-only contract checks can never be
 * pointed at a different backend than the UI is reading from.
 */
export const API_BASE_URL = readEnv(
  'E2E_API_BASE_URL',
  readEnv('EXPO_PUBLIC_API_BASE_URL', 'http://localhost:3000')
).replace(/\/+$/, '');

/** Derived so the dev-server command and the baseURL can never disagree. */
export const WEB_PORT = new URL(WEB_BASE_URL).port || '8082';

/**
 * Project-native Expo Web command, run from THIS worktree. Playwright only
 * uses it when nothing already owns the port (`reuseExistingServer`), so an
 * Expo Web server a human already started is reused rather than duplicated.
 */
export const WEB_SERVER_COMMAND = `npx expo start --web --port ${WEB_PORT}`;

/**
 * Synthetic QA account. Playback authorization (`GET /videos/:id/playback`)
 * and the entitlement endpoint both require a real access token, so the
 * login and playback specs cannot run without these. They are read from the
 * environment / gitignored `.env` and are never committed.
 */
export const QA_EMAIL = readEnv('E2E_QA_EMAIL', '');
export const QA_PASSWORD = readEnv('E2E_QA_PASSWORD', '');
export const hasQaCredentials = QA_EMAIL !== '' && QA_PASSWORD !== '';

/**
 * Where the single authenticated browser session is cached.
 *
 * `POST /auth/login` is rate limited to 5 per 60s per IP by the backend
 * (`LOGIN_RATE_LIMIT`), which is a deliberate security control and not
 * something a QA suite gets to relax. Signing in once per test would blow
 * that budget on any spec with more than a handful of authenticated cases -
 * measured: the 9 playback tests produced 9 logins and everything from the
 * 6th on got a 429 and never reached a tab route.
 *
 * So the suite authenticates ONCE per run in globalSetup and replays the
 * stored browser state. Gitignored: it holds real session tokens.
 */
export const AUTH_STATE_FILE = path.join(REPO_ROOT, 'playwright', '.auth', 'qa-session.json');

export const MISSING_CREDENTIALS_REASON =
  'Needs a pre-existing synthetic QA account: set E2E_QA_EMAIL / E2E_QA_PASSWORD ' +
  '(process env or the gitignored .env). The suite never creates an account, because ' +
  'the app auto-registers on INVALID_CREDENTIALS and that would mutate the backend.';

/**
 * Title of the TEMPORARY slice-11R QA sample that is currently classified
 * `drama` on the backend and therefore reaches Home. The spec that checks it
 * derives its own expectation from the live feed and skips once 11R teardown
 * reclassifies or removes the row - it must never fail forever on a fixture
 * that was always meant to go away.
 */
export const HLS_QA_FIXTURE_TITLE = readEnv('E2E_HLS_QA_FIXTURE_TITLE', '11R QA HLS Sample');

/**
 * Opt-in strictness for the line above: set to "true" while 11R QA is still
 * running to turn "fixture missing" from a skip into a failure.
 */
export const REQUIRE_HLS_QA_FIXTURE = readFlag('E2E_REQUIRE_HLS_QA_FIXTURE');

/**
 * Re-exported from the app itself rather than mirrored as a literal. A
 * hand-copied 3000 would drift silently the moment the product changed the
 * delay, and the auto-clear test's tolerance window would quietly absorb the
 * drift. `src/constants/clear-display.ts` has no imports of its own, so it is
 * safe to pull into a Node-side test process.
 */
export { AUTO_CLEAR_DISPLAY_DELAY_MS } from '../../src/constants/clear-display';

/**
 * One targeted allowance for first paint of a Metro-served SPA, used ONLY on
 * the single "the app finished booting" assertion. Per-test and per-expect
 * timeouts are left at Playwright's defaults on purpose: a suite that hides
 * slowness behind inflated global timeouts stops reporting regressions.
 */
export const APP_BOOT_TIMEOUT_MS = 20_000;
