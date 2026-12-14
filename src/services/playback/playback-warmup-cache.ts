// Startup-gate HLS warmup (Phase 7): lets the app resolve the FIRST playable
// item's playback contract once, before Home ever mounts, WITHOUT creating a
// second player. `drama-feed-item.tsx`'s `requestAuthorization` remains the
// only place that ever creates a player/source - this module just lets that
// call skip its own network round trip when a still-fresh warmed grant is
// already sitting here, waiting for exactly that video id.
//
// Deliberately a plain module-level slot, not a store: at most one entry
// ever exists (the startup gate warms exactly one video, never a list), and
// it is consumed - cleared - the first time anything asks for it, so a stale
// or mismatched grant can never leak into a later, unrelated activation.
//
// Never logs or exposes the authorization itself (which carries a signed
// HLS/MP4 URL) - only ever the video id, on the request-issuing side.

import { getPlaybackAuthorization } from '@/services/videos/video-service';
import type { PlaybackAuthorization } from '@/types/playback';

type WarmedEntry = {
  readonly videoId: string;
  readonly authorization: PlaybackAuthorization;
};

let warmedEntry: WarmedEntry | null = null;

/**
 * Fetches and caches `videoId`'s playback authorization for later
 * consumption by `consumeWarmedPlaybackAuthorization`. Never throws - a
 * warmup failure must not block or trap the startup gate (Phase 6/9); the
 * item's own `DramaFeedItem` retries this exact request, through its normal
 * path, once it mounts and becomes active. Returns whether the warmup
 * succeeded, for dev-only timing/logging - callers must not branch app
 * behavior on it.
 */
export async function warmPlaybackAuthorization(videoId: string): Promise<boolean> {
  try {
    const authorization = await getPlaybackAuthorization(videoId);

    warmedEntry = { videoId, authorization };

    return true;
  } catch {
    warmedEntry = null;

    return false;
  }
}

/**
 * Returns and clears the warmed authorization for `videoId`, or `null` on a
 * miss. A miss for a DIFFERENT id leaves the warmed entry untouched - it may
 * still be its actual target's turn to consume it later (e.g. a FlatList
 * neighbor becoming active before the warmed item does); only a matching id
 * consumes the entry, and an expired one on match is treated as a miss too.
 */
export function consumeWarmedPlaybackAuthorization(videoId: string): PlaybackAuthorization | null {
  if (!warmedEntry || warmedEntry.videoId !== videoId) {
    return null;
  }

  const { authorization } = warmedEntry;

  warmedEntry = null;

  if (Date.parse(authorization.expiresAt) <= Date.now()) {
    return null;
  }

  return authorization;
}

/** Module-level state outlives a single test. Tests only. */
export function resetPlaybackWarmupCacheForTests(): void {
  warmedEntry = null;
}
