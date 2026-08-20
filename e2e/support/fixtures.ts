import { test as base, expect, type Page } from '@playwright/test';

import { API_BASE_URL } from './env';

/**
 * Console / network error guard.
 *
 * Attached to every test automatically. It fails a test that produced an
 * unhandled page error, a `console.error`, or a failed CRITICAL backend
 * request - the three signals that a Web run was not actually healthy even
 * though its assertions happened to pass.
 *
 * NOTHING here is a blanket ignore. Every entry in the two allow-lists below
 * was observed in a real run, inspected, and is documented with the reason it
 * is benign. Adding to them is a deliberate act, not a default.
 */

/**
 * Known-benign `console.error` output. Exactly one entry, and it is not an
 * app message at all.
 *
 * Chromium itself logs "Failed to load resource: the server responded with a
 * status of NNN" for every non-2xx subresource. That is a DUPLICATE of a
 * signal this guard already evaluates properly: the `response` /
 * `requestfailed` handlers below see the same response and apply a
 * per-endpoint policy to it (5xx and transport failures always fail; catalog
 * 4xx always fails; only the documented auth-dependent 4xx is allowed).
 * Ignoring the console echo therefore loses no signal, while keeping it would
 * make every deliberate negative-path test unassertable.
 *
 * Nothing the APP logs is on this list. A full pass over Home, Discover,
 * Series Detail, Rewards, Saved, Profile and Login produced no app-authored
 * `console.error` at all - react-native-web's deprecation notices
 * ("shadow*", "textShadow*", `props.pointerEvents`) and the app's own
 * "[DramaFeedItem] Unable to play video ... authorization failed" are all
 * `console.warn`, so they never reach here.
 */
const BENIGN_CONSOLE_ERRORS: readonly RegExp[] = [
  /^Failed to load resource: the server responded with a status of \d{3}/,
];

/**
 * Known-benign UNHANDLED PAGE ERRORS. One entry, and it is library noise the
 * app is structurally unable to catch.
 *
 * `expo-video`'s WEB player calls `video.play()` at six sites in
 * `build/VideoPlayer.web.js` and attaches no `.catch()` to any of them.
 * `HTMLMediaElement.play()` returns a promise that REJECTS with `AbortError`
 * whenever a `pause()` lands before it settles - the canonical media race
 * documented at https://goo.gl/LdLk22. The app only ever calls expo-video's
 * synchronous `player.play()`, so the underlying promise is not reachable
 * from product code and no product change could handle it.
 *
 * It is reached here every time an authenticated run navigates away from the
 * feed while a play() is still pending (Home -> Profile), which the app
 * correctly responds to by pausing.
 *
 * Deliberately matched on the exact message: any other AbortError, and every
 * other media error, still fails the run.
 */
const BENIGN_PAGE_ERRORS: readonly RegExp[] = [
  /^AbortError: The play\(\) request was interrupted by a call to pause\(\)\./,
];

/**
 * Backend 4xx responses that are the DOCUMENTED behaviour of an
 * unauthenticated session rather than a defect:
 *
 * - `GET /videos/:id/playback` and `GET /videos/:id/stream` require a real
 *   access token (Slice 11M moved playback behind a dedicated authorized
 *   endpoint), so a logged-out feed legitimately answers 401 and the feed
 *   item renders its "Video unavailable" state.
 * - `GET /users/me/entitlement` is auth-only for the same reason.
 * - `POST /auth/login` and `POST /auth/register` answer 401/409 on the
 *   negative-path login specs, which assert exactly that.
 *
 * These are never allowed to hide a 5xx or a transport failure: those are
 * matched before this list is consulted.
 */
const EXPECTED_AUTH_DEPENDENT_4XX: readonly RegExp[] = [
  /\/videos\/[^/]+\/playback(\?|$)/,
  /\/videos\/[^/]+\/stream(\?|$)/,
  /\/users\/me\/entitlement(\?|$)/,
  /\/auth\/(login|register|refresh)(\?|$)/,
];

/** Catalog reads. A 4xx here is always a real failure - nothing gates them. */
const CRITICAL_CATALOG_ENDPOINTS: readonly RegExp[] = [
  /\/videos\/feed(\?|$)/,
  /\/series(\?|$)/,
  /\/series\/[^/]+(\?|$)/,
];

