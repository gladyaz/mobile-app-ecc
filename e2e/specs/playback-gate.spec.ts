import { activeFeedItem, gotoTabbedRoute } from '../support/app';
import { expect, test } from '../support/fixtures';

/**
 * Unauthenticated playback gate.
 *
 * Since slice 11M, playback runs through `GET /videos/:id/playback`, which
 * requires a real access token - so a signed-out Web session legitimately
 * cannot play anything, and the active feed item renders its "Video
 * unavailable" state. That is the app's designed behaviour, and it is worth
 * asserting on its own, because the failure mode it replaced (a black screen
 * with no affordance) is invisible to any test that only checks for crashes.
 *
 * WHAT THIS DOES NOT CLAIM: nothing here proves any player behaviour. It
 * proves the GATE and the recovery affordance around it.
 */
test.describe('playback gate (signed out)', () => {
  test('the active item surfaces the unavailable state instead of a blank player', async ({
    page,
  }) => {
    await gotoTabbedRoute(page, '/');

    await expect(activeFeedItem(page).root.getByText('Video unavailable')).toBeVisible();

    /**
     * The hint copy underneath ("Check the local media server connection.")
     * is deliberately NOT asserted. The browser-observable cause here is a
     * 401 from `GET /videos/:id/playback`, not a local media server, so
     * pinning that string would make a misleading diagnosis a passing
     * requirement. Flagged as a copy issue rather than locked in.
     */
  });

  test('the unavailable state stays tappable so a retry is reachable', async ({ page }) => {
    await gotoTabbedRoute(page, '/');

    // The error view is itself the retry Pressable (the 11R addendum), so the
    // viewer is never left with nothing to press.
    const retrySurface = activeFeedItem(page).playPause;

    await expect(retrySurface).toBeVisible();
    await expect(retrySurface).toHaveRole('button');
  });

  test('the action rail stays interactive while playback is gated', async ({ page }) => {
    await gotoTabbedRoute(page, '/');

    const item = activeFeedItem(page);

    // The action rail is not gated by playback authorization.
    // Exact: a substring match for "Like" also matches "Unlike".
    await expect(item.root.getByRole('button', { name: 'Like', exact: true })).toBeVisible();
    await expect(item.root.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
    await expect(item.root.getByRole('button', { name: 'Share' })).toBeVisible();

    await item.root.getByRole('button', { name: 'Like', exact: true }).click();

    /**
     * Guest state only. `stores/video-interactions.tsx` short-circuits before
     * any network call while unauthenticated, so this proves the control
     * responds locally - NOT that a like was recorded anywhere.
     */
    await expect(item.root.getByRole('button', { name: 'Unlike' })).toBeVisible();
  });
});
