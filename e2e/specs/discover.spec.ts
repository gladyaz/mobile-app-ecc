import { discoverTab, gotoTabbedRoute, openTab, visibleText } from '../support/app';
import {
  getFeed,
  getSeriesCatalog,
  selectQaFixtureFeed,
  toDisplayCategory,
  type BackendSeries,
} from '../support/backend';
import { expect, test } from '../support/fixtures';

/**
 * Discover.
 *
 * Discover reads `GET /series`, which the backend already restricts to
 * published `drama` series - so this spec asserts both that the real catalog
 * renders and that nothing from the fixture side of the boundary appears.
 */

function poster(page: import('@playwright/test').Page, seriesId: string) {
  return page.getByTestId(`discover-poster-${seriesId}`);
}

/** How many series the Rankings tab features in its "Top Hits" rail. */
const TOP_HITS_COUNT = 3;

/**
 * How many leading catalog cards the grid assertions cover. The grid is a
 * FlatList; beyond its render window a card is simply not in the DOM, so an
 * unbounded loop would start failing on catalog growth rather than on a
 * regression.
 */
const DISCOVER_ASSERTED_CARDS = 8;

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The catalog's like-count ranking, resolved the way the app resolves it. */
function rankByLikes(catalog: readonly BackendSeries[]): readonly BackendSeries[] {
  return [...catalog].sort((left, right) => {
    if (left.totalLikes !== right.totalLikes) {
      return right.totalLikes - left.totalLikes;
    }

    if (left.episodeCount !== right.episodeCount) {
      return right.episodeCount - left.episodeCount;
    }

    // 'id' to match the app's runtime locale, not Node's default.
    const byTitle = left.title.localeCompare(right.title, 'id');

    return byTitle !== 0 ? byTitle : left.id.localeCompare(right.id);
  });
}

