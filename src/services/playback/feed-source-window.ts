import { rpqa } from '@/services/debug/playback-timeline';

/**
 * PLAYER-LIFECYCLE-1: the feed's MEDIA SOURCE retention window.
 *
 * Why this exists, measured on device (2026-09-15): every `DramaFeedItem`
 * that had ever been active or prepared kept its adopted authorization -
 * and therefore a real native player with a real HLS source, its buffered
 * media and its decoder - for as long as the cell stayed mounted. FlatList
 * keeps the initial render batch mounted forever and windowSize keeps two
 * pages either side, so 29-32 distinct players held a source over a 30-swipe
 * run and PSS grew from ~750 MB to ~1.2 GB in ten transitions.
 *
 * This store answers one question per mounted item: "what is my rank
 * relative to the viewer right now?" A rank of OUTSIDE_WINDOW means the item
 * must not hold a media source; every other rank may. The window is exactly
 *
 *   PREVIOUS (N-1)  ACTIVE (N)  NEXT_1 (N+1)  NEXT_2 (N+2)
 *
 * so at most FOUR feed players are ever source-bearing. N-1 is kept because
 * the viewer may swipe straight back; N+1/N+2 are the two-ahead preparation
 * targets and are never widened here.
 *
 * Who publishes: `useFeedPreparationWindow` (Home), which already computes
 * the active index and the two targets from the flattened feed order.
 *
 * Who consumes: each `DramaFeedItem`, through `useSyncExternalStore` with a
 * selector that returns ITS OWN rank - a primitive string - so a publish
 * re-renders only the handful of items whose rank actually changed, never
 * every mounted cell.
 *
 * UNBOUNDED is the rank before any window has been published (or for an item
 * rendered outside the feed entirely): it permits a source, so a
 * `DramaFeedItem` used anywhere else keeps exactly its previous behaviour.
 * The window can only ever narrow.
 *
 * Generation safety: the window is a plain synchronous value, and an item's
 * source is a pure function of (its adopted authorization, its current
 * rank) at render time. There is no deferred/async clear anywhere, so a
 * stale clear cannot erase a freshly re-entered source: if A leaves the
 * window and re-enters before the next commit, the render simply sees the
 * later window; if it re-enters after, a new source is assigned from the
 * still-valid authorization. `generation` is exposed for logs and tests.
 */

export type FeedSourceRank =
  | 'ACTIVE'
  | 'PREVIOUS'
  | 'NEXT_1'
  | 'NEXT_2'
  | 'OUTSIDE_WINDOW'
  | 'UNBOUNDED';

export type FeedSourceWindow = {
  readonly activeId: string | null;
  readonly previousId: string | null;
  readonly nextIds: readonly string[];
};

export const MAX_SOURCE_BEARING_FEED_PLAYERS = 4;

const EMPTY_WINDOW: FeedSourceWindow = { activeId: null, previousId: null, nextIds: [] };

let currentWindow: FeedSourceWindow = EMPTY_WINDOW;
let generation = 0;
const listeners = new Set<() => void>();

function isSameWindow(a: FeedSourceWindow, b: FeedSourceWindow): boolean {
  return (
    a.activeId === b.activeId &&
    a.previousId === b.previousId &&
    a.nextIds.length === b.nextIds.length &&
    a.nextIds.every((id, index) => id === b.nextIds[index])
  );
}

/** Publishes the current window. A publish that changes nothing is a no-op
 *  (no notification, no generation bump). */
export function publishFeedSourceWindow(next: FeedSourceWindow): void {
  if (isSameWindow(currentWindow, next)) {
    return;
  }

  currentWindow = {
    activeId: next.activeId,
    previousId: next.previousId,
    nextIds: next.nextIds.slice(0, MAX_SOURCE_BEARING_FEED_PLAYERS - 2),
  };
  generation += 1;

  rpqa('FEED_SOURCE_WINDOW', {
    generation,
    active: currentWindow.activeId ?? 'none',
    previous: currentWindow.previousId ?? 'none',
    next1: currentWindow.nextIds[0] ?? 'none',
    next2: currentWindow.nextIds[1] ?? 'none',
  });

  for (const listener of [...listeners]) {
    listener();
  }
}

export function feedSourceRankFor(videoId: string): FeedSourceRank {
  if (currentWindow.activeId === null) {
    return 'UNBOUNDED';
  }
  if (videoId === currentWindow.activeId) {
    return 'ACTIVE';
  }
  if (videoId === currentWindow.previousId) {
    return 'PREVIOUS';
  }
  if (videoId === currentWindow.nextIds[0]) {
    return 'NEXT_1';
  }
  if (videoId === currentWindow.nextIds[1]) {
    return 'NEXT_2';
  }

  return 'OUTSIDE_WINDOW';
}

/** The one rule the retention policy needs: only OUTSIDE_WINDOW forbids a source. */
export function isFeedSourceAllowed(rank: FeedSourceRank): boolean {
  return rank !== 'OUTSIDE_WINDOW';
}

export function subscribeFeedSourceWindow(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function feedSourceWindowGeneration(): number {
  return generation;
}

export function currentFeedSourceWindowForTests(): FeedSourceWindow {
  return currentWindow;
}

export function resetFeedSourceWindowForTests(): void {
  currentWindow = EMPTY_WINDOW;
  generation = 0;
  listeners.clear();
}