/**
 * READ-ONLY BACKEND GUARD.
 *
 * The suite's own helper (`backend.ts`) is GET-only, but that is not the
 * whole story: the specs drive the REAL APP, and an authenticated app writes
 * as a real user does - `POST /videos/:id/like`, `PUT /series/:id/progress`
 * (flushed on pause/unmount) and `POST /analytics/events` all fire without
 * any test asking for them. Documenting that would not make the run safe, so
 * it is ENFORCED here instead: every non-GET request to the backend is
 * intercepted at the browser's network layer and answered locally, so it
 * never reaches the server.
 *
 * Two deliberate exceptions:
 * - `POST /auth/login` and `POST /auth/refresh` are allowed through. A
 *   synthetic QA login is explicitly in scope, and there is no way to obtain
 *   a real access token without them.
 * - `POST /auth/register` is BLOCKED HARDEST of all. The app falls through
 *   from login to register on INVALID_CREDENTIALS, so an unknown address
 *   would CREATE an account; answering it locally with the backend's own
 *   "already registered" code makes account creation structurally
 *   impossible rather than merely unlikely.
 *
 * Every blocked call is recorded and attached to the report, so a run is
 * auditable rather than silently muted. The app treats all three of the
 * writes above as best-effort (each is awaited inside a try/catch and its
 * body is never read), so answering `{}` changes no on-screen behaviour.
 */
const REGISTER_ENDPOINT = /\/auth\/register(\?|$)/;
const ALLOWED_WRITE_ENDPOINTS: readonly RegExp[] = [
  /\/auth\/login(\?|$)/,
  /\/auth\/refresh(\?|$)/,
];

/**
 * Byte-range media served through a Playwright route handler is a known
 * stall source, and a stream is a GET the guard would pass through anyway -
 * so it is excluded from interception entirely rather than proxied.
 */
const MEDIA_STREAM_ENDPOINT = /\/videos\/[^/]+\/stream(\?|$)/;

/**
 * ROUTE PRECEDENCE MATTERS. Playwright resolves the most recently registered
 * handler first, and this guard is installed during fixture setup - i.e.
 * BEFORE any `page.route` a test registers in its own body. That ordering is
 * what lets `login.spec.ts`'s injected 503 on `auth/login` win over this
 * handler. Moving this installation into a `beforeEach` would invert the
 * order and silently turn that fault injection back into a real login
 * attempt.
 */
async function installReadOnlyBackendGuard(page: Page, blockedWrites: string[]): Promise<void> {
  await page.route(`${API_BASE_URL}/**`, async (route) => {
    const request = route.request();
    const method = request.method();
    const url = request.url();

    if (MEDIA_STREAM_ENDPOINT.test(url)) {
      await route.continue();
      return;
    }

    if (REGISTER_ENDPOINT.test(url)) {
      blockedWrites.push(`${method} ${url} (account creation is never permitted)`);
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          code: 'EMAIL_ALREADY_REGISTERED',
          message: 'blocked by the web e2e read-only backend guard',
        }),
      });
      return;
    }

    if (
      method === 'GET' ||
      method === 'HEAD' ||
      matchesAny(url, ALLOWED_WRITE_ENDPOINTS)
    ) {
      await route.continue();
      return;
    }

    blockedWrites.push(`${method} ${url}`);
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
}

export type Diagnostics = {
  readonly pageErrors: string[];
  readonly consoleErrors: string[];
  readonly apiProblems: string[];
  /** Non-fatal: recorded and reported, never failed on (see below). */
  readonly assetProblems: string[];
  /** Backend writes the app attempted and the read-only guard answered locally. */
  readonly blockedWrites: string[];
  /**
   * Per-test opt-in for a console error a single spec deliberately provokes
   * (e.g. an injected 500). Takes a reason so the allowance is self-documenting.
   */
  allowConsoleError(pattern: RegExp, reason: string): void;
  /** Same, for an API response a single spec deliberately provokes. */
  allowApiProblem(pattern: RegExp, reason: string): void;
};

function matchesAny(value: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(value));
}

const API_ORIGIN = new URL(API_BASE_URL).origin;

/**
 * Compares parsed origins rather than string prefixes: a bare `startsWith`
 * would also claim `http://localhost:30001` as the backend.
 */
function isApiUrl(url: string): boolean {
  try {
    return new URL(url).origin === API_ORIGIN;
  } catch {
    return false;
  }
}

