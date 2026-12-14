import { rpqa } from '@/services/debug/playback-timeline';
import type { PlaybackAuthorization } from '@/types/playback';

/**
 * PREP-3: direct, per-video delivery of a prepared authorization.
 *
 * Why this exists, measured on device (2026-09-16): the previous path was
 *
 *   AUTH_SUCCESS (in useFeedPreparationWindow)
 *     -> Home's own setState
 *     -> Home re-render
 *     -> FlatList renderItem
 *     -> THIS item's `prefetchedAuthorization` PROP changes
 *     -> THIS item's adopt effect fires
 *     -> setPlaybackAuth
 *
 * and the FIRST hop of that chain - AUTH_SUCCESS to the item actually
 * *receiving* the changed prop - measured 747ms on its own, with the full
 * AUTH_SUCCESS -> SOURCE_ASSIGNED interval running 1.7-3.3 SECONDS. The prop
 * had to wait for Home's own commit, which competes with every OTHER
 * scheduled render on the same JS thread. None of that delay was React being
 * slow to EXECUTE a render - it was the delay of Home simply not having RUN
 * one yet.
 *
 * This module removes Home from the path entirely. `publishPreparedAuthorization`
 * notifies ONLY the subscribers registered for that exact videoId - never
 * Home, never any other mounted item, never a global listener set. A mounted
 * `DramaFeedItem` calls `subscribePreparedAuthorization(video.id, ...)` via
 * `useSyncExternalStore` (the same primitive PERF-2's `feedPlaybackDesiredOwner`
 * already uses for the identical reason: it lets React schedule a re-render of
 * JUST the subscribed component, without requiring its parent to render
 * first).
 *
 * Relationship to `feed-playback-handoff.ts`: that module answers "which
 * video does the feed want PLAYING" (ownership, one global listener set,
 * gates play()/pause()). This module answers a different question - "which
 * video has a PREPARED, adoptable authorization" - and grants no playback
 * rights at all. Kept deliberately separate, per this round's own
 * instruction, so a future change to one can never accidentally widen or
 * narrow the other.
 *
 * Relationship to `useFeedPreparationWindow`: that hook still OWNS every
 * decision - which ids belong to the window, deduping/firing the actual
 * authorization fetch, expiry. This module is purely the DELIVERY mechanism
 * it publishes into; it has no policy of its own about what counts as a valid
 * target, only what to do once told (publish here, prune to this set).
 */

export type VideoPreparationRegistrySnapshot = {
  readonly entryCount: number;
  readonly subscribedVideoIdCount: number;
};

const entries = new Map<string, PlaybackAuthorization>();
const listenersByVideoId = new Map<string, Set<() => void>>();

function notify(videoId: string): void {
  const listeners = listenersByVideoId.get(videoId);

  if (!listeners) {
    return;
  }

  // Snapshot before iterating: a listener can synchronously unsubscribe (a
  // component unmounting inside its own render) or subscribe another, and
  // mutating the live Set mid-iteration is exactly the kind of thing that
  // silently drops or double-fires a notification.
  for (const listener of [...listeners]) {
    listener();
  }
}

/** Publishes a resolved authorization for exactly one video id. Notifies ONLY
 *  that id's own subscribers - never Home, never any other mounted item. */
export function publishPreparedAuthorization(
  videoId: string,
  authorization: PlaybackAuthorization
): void {
  entries.set(videoId, authorization);
  rpqa('PREPARATION_PUBLISHED', { videoId });
  notify(videoId);
}

/** Removes one entry, if present, and notifies its subscribers of the
 *  removal (so an adopted grant that turns out to be pruned/expired is never
 *  left stale in a subscriber that already read it once). */
export function removePreparedAuthorization(videoId: string): void {
  if (entries.delete(videoId)) {
    notify(videoId);
  }
}

/**
 * Keeps only entries for `validVideoIds` (the CURRENT bounded window) -
 * removing everything else. This is what keeps the registry's own entry
 * count bounded to the window size as an observable invariant, independent
 * of whatever `useFeedPreparationWindow` itself does with its own state, and
 * what stops a video that scrolled out of the window from continuing to
 * report a "prepared" grant to a subscriber that is about to unmount anyway.
 */
export function prunePreparationWindow(validVideoIds: readonly string[]): void {
  const validSet = new Set(validVideoIds);

  for (const videoId of [...entries.keys()]) {
    if (!validSet.has(videoId)) {
      removePreparedAuthorization(videoId);
    }
  }
}

export function getPreparedAuthorization(videoId: string): PlaybackAuthorization | undefined {
  return entries.get(videoId);
}

/**
 * Subscribes to changes for exactly ONE video id - never a global listener.
 * Intended for `useSyncExternalStore(subscribePreparedAuthorization(id, ...), ...)`
 * inside the item whose own `video.id` this is; a component with a different
 * id calling this for videoId B would never be notified of anything for B in
 * the first place, since it would have to pass B as `videoId` itself, which
 * only the item actually rendering B has a reason to do.
 */
export function subscribePreparedAuthorization(videoId: string, listener: () => void): () => void {
  let listeners = listenersByVideoId.get(videoId);

  if (!listeners) {
    listeners = new Set();
    listenersByVideoId.set(videoId, listeners);
  }

  listeners.add(listener);

  return () => {
    const current = listenersByVideoId.get(videoId);

    if (!current) {
      return;
    }

    current.delete(listener);

    if (current.size === 0) {
      listenersByVideoId.delete(videoId);
    }
  };
}

/** Debug-only snapshot for the [RPQA] resource-bound proof (Phase 6). Never
 *  used for any playback decision - read-only observability. */
export function videoPreparationRegistrySnapshot(): VideoPreparationRegistrySnapshot {
  return {
    entryCount: entries.size,
    subscribedVideoIdCount: listenersByVideoId.size,
  };
}

/** Module-level state outlives a single test, exactly like every other
 *  registry in this codebase (`playback-ownership`, `feed-playback-handoff`). */
export function resetVideoPreparationRegistryForTests(): void {
  entries.clear();
  listenersByVideoId.clear();
}
