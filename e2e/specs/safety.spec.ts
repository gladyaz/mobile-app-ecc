import { gotoTabbedRoute } from '../support/app';
import { API_BASE_URL } from '../support/env';
import { expect, test } from '../support/fixtures';

/**
 * The suite's own safety guarantee, tested.
 *
 * `e2e/support/fixtures.ts` promises that no backend WRITE ever leaves the
 * browser, and that the app's login-falls-through-to-register path can never
 * create an account. A promise with no test behind it is just a comment - and
 * this one matters more than any product assertion here, because the cost of
 * it being wrong is a mutated backend rather than a red run.
 *
 * The signed-out specs never attempt a write, so nothing else in the suite
 * exercises the guard's blocking path. This does, directly.
 */
test.describe('read-only backend guard', () => {
  test('writes are answered locally and account creation is impossible', async ({
    page,
    diagnostics,
  }) => {
    await gotoTabbedRoute(page, '/');

    const probe = await page.evaluate(async (api) => {
      const post = async (path: string) => {
        const response = await fetch(`${api}/${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ probe: 'web-e2e-read-only-guard' }),
        });

        return { status: response.status, body: await response.text() };
      };

      return {
        like: await post('videos/video-104-01/like'),
        analytics: await post('analytics/events'),
        register: await post('auth/register'),
        catalogRead: (await fetch(`${api}/series`)).status,
      };
    }, API_BASE_URL);

    // Writes never reach the server; they are answered with a benign body the
    // app's best-effort callers ignore.
    expect(probe.like.status).toBe(200);
    expect(probe.like.body).toBe('{}');
    expect(probe.analytics.status).toBe(200);

    // Registration is refused with the backend's own "already registered"
    // code, which is the branch `stores/auth.tsx` treats as a failed login.
    expect(probe.register.status).toBe(409);
    expect(probe.register.body).toContain('EMAIL_ALREADY_REGISTERED');

    // Reads are untouched - the guard must not turn the suite into a mock.
    expect(probe.catalogRead).toBe(200);

    // Every blocked call is recorded, so a run is auditable.
    expect(diagnostics.blockedWrites).toEqual(
      expect.arrayContaining([
        expect.stringContaining('POST') && expect.stringContaining('/videos/video-104-01/like'),
      ])
    );
    expect(diagnostics.blockedWrites.some((entry) => entry.includes('/auth/register'))).toBe(true);
  });
});
