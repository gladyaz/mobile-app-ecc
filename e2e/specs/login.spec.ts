import {
  expectSignedInOnProfile,
  gotoStackRoute,
  loginAsQaUser,
  loginScreenTitle,
  submitLoginForm,
  tab,
} from '../support/app';
import {
  API_BASE_URL,
  MISSING_CREDENTIALS_REASON,
  QA_EMAIL,
  QA_PASSWORD,
  hasQaCredentials,
} from '../support/env';
import { expect, test } from '../support/fixtures';
import { installSyntheticMediaStream } from '../support/media';

/**
 * Login.
 *
 * The app's own contract (see `src/stores/auth.tsx`) is that a login which
 * fails with INVALID_CREDENTIALS is retried as a REGISTER - so signing in
 * with an address that does not exist yet CREATES an account. That is a
 * backend mutation, which this suite is not allowed to perform, so:
 *
 * - the happy path runs only against a PRE-EXISTING synthetic QA account
 *   supplied through E2E_QA_EMAIL / E2E_QA_PASSWORD, and skips otherwise;
 * - the failure path is produced by FAULT INJECTION at the browser's network
 *   layer (Playwright route fulfilment), never by guessing a wrong password
 *   against a real account. Nothing leaves the browser, and no row changes.
 */

const loginAnchor = loginScreenTitle;

/**
 * Signing in lands the app on the Home FEED, which immediately requests
 * playback for the active item - and the backend cannot serve media to a
 * browser at all (CORP `same-origin` plus a stream that requires an
 * Authorization header an HTML media element cannot send; see
 * `e2e/support/media.ts`). Without a playable source the media element
 * raises `NotSupportedError`, which would fail these tests for a reason that
 * has nothing to do with authentication. The synthetic clip keeps this spec
 * about login.
 */
test.beforeEach(async ({ page }) => {
  await installSyntheticMediaStream(page);
});

test.describe('login', () => {
  test('the login page renders its form @smoke', async ({ page }) => {
    await gotoStackRoute(page, '/login', loginAnchor(page));

    await expect(page.getByText('Gunakan akun Red Panda kamu.')).toBeVisible();
    await expect(page.locator('input[type="email"]')).toBeVisible();
    await expect(page.locator('input[type="password"]')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Login', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Kembali' })).toBeVisible();
  });

  test('email and password inputs accept and reflect typing', async ({ page }) => {
    await gotoStackRoute(page, '/login', loginAnchor(page));

    const email = page.locator('input[type="email"]');
    const password = page.locator('input[type="password"]');

    await email.fill('qa.person@example.test');
    await password.fill('a-password');

    await expect(email).toHaveValue('qa.person@example.test');
    await expect(password).toHaveValue('a-password');
  });

  test('submitting an empty form shows both required-field errors', async ({ page }) => {
    await gotoStackRoute(page, '/login', loginAnchor(page));

    await page.getByRole('button', { name: 'Login', exact: true }).click();

    await expect(page.getByText('Email wajib diisi')).toBeVisible();
    await expect(page.getByText('Password wajib diisi')).toBeVisible();
    // Client-side validation must not have gone near the network.
    await expect(loginAnchor(page)).toBeVisible();
  });

  test('submitting a malformed email shows the format error', async ({ page }) => {
    await gotoStackRoute(page, '/login', loginAnchor(page));

    await submitLoginForm(page, 'not-an-email', 'a-password');

    await expect(page.getByText('Format email tidak valid')).toBeVisible();
    await expect(loginAnchor(page)).toBeVisible();
  });

  test('a failing auth backend surfaces the login error state', async ({
    page,
    diagnostics,
  }) => {
    /**
     * Fault injection, not a real bad-credentials attempt. Both auth routes
     * are intercepted because `stores/auth.tsx` falls through from login to
     * register; failing only one would exercise the auto-register path and
     * could create an account.
     */
    await page.route(`${API_BASE_URL}/auth/login`, (route) =>
      route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'SERVICE_UNAVAILABLE', message: 'injected by web e2e' }),
      })
    );
    await page.route(`${API_BASE_URL}/auth/register`, (route) =>
      route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'SERVICE_UNAVAILABLE', message: 'injected by web e2e' }),
      })
    );
    diagnostics.allowApiProblem(
      /\/auth\/(login|register)(\?|$)/,
      'this test injects the 503 itself to reach the login failure state'
    );

    await gotoStackRoute(page, '/login', loginAnchor(page));
    await submitLoginForm(page, 'qa.person@example.test', 'a-password');

    /**
     * The durable consequence first: a failed sign-in must not navigate away.
     * The toast auto-dismisses after 1.9s, inside the default 5s assertion
     * budget, so it gets a shorter explicit budget and is checked second
     * rather than being the thing the test hangs on.
     */
    await expect(loginAnchor(page)).toBeVisible();
    await expect(
      page.getByText('Login gagal. Periksa koneksi kamu dan coba lagi.')
    ).toBeVisible({ timeout: 1_500 });
  });

  test('a synthetic QA account signs in and reaches the authenticated Profile', async ({
    page,
  }) => {
    test.skip(!hasQaCredentials, MISSING_CREDENTIALS_REASON);

    await loginAsQaUser(page, QA_EMAIL, QA_PASSWORD);

    /**
     * PRODUCT NOTE, deliberately asserted rather than glossed over:
     * `login.tsx` calls `router.replace('/profile')`, but on Expo Web the
     * app lands on `/` (Home). That is recorded here as the observed
     * behaviour - the suite must not pretend the app went somewhere it did
     * not, and it must not change product navigation to suit a test. See
     * e2e/README.md for the finding.
     */
    await expect(page).toHaveURL(/localhost:\d+\/$/);
    await expect(tab(page, 'home')).toHaveAttribute('aria-selected', 'true');

    // The signed-in contract itself, asserted where the product renders it.
    await expectSignedInOnProfile(page, QA_EMAIL);
  });

  test('the signed-in session survives a reload', async ({ page }) => {
    test.skip(!hasQaCredentials, MISSING_CREDENTIALS_REASON);

    await loginAsQaUser(page, QA_EMAIL, QA_PASSWORD);
    await expectSignedInOnProfile(page, QA_EMAIL);

    await page.reload({ waitUntil: 'domcontentloaded' });

    /**
     * PRODUCT NOTE: the reload does NOT come back to /profile. While
     * authenticated, a cold load or reload of /profile lands on / (Home) -
     * measured, and specific to the signed-in case: the same cold load of
     * /profile, /saved and /rewards while signed OUT restores correctly.
     * That routing defect is reported in e2e/README.md; it is not what this
     * test is about.
     *
     * SESSION persistence is what is asserted here, and it is asserted the
     * way it is actually observable: the tokens rehydrated from storage, so
     * Profile still shows the authenticated branch - reached by opening the
     * tab, exactly as a person would after being bounced to Home.
     */
    await expect(tab(page, 'home')).toBeVisible();
    await expectSignedInOnProfile(page, QA_EMAIL);
  });
});
