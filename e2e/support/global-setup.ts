import { chromium } from '@playwright/test';

import { tab } from './app';
import { WEB_BASE_URL } from './env';

/**
 * Warms the Metro web bundle before the first spec runs.
 *
 * `webServer.url` only proves the dev server answers on the port - Metro
 * still builds the JS bundle lazily on the first real page load, which takes
 * far longer than any single assertion should be allowed to wait. Paying
 * that cost once, here, is what lets every spec keep Playwright's default
 * timeouts instead of the suite inflating them globally.
 */
export default async function globalSetup(): Promise<void> {
  const browser = await chromium.launch();

  try {
    const page = await browser.newPage();

    await page.goto(WEB_BASE_URL, { waitUntil: 'domcontentloaded', timeout: 180_000 });
    // Same disambiguated locator the specs use - Discover renders its own
    // in-screen tab called "Home" too.
    await tab(page, 'home').waitFor({ state: 'visible', timeout: 180_000 });
  } finally {
    await browser.close();
  }
}
