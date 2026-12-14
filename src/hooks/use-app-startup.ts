import { useEffect, useRef, useState } from 'react';

import { warmPlaybackAuthorization } from '@/services/playback/playback-warmup-cache';
import type { StartupPhase, StartupTimings } from '@/services/startup/startup-types';
import { useVideoCatalog } from '@/features/videos/video-catalog-provider';
import { useAuth } from '@/stores/auth';
import { useSeriesProgress } from '@/stores/series-progress';
import { useVideoInteractions } from '@/stores/video-interactions';

/**
 * Maximum time the startup gate will wait, counted from the moment session
 * restoration finishes, for the initial feed AND the first item's playback
 * warmup to both complete. `services/api/client.ts`'s own request timeout is
 * 20s (the hard backstop against a wedged connection); this is a much
 * tighter SOFT budget so a slow-but-not-dead network degrades to Home's
 * existing loading/error/retry UI well before a user would call the app
 * frozen, instead of staring at the preload screen for up to 20s.
 */
const MAX_STARTUP_GATE_MS = 5000;

const EMPTY_TIMINGS: StartupTimings = {
  sessionRestoredAt: null,
  feedReadyAt: null,
  playbackPreparedAt: null,
  readyAt: null,
};

export type UseAppStartupResult = {
  readonly phase: StartupPhase;
  /** True once Home should mount: 'ready', 'degraded-ready', or 'error-recoverable'. */
  readonly isReady: boolean;
  readonly timings: StartupTimings;
};

/**
 * Once `isReady` first becomes true, this LATCHES `phase`/`isReady` at
 * whatever they were - permanently, for the rest of this hook instance's
 * life - instead of continuing to recompute them from live inputs.
 *
 * Without this, a user-triggered feed retry AFTER the gate already released
 * Home (e.g. tapping Retry on Home's own error state, which flips
 * `useVideoCatalog().isLoading` back to true) would recompute `phase` back
 * to 'loading-initial-feed', flipping `isReady` back to false - unmounting
 * the entire `<Stack>` (Home, navigation state, everything) and replacing it
 * with `StartupPreloadScreen`, then remounting it again once the retry
 * settles. The startup gate's job is a ONE-TIME decision made once, at cold
 * start; every retry/reload after that point is Home's own existing
 * loading/error UI's job, not this gate's.
 */
type LatchedResult = { readonly phase: StartupPhase; readonly isReady: true };

function markOnce(
  timings: StartupTimings,
  key: keyof StartupTimings,
  setTimings: (updater: (current: StartupTimings) => StartupTimings) => void
): void {
  if (timings[key] !== null) {
    return;
  }

  setTimings((current) => (current[key] !== null ? current : { ...current, [key]: Date.now() }));
}

function logTimingsIfDev(phase: StartupPhase, timings: StartupTimings): void {
  if (!__DEV__) {
    return;
  }

  const { sessionRestoredAt, feedReadyAt, playbackPreparedAt, readyAt } = timings;
  const elapsedFrom = (from: number | null, to: number | null) =>
    from !== null && to !== null ? `${to - from}ms` : 'n/a';

  // Dev-only, relative durations only - never a URL, token, or absolute wall
  // clock that could be correlated with anything sensitive.
  console.log('[startup]', phase, {
    sessionRestoreToFeedReady: elapsedFrom(sessionRestoredAt, feedReadyAt),
    feedReadyToPlaybackPrepared: elapsedFrom(feedReadyAt, playbackPreparedAt),
    totalFromSessionRestored: elapsedFrom(sessionRestoredAt, readyAt),
  });
}

/**
 * The startup gate's coordinator. Consumes the app's existing hydration
 * flags and catalog state directly (it is only ever called from deep inside
 * that provider tree - see `app/_layout.tsx`'s `AppContent`), and adds two
 * things that did not exist before: a first-playback-contract warmup (Phase
 * 7) and a single bounded timeout (Phase 9) covering both the feed fetch and
 * that warmup.
 *
 * Cold start vs. warm resume (Phase 13) is handled by construction, not by
 * any AppState logic in here: this hook's state lives in `AppContent`, which
 * - like the `isHydrated` gate it replaces - mounts exactly once for the
 * life of the JS instance and is never unmounted by backgrounding/foreg-
 * rounding. A warm resume therefore never re-enters `restoring-session`; it
 * simply finds `phase` already settled at 'ready' (or a degraded variant)
 * and renders Home as it already was. Do not add an `AppState` subscription
 * here - that would reintroduce a cold-start replay on every resume.
 */
