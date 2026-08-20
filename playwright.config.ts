import { defineConfig, devices } from '@playwright/test';

import { WEB_BASE_URL, WEB_SERVER_COMMAND } from './e2e/support/env';

/**
 * Playwright Web E2E QA suite for the Short Drama Expo Web app.
 *
 * SCOPE: this suite proves BROWSER behaviour only. It says nothing about the
 * iOS/Android builds - see e2e/README.md for the explicit list of what stays
 * physical-device QA.
 *
 * Chromium only, by design. A Firefox/WebKit matrix triples the run for no
 * added signal on an app whose Web target is a react-native-web SPA, and it
 * would make the developer's Mac unusable while it runs.
 */
export default defineConfig({
  testDir: './e2e/specs',

  // Serial and single-worker on purpose: one Metro dev server and one local
  // backend are shared by every test, and a parallel run mostly measures
  // contention between workers rather than the app.
  fullyParallel: false,
  workers: 1,

  // No automatic retries. A suite that retries hides exactly the flakiness
  // it was built to surface; the initial validation run must report what
  // actually happened.
  retries: 0,

  // Left at Playwright's defaults (30s per test, 5s per expect) deliberately.
  // The one place a longer wait is genuinely needed - first paint of a
  // Metro-served SPA - takes it locally via APP_BOOT_TIMEOUT_MS in
  // e2e/support/env.ts, instead of inflating every assertion in the suite.

  forbidOnly: !!process.env.CI,

  reporter: [['list'], ['html', { open: 'never' }]],

  use: {
    baseURL: WEB_BASE_URL,
    // Artefacts only when something actually went wrong, so a green run
    // leaves nothing behind.
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    // The app is dark-only by intent (see src/app/_layout.tsx), so the
    // browser is told the same thing rather than being left to guess.
    colorScheme: 'dark',
    locale: 'id-ID',
    timezoneId: 'Asia/Jakarta',
  },

  projects: [
    {
      // PRIMARY profile: a mobile-sized viewport matching the phone form
      // factor the app is designed for and the manual Web QA runs at.
      // NOTE: this is a mobile-SIZED browser, not a device. It emulates
      // neither touch hardware, nor AVPlayer/ExoPlayer, nor iOS Safari.
      name: 'mobile-chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: false,
        hasTouch: true,
      },
      // The desktop layout pass is its own project below.
      grepInvert: /@desktop/,
    },
    {
      // Cheap gross-layout regression only: a handful of @desktop-tagged
      // checks, not a second full pass of the suite.
      name: 'desktop-chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 800 },
      },
      grep: /@desktop/,
    },
  ],

  /**
   * Server strategy (see e2e/README.md):
   * - `reuseExistingServer` means an Expo Web server a human already has on
   *   this port is REUSED, never duplicated.
   * - When nothing is listening, the project-native Expo Web command is
   *   started from THIS worktree.
   * - The backend is NOT started here. It is expected to already be running
   *   on its own port; the suite never spawns a second backend instance.
   */
  webServer: {
    command: WEB_SERVER_COMMAND,
    url: WEB_BASE_URL,
    reuseExistingServer: true,
    // A cold Metro start on this project takes well over the 60s default.
    timeout: 180_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },

  // Warms the Metro web bundle once, so the first spec is not the one that
  // pays for the initial ~20s bundle build.
  globalSetup: './e2e/support/global-setup.ts',
});
