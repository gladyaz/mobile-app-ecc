import { gotoTabbedRoute, activeFeedItem } from '../support/app';
import { getFeed, selectQaFixtureFeed, selectUserFacingFeed } from '../support/backend';
import { expect, test } from '../support/fixtures';

/**
 * Home feed.
 *
 * Every expectation is DERIVED from the live backend response rather than
 * hardcoded, so the spec keeps working as the catalog changes and still fails
 * if the app stops rendering what the backend actually served.
 */
test.describe('home', () => {
  test('loads real backend content @smoke', async ({ page, request }) => {
    const feed = await getFeed(request);
    const userFacing = selectUserFacingFeed(feed);

    expect(
      userFacing.length,
      'the backend served no user-facing drama rows, so this run cannot prove Home'
    ).toBeGreaterThan(0);

    await gotoTabbedRoute(page, '/');

    // Home's FlatList renders a window, not the whole catalog, so this
    // asserts the presence of the leading rows the backend returned. Feed
    // ORDER is not asserted here: three episodes of one series share a
    // title, so a text match cannot distinguish their positions.
    for (const video of userFacing.slice(0, 3)) {
      await expect(
        page.getByText(video.title, { exact: true }).first(),
        `backend row "${video.title}" is missing from Home`
      ).toBeVisible();
    }
  });

  test('shows no loading or error state during a healthy run', async ({ page }) => {
    await gotoTabbedRoute(page, '/');

    // Positive first: absence assertions alone would all pass on a blank page.
    await expect(activeFeedItem(page).titleOverlay).toBeVisible();
    await expect(activeFeedItem(page).actionsRail).toBeVisible();

    await expect(page.getByText('Video gagal dimuat.')).toHaveCount(0);
    await expect(page.getByText('Belum ada video tersedia.')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  });

  test('renders the per-item chrome the feed promises', async ({ page, request }) => {
    const userFacing = selectUserFacingFeed(await getFeed(request));

    await gotoTabbedRoute(page, '/');

    const first = userFacing[0];

    await expect(page.getByText(first.title, { exact: true }).first()).toBeVisible();
    // Exact: a substring match for "EP 1" also matches "EP 10".
    await expect(page.getByText(`EP ${first.episodeNumber}`, { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Like' }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save' }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Share' }).first()).toBeVisible();
    await expect(page.getByText('Red Panda', { exact: true })).toBeVisible();
  });

  test('never surfaces a qa_fixture row on Home', async ({ page, request }) => {
    const fixtures = selectQaFixtureFeed(await getFeed(request));

    test.skip(
      fixtures.length === 0,
      'the backend is currently serving no qa_fixture rows, so there is nothing to exclude'
    );

    await gotoTabbedRoute(page, '/');

    for (const fixture of fixtures) {
      await expect(
        page.getByText(fixture.title, { exact: true }),
        `qa_fixture row "${fixture.title}" leaked into the user-facing Home feed`
      ).toHaveCount(0);
    }
  });
});
