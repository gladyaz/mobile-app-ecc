import { expectNoBuildErrorScreen, gotoTabbedRoute, tab } from '../support/app';
import { WEB_BASE_URL } from '../support/env';
import { expect, test } from '../support/fixtures';

/**
 * Boot health and the Web ads boundary regression (commit 8ccf69e,
 * "fix(web): isolate native mobile ads from Expo Web").
 *
 * The failure this guards against is specific: `react-native-google-mobile-ads`
 * re-exports `BannerAd`, which imports React Native's
 * `codegenNativeComponent`, and Expo's web resolver rejects that with
 * "Importing native-only module ... on web". Metro resolves it at BUILD time,
 * so a `Platform.OS === 'web'` runtime guard cannot prevent it - only the
 * `interstitial-adapter.web.ts` platform-extension boundary can. When that
 * boundary regresses, Expo Web serves a build-error screen instead of the app.
 */
test.describe('web boot', () => {
  test('the app boots without the native mobile-ads module crash @smoke', async ({
    page,
    diagnostics,
  }) => {
    await gotoTabbedRoute(page, '/');

    // Positive: the real app is on screen. Checking only for absence of error
    // text would also pass on the blank page a native-import failure produces.
    await expect(tab(page, 'home')).toBeVisible();
    await expect(page.getByText('Red Panda', { exact: true })).toBeVisible();

    await expectNoBuildErrorScreen(page);

    const adsRelatedFailures = diagnostics.pageErrors.filter((error) =>
      /native-only module|google-mobile-ads|codegenNativeComponent|RNGoogleMobileAds/i.test(error)
    );

    expect(adsRelatedFailures, 'native mobile-ads module reached the web runtime').toEqual([]);
  });

  test('the served web bundle does not contain the native mobile-ads module', async ({
    page,
    request,
  }) => {
    await gotoTabbedRoute(page, '/');

    /**
     * SCOPE: this reads the DEV-SERVER bundle, which is what the QA run
     * actually executes. It says nothing about an exported production web
     * build - that boundary is additionally covered by the unit test
     * `src/services/ads/__tests__/ads-web-import-boundary.test.ts`.
     *
     * Every `.bundle` script is read, not just the first: a lazily-loaded
     * chunk carrying the import would otherwise slip past.
     */
    const bundleUrls = await page.locator('script[src*=".bundle"]').evaluateAll((scripts) =>
      scripts.map((script) => (script as HTMLScriptElement).src)
    );

    expect(bundleUrls.length, 'no Metro bundle <script> found on the page').toBeGreaterThan(0);

    const bundle = (
      await Promise.all(
        bundleUrls.map(async (url) =>
          (await request.get(new URL(url, WEB_BASE_URL).toString())).text()
        )
      )
    ).join('\n');

    /**
     * Metro emits every real dependency as `require(_dependencyMap[n],
     * "<module>")` - DOUBLE-quoted. The module name also appears once inside
     * `interstitial-adapter.web.ts`'s doc comment (in backticks and single
     * quotes), which is why this matches the double-quoted specifier
     * specifically: it distinguishes "the boundary is documented" from "the
     * boundary is broken".
     */
    expect(
      bundle.includes('"react-native-google-mobile-ads"'),
      'Metro resolved react-native-google-mobile-ads into the WEB bundle - the ' +
        'interstitial-adapter.web.ts platform boundary has regressed'
    ).toBe(false);

    // The SDK's own entry points. Present only if the native package really
    // was bundled, so they catch a regression that renamed the specifier.
    for (const nativeSymbol of ['MobileAds', 'TestIds', 'RNGoogleMobileAds']) {
      expect(
        bundle.includes(nativeSymbol),
        `native AdMob symbol "${nativeSymbol}" is present in the web bundle`
      ).toBe(false);
    }
  });

  test('gross layout holds at a desktop viewport @desktop', async ({ page }) => {
    await gotoTabbedRoute(page, '/');

    await expect(tab(page, 'home')).toBeVisible();
    await expect(tab(page, 'profile')).toBeVisible();
    await expect(page.getByText('Red Panda', { exact: true })).toBeVisible();
    await expectNoBuildErrorScreen(page);

    /**
     * Nothing may extend past the right edge at a supported width.
     *
     * `scrollWidth - clientWidth` CANNOT be used here: Expo's web template
     * sets `body { overflow: hidden }`, so that difference is pinned at 0 no
     * matter how far content spills - a check that can never fail. Measuring
     * the furthest painted right edge is the version that actually detects a
     * blown-out layout.
     */
    const overflow = await page.evaluate(() => {
      let furthestRight = 0;

      for (const element of document.querySelectorAll('body *')) {
        const rect = element.getBoundingClientRect();

        if (rect.width > 0 && rect.height > 0) {
          furthestRight = Math.max(furthestRight, rect.right);
        }
      }

      return furthestRight - window.innerWidth;
    });

    expect(overflow, 'content extends past the right edge at 1280px').toBeLessThanOrEqual(1);
  });
});
