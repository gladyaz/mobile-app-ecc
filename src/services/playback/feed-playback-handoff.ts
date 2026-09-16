import { rpqa } from '@/services/debug/playback-timeline';

/**
 * PERF-2: the feed's IMPERATIVE media handoff.
 *
 * Why this exists, measured on device (2026-09-15): the 50% viewability
 * callback decides A -> B early and correctly, but the media command used to
 * travel A -> setState -> React commit -> `isActive` prop -> effect -> player.
 * That chain does not complete until the fling settles, so `player.pause()`
 * landed ~620-676 ms after the decision and the outgoing episode stayed
 * audible over a card that was already full screen. PERF-1 proved the delay is
 * NOT render cost - the gap contains no JS at all, and render -> command is
 * only 15-50 ms once React finally runs.
 *
 * So this module carries the DECISION, synchronously, and React state catches
 * up afterwards for everything declarative.
 *
 * Relationship to `playback-ownership.ts`: that module answers "which PLAYER
 * INSTANCE may be audible", keyed on the instance so a superseded generation
 * can never revoke its replacement. It is untouched, and remains the single
 * enforcement point. This module answers a different question - "which VIDEO
 * the feed currently wants playing" - and drives per-item controllers that go
 * through that same ownership registry. It adds no fourth way to call
 * play()/pause(): a controller's `activate`/`deactivate` ARE the item's own
 * `commandPlay`/`commandPause`, the two functions the reconciler and the tap
 * handler also use.
 */

export type FeedPlaybackController = {
  /**
   * Start this item if it still belongs to `generation`. Returns true only if
   * a play command was actually issued. Safe to call redundantly.
   */
  readonly activate: (generation: number) => boolean;
  /** Pause and give up ownership. Safe to call redundantly. */
  readonly deactivate: () => void;
  /** Whether a play command could succeed right now (source present, etc.). */
  readonly canStart: () => boolean;
  /** Dev-only detail for the [RPQA] timeline. Never a URL or a grant. */
  readonly describe: () => { readonly hasUsableSource: boolean; readonly playerStatus: string };
};

const controllers = new Map<string, FeedPlaybackController>();
const listeners = new Set<() => void>();

/**
 * The video the feed currently wants playing. `null` means no handoff has ever
 * been requested - which is how a DramaFeedItem rendered OUTSIDE the feed keeps
 * its original behaviour: the gate below only ever narrows once this is set.
 */
let desiredVideoId: string | null = null;

/**
 * Monotonic. Every activation carries the generation it was requested under, so
 * a late completion for B cannot take ownership once C has been requested. A
 * counter rather than an id comparison alone, because A -> B -> A must also
 * invalidate the first A's in-flight activation.
 */
let handoffGeneration = 0;

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

/** Subscribe to desired-owner changes (for `useSyncExternalStore`). */
export function subscribeFeedPlaybackDesiredOwner(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function feedPlaybackDesiredOwner(): string | null {
  return desiredVideoId;
}

export function feedPlaybackHandoffGeneration(): number {
  return handoffGeneration;
}

/**
 * True when `videoId` is allowed to be playing right now.
 *
 * Deliberately permissive while `desiredVideoId` is null: an item used outside
 * the feed never participates in a handoff and must not be gated by one.
 */
export function isFeedPlaybackPermitted(videoId: string): boolean {
  return desiredVideoId === null || desiredVideoId === videoId;
}

/**
 * The staleness check every activation must pass. Exported so an item's own
 * `commandPlay` can refuse a stale start from ANY path, not only from
 * `requestFeedPlaybackHandoff`.
 */
export function isFeedHandoffCurrent(videoId: string, generation: number): boolean {
  return generation === handoffGeneration && videoId === desiredVideoId;
}

/**
 * Registers a mounted item's controller.
 *
 * If this item is ALREADY the desired owner and can start, it starts here -
 * that is the readiness path: a target that could not start during the handoff
 * starts later through the SAME command function, rather than through a second
 * delayed playback mechanism. Idempotent, and re-runs whenever the item's
 * command closures change.
 */
export function registerFeedPlaybackController(
  videoId: string,
  controller: FeedPlaybackController
): () => void {
  controllers.set(videoId, controller);

  if (desiredVideoId === videoId && controller.canStart()) {
    const detail = controller.describe();

    rpqa('IMPERATIVE_TARGET_FOUND', {
      videoId,
      hasUsableSource: detail.hasUsableSource,
      playerStatus: detail.playerStatus,
      via: 'registration',
    });

    if (controller.activate(handoffGeneration)) {
      rpqa('IMPERATIVE_TARGET_PLAY', {
        videoId,
        generation: handoffGeneration,
        via: 'registration',
      });
    }
  }

  return () => {
    // Only unregister if this exact controller is still the registered one: a
    // re-registration from a later render must not be undone by an earlier
    // one's cleanup.
    if (controllers.get(videoId) === controller) {
      controllers.delete(videoId);
    }
  };
}

/**
 * THE critical-path call. Synchronous by construction: by the time it returns
 * the outgoing item has been paused, and - when the target is ready - the
 * incoming item has been started.
 */
export function requestFeedPlaybackHandoff(nextVideoId: string): void {
  if (desiredVideoId === nextVideoId) {
    return;
  }

  const previousVideoId = desiredVideoId;

  handoffGeneration += 1;
  desiredVideoId = nextVideoId;

  const generation = handoffGeneration;

  rpqa('IMPERATIVE_HANDOFF_REQUEST', {
    previous: previousVideoId ?? 'none',
    next: nextVideoId,
    generation,
  });

  // Revoke the outgoing owner IMMEDIATELY - before anything about the target is
  // considered, so a missing or unready target can never leave the previous
  // episode audible.
  if (previousVideoId !== null) {
    const outgoing = controllers.get(previousVideoId);

    if (outgoing) {
      outgoing.deactivate();
      rpqa('IMPERATIVE_OUTGOING_REVOKE', { videoId: previousVideoId });
    }
  }

  // Listeners run BEFORE the target starts, so the reconciler's gate is already
  // consistent with the new desired owner if React happens to render between
  // the revoke and the activation.
  notifyListeners();

  const target = controllers.get(nextVideoId);

  if (!target) {
    rpqa('IMPERATIVE_TARGET_NOT_READY', {
      videoId: nextVideoId,
      generation,
      reason: 'no-controller',
    });

    return;
  }

  const detail = target.describe();

  rpqa('IMPERATIVE_TARGET_FOUND', {
    videoId: nextVideoId,
    hasUsableSource: detail.hasUsableSource,
    playerStatus: detail.playerStatus,
    via: 'handoff',
  });

  if (!target.canStart()) {
    rpqa('IMPERATIVE_TARGET_NOT_READY', {
      videoId: nextVideoId,
      generation,
      reason: 'cannot-start',
    });

    return;
  }

  if (target.activate(generation)) {
    rpqa('IMPERATIVE_TARGET_PLAY', { videoId: nextVideoId, generation, via: 'handoff' });
  }
}

/**
 * Module-level state outlives a single test, exactly like the ownership
 * registry's own reset.
 */
export function resetFeedPlaybackHandoffForTests(): void {
  controllers.clear();
  listeners.clear();
  desiredVideoId = null;
  handoffGeneration = 0;
}
