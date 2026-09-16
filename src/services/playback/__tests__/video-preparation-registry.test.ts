import {
  getPreparedAuthorization,
  prunePreparationWindow,
  publishPreparedAuthorization,
  removePreparedAuthorization,
  resetVideoPreparationRegistryForTests,
  subscribePreparedAuthorization,
  videoPreparationRegistrySnapshot,
} from '@/services/playback/video-preparation-registry';
import type { PlaybackAuthorization } from '@/types/playback';

/**
 * PREP-3 (physical QA, 2026-09-16).
 *
 * The measured defect this module exists to remove: AUTH_SUCCESS ->
 * `DramaFeedItem` actually receiving a changed `prefetchedAuthorization`
 * prop ran 747 ms on its own, because the old path routed every resolved
 * authorization through Home's own `setState` and a FlatList `renderItem`
 * commit before the target item's effect could even see it. This module is
 * the direct-delivery replacement: `publishPreparedAuthorization` notifies
 * ONLY the subscribers registered for that exact video id - never Home,
 * never any other mounted item - so a `DramaFeedItem` sees a resolved grant
 * for its OWN id without any parent needing to render at all.
 *
 * These cases test the module in isolation, against its own public API -
 * `use-feed-preparation-window.test.ts` covers the fetch/window POLICY that
 * publishes into this registry, and `drama-feed-item.test.tsx` covers real
 * component adoption via `useSyncExternalStore`.
 */

function buildAuthorization(overrides: Partial<PlaybackAuthorization> = {}): PlaybackAuthorization {
  return {
    kind: 'mp4',
    playbackUrl: 'https://media.example.com/video.mp4',
    requiresAuthHeader: false,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    ...overrides,
  } as PlaybackAuthorization;
}

beforeEach(() => {
  resetVideoPreparationRegistryForTests();
});

