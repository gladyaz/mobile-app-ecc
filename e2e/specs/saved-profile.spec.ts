import { activeFeedItem, gotoTabbedRoute, openTab, tab } from '../support/app';
import { getFeed, selectUserFacingFeed } from '../support/backend';
import { expect, test } from '../support/fixtures';

/**
 * Saved, Profile, and tab navigation.
 *
 * Every browser context starts with empty storage, so "Saved is empty" is a
 * fact about a fresh session rather than a fact about this machine. Where a
 * test needs saved state, IT CREATES IT first - no test depends on personal
 * state left behind by a human's manual QA run.
 */
test.describe('tab navigation', () => {
  test('every root tab opens its own screen @smoke', async ({ page }) => {
    await gotoTabbedRoute(page, '/');

    await openTab(page, 'discover');
    await expect(page.getByRole('textbox', { name: 'Cari drama' })).toBeVisible();

    /**
     * Screen-unique copy, never the screen's own heading: the root tab bar
     * renders "Saved"/"Profile"/"Discover" as real text too, so a heading
     * match plus `.first()` would silently fall back to the tab label and
     * pass on a blank screen.
     */
    await openTab(page, 'saved');
    await expect(page.getByText('Belum ada video tersimpan')).toBeVisible();

    await openTab(page, 'rewards');
    await expect(page.getByTestId('rewards-center-screen')).toBeVisible();

    await openTab(page, 'profile');
    await expect(page.getByText('Guest User')).toBeVisible();

    await openTab(page, 'home');
    await expect(page.getByText('Red Panda', { exact: true })).toBeVisible();
  });

  test('the tab bar marks the active tab as selected', async ({ page }) => {
    await gotoTabbedRoute(page, '/');

    await expect(tab(page, 'home')).toHaveAttribute('aria-selected', 'true');

    await openTab(page, 'discover');

    await expect(tab(page, 'discover')).toHaveAttribute('aria-selected', 'true');
    await expect(tab(page, 'home')).not.toHaveAttribute('aria-selected', 'true');
  });
});

test.describe('saved', () => {
  test('a fresh session shows the empty state and its call to action', async ({ page }) => {
    await gotoTabbedRoute(page, '/');
    await openTab(page, 'saved');

    await expect(page.getByText('Belum ada video tersimpan')).toBeVisible();
    await expect(
      page.getByText('Simpan drama favoritmu dari Home agar mudah ditonton lagi.')
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Jelajahi Home' })).toBeVisible();
  });

  test('the empty-state action returns to Home', async ({ page }) => {
    await gotoTabbedRoute(page, '/');
    await openTab(page, 'saved');
    await page.getByRole('button', { name: 'Jelajahi Home' }).click();

    await expect(page.getByText('Red Panda', { exact: true })).toBeVisible();
  });

  test('saving from the feed populates Saved, and unsaving empties it again', async ({
    page,
    request,
  }) => {
    const userFacing = selectUserFacingFeed(await getFeed(request));

    expect(userFacing.length, 'no user-facing rows to save').toBeGreaterThan(0);

    await gotoTabbedRoute(page, '/');

    // Scoped to the active item, so the save and the title asserted below are
    // guaranteed to be the same video.
    const item = activeFeedItem(page);

    await item.root.getByRole('button', { name: 'Save', exact: true }).click();

    /**
     * The durable consequence first. The toast auto-dismisses after 1.9s,
     * which is inside the default 5s assertion budget - so asserting it
     * before anything lasting would make this test a stopwatch. The label
     * flip is permanent state and is what actually proves the save landed.
     */
    await expect(item.root.getByRole('button', { name: 'Unsave', exact: true })).toBeVisible();
    await expect(page.getByText('Disimpan ke Saved')).toBeVisible({ timeout: 1_500 });

    await openTab(page, 'saved');

    // Exact: a substring match for "1 video" also matches "11 video".
    await expect(page.getByText('1 video', { exact: true })).toBeVisible();
    await expect(page.getByText(userFacing[0].title, { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Unsave' })).toBeVisible();

    await page.getByRole('button', { name: 'Unsave' }).click();

    await expect(page.getByText('Belum ada video tersimpan')).toBeVisible();
  });
});

test.describe('profile', () => {
  test('a guest sees the guest state and a login entry point', async ({ page }) => {
    await gotoTabbedRoute(page, '/');
    await openTab(page, 'profile');

    await expect(page.getByText('Guest User')).toBeVisible();
    await expect(
      page.getByText(
        'Masuk untuk menyimpan drama favoritmu dan melanjutkan tontonan di semua perangkat.'
      )
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Login' })).toBeVisible();
  });

  test('the login entry point navigates to the login screen', async ({ page }) => {
    await gotoTabbedRoute(page, '/');
    await openTab(page, 'profile');
    await page.getByRole('button', { name: 'Login' }).click();

    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByText('Gunakan akun Red Panda kamu.')).toBeVisible();
  });

  test('the language picker switches app copy and switches back', async ({ page }) => {
    await gotoTabbedRoute(page, '/');
    await openTab(page, 'profile');

    // Language is a device preference, reachable while logged out by design.
    await expect(page.getByText('Bahasa', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'English', exact: true }).click();

    await expect(page.getByText('Language', { exact: true })).toBeVisible();
    await expect(page.getByText('Guest User')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible();

    await page.getByRole('button', { name: 'Bahasa Indonesia', exact: true }).click();

    await expect(page.getByText('Bahasa', { exact: true })).toBeVisible();
  });

  test('profile renders at a desktop viewport @desktop', async ({ page }) => {
    await gotoTabbedRoute(page, '/');
    await openTab(page, 'profile');

    // Screen-unique copy: "Profile" is also the tab-bar label.
    await expect(page.getByText('Guest User')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Login' })).toBeVisible();
  });
});
