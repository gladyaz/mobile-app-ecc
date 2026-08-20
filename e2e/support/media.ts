import fs from 'node:fs';
import path from 'node:path';

import type { Page } from '@playwright/test';

/**
 * SYNTHETIC MEDIA FOR WEB PLAYBACK QA.
 *
 * The backend cannot serve playable media to a browser, for two independent
 * reasons that were both measured, not assumed (see e2e/README.md):
 *
 *   1. Every backend response carries `Cross-Origin-Resource-Policy:
 *      same-origin` (helmet defaults). A <video> element issues a NO-CORS
 *      media request, so Chromium blocks it with
 *      ERR_BLOCKED_BY_RESPONSE.NotSameOrigin. This is NOT a hostname
 *      problem: `http://localhost:3000` is blocked from
 *      `http://localhost:8082` exactly the same way, because a different
 *      port is a different origin.
 *   2. `GET /videos/:id/playback` returns `requiresAuthHeader: true`, and
 *      expo-video's web player sets `video.setAttribute('src', uri)` -
 *      an HTML media element cannot carry an Authorization header at all.
 *
 * So this fixture answers the media request in the BROWSER with a local
 * file. It is synthetic QA behaviour of exactly the kind the suite already
 * uses for the login-failure path: no backend is contacted, nothing is
 * mutated, and no product or backend code changes.
 *
 * WHAT THIS DOES AND DOES NOT BUY. With a playable source the app's playback
 * CONTROL SURFACE becomes testable in a browser - play/pause, clear display,
 * the idle auto-clear, the overflow sheet, speed selection. It proves
 * NOTHING about the real streaming path: that the backend's own media can be
 * fetched and decoded by a browser is exactly what blockers 1 and 2 say it
 * cannot, and it stays device QA.
 */

const REPO_ROOT = path.resolve(__dirname, '..', '..');

/**
 * The smallest bundled clip. Its own aspect ratio is irrelevant: the app
 * decides horizontal/vertical from the backend row's `width`/`height`, never
 * from the decoded track (see `drama-feed-item.tsx`).
 */
const SYNTHETIC_CLIP = path.join(REPO_ROOT, 'assets', 'videos', 'qa-16x9-fullscreen.mp4');

const STREAM_URL_PATTERN = /\/videos\/[^/]+\/stream(\?|$)/;

export function hasSyntheticClip(): boolean {
  return fs.existsSync(SYNTHETIC_CLIP);
}

export const MISSING_CLIP_REASON =
  `Needs the bundled QA clip at ${path.relative(REPO_ROOT, SYNTHETIC_CLIP)}. It is gitignored ` +
  '(~62MB of binaries) but Metro already requires the same folder to bundle at all - see ' +
  'e2e/README.md "Local setup this worktree needs".';

export async function installSyntheticMediaStream(page: Page): Promise<void> {
  const clip = fs.readFileSync(SYNTHETIC_CLIP);

  await page.route(STREAM_URL_PATTERN, async (route) => {
    const rangeHeader = route.request().headers()['range'];
    const commonHeaders = {
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      // The two headers that undo blocker 1 for this synthetic response only.
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Access-Control-Allow-Origin': '*',
    };

    // Chromium's media stack asks for byte ranges; answering a range request
    // with a 200 makes it re-request in a loop, so 206 is handled properly.
    const rangeMatch = rangeHeader ? /bytes=(\d*)-(\d*)/.exec(rangeHeader) : null;

    if (rangeMatch) {
      const start = rangeMatch[1] ? Number(rangeMatch[1]) : 0;
      const end = rangeMatch[2] ? Number(rangeMatch[2]) : clip.length - 1;
      const slice = clip.subarray(start, end + 1);

      await route.fulfill({
        status: 206,
        headers: {
          ...commonHeaders,
          'Content-Range': `bytes ${start}-${end}/${clip.length}`,
          'Content-Length': String(slice.length),
        },
        body: slice,
      });
      return;
    }

    await route.fulfill({
      status: 200,
      headers: { ...commonHeaders, 'Content-Length': String(clip.length) },
      body: clip,
    });
  });
}
