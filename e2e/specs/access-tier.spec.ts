import { gotoStackRoute } from '../support/app';
import { getSeriesCatalog, getSeriesDetail } from '../support/backend';
import { expect, test } from '../support/fixtures';

/**
 * Access tier is BACKEND-AUTHORITATIVE.
 *
 * This spec exists to protect that property, so it is written to be
 * incapable of encoding a client-side rule. It never asserts anything of the
 * form "episodeNumber > N means premium": for every series it reads
 * `GET /series/:id`, and requires the badge the UI renders on each row to
 * equal that episode's `accessTier` exactly - whatever the backend happens to
 * say, in whatever order.
 *
 * The second test goes further and looks for a live counter-example: any
 * series whose tiers are NOT monotonic in episode order (a premium at the
 * lowest episode number, or a free episode after a premium one). Whatever
 * that happens to be in the catalog of the day, an episode-number heuristic
 * gets it wrong - so finding one and asserting the UI still matches the
 * backend is direct evidence that no such heuristic is in play.
 */
test.describe('access tier', () => {
  test('every episode badge matches the backend accessTier @smoke', async ({
    page,
    request,
  }) => {
    const catalog = await getSeriesCatalog(request);

    expect(catalog.length, 'no series to check').toBeGreaterThan(0);

    /**
     * This test is O(series x episodes) with a page load per series, so its
     * budget is scaled to the catalog rather than left at the default. A
     * growing catalog should make the run longer, not start reporting as a
     * failure that says nothing about access tiers.
     */
    test.setTimeout(30_000 + catalog.length * 20_000);

    const observed: string[] = [];

    for (const series of catalog) {
      const detail = await getSeriesDetail(request, series.id);
      const episodes = detail.episodes.filter((episode) => episode.contentKind === 'drama');

      if (episodes.length === 0) {
        continue;
      }

      await gotoStackRoute(
        page,
        `/series/${series.id}`,
        page.getByText('Episodes', { exact: true })
      );

      for (const episode of episodes) {
        const expectedBadge = episode.accessTier === 'premium' ? 'Premium' : 'Free';
        const wrongBadge = expectedBadge === 'Premium' ? 'Free' : 'Premium';

        await expect(
          page.getByRole('button', {
            name: `Episode ${episode.episodeNumber} ${expectedBadge}`,
          }),
          `${series.id} episode ${episode.episodeNumber} is "${episode.accessTier}" on the ` +
            `backend but the UI did not render the ${expectedBadge} badge`
        ).toHaveCount(1);

        await expect(
          page.getByRole('button', {
            name: `Episode ${episode.episodeNumber} ${wrongBadge}`,
          }),
          `${series.id} episode ${episode.episodeNumber} rendered the ${wrongBadge} badge`
        ).toHaveCount(0);

        observed.push(`${series.id} ep${episode.episodeNumber}=${episode.accessTier}`);
      }
    }

    test.info().annotations.push({
      type: 'backend access tiers observed',
      description: observed.join(', '),
    });
  });

  test('the episode badge follows the backend tier, not the episode number', async ({
    page,
    request,
  }) => {
    const catalog = await getSeriesCatalog(request);

    /**
     * Find a series whose tiers are NOT monotonic in episode order. Stated
     * STRUCTURALLY, with no pivot number anywhere: an episode-number rule of
     * the form "everything past N is premium" necessarily produces a
     * free-then-premium run, so ANY departure from that shape - a premium at
     * the lowest episode number, or a free episode appearing after a premium
     * one - is a case such a rule gets wrong. Hardcoding a pivot here would
     * reintroduce exactly the assumption this spec exists to forbid.
     */
    let counterExample:
      | { seriesId: string; episodeNumber: number; tier: string }
      | undefined;

    for (const series of catalog) {
      const detail = await getSeriesDetail(request, series.id);
      const episodes = [...detail.episodes]
        .filter((episode) => episode.contentKind === 'drama')
        .sort((left, right) => left.episodeNumber - right.episodeNumber);

      if (episodes.length === 0) {
        continue;
      }

      const firstIsPremium = episodes[0].accessTier === 'premium';
      const freeAfterPremium = episodes.find(
        (episode, index) =>
          index > 0 &&
          episode.accessTier === 'free' &&
          episodes.slice(0, index).some((earlier) => earlier.accessTier === 'premium')
      );
      const candidate = firstIsPremium ? episodes[0] : freeAfterPremium;

      if (candidate) {
        counterExample = {
          seriesId: series.id,
          episodeNumber: candidate.episodeNumber,
          tier: candidate.accessTier,
        };
        break;
      }
    }

    test.skip(
      !counterExample,
      'every series in the current catalog is monotonic (all free episodes, then all ' +
        'premium ones), so the catalog offers no counter-example to disprove an ' +
        'episode-number rule with today'
    );

    const target = counterExample as NonNullable<typeof counterExample>;
    const expectedBadge = target.tier === 'premium' ? 'Premium' : 'Free';

    await gotoStackRoute(
      page,
      `/series/${target.seriesId}`,
      page.getByText('Episodes', { exact: true })
    );

    await expect(
      page.getByRole('button', {
        name: `Episode ${target.episodeNumber} ${expectedBadge}`,
      }),
      `episode ${target.episodeNumber} of ${target.seriesId} is "${target.tier}" on the ` +
        'backend; an episode-number heuristic would have rendered the other badge'
    ).toHaveCount(1);
  });
});
