import type { APIRequestContext } from '@playwright/test';

import { API_BASE_URL } from './env';

/**
 * READ-ONLY view of the backend the Web app under test is reading from.
 *
 * Every function here issues a GET and nothing else. That is deliberate and
 * load-bearing: these helpers exist so assertions can be derived from the
 * AUTHORITATIVE backend response instead of from a rule hardcoded in a test
 * (see `access-tier.spec.ts` - the suite must never encode
 * "episodeNumber > N means premium"). They are not a fixture factory and
 * must never gain a POST/PUT/PATCH/DELETE.
 */

export type BackendVideo = {
  readonly id: string;
  readonly seriesId: string;
  readonly title: string;
  readonly episodeNumber: number;
  readonly category: string | null;
  readonly sourceLanguage: string | null;
  readonly contentKind: 'drama' | 'qa_fixture' | string;
  readonly accessTier: 'free' | 'premium' | string;
  readonly likeCount: number;
  readonly width?: number;
  readonly height?: number;
};

export type BackendSeries = {
  readonly id: string;
  readonly title: string;
  readonly coverUrl: string | null;
  readonly category: string | null;
  readonly sourceLanguage: string | null;
  readonly episodeCount: number;
  readonly totalLikes: number;
  readonly hasPremiumEpisodes: boolean;
};

export type BackendSeriesDetail = BackendSeries & {
  readonly episodes: readonly BackendVideo[];
};

async function getJson<T>(request: APIRequestContext, path: string): Promise<T> {
  const response = await request.get(`${API_BASE_URL}/${path.replace(/^\/+/, '')}`);

  if (!response.ok()) {
    throw new Error(
      `[e2e/backend] GET /${path} responded ${response.status()}. ` +
        'The Web QA suite derives its expectations from this backend, so it cannot ' +
        'run against an unhealthy one.'
    );
  }

  return (await response.json()) as T;
}

/** `GET /videos/feed` - the raw episode feed, fixtures included. */
export function getFeed(request: APIRequestContext): Promise<readonly BackendVideo[]> {
  return getJson<readonly BackendVideo[]>(request, 'videos/feed');
}

/**
 * The subset of the feed the app is contractually allowed to show on Home.
 * Mirrors `selectUserFacingCatalog` in `src/services/videos/video-service.ts`
 * - the app filters on `contentKind`, and so does this.
 */
export function selectUserFacingFeed(
  feed: readonly BackendVideo[]
): readonly BackendVideo[] {
  return feed.filter((video) => video.contentKind === 'drama');
}

/** Rows the app must NEVER surface on a user-facing catalog screen. */
export function selectQaFixtureFeed(feed: readonly BackendVideo[]): readonly BackendVideo[] {
  return feed.filter((video) => video.contentKind === 'qa_fixture');
}

/** `GET /series` - the authoritative curated catalog behind Discover. */
export async function getSeriesCatalog(
  request: APIRequestContext
): Promise<readonly BackendSeries[]> {
  const envelope = await getJson<{ items?: readonly BackendSeries[] }>(request, 'series');

  if (!Array.isArray(envelope.items)) {
    throw new Error('[e2e/backend] GET /series did not return an { items: [] } envelope.');
  }

  return envelope.items;
}

/** `GET /series/:id` - the authoritative per-series detail, episodes included. */
export function getSeriesDetail(
  request: APIRequestContext,
  seriesId: string
): Promise<BackendSeriesDetail> {
  return getJson<BackendSeriesDetail>(request, `series/${seriesId}`);
}

/**
 * The app capitalises the backend's lower-cased category for display
 * (`series-mapper.ts` -> `normalizeCategory`), and an unrecognised value
 * resolves to null rather than to a guess. Mirrored here so a Series Detail
 * assertion compares against what the contract says, not a hand-typed string.
 */
const DISPLAY_CATEGORIES = [
  'Romance',
  'Revenge',
  'Family',
  'CEO',
  'Historical',
  'Action',
  'Comedy',
  'Drama',
] as const;

export function toDisplayCategory(rawCategory: string | null): string | null {
  if (typeof rawCategory !== 'string') {
    return null;
  }

  return (
    DISPLAY_CATEGORIES.find(
      (category) => category.toLowerCase() === rawCategory.toLowerCase()
    ) ?? null
  );
}
