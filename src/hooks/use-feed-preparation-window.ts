import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { rpqa } from '@/services/debug/playback-timeline';
import {
  feedPlaybackDesiredOwner,
  subscribeFeedPlaybackDesiredOwner,
} from '@/services/playback/feed-playback-handoff';
import { publishFeedSourceWindow } from '@/services/playback/feed-source-window';
import {
  getPreparedAuthorization,
  prunePreparationWindow,
  publishPreparedAuthorization,
  videoPreparationRegistrySnapshot,
} from '@/services/playback/video-preparation-registry';
import { getPlaybackAuthorization } from '@/services/videos/video-service';
import type { Video } from '@/types/video';

// Unchanged from the single-target hook this replaces, and for the same
// reason: absorbs a burst of RAPID, discrete swipe completions into one
// request per settled target, protecting authorization's own 429 budget.
// Skipped entirely for the very FIRST computation (cold start) - see
// `isFirstComputationRef` below - since there is no prior request for it to
// thrash against, and Phase 2 of the two-ahead round explicitly forbids an
// artificial startup delay.
const PREPARE_SETTLE_MS = 300;

/**
 * TWO-AHEAD. The hard bound this entire module exists to enforce: at most
 * this many INACTIVE items may ever hold a prepared (fetched, unexpired)
 * authorization at once. Never read this value to mean "preload this many
 * pages of the feed" - it is a target COUNT, not a page size, and the targets
 * are always the literal next N items in the FLATTENED feed array (see
 * `targetIds` below), never a per-series lookup.
 */
const MAX_PREPARATION_TARGETS = 2;

export type FeedPreparationWindowDebugState = {
  /** Debug-only count for the [RPQA] resource-bound proof. Never derived from
   *  anything outside this hook's own bookkeeping, and never consumed by Home
   *  for rendering - see the module doc comment for why. */
  readonly inFlightCount: number;
};

/**
 * TWO-AHEAD rolling preparation window, PREP-3 direct-delivery edition.
 *
 * Decides WHICH ids belong to the preparation window - `videos[index+1]` and
 * `videos[index+2]`, nothing beyond that - initiates/dedupes the actual
 * authorization fetches, and PUBLISHES a resolved result directly into
 * `video-preparation-registry.ts`. It no longer returns the resolved
 * authorizations to its caller at all: Home has no rendering use for them
 * (see that module's doc comment for the whole reason this round exists), and
 * keeping a second, parallel copy here - as this hook did before PREP-3 -
 * would be exactly the "two independent preparation caches" this round's own
 * instruction forbids. The single source of truth for "is X prepared, and
 * with what grant" is the registry; this hook is purely the policy that
 * decides what to fetch and when.
 *
 * PREPARATION IS NOT OWNERSHIP. This hook only ever fetches and PUBLISHES a
 * result - it never creates a player, never calls play(), never touches
 * playback ownership, and never produces audio or a playback/analytics event.
 * Each `DramaFeedItem` decides what to do with a published grant for its OWN
 * id (see `video-preparation-registry.ts`'s `subscribePreparedAuthorization`):
 * adopting a source is not the same as being allowed to play it - `shouldPlay`
 * there still requires `isActive` AND the feed's imperative desired-owner gate
 * (PERF-2), both structurally unrelated to whether a source has been adopted.
 *
 * IDENTITY PRESERVATION ACROSS RANK CHANGE: when the active item advances and
 * yesterday's N+2 becomes today's N+1, the registry's entry for it is
 * untouched - this hook never re-fetches an id that is still somewhere in the
 * window, only re-ranked within it, and `prunePreparationWindow` only removes
 * ids that left the window ENTIRELY. Because `DramaFeedItem`'s adopt effect is
 * gated on `!playbackAuth` and `useVideoPlayer` keys on the serialized SOURCE
 * (not on rank), an unchanged authorization object never produces a new
 * `JSON.stringify(source)` value, so an already-warming player and its
 * buffered/decoded first frame survive the rank change untouched.
 */