test.describe('discover', () => {
  test('opens and renders a poster card for every catalog series @smoke', async ({
    page,
    request,
  }) => {
    const catalog = await getSeriesCatalog(request);

    expect(catalog.length, 'the backend served an empty series catalog').toBeGreaterThan(0);

    await gotoTabbedRoute(page, '/');
    await openTab(page, 'discover');

    // Screen-unique copy: "Discover" is also the root tab-bar label, so the
    // heading alone plus `.first()` could pass on a blank screen.
    await expect(page.getByRole('textbox', { name: 'Cari drama' })).toBeVisible();

    /**
     * The poster grid is a FlatList, so cards beyond the render window do not
     * exist in the DOM. Bounded on purpose, and stated: this asserts the
     * leading catalog entries render, not that every series in an
     * arbitrarily large catalog does.
     */
    for (const series of catalog.slice(0, DISCOVER_ASSERTED_CARDS)) {
      await expect(poster(page, series.id), `poster missing for ${series.id}`).toBeVisible();
      await expect(page.getByTestId(`discover-poster-image-${series.id}`)).toBeVisible();
      await expect(page.getByText(series.title, { exact: true }).first()).toBeVisible();
    }
  });

  test('search narrows the catalog to the matching series', async ({ page, request }) => {
    const catalog = await getSeriesCatalog(request);
    const target = catalog[0];
    // A distinctive slice of the real title, so the query cannot accidentally
    // match every row on a catalog whose titles share a prefix.
    const query = target.title.split(' ').slice(0, 2).join(' ');
    /**
     * The app searches title AND category - raw and localized (see
     * `src/app/(tabs)/discover.tsx`). Modelling only the title predicate here
     * would put legitimately-matching series into `nonMatching` whenever a
     * title happens to start with a category word ("Balas Dendam ..."), and
     * then blame the app for the difference.
     */
    const normalizedQuery = query.toLowerCase();
    const matchesQuery = (series: BackendSeries): boolean => {
      const displayCategory = toDisplayCategory(series.category);

      return [
        series.title,
        series.category ?? '',
        displayCategory ? localizedCategoryLabel(displayCategory) : '',
      ].some((value) => value.toLowerCase().includes(normalizedQuery));
    };
    const nonMatching = catalog.filter(
      (series) => series.id !== target.id && !matchesQuery(series)
    );

    await gotoTabbedRoute(page, '/');
    await openTab(page, 'discover');

    await page.getByRole('textbox', { name: 'Cari drama' }).fill(query);

    await expect(poster(page, target.id)).toBeVisible();
    await expect(page.getByText('Dicocokkan dengan judul seri dan kategori.')).toBeVisible();

    for (const series of nonMatching) {
      await expect(
        poster(page, series.id),
        `"${series.title}" should not match the query "${query}"`
      ).toHaveCount(0);
    }
  });

  test('search reports no results for a query nothing matches', async ({ page }) => {
    await gotoTabbedRoute(page, '/');
    await openTab(page, 'discover');

    await page
      .getByRole('textbox', { name: 'Cari drama' })
      .fill('zzz-no-such-drama-zzz');

    await expect(page.getByText('Tidak ada hasil')).toBeVisible();
  });

  test('clearing the search restores the full catalog', async ({ page, request }) => {
    const catalog = await getSeriesCatalog(request);

    await gotoTabbedRoute(page, '/');
    await openTab(page, 'discover');

    const search = page.getByRole('textbox', { name: 'Cari drama' });

    await search.fill('zzz-no-such-drama-zzz');
    await expect(page.getByText('Tidak ada hasil')).toBeVisible();

    // Two controls clear the search: the field's own icon button (which has
    // the aria-label) and the empty state's CTA (whose accessible name comes
    // from its text). getByLabel picks the field's icon unambiguously.
    await page.getByLabel('Hapus pencarian', { exact: true }).click();

    for (const series of catalog.slice(0, DISCOVER_ASSERTED_CARDS)) {
      await expect(poster(page, series.id)).toBeVisible();
    }
  });

  test('selecting a category filters the grid to that category', async ({ page, request }) => {
    const catalog = await getSeriesCatalog(request);
    const withCategory = catalog.find((series) => toDisplayCategory(series.category) !== null);

    test.skip(
      !withCategory,
      'no series in the catalog carries a category the app can display, so there is nothing to filter by'
    );

    const target = withCategory as BackendSeries;
    const displayCategory = toDisplayCategory(target.category) as string;
    const otherCategorySeries = catalog.filter(
      (series) => toDisplayCategory(series.category) !== displayCategory
    );

    await gotoTabbedRoute(page, '/');
    await openTab(page, 'discover');

    // The chip's accessible name is the localized category, which is exactly
    // what a user reads - so it is addressed by that name rather than by
    // position in the chip row.
    await page
      .getByRole('button', { name: `Kategori ${localizedCategoryLabel(displayCategory)}` })
      .click();

    await expect(poster(page, target.id)).toBeVisible();

    for (const series of otherCategorySeries) {
      await expect(
        poster(page, series.id),
        `"${series.title}" is not in ${displayCategory} and must be filtered out`
      ).toHaveCount(0);
    }
  });

  test('the Rankings tab ranks by the backend like totals', async ({ page, request }) => {
    const ranked = rankByLikes(await getSeriesCatalog(request));

    await gotoTabbedRoute(page, '/');
    await openTab(page, 'discover');
    await discoverTab(page, 'Rankings').click();

    await expect(page.getByText('Top Hits')).toBeVisible();
    // The screen states its metric explicitly; that wording is a truthfulness
    // guarantee, not decoration, so it is asserted.
    await expect(
      page.getByText(
        'Peringkat dihitung dari total suka semua episode pada katalog ini, bukan jumlah tayangan.'
      )
    ).toBeVisible();

    /**
     * ORDER, not merely membership. Each featured card's accessible name is
     * built rank-first ("Peringkat 1, <title>, ..."), so pairing the rank with
     * the title asserts that the app placed the right series at the right
     * position - a screen that rendered all three in the wrong order would
     * fail here, where a presence-only check would pass.
     */
    for (const [index, series] of ranked.slice(0, TOP_HITS_COUNT).entries()) {
      await expect(
        page.getByRole('button', {
          name: new RegExp(`^Peringkat ${index + 1}, ${escapeForRegExp(series.title)}`),
        }),
        `"${series.title}" should be ranked #${index + 1} by like total`
      ).toHaveCount(1);
    }
  });

  test('the New tab states that its order is catalog order', async ({ page, request }) => {
    const catalog = await getSeriesCatalog(request);

    await gotoTabbedRoute(page, '/');
    await openTab(page, 'discover');
    await discoverTab(page, 'New').click();

    await expect(page.getByRole('heading', { name: 'Urutan Katalog' })).toBeVisible();

    /**
     * ORDER, not presence. Every catalog title is on this screen, so
     * asserting that one of them appears cannot distinguish catalog order
     * from any other order. The rows announce themselves title-first, so
     * reading their accessible names in DOM order and comparing the leading
     * run to the backend's own response order is what actually tests the
     * claim the heading makes.
     */
    const renderedTitles = await page
      .locator('[role="button"][aria-label]')
      .evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute('aria-label') ?? '')
      );
    const catalogRowTitles = renderedTitles.filter((label) =>
      catalog.some((series) => label.startsWith(series.title))
    );

    // Without this the comparison below is `[] toEqual []` whenever the row
    // locator matches nothing - a vacuous pass on a screen that rendered no
    // catalog rows at all.
    expect(
      catalogRowTitles.length,
      'the New tab rendered no catalog rows, so its order cannot be checked'
    ).toBeGreaterThan(0);

    expect(
      catalogRowTitles.slice(0, DISCOVER_ASSERTED_CARDS).map((label) => {
        const match = catalog.find((series) => label.startsWith(series.title));

        return match?.id;
      })
    ).toEqual(catalog.slice(0, catalogRowTitles.length).map((series) => series.id));
  });

  test('opening a poster navigates to that Series Detail', async ({ page, request }) => {
    const catalog = await getSeriesCatalog(request);
    const target = catalog[0];

    await gotoTabbedRoute(page, '/');
    await openTab(page, 'discover');
    await poster(page, target.id).click();

    await expect(page).toHaveURL(new RegExp(`/series/${target.id}$`));
    await expect(visibleText(page, 'Episodes')).toBeVisible();
    // Discover stays mounted behind the pushed screen, so the same title
    // exists twice in the DOM - only one of them is on screen.
    await expect(visibleText(page, target.title).first()).toBeVisible();
  });

  test('no qa_fixture series appears in Discover', async ({ page, request }) => {
    const [catalog, feed] = await Promise.all([getSeriesCatalog(request), getFeed(request)]);
    const fixtures = selectQaFixtureFeed(feed);
    const catalogIds = new Set(catalog.map((series) => series.id));

    await gotoTabbedRoute(page, '/');
    await openTab(page, 'discover');

    for (const fixture of fixtures) {
      expect(
        catalogIds.has(fixture.seriesId),
        `GET /series is serving the qa_fixture series ${fixture.seriesId}`
      ).toBe(false);
      await expect(poster(page, fixture.seriesId)).toHaveCount(0);
      await expect(page.getByText(fixture.title, { exact: true })).toHaveCount(0);
    }
  });
});

/**
 * The category chips are app-owned copy, so their labels are localized while
 * the underlying filter value is not (see `discover-catalog.ts`). The default
 * QA language is Indonesian, so the accessible name uses the Indonesian
 * label; this mirrors `translateCategory` rather than re-deriving it.
 */
function localizedCategoryLabel(displayCategory: string): string {
  const labels: Readonly<Record<string, string>> = {
    All: 'Semua',
    Romance: 'Romantis',
    Revenge: 'Balas Dendam',
    Family: 'Keluarga',
    CEO: 'CEO',
    Historical: 'Sejarah',
    Action: 'Aksi',
    Comedy: 'Komedi',
    Drama: 'Drama',
  };

  return labels[displayCategory] ?? displayCategory;
}
