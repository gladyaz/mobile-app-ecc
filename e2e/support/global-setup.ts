import fs from 'node:fs';
import path from 'node:path';

import { chromium } from '@playwright/test';

import { submitLoginForm, tab } from './app';
import {
  AUTH_STATE_FILE,
  QA_EMAIL,
  QA_PASSWORD,
  WEB_BASE_URL,
  hasQaCredentials,
} from './env';

/**
 * Runs once per suite, and does two things.
 *
 * 1. WARMS THE METRO WEB BUNDLE. `webServer.url` only proves the dev server
 *    answers on the port - Metro still builds the JS bundle lazily on the
 *    first real page load, which takes far longer than any single assertion
 *    should be allowed to wait. Paying that once here is what lets every
 *    spec keep Playwright's default timeouts instead of the suite inflating
 *    them globally.
 *
 * 2. AUTHENTICATES ONCE and saves the browser state.
 *    `POST /auth/login` is rate limited to 5 per 60s per IP by the backend -
 *    a deliberate control this suite must respect rather than work around.
 *    One login here, replayed as `storageState`, keeps the whole
 *    authenticated surface inside that budget while still exercising the
 *    real login endpoint. `login.spec.ts` deliberately still signs in
 *    through the UI, because proving a human can sign in is its entire
 *    purpose; that is 2 more real logins, so a full run makes 3 in total.
 *
 * An EMPTY but valid state file is written when no credentials are
 * configured, so the specs that declare `storageState` can still load while
 * their own `test.skip` reports the missing-credentials reason.
 */
export default async function globalSetup(): Promise<void> {
  const browser = await chromium.launch();

  try {
    const page = await browser.newPage();

    await page.goto(WEB_BASE_URL, { waitUntil: 'domcontentloaded', timeout: 180_000 });
    // Same disambiguated locator the specs use - Discover renders its own
    // in-screen tab called "Home" too.
    await tab(page, 'home').waitFor({ state: 'visible', timeout: 180_000 });

    fs.mkdirSync(path.dirname(AUTH_STATE_FILE), { recursive: true });

    if (!hasQaCredentials) {
      fs.writeFileSync(AUTH_STATE_FILE, JSON.stringify({ cookies: [], origins: [] }));
      return;
    }

    const authPage = await browser.newPage();

    await authPage.goto(`${WEB_BASE_URL}/login`, { waitUntil: 'domcontentloaded' });
    await authPage.getByText('Masuk', { exact: true }).waitFor({ timeout: 60_000 });
    await submitLoginForm(authPage, QA_EMAIL, QA_PASSWORD);
    await tab(authPage, 'home').waitFor({ state: 'visible', timeout: 60_000 });
    await authPage
      .getByText('Masuk', { exact: true })
      .waitFor({ state: 'detached', timeout: 30_000 });

    await authPage.context().storageState({ path: AUTH_STATE_FILE });
  } finally {
    await browser.close();
  }
}