describe('video preparation registry', () => {
  it('publishes an entry retrievable by the exact video id it was published for', () => {
    const authorization = buildAuthorization();

    publishPreparedAuthorization('video-a', authorization);

    expect(getPreparedAuthorization('video-a')).toBe(authorization);
    expect(getPreparedAuthorization('video-b')).toBeUndefined();
  });

  it('returns undefined for a video id that was never published', () => {
    expect(getPreparedAuthorization('never-published')).toBeUndefined();
  });

  it('notifies ONLY the subscribers registered for the published id - never a different one', () => {
    const notifiedA = jest.fn();
    const notifiedB = jest.fn();

    subscribePreparedAuthorization('video-a', notifiedA);
    subscribePreparedAuthorization('video-b', notifiedB);

    publishPreparedAuthorization('video-a', buildAuthorization());

    expect(notifiedA).toHaveBeenCalledTimes(1);
    expect(notifiedB).not.toHaveBeenCalled();
  });

  it('notifies every subscriber registered for the same id', () => {
    const first = jest.fn();
    const second = jest.fn();

    subscribePreparedAuthorization('video-a', first);
    subscribePreparedAuthorization('video-a', second);

    publishPreparedAuthorization('video-a', buildAuthorization());

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('publishing for an id with no subscribers does not throw', () => {
    expect(() => publishPreparedAuthorization('nobody-listening', buildAuthorization())).not.toThrow();
  });

  it('a later publish for the same id replaces the entry and notifies again', () => {
    const listener = jest.fn();
    const first = buildAuthorization({ playbackUrl: 'https://media.example.com/first.mp4' });
    const second = buildAuthorization({ playbackUrl: 'https://media.example.com/second.mp4' });

    subscribePreparedAuthorization('video-a', listener);
    publishPreparedAuthorization('video-a', first);
    publishPreparedAuthorization('video-a', second);

    expect(getPreparedAuthorization('video-a')).toBe(second);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('a listener that unsubscribes stops receiving notifications', () => {
    const listener = jest.fn();
    const unsubscribe = subscribePreparedAuthorization('video-a', listener);

    unsubscribe();
    publishPreparedAuthorization('video-a', buildAuthorization());

    expect(listener).not.toHaveBeenCalled();
  });

  it('a listener synchronously unsubscribing ANOTHER listener during notification neither skips nor double-fires it', () => {
    // The exact hazard `notify()`'s own doc comment calls out: mutating the
    // live listener Set mid-iteration can silently drop or double-fire a
    // notification. `notify()` snapshots the Set before iterating, which is
    // what this proves.
    const late = jest.fn();
    let lateUnsubscribe: (() => void) | undefined;
    const early = jest.fn(() => {
      lateUnsubscribe?.();
    });

    subscribePreparedAuthorization('video-a', early);
    lateUnsubscribe = subscribePreparedAuthorization('video-a', late);

    publishPreparedAuthorization('video-a', buildAuthorization());

    expect(early).toHaveBeenCalledTimes(1);
    // `late` was already subscribed when this notification started, so it
    // must still fire exactly once - unsubscribing it mid-iteration must not
    // retroactively skip it, nor fire it twice.
    expect(late).toHaveBeenCalledTimes(1);
  });

  it('removes an entry and notifies its subscribers of the removal', () => {
    const listener = jest.fn();

    publishPreparedAuthorization('video-a', buildAuthorization());
    subscribePreparedAuthorization('video-a', listener);

    removePreparedAuthorization('video-a');

    expect(getPreparedAuthorization('video-a')).toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('removing an id that was never published is a safe no-op - no notification fires', () => {
    const listener = jest.fn();

    subscribePreparedAuthorization('video-a', listener);
    removePreparedAuthorization('video-a');

    expect(listener).not.toHaveBeenCalled();
  });

  it('prunePreparationWindow removes every entry outside the given set, and notifies each removed id', () => {
    const removedListener = jest.fn();
    const keptListener = jest.fn();

    publishPreparedAuthorization('video-a', buildAuthorization());
    publishPreparedAuthorization('video-b', buildAuthorization());
    subscribePreparedAuthorization('video-a', removedListener);
    subscribePreparedAuthorization('video-b', keptListener);

    prunePreparationWindow(['video-b']);

    expect(getPreparedAuthorization('video-a')).toBeUndefined();
    expect(getPreparedAuthorization('video-b')).toBeTruthy();
    expect(removedListener).toHaveBeenCalledTimes(1);
    // IDENTITY PRESERVATION: an id that stays in the window must not be
    // touched or notified merely because prune ran - only removal notifies.
    expect(keptListener).not.toHaveBeenCalled();
  });

  it('prunePreparationWindow to an empty set removes every entry', () => {
    publishPreparedAuthorization('video-a', buildAuthorization());
    publishPreparedAuthorization('video-b', buildAuthorization());

    prunePreparationWindow([]);

    expect(videoPreparationRegistrySnapshot().entryCount).toBe(0);
  });

  it('prunePreparationWindow preserves the SAME object reference for an id that stays in the window', () => {
    const authorization = buildAuthorization();

    publishPreparedAuthorization('video-a', authorization);
    prunePreparationWindow(['video-a', 'video-b']);

    // This is the whole identity-preservation guarantee `DramaFeedItem`'s
    // player survival across a rank change (N+2 -> N+1) depends on: an
    // unchanged authorization object never produces a new serialized source.
    expect(getPreparedAuthorization('video-a')).toBe(authorization);
  });

  it('videoPreparationRegistrySnapshot reports accurate entry and subscriber counts', () => {
    expect(videoPreparationRegistrySnapshot()).toEqual({
      entryCount: 0,
      subscribedVideoIdCount: 0,
    });

    publishPreparedAuthorization('video-a', buildAuthorization());
    publishPreparedAuthorization('video-b', buildAuthorization());
    subscribePreparedAuthorization('video-a', jest.fn());
    // Two listeners on the SAME id count as one subscribed video id, not two.
    subscribePreparedAuthorization('video-a', jest.fn());

    expect(videoPreparationRegistrySnapshot()).toEqual({
      entryCount: 2,
      subscribedVideoIdCount: 1,
    });
  });

  it('resetVideoPreparationRegistryForTests clears every entry with no lingering subscriber notifications', () => {
    const listener = jest.fn();

    publishPreparedAuthorization('video-a', buildAuthorization());
    subscribePreparedAuthorization('video-a', listener);

    resetVideoPreparationRegistryForTests();

    expect(videoPreparationRegistrySnapshot()).toEqual({ entryCount: 0, subscribedVideoIdCount: 0 });
    expect(getPreparedAuthorization('video-a')).toBeUndefined();
    // A hard clear, not a tracked removal - no notification is expected or
    // required (the module's own tests reset between every case this way).
    expect(listener).not.toHaveBeenCalled();
  });
});
