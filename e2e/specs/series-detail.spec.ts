import { gotoStackRoute } from '../support/app';
import {
  getSeriesCatalog,
  getSeriesDetail,
  toDisplayCategory,
} from '../support/backend';
import { expect, test } from '../support/fixtures';

/**
 * Series Detail.
 *
 * The screen's whole point is that the title is the CURATED, backend-owned
 * one rather than a title derived from a representative episode, so every
 * assertion here compares against `GET /series/:id` directly.
 */
test.describe('series detail', () => {
  test('shows the canonical backend title, category and episode count @smoke', async ({
    page,
    request,
  }) => {
    const [firstSeries] = await getSeriesCatalog(request);
    const detail = await getSeriesDetail(request, firstSeries.id);
    const dramaEpisodes = detail.episodes.filter(
      (episode) => episode.contentKind === 'drama'
    );

    const title = page.getByText(detail.title, { exact: true });

    await gotoStackRoute(page, `/series/${detail.id}`, title);

    await expect(title).toBeVisible();
    // Exact: a substring match for "5 episode" also matches "15 episode".
    await expect(
      page.getByText(`${dramaEpisodes.length} episode`, { exact: true })
    ).toBeVisible();

    const displayCategory = toDisplayCategory(detail.category);

    if (displayCategory) {
      await expect(
        page.getByText(displayCategory, { exact: true }).first(),
        'the displayed category must be the backend category, capitalised'
      ).toBeVisible();
    }

    /**
     * NOTE ON SOURCE LANGUAGE: `GET /series/:id` carries `sourceLanguage`
     * ("zh"), but this screen deliberately does not render it - only the
     * category is shown in the meta row (see `src/app/series/[id].tsx`).
     * Asserting a language string here would be asserting a field the product
     * does not display, so the spec asserts the contract that IS on screen.
     */
  });

  test('lists every episode the backend returned, in backend order', async ({
    page,
    request,
  }) => {
    const [firstSeries] = await getSeriesCatalog(request);
    const detail = await getSeriesDetail(request, firstSeries.id);
    const episodes = detail.episodes.filter((episode) => episode.contentKind === 'drama');

    await gotoStackRoute(
      page,
      `/series/${detail.id}`,
      page.getByText('Episodes', { exact: true })
    );

    /**
     * Anchored at the start but NOT at the end: a row's accessible name gains
     * " Tidak tersedia" when the episode is still processing, and
     * " Sedang diputar" for a resumed one. A `$` here would drop those rows
     * from the count and blame the app for a name this spec over-specified.
     */
    const rows = page.getByRole('button', { name: /^Episode \d+ (Free|Premium)\b/ });

    await expect(rows).toHaveCount(episodes.length);

    const renderedNumbers = (await rows.allTextContents()).map((text) =>
      Number(/Episode (\d+)/.exec(text)?.[1])
    );

    expect(renderedNumbers).toEqual(episodes.map((episode) => episode.episodeNumber));
  });

  test('a free episode navigates to the feed route for that episode', async ({
    page,
    request,
  }) => {
    const catalog = await getSeriesCatalog(request);
    let target: { seriesId: string; episodeNumber: number; videoId: string } | undefined;

    for (const series of catalog) {
      const detail = await getSeriesDetail(request, series.id);
      const freeEpisode = detail.episodes.find(
        (episode) => episode.contentKind === 'drama' && episode.accessTier === 'free'
      );

      if (freeEpisode) {
        target = {
          seriesId: series.id,
          episodeNumber: freeEpisode.episodeNumber,
          videoId: freeEpisode.id,
        };
        break;
      }
    }

    test.skip(
      !target,
      'the backend catalog currently exposes no free episode, so no ungated navigation can be proven'
    );

    const episode = target as NonNullable<typeof target>;

    await gotoStackRoute(
      page,
      `/series/${episode.seriesId}`,
      page.getByText('Episodes', { exact: true })
    );

    await page
      .getByRole('button', { name: `Episode ${episode.episodeNumber} Free` })
      .click();

    await expect(page).toHaveURL(new RegExp(`videoId=${episode.videoId}`));
  });

  test('a premium episode opens the premium notice for a guest instead of playing', async ({
    page,
    request,
  }) => {
    const catalog = await getSeriesCatalog(request);
    let target: { seriesId: string; episodeNumber: number } | undefined;

    for (const series of catalog) {
      const detail = await getSeriesDetail(request, series.id);
      const premiumEpisode = detail.episodes.find(
        (episode) => episode.contentKind === 'drama' && episode.accessTier === 'premium'
      );

      if (premiumEpisode) {
        target = { seriesId: series.id, episodeNumber: premiumEpisode.episodeNumber };
        break;
      }
    }

    test.skip(
      !target,
      'the backend catalog currently exposes no premium episode, so no gate can be proven'
    );

    const episode = target as NonNullable<typeof target>;

    await gotoStackRoute(
      page,
      `/series/${episode.seriesId}`,
      page.getByText('Episodes', { exact: true })
    );

    await page
      .getByRole('button', { name: `Episode ${episode.episodeNumber} Premium` })
      .click();

    // A guest has no entitlement, so selecting premium must not navigate into
    // the player. Assert the notice that DOES appear, not merely that the URL
    // stayed put - an inert row would satisfy the URL check on its own.
    await expect(page.getByText('Episode ini termasuk konten premium.')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/series/${episode.seriesId}$`));
  });

  test('an unknown series id renders the not-found state', async ({ page, diagnostics }) => {
    diagnostics.allowApiProblem(
      /\/series\/series-does-not-exist-e2e(\?|$)/,
      'this test navigates to a deliberately unknown series id; the backend 404 is the behaviour under test'
    );

    const notFound = page.getByText('Series tidak ditemukan.');

    await gotoStackRoute(page, '/series/series-does-not-exist-e2e', notFound);

    await expect(notFound).toBeVisible();
    await expect(page.getByRole('button', { name: 'Back' })).toBeVisible();
  });
});