function createDiagnostics(page: Page): Diagnostics {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const apiProblems: string[] = [];
  const assetProblems: string[] = [];
  const blockedWrites: string[] = [];
  const consoleAllowances: RegExp[] = [];
  const apiAllowances: RegExp[] = [];

  page.on('pageerror', (error) => {
    const detail = `${error.name}: ${error.message}`;

    if (matchesAny(detail, BENIGN_PAGE_ERRORS)) {
      return;
    }

    pageErrors.push(detail);
  });

  page.on('console', (message) => {
    if (message.type() !== 'error') {
      return;
    }

    const text = message.text();

    if (matchesAny(text, BENIGN_CONSOLE_ERRORS) || matchesAny(text, consoleAllowances)) {
      return;
    }

    consoleErrors.push(text);
  });

  page.on('requestfailed', (request) => {
    const url = request.url();
    const errorText = request.failure()?.errorText ?? 'unknown';

    /**
     * A navigation or reload cancels whatever was still in flight, and
     * Chromium reports those as ERR_ABORTED. That is the test moving on, not
     * the backend failing - counting it would fail green tests in teardown
     * for something they never asserted.
     */
    if (errorText.includes('ERR_ABORTED')) {
      return;
    }

    const detail = `TRANSPORT ${request.method()} ${url} :: ${errorText}`;

    if (isApiUrl(url)) {
      // A backend request that never completed is critical regardless of
      // which endpoint it was - there is no "expected" transport failure.
      apiProblems.push(detail);
      return;
    }

    // Presigned R2 cover URLs and other remote assets can expire mid-run;
    // the app has a bounded recovery path for exactly that and it is not a
    // Web regression, so these are surfaced in the report without failing.
    assetProblems.push(detail);
  });

  page.on('response', (response) => {
    const url = response.url();
    const status = response.status();

    if (status < 400) {
      return;
    }

    const detail = `HTTP ${status} ${response.request().method()} ${url}`;

    if (!isApiUrl(url)) {
      assetProblems.push(detail);
      return;
    }

    if (matchesAny(url, apiAllowances)) {
      return;
    }

    if (status >= 500) {
      apiProblems.push(detail);
      return;
    }

    if (matchesAny(url, CRITICAL_CATALOG_ENDPOINTS)) {
      apiProblems.push(detail);
      return;
    }

    if (matchesAny(url, EXPECTED_AUTH_DEPENDENT_4XX)) {
      return;
    }

    apiProblems.push(detail);
  });

  return {
    pageErrors,
    consoleErrors,
    apiProblems,
    assetProblems,
    blockedWrites,
    allowConsoleError(pattern: RegExp, reason: string) {
      expect(reason, 'an allowance must state why it is benign').not.toBe('');
      consoleAllowances.push(pattern);
    },
    allowApiProblem(pattern: RegExp, reason: string) {
      expect(reason, 'an allowance must state why it is benign').not.toBe('');
      apiAllowances.push(pattern);
    },
  };
}

export const test = base.extend<{ diagnostics: Diagnostics }>({
  diagnostics: [
    async ({ page }, use, testInfo) => {
      const diagnostics = createDiagnostics(page);

      await installReadOnlyBackendGuard(page, diagnostics.blockedWrites);

      await use(diagnostics);

      if (diagnostics.blockedWrites.length > 0) {
        await testInfo.attach('backend-writes-blocked-by-the-read-only-guard', {
          body: [...new Set(diagnostics.blockedWrites)].join('\n'),
          contentType: 'text/plain',
        });
      }

      if (diagnostics.assetProblems.length > 0) {
        // Reported, not failed: see the requestfailed handler above.
        await testInfo.attach('non-critical-asset-problems', {
          body: [...new Set(diagnostics.assetProblems)].join('\n'),
          contentType: 'text/plain',
        });
      }

      // Only assert on a passing test. A test that already failed has its own
      // (more useful) error, and the page errors are usually a consequence of
      // it rather than an independent finding.
      if (testInfo.status !== testInfo.expectedStatus) {
        return;
      }

      expect(
        [...new Set(diagnostics.pageErrors)],
        'unhandled page error(s) during an otherwise passing test'
      ).toEqual([]);
      expect(
        [...new Set(diagnostics.consoleErrors)],
        'unexpected console.error output during an otherwise passing test'
      ).toEqual([]);
      expect(
        [...new Set(diagnostics.apiProblems)],
        'failed critical backend request(s) during an otherwise passing test'
      ).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
