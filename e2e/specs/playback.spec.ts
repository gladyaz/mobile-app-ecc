import {
  activeFeedItem,
  ensureChromeVisible,
  expectActiveFeedItemToBe,
  gotoTabbedRoute,
  loginAsQaUser,
  playbackSettingsSheet,
} from '../support/app';
import { getFeed, selectUserFacingFeed } from '../support/backend';
import {
  AUTO_CLEAR_DISPLAY_DELAY_MS,
  MISSING_CREDENTIALS_REASON,
  QA_EMAIL,
  QA_PASSWORD,
  hasQaCredentials,
} from '../support/env';
import { expect, test } from '../support/fixtures';

/**
 * Playback - WEB-TRUTHFUL SCOPE ONLY.
 *
 * WHAT THIS SUITE CAN PROVE (and does, below):
 *   - the play/pause control toggles the player's state, as reported by the
 *     control's own accessible name;
 *   - Clear Display hides and restores the chrome;
 *   - the idle auto-clear fires after the app's own configured delay;
 *   - the vertical-kebab overflow opens Playback Settings;
 *   - the speed choices are present and selectable;
 *   - the Fullscreen row appears only for the orientation the app offers it
 *     for.
 *
 * WHAT IT CANNOT AND DOES NOT PROVE - these remain physical-device QA:
 *   - iPhone/Android touch-responder behaviour (pinch-to-clear, fling paging,
 *     responder negotiation with the FlatList);
 *   - AVPlayer / ExoPlayer decode, buffering, HLS rendition switching or
 *     audio-session behaviour;
 *   - native fullscreen presentation, orientation locking, or the
 *     auto-exit-on-rotate path;
 *   - seek restoration after a real on-device auth refresh;
 *   - interstitial ad presentation, which is a no-op on Web by contract.
 *
 * These tests need a real access token because playback authorization is an
 * authenticated endpoint - see `playback-gate.spec.ts` for the signed-out
 * behaviour, which needs no credentials.
 *
 * An authenticated app writes as a real user does (like, watch progress,
 * analytics). None of those reach the backend here: the read-only guard in
 * `support/fixtures.ts` answers every non-GET backend call locally and lists
 * what it blocked in the report.
 *
 * TWO ELIGIBILITY TERMS ARE INERT IN A BROWSER. The app's auto-clear
 * predicate also requires `!isPinchInProgress` and `!isAssistiveTechEnabled`
 * (`drama-feed-item.tsx`). Chromium can produce neither - react-native-web
 * always reports no screen reader, and there is no two-finger responder - so
 * the browser exercises a strictly weaker predicate than a device does. Both
 * terms remain device QA.
 */