export function useAppStartup(): UseAppStartupResult {
  const { isHydrated: isAuthHydrated } = useAuth();
  const { isHydrated: isInteractionsHydrated } = useVideoInteractions();
  const { isHydrated: isProgressHydrated } = useSeriesProgress();
  const isSessionRestored = isAuthHydrated && isInteractionsHydrated && isProgressHydrated;

  const { videos, isLoading: isFeedLoading, error: feedError } = useVideoCatalog();
  const isFeedReady = !isFeedLoading;

  const [timings, setTimings] = useState<StartupTimings>(EMPTY_TIMINGS);
  const [isPlaybackPrepDone, setIsPlaybackPrepDone] = useState(false);
  const [isTimedOut, setIsTimedOut] = useState(false);
  const [latchedResult, setLatchedResult] = useState<LatchedResult | null>(null);
  const gateStartedRef = useRef(false);
  const warmupStartedForVideoIdRef = useRef<string | null>(null);
  const isLatched = latchedResult !== null;

  // Starts the bounded-wait timer exactly once, the first moment session
  // restoration completes - never restarted, matching the "runs once per
  // cold start" contract above.
  useEffect(() => {
    if (!isSessionRestored || gateStartedRef.current) {
      return;
    }

    gateStartedRef.current = true;
    markOnce(timings, 'sessionRestoredAt', setTimings);

    const timeoutId = setTimeout(() => setIsTimedOut(true), MAX_STARTUP_GATE_MS);

    return () => clearTimeout(timeoutId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `timings` intentionally excluded: this effect only ever fires the ONE time `isSessionRestored` flips true (guarded by the ref), never on a later timing mutation.
  }, [isSessionRestored]);

  useEffect(() => {
    if (!isFeedReady) {
      return;
    }

    markOnce(timings, 'feedReadyAt', setTimings);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see the effect above; guarded to fire once by markOnce's own null-check plus the stable `isFeedReady` transition.
  }, [isFeedReady]);

  // Phase 7 HLS warmup: fires once feed load settles (success or failure),
  // for the first item ONLY - never the FlatList's neighboring pre-mounted
  // items, which is what the Phase 0 audit flagged as the real risk
  // (drama-feed-item.tsx's documented 429-storm history). A failed warmup
  // still marks prep done: `DramaFeedItem`'s own `requestAuthorization`
  // retries this exact request once it mounts and becomes active, through
  // its existing retry/backoff machinery - this gate must never wait on it
  // twice.
  useEffect(() => {
    // Once the gate has latched (Home is already showing), this effect must
    // never start another warmup - see `LatchedResult`'s comment above. A
    // post-latch feed retry can otherwise resolve a DIFFERENT "first video"
    // while an earlier warmup for the ORIGINAL one is still in flight, and
    // `playback-warmup-cache.ts`'s single module-level slot has no id/
    // request-ownership tracking to arbitrate between the two safely.
    if (!isFeedReady || isLatched) {
      return;
    }

    let isCancelled = false;

    // No item to warm - resolve on a microtask (matching the pattern
    // `drama-feed-item.tsx`'s `requestAuthorization` already uses: never
    // call setState synchronously in an effect body).
    if (feedError || videos.length === 0) {
      void Promise.resolve().then(() => {
        if (!isCancelled) {
          setIsPlaybackPrepDone(true);
        }
      });

      return () => {
        isCancelled = true;
      };
    }

    const firstVideoId = videos[0].id;

    if (warmupStartedForVideoIdRef.current === firstVideoId) {
      return;
    }

    warmupStartedForVideoIdRef.current = firstVideoId;

    void warmPlaybackAuthorization(firstVideoId).finally(() => {
      if (isCancelled) {
        return;
      }

      setIsPlaybackPrepDone(true);
      markOnce(timings, 'playbackPreparedAt', setTimings);
    });

    return () => {
      isCancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `timings` excluded for the same reason as above; `warmupStartedForVideoIdRef` guards re-entry per video id rather than depending on it.
  }, [isFeedReady, isLatched, feedError, videos]);

  let liveResult: LatchedResult | { phase: StartupPhase; isReady: false };

  if (!isSessionRestored) {
    liveResult = { phase: 'restoring-session', isReady: false };
  } else if (!isFeedReady) {
    liveResult = isTimedOut
      ? { phase: 'degraded-ready', isReady: true }
      : { phase: 'loading-initial-feed', isReady: false };
  } else if (feedError) {
    // A feed failure resolves immediately - there is nothing left to wait
    // for, so this never waits out the timeout the way a slow network does.
    liveResult = { phase: 'error-recoverable', isReady: true };
  } else if (!isPlaybackPrepDone) {
    liveResult = isTimedOut
      ? { phase: 'degraded-ready', isReady: true }
      : { phase: 'preparing-first-playback', isReady: false };
  } else {
    liveResult = { phase: 'ready', isReady: true };
  }

  // Latches the FIRST live result that says ready - every render after that
  // returns this same frozen value, regardless of what
  // `isSessionRestored`/`isFeedReady`/etc. do afterward. See `LatchedResult`'s
  // comment. The write happens in the effect below (refs/state may not be
  // mutated during render); this render's own OUTPUT is still correct
  // immediately either way, since `liveResult` already reflects readiness -
  // only the permanent bookkeeping lags by one commit.
  const isLiveReady = liveResult.isReady;
  const livePhase = liveResult.phase;

  useEffect(() => {
    if (!isLiveReady || latchedResult !== null) {
      return;
    }

    // Deferred to a microtask (matching this file's other effects, and
    // `drama-feed-item.tsx`'s `requestAuthorization`): never call setState
    // synchronously in an effect body.
    let isCancelled = false;

    void Promise.resolve().then(() => {
      if (!isCancelled) {
        setLatchedResult({ phase: livePhase, isReady: true });
      }
    });

    return () => {
      isCancelled = true;
    };
  }, [isLiveReady, livePhase, latchedResult]);

  const { phase, isReady } = latchedResult ?? liveResult;

  useEffect(() => {
    if (!isReady) {
      return;
    }

    // `markOnce`'s own `setTimings` call is asynchronous, so `timings.readyAt`
    // read back from this same closure would still be null here (a QA web
    // run caught this: the dev log printed 'n/a' for the total-duration
    // field on every single cold load, despite phase already being
    // 'ready'). Compute `readyAt` locally instead of round-tripping through
    // state for a value this effect already knows.
    const readyAt = timings.readyAt ?? Date.now();

    markOnce(timings, 'readyAt', setTimings);
    logTimingsIfDev(phase, { ...timings, readyAt });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fires once on the false->true transition of `isReady` (now permanent once latched); re-running on every `timings`/`phase` identity change would log repeatedly for the same transition.
  }, [isReady]);

  return { phase, isReady, timings };
}