export function useFeedPreparationWindow(
  videos: readonly Video[],
  activeVideoId: string | undefined
): FeedPreparationWindowDebugState {
  // Same rationale as PERF-2/REAL-FRAME-PRELOAD: the imperative desired owner
  // updates synchronously, in the same tick as the swipe decision, while the
  // `activeVideoId` PARAMETER is React state that measured landing ~600-900ms
  // late. Falls back to the parameter only before the feed's very first
  // handoff, and for any caller outside the imperative feed context.
  const feedDesiredOwner = useSyncExternalStore(
    subscribeFeedPlaybackDesiredOwner,
    feedPlaybackDesiredOwner,
    feedPlaybackDesiredOwner
  );
  const resolvedActiveVideoId = feedDesiredOwner ?? activeVideoId;

  const activeIndex = resolvedActiveVideoId
    ? videos.findIndex((video) => video.id === resolvedActiveVideoId)
    : -1;

  // The literal next TWO items in the FLATTENED feed array - index+1,
  // index+2. Never `getNextEpisode`, never any per-series lookup, so a series
  // boundary or a reset in episode numbering is invisible to this
  // computation by construction. Bounded to the array's actual length at the
  // end of the feed, never producing a phantom third id.
  const targetIds = useMemo(() => {
    if (activeIndex < 0) {
      return [] as readonly string[];
    }

    const ids: string[] = [];

    for (let offset = 1; offset <= MAX_PREPARATION_TARGETS; offset += 1) {
      const id = videos[activeIndex + offset]?.id;

      if (id !== undefined) {
        ids.push(id);
      }
    }

    return ids;
  }, [videos, activeIndex]);

  // PLAYER-LIFECYCLE-1: the MEDIA SOURCE retention window - N-1 / N / N+1 /
  // N+2 - published to the per-item store the moment this hook knows the
  // active index. Same bound as `targetIds` ahead, plus the one item behind
  // the viewer (an immediate swipe back must not restart from nothing).
  // Everything else is OUTSIDE_WINDOW and must drop its media source; see
  // `feed-source-window.ts`. Published from an effect (after commit), never
  // during render.
  const previousId = activeIndex > 0 ? videos[activeIndex - 1]?.id ?? null : null;

  useEffect(() => {
    rpqa('CURRENT_DESIRED_OWNER', { owner: feedDesiredOwner ?? 'none' });
  }, [feedDesiredOwner]);

  useEffect(() => {
    publishFeedSourceWindow({
      activeId: resolvedActiveVideoId ?? null,
      previousId,
      nextIds: targetIds,
    });
  }, [resolvedActiveVideoId, previousId, targetIds]);

  const [inFlightCount, setInFlightCount] = useState(0);

  // Every videoId this hook has an OUTSTANDING request for, so the same id
  // can never be fetched twice concurrently - whether because it moved from
  // N+2 to N+1 rank, because the imperative signal changed and this effect
  // re-ran before the previous fetch settled, or because a stale promise is
  // still pending when a fresh computation names the same id again.
  const inFlightRef = useRef<Set<string>>(new Set());
  const currentTargetIdsRef = useRef(targetIds);
  // Fires without the settle debounce exactly once - the very first target
  // computation this hook instance ever makes (cold start). Every
  // computation after that goes through the normal debounce.
  const isFirstComputationRef = useRef(true);

  useLayoutEffect(() => {
    currentTargetIdsRef.current = targetIds;
  }, [targetIds]);

  useEffect(() => {
    // Prune the REGISTRY to exactly the current window - anything no longer
    // in it at ANY rank is removed there too, not merely forgotten here. An
    // id that merely changed RANK (N+2 -> N+1) is untouched: it is still
    // present in `targetIds`, so the registry keeps its existing entry with
    // the SAME object reference, which is the whole identity-preservation
    // guarantee.
    prunePreparationWindow(targetIds);

    const isFirst = isFirstComputationRef.current;

    isFirstComputationRef.current = false;

    if (targetIds.length === 0) {
      return;
    }

    const settleMs = isFirst ? 0 : PREPARE_SETTLE_MS;

    const timeoutId = setTimeout(() => {
      for (const videoId of targetIds) {
        const existing = getPreparedAuthorization(videoId);
        const isAlreadyValid = existing !== undefined && Date.parse(existing.expiresAt) > Date.now();

        if (isAlreadyValid || inFlightRef.current.has(videoId)) {
          continue;
        }

        inFlightRef.current.add(videoId);
        setInFlightCount(inFlightRef.current.size);

        const rank = targetIds.indexOf(videoId) + 1;

        rpqa('PREP_TARGET_SELECTED', { videoId, rank });
        rpqa('AUTH_START', { videoId, rank });

        void getPlaybackAuthorization(videoId)
          .then((authorization) => {
            inFlightRef.current.delete(videoId);
            setInFlightCount(inFlightRef.current.size);

            // Staleness check: still wanted at ANY rank, right now? A target
            // that dropped out of the window entirely (e.g. superseded by a
            // rapid A -> B -> C sequence before this settled) is discarded
            // here - never published, never adopted.
            if (!currentTargetIdsRef.current.includes(videoId)) {
              rpqa('AUTH_SUCCESS_DISCARDED_STALE', { videoId });

              return;
            }

            rpqa('AUTH_SUCCESS', { videoId, rank });
            // PREP-3: published DIRECTLY into the per-video registry - no
            // Home setState, no FlatList render, no unrelated feed-cell
            // render sits between this line and the target item's own
            // subscriber firing.
            publishPreparedAuthorization(videoId, authorization);
          })
          .catch(() => {
            inFlightRef.current.delete(videoId);
            setInFlightCount(inFlightRef.current.size);
            // Silent - the target item's own activation effect performs a
            // normal fetch (with its existing retry/backoff) once it becomes
            // active, exactly as it did before this hook existed. There is no
            // separate failure path to build here.
          });
      }
    }, settleMs);

    return () => clearTimeout(timeoutId);
  }, [targetIds]);

  // [RPQA] The resource-bound proof, logged from an EFFECT (after commit),
  // never during render - a render can be thrown away or double-invoked
  // (Strict Mode) without ever representing real committed state, and this
  // line exists specifically to be trustworthy runtime evidence. The
  // entry/subscriber counts themselves come straight from the registry, not
  // from anything this hook tracks in parallel. `inFlightCount` changing is
  // exactly what re-fires this effect after each publish (the fetch success
  // handler decrements it via `setInFlightCount` in the same callback that
  // calls `publishPreparedAuthorization`, synchronously before that state
  // update's render commits) - so the registry snapshot read here already
  // reflects that publish.
  useEffect(() => {
    rpqa('FEED_PREP_WINDOW_STATE', {
      targetCount: targetIds.length,
      inFlightCount,
    });

    const { entryCount, subscribedVideoIdCount } = videoPreparationRegistrySnapshot();

    rpqa('PREP_REGISTRY_STATE', {
      entryCount,
      subscribedCount: subscribedVideoIdCount,
      inFlightCount,
    });
  }, [targetIds, inFlightCount]);

  return { inFlightCount };
}
