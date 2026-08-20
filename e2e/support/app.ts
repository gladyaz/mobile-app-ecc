import { expect, type Locator, type Page } from '@playwright/test';

import { APP_BOOT_TIMEOUT_MS } from './env';

/**
 * Locators and navigation for the Expo Web app under test.
 *
 * SELECTOR POLICY, in preference order:
 *   1. `testID` (react-native-web emits it as `data-testid`) - the app already
 *      carries a semantic set of these on Rewards, Discover posters, the
 *      Playback Settings sheet and the feed item's chrome.
 *   2. Accessible role + name (`accessibilityRole` -> `role`,
 *      `accessibilityLabel` -> `aria-label`).
 *   3. User-visible copy, for screens that carry neither.
 *
 * No CSS class selectors: react-native-web generates hashed atomic class
 * names (`css-146c3p1`) that change whenever a style changes, so anything
 * built on them is guaranteed to rot.
 */

export const TAB_LABELS = {
  home: 'Home',
  discover: 'Discover',
  saved: 'Saved',
  rewards: 'Rewards',
  profile: 'Profile',
} as const;

/**
 * The route each root tab owns. Needed because Discover renders its OWN
 * in-screen tab strip whose first tab is also called "Home" - so once
 * Discover is on screen, `getByRole('tab', { name: 'Home' })` is genuinely
 * ambiguous. The root tab bar renders each tab as a router link, so pairing
 * the accessible name with the route it navigates to identifies it without
 * reaching for a position or a class.
 */
const TAB_ROUTES = {
  home: '/',
  discover: '/discover',
  saved: '/saved',
  rewards: '/rewards',
  profile: '/profile',
} as const;

export type TabName = keyof typeof TAB_LABELS;

/** The Expo/Metro failure screens this suite must never see. */
const BUILD_ERROR_SCREEN_PATTERN =
  /Failed to compile|Unable to resolve module|Importing native-only module|Metro has encountered an error|Cannot find module|Something went wrong/i;

/** A tab in the ROOT tab bar (never Discover's in-screen tab strip). */
export function tab(page: Page, name: TabName): Locator {
  return page
    .getByRole('tab', { name: TAB_LABELS[name] })
    .and(page.locator(`a[href="${TAB_ROUTES[name]}"]`));
}

/** A tab in Discover's own in-screen strip (Home / New / Rankings). */
export function discoverTab(page: Page, label: 'Home' | 'New' | 'Rankings'): Locator {
  return page.getByRole('tab', { name: label, exact: true }).and(page.locator('div[role="tab"]'));
}

/**
 * The one instance of `text` that is actually on screen.
 *
 * expo-router keeps the previous screen mounted after a push, so a title that
 * appears on both the list and the detail screen resolves to two nodes - one
 * of them hidden. Filtering by visibility asserts what the viewer can see
 * instead of trusting DOM order.
 */
export function visibleText(page: Page, text: string): Locator {
  return page.getByText(text, { exact: true }).filter({ visible: true });
}

/**
 * Navigates and waits for the app to have actually booted.
 *
 * The root layout renders `null` until fonts and persisted state have both
 * resolved, so "the HTML arrived" is not "the app is up". The tab bar is the
 * first thing every tabbed route paints once hydration completes.
 *
 * `APP_BOOT_TIMEOUT_MS` is applied HERE and nowhere else - the suite leaves
 * Playwright's global test/expect timeouts at their defaults so a genuine
 * slowdown still shows up as a failure.
 */
export async function gotoTabbedRoute(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  await expect(tab(page, 'home')).toBeVisible({ timeout: APP_BOOT_TIMEOUT_MS });
}

/** Same, for the routes outside the tab navigator (login, series detail). */
export async function gotoStackRoute(page: Page, path: string, anchor: Locator): Promise<void> {
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  await expect(anchor).toBeVisible({ timeout: APP_BOOT_TIMEOUT_MS });
}

export async function openTab(page: Page, name: TabName): Promise<void> {
  await tab(page, name).click();
}

/**
 * Asserts the page is the real app and not an Expo/Metro error screen.
 *
 * Written as a positive assertion plus a negative one on purpose: "no error
 * text" alone would also pass on a blank page, which is exactly the failure
 * mode a native-module import error produces on Web.
 */