test.describe('playback (authenticated, browser-truthful only)', () => {
  test.skip(!hasQaCredentials, MISSING_CREDENTIALS_REASON);

  test.beforeEach(async ({ page, request }) => {
    await loginAsQaUser(page, QA_EMAIL, QA_PASSWORD);
    await gotoTabbedRoute(page, '/');

    const item = activeFeedItem(page);
    const [expectedActive] = selectUserFacingFeed(await getFeed(request));

    await expectActiveFeedItemToBe(page, expectedActive.title);

    /**
     * PROOF THAT AUTHORIZATION SUCCEEDED, not merely that chrome mounted.
     * `hasPlaybackAuthError` starts false, so the overflow button is on
     * screen at first paint and stays there until a failure comes back -
     * asserting its presence would pass before the request was even made,
     * and every later assertion would then fail with "element not found"
     * instead of "authorization failed".
     */
    await expect(
      item.playPause,
      'playback authorization did not succeed for the QA account'
    ).toHaveAttribute('aria-label', 'Pause');
    await expect(item.root.getByText('Video unavailable')).toHaveCount(0);

    /**
     * Then PAUSE, and leave every test that follows in the paused state.
     *
     * The app auto-clears the chrome after ~3s of confirmed playback, and an
     * AUTO clear only un-clears when the active video changes - which never
     * happens inside one feed test. Left playing, that timer races every
     * control these tests reach for. `isPlaying` is one of the app's own
     * eligibility terms, so pausing removes the race at its source rather
     * than papering over it with waits. The two tests that need playback
     * (the auto-clear test itself, and the scrim test) resume explicitly.
     */
    await item.playPause.click();
    await expect(item.playPause).toHaveAttribute('aria-label', 'Play');
  });

  test('the play/pause control toggles the web player play state @smoke', async ({ page }) => {
    const control = activeFeedItem(page).playPause;

    // The control names itself after the action it will perform, so its
    // accessible name is the player state - no CSS or icon sniffing needed.
    // `beforeEach` confirmed real playback and then paused, so the sequence
    // here is resume -> pause -> resume.
    await expect(control).toHaveAttribute('aria-label', 'Play');

    await control.click();
    await expect(control).toHaveAttribute('aria-label', 'Pause');

    await control.click();
    await expect(control).toHaveAttribute('aria-label', 'Play');
  });

  test('tapping the video clears the display and tapping again restores it', async ({
    page,
  }) => {
    const item = activeFeedItem(page);

    await expect(item.clearDisplaySurface).toHaveAttribute(
      'aria-label',
      'Sembunyikan kontrol'
    );

    await item.clearDisplaySurface.click();

    await expect(item.clearDisplaySurface).toHaveAttribute('aria-label', 'Tampilkan kontrol');

    /**
     * Clear display is NOT uniform: the play/pause button and the overflow
     * kebab really do unmount, while the title overlay, episode cluster and
     * action rail only get `opacity: 0`. The app also passes
     * `accessibilityElementsHidden` / `importantForAccessibility` to hide
     * the faded parts from assistive tech - but react-native-web implements
     * neither prop, so on Web those controls stay in the accessibility tree
     * while invisible. Each half is therefore asserted the way it actually
     * behaves; a `toHaveCount(0)` on the rail would fail on Web today.
     *
     * The Web accessibility-tree leak is reported as an app finding; this
     * spec records the current behaviour rather than encoding a wish.
     */
    await expect(page.getByTestId('feed-item-playback-settings')).toHaveCount(0);
    await expect(item.root.getByTestId('feed-item-play-pause')).toHaveCount(0);
    await expect(item.root.getByTestId('feed-item-bottom-overlay')).toHaveCSS('opacity', '0');
    await expect(item.titleOverlay).toHaveCSS('opacity', '0');

    await item.clearDisplaySurface.click();

    await expect(item.clearDisplaySurface).toHaveAttribute(
      'aria-label',
      'Sembunyikan kontrol'
    );
    await expect(item.overflowButton).toBeVisible();
    await expect(item.titleOverlay).toHaveCSS('opacity', '1');
  });

  test('the chrome auto-clears within a bounded window after the idle delay', async ({
    page,
  }) => {
    const item = activeFeedItem(page);

    // This is the one test that WANTS the idle timer, so it opts back into
    // playing state that `beforeEach` deliberately left paused. The app's
    // countdown only runs while `isPlaying` is confirmed.
    await item.playPause.click();
    await expect(item.playPause).toHaveAttribute('aria-label', 'Pause');
    await expect(item.overflowButton).toBeVisible();

    /**
     * BOUNDED, NOT EXACT - and deliberately named that way.
     *
     * The delay itself is the app's own constant (imported, not mirrored), and
     * the assertion waits for the app to REACH the cleared state rather than
     * sleeping and checking once, so there is no arbitrary sleep. But a
     * `setTimeout` under a Metro dev server in a browser is not a device's
     * timer: this establishes that the chrome auto-clears within a bounded
     * window, not that it clears at 3000 ms. Exact idle timing stays device QA.
     */
    await expect(item.clearDisplaySurface).toHaveAttribute(
      'aria-label',
      'Tampilkan kontrol',
      { timeout: AUTO_CLEAR_DISPLAY_DELAY_MS * 3 }
    );
    await expect(page.getByTestId('feed-item-playback-settings')).toHaveCount(0);
  });

  test('a rail tap leaves the chrome up rather than hiding it', async ({ page }) => {
    const item = activeFeedItem(page);

    /**
     * SCOPE, stated precisely: this asserts that using the action rail does
     * not hide the chrome. It does NOT assert that the idle countdown was
     * restarted - a restarted timer and a never-started timer look identical
     * to any assertion that resolves immediately, and asserting the reset
     * would need a hold-for-N-milliseconds window this suite does not use.
     * The reset contract itself (`interactionNonce`) is covered by the unit
     * test at `src/hooks/__tests__/use-auto-clear-display-idle.test.tsx`.
     *
     * Mute is used rather than Like because it is local-only state: no
     * backend write is even attempted, so the assertion does not depend on
     * the read-only guard having intercepted one.
     */
    await ensureChromeVisible(page);
    await item.root.getByRole('button', { name: /^(Mute|Unmute)$/ }).click();

    await expect(item.overflowButton).toBeVisible();
  });

  test('the vertical-kebab overflow opens Playback Settings', async ({ page }) => {
    const sheet = playbackSettingsSheet(page);

    await ensureChromeVisible(page);
    await activeFeedItem(page).overflowButton.click();

    await expect(sheet.sheet).toBeVisible();
    await expect(page.getByText('Pengaturan Pemutaran')).toBeVisible();
    await expect(page.getByText('Kecepatan', { exact: true })).toBeVisible();
    await expect(sheet.clearDisplayRow).toBeVisible();
  });

  test('every supported speed is offered and selectable', async ({ page }) => {
    const sheet = playbackSettingsSheet(page);

    await ensureChromeVisible(page);
    await activeFeedItem(page).overflowButton.click();
    await expect(sheet.sheet).toBeVisible();

    // The three rates the app supports (src/constants/playback-speed.ts).
    for (const rate of [1, 1.5, 2]) {
      await expect(sheet.speedOption(rate)).toBeVisible();
    }

    // Default is 1x per item; selecting another rate moves the selection.
    await expect(sheet.speedOption(1)).toHaveAttribute('aria-selected', 'true');

    await sheet.speedOption(1.5).click();

    await expect(sheet.speedOption(1.5)).toHaveAttribute('aria-selected', 'true');
    await expect(sheet.speedOption(1)).toHaveAttribute('aria-selected', 'false');
  });

  test('Clear Display can also be toggled from the settings sheet', async ({ page }) => {
    const sheet = playbackSettingsSheet(page);

    await ensureChromeVisible(page);
    await activeFeedItem(page).overflowButton.click();
    await expect(sheet.clearDisplayRow).toBeVisible();
    await expect(sheet.clearDisplayRow).toHaveAttribute('aria-checked', 'false');

    await sheet.clearDisplayRow.click();

    await expect(sheet.clearDisplayRow).toHaveAttribute('aria-checked', 'true');
  });

  test('the sheet closes on its scrim without pausing the player', async ({ page }) => {
    const sheet = playbackSettingsSheet(page);
    const item = activeFeedItem(page);

    // Needs the player actually running for "did not pause it" to mean
    // anything, so it resumes what `beforeEach` paused. An open sheet is
    // itself one of the app's auto-clear ineligibility terms, so the idle
    // timer cannot fire between opening and closing it.
    await item.playPause.click();
    await expect(item.playPause).toHaveAttribute('aria-label', 'Pause');

    await item.overflowButton.click();
    await expect(sheet.sheet).toBeVisible();

    await sheet.scrim.click({ position: { x: 10, y: 10 } });

    await expect(sheet.sheet).toHaveCount(0);
    // Opening and closing the sheet must not have paused the player.
    await expect(item.playPause).toHaveAttribute('aria-label', 'Pause');
  });

  test('the Fullscreen row is present iff the active item is horizontal', async ({
    page,
    request,
  }) => {
    const sheet = playbackSettingsSheet(page);

    /**
     * The oracle is the BACKEND's `width`/`height`, because that is what the
     * app itself decides on: `drama-feed-item.tsx` resolves
     * `metadataIsHorizontal ?? runtimeIsHorizontal ?? false`, so the catalog
     * row wins over the decoded track. Reading `videoWidth` from the DOM
     * instead would ask a different question, and would answer `0 > 0` -
     * i.e. "vertical" - for any item whose metadata had not loaded yet,
     * making the assertion pass vacuously.
     */
    const [activeVideo] = selectUserFacingFeed(await getFeed(request));

    test.skip(
      activeVideo.width == null || activeVideo.height == null,
      'the active backend row carries no width/height, so the app\'s own orientation ' +
        'rule has no input to evaluate and there is nothing to assert against'
    );

    const isHorizontal = (activeVideo.width as number) > (activeVideo.height as number);

    await ensureChromeVisible(page);
    await activeFeedItem(page).overflowButton.click();
    await expect(sheet.sheet).toBeVisible();

    await expect(sheet.fullscreenRow).toHaveCount(isHorizontal ? 1 : 0);

    /**
     * NOTE: even when the row is present, entering NATIVE fullscreen,
     * locking orientation and auto-exiting on rotate are AVPlayer/ExoPlayer
     * behaviours - as is the iOS-only deferred-presentation path through the
     * sheet's `onDismiss`. Presence and reachability of the control is the
     * honest limit of what a browser run establishes.
     */
  });
});
