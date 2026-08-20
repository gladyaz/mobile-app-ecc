import { gotoTabbedRoute, openTab } from '../support/app';
import { expect, test } from '../support/fixtures';

/**
 * Rewards.
 *
 * PREVIEW SURFACE. There is no reward engine behind this tab: no points are
 * issued, no check-in is recorded, no streak is persisted, nothing is
 * redeemed. This spec is therefore UI-level only and deliberately asserts
 * that the screen SAYS so - the preview wording is a truthfulness guarantee,
 * and a run that silently lost it should fail.
 *
 * Nothing here may be read as evidence that a rewards backend exists.
 */
test.describe('rewards (preview surface)', () => {
  test('the route opens and renders its main content @smoke', async ({ page }) => {
    await gotoTabbedRoute(page, '/');
    await openTab(page, 'rewards');

    await expect(page.getByTestId('rewards-center-screen')).toBeVisible();
    await expect(page.getByTestId('rewards-balance-card')).toBeVisible();
    await expect(page.getByTestId('rewards-daily-check-in')).toBeVisible();
    await expect(page.getByTestId('rewards-earn-panel')).toBeVisible();
    await expect(page.getByTestId('rewards-watch-time')).toBeVisible();
    await expect(page.getByTestId('rewards-redeem-panel')).toBeVisible();

    /**
     * No loading/error assertion here on purpose. The tab route renders
     * `<RewardsCenterScreen />` with no `state` prop, so the screen resolves
     * to `{ status: 'ready' }` unconditionally and those two testIDs can
     * never exist at this route. Asserting their absence would be a
     * tautology that reads like "no error during a healthy fetch" on a
     * screen that performs no fetch.
     */
  });

  test('the screen states that it is a preview', async ({ page }) => {
    await gotoTabbedRoute(page, '/');
    await openTab(page, 'rewards');

    await expect(page.getByTestId('rewards-preview-banner')).toBeVisible();
    await expect(page.getByText('Mode pratinjau')).toBeVisible();
    await expect(page.getByText('Poin dan hadiah belum aktif.')).toBeVisible();
    // Exact, because "Mode pratinjau" and "Nilai pratinjau" also contain the word.
    await expect(page.getByText('PRATINJAU', { exact: true })).toBeVisible();
    await expect(page.getByTestId('rewards-balance-preview-tag')).toBeVisible();
  });

  test('localized section headings render in the default language', async ({ page }) => {
    await gotoTabbedRoute(page, '/');
    await openTab(page, 'rewards');

    // Indonesian is the default language (services/i18n/translations.ts).
    await expect(page.getByText('Hadiah Harian')).toBeVisible();
    await expect(page.getByText('Kumpulkan Poin')).toBeVisible();
    await expect(page.getByText('Hadiah Menonton')).toBeVisible();
    await expect(page.getByText('Tukar Hadiah')).toBeVisible();
    await expect(page.getByText('Poin Kamu')).toBeVisible();
  });

  test('the preview balance renders with the Indonesian group separator', async ({
    page,
  }) => {
    await gotoTabbedRoute(page, '/');
    await openTab(page, 'rewards');

    const balance = page.getByTestId('rewards-balance-value');

    await expect(balance).toBeVisible();

    /**
     * Indonesian groups thousands with a dot. Hardcoding "." for every
     * language once understated an English balance 1000x, so the formatting
     * itself is asserted rather than assumed.
     *
     * The group is REQUIRED (`+`, not `*`): with `*` the pattern also matches
     * a bare three-digit number and would prove nothing about grouping at
     * all. The preview fixture's balance is four digits, so a grouped render
     * is the only correct output here.
     */
    await expect(balance).toHaveText(/^\d{1,3}(\.\d{3})+$/);
  });

  test('navigation stays healthy after visiting Rewards', async ({ page }) => {
    await gotoTabbedRoute(page, '/');
    await openTab(page, 'rewards');
    await expect(page.getByTestId('rewards-center-screen')).toBeVisible();

    await openTab(page, 'discover');
    await expect(page.getByRole('textbox', { name: 'Cari drama' })).toBeVisible();

    await openTab(page, 'rewards');
    await expect(page.getByTestId('rewards-center-screen')).toBeVisible();

    await openTab(page, 'home');
    await expect(page.getByText('Red Panda', { exact: true })).toBeVisible();
  });

  test('rewards renders at a desktop viewport @desktop', async ({ page }) => {
    await gotoTabbedRoute(page, '/');
    await openTab(page, 'rewards');

    await expect(page.getByTestId('rewards-center-screen')).toBeVisible();
    await expect(page.getByTestId('rewards-preview-banner')).toBeVisible();
  });
});