export async function expectNoBuildErrorScreen(page: Page): Promise<void> {
  const bodyText = await page.locator('body').innerText();

  expect(bodyText, 'Expo/Metro build or runtime error screen is showing').not.toMatch(
    BUILD_ERROR_SCREEN_PATTERN
  );
}

/**
 * The feed item at the top of the list - which is the one Home makes active
 * on load.
 *
 * WHY THIS IS NOT JUST `.first()` ON EACH CONTROL. Home's FlatList renders a
 * window of items and every one of them carries the SAME per-item testIDs
 * (`feed-item-play-pause`, `feed-item-playback-settings`, ...). A bare
 * `.first()` per control therefore means "the first item that happens to
 * render THAT control", and different controls can resolve to DIFFERENT
 * items: an item in its error state drops its overflow button, its episode
 * cluster and its action rail, so `.first()` on the overflow button silently
 * lands on item 2 while `.first()` on play/pause stays on item 1.
 *
 * `feed-item-title-overlay` is the one child every item renders in every
 * state (error, clear display, playing), and it is a direct child of the
 * item's root view - so its parent IS that item's container. Anchoring once
 * there and scoping every control beneath it pins them all to the SAME item.
 *
 * TWO COUPLINGS THIS ACCEPTS, both deliberate and both guarded:
 *   1. "first in the DOM is the active item" is true only because every
 *      caller lands on `/` with no `?videoId=`, where Home resolves the
 *      active item to `videos[0]`. Arriving at `/?videoId=<id>` (the Series
 *      Detail path) makes a DIFFERENT item active, and this helper would
 *      then silently address the wrong one - so use
 *      `expectActiveFeedItemToBe()` to pin it wherever the identity matters.
 *   2. `xpath=..` assumes the title overlay is a direct child of the item
 *      root. Wrapping it in another view would silently re-point every
 *      control below.
 *
 * A per-item `testID={`feed-item-${video.id}`}` on `DramaFeedItem`'s root
 * would remove both couplings. It is reported as a recommendation rather
 * than applied, to keep this suite test-only.
 */
export function activeFeedItem(page: Page) {
  const root = page.getByTestId('feed-item-title-overlay').first().locator('xpath=..');

  return {
    root,
    playPause: root.getByTestId('feed-item-play-pause'),
    titleOverlay: root.getByTestId('feed-item-title-overlay'),
    clearDisplaySurface: root.getByTestId('feed-item-clear-display-surface'),
    overflowButton: root.getByTestId('feed-item-playback-settings'),
    actionsRail: root.getByTestId('feed-item-actions-rail'),
    progressTrack: root.getByTestId('feed-item-progress-track'),
  };
}

/**
 * Pins the assumption `activeFeedItem()` rests on. Cheap, and it turns a
 * silent wrong-item assertion into a named failure.
 */
export async function expectActiveFeedItemToBe(page: Page, title: string): Promise<void> {
  await expect(
    activeFeedItem(page).titleOverlay,
    'the top feed item is not the one this test expected to be active'
  ).toContainText(title);
}

/**
 * A point on the feed item that is OPEN VIDEO - i.e. not covered by chrome.
 *
 * The clear-display surface is full-bleed, but it is declared FIRST among
 * the overlays precisely so every interactive control paints on top of it:
 * at the viewport centre the 76x76 play/pause button owns the hit test
 * (measured), so `.click()` with its default centre position never reaches
 * the surface and Playwright times out on actionability. A real viewer taps
 * the video somewhere other than a control; this is that somewhere - clear
 * of the centre button, the title overlay (top-left), the kebab (top-right),
 * the episode cluster (right) and the bottom action rail.
 */
const OPEN_VIDEO_POINT = { x: 60, y: 300 } as const;

/** Taps the video itself, the way a viewer toggles clear display. */
export async function tapOpenVideo(page: Page): Promise<void> {
  await activeFeedItem(page).clearDisplaySurface.click({ position: OPEN_VIDEO_POINT });
}

/**
 * Restores the feed chrome if the idle timer has already hidden it.
 *
 * The app auto-clears the chrome after ~3s of confirmed playback, and an
 * AUTO clear only un-clears when the ACTIVE VIDEO CHANGES - which never
 * happens inside a single feed test. Any test that reaches for a control
 * more than a few seconds after playback starts would otherwise find it
 * unmounted and burn its whole timeout. Tests that care about the timer
 * itself opt back into playing state explicitly.
 */
export async function ensureChromeVisible(page: Page): Promise<void> {
  const surface = activeFeedItem(page).clearDisplaySurface;

  if ((await surface.getAttribute('aria-label')) === 'Tampilkan kontrol') {
    // With the chrome hidden the whole surface is open video, but the same
    // offset is used for consistency with `tapOpenVideo`.
    await surface.click({ position: OPEN_VIDEO_POINT });
  }

  await expect(activeFeedItem(page).overflowButton).toBeVisible();
}

export const playbackSettingsSheet = (page: Page) => ({
  sheet: page.getByTestId('playback-settings-sheet'),
  scrim: page.getByTestId('playback-settings-scrim'),
  clearDisplayRow: page.getByTestId('playback-settings-clear-display-row'),
  fullscreenRow: page.getByTestId('playback-settings-fullscreen'),
  speedOption: (rate: number) => page.getByRole('button', { name: `Kecepatan ${rate}x` }),
});

/** The login screen's own title, used as its presence/absence signal. */
export function loginScreenTitle(page: Page): Locator {
  return page.getByText('Masuk', { exact: true });
}

/**
 * Drives the login form. Deliberately UI-level: the point of the login spec
 * is that a human can sign in on Web, so it must not shortcut through the
 * store or seed a token into storage.
 */
export async function submitLoginForm(
  page: Page,
  email: string,
  password: string
): Promise<void> {
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole('button', { name: 'Login', exact: true }).click();
}

/**
 * A logged-in page, reached the way a person reaches it.
 *
 * WHAT "SIGNED IN" IS OBSERVED BY, and why it is not the email.
 *
 * `login.tsx` calls `router.replace('/profile')` on success, so an earlier
 * version of this helper waited for the Profile screen's email text. On Expo
 * Web that never appears: the app lands on `/` (Home) instead of `/profile`
 * - confirmed by trace (`/login` -> `/`, tab bar reports Home selected)
 * while `POST /auth/login` returned 200 and every authenticated follow-up
 * call (`/users/me/entitlement`, `/users/me/interactions`,
 * `/users/me/progress`) also returned 200. The session was fine; the oracle
 * was looking at the wrong screen.
 *
 * So the durable post-login signal used here is simply that the app LEFT the
 * login screen and is showing a root tab route. Identity assertions belong
 * on Profile, which `expectSignedInOnProfile` navigates to explicitly - the
 * way a person would.
 */
export async function loginAsQaUser(
  page: Page,
  email: string,
  password: string
): Promise<void> {
  await gotoStackRoute(page, '/login', loginScreenTitle(page));
  await submitLoginForm(page, email, password);

  await expect(tab(page, 'home')).toBeVisible({ timeout: APP_BOOT_TIMEOUT_MS });
  await expect(
    loginScreenTitle(page),
    'the app is still on the login screen, so sign-in did not complete'
  ).toHaveCount(0);
}

/**
 * The product's real "signed in" contract, asserted where the product
 * actually renders it.
 *
 * `profile.tsx` renders the authenticated branch as: display name,
 * `@username`, the raw email, a Logout control, and the account rows - with
 * the `Guest User` block gone. All five are product-owned and stable; the
 * Logout control and the absence of `Guest User` are the two that cannot be
 * true of a signed-out session.
 */
export async function expectSignedInOnProfile(page: Page, email: string): Promise<void> {
  await openTab(page, 'profile');

  await expect(page.getByRole('button', { name: 'Logout' })).toBeVisible();
  await expect(page.getByText('Guest User')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Login' })).toHaveCount(0);
  // Profile does render the raw email (`profile.tsx`), so this is a valid
  // identity check - it was only ever wrong to expect it on Home.
  await expect(page.getByText(email, { exact: true })).toBeVisible();
}
