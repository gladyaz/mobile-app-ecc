import {
  feedPlaybackDesiredOwner,
  isFeedHandoffCurrent,
  isFeedPlaybackPermitted,
  registerFeedPlaybackController,
  requestFeedPlaybackHandoff,
  resetFeedPlaybackHandoffForTests,
  type FeedPlaybackController,
} from '@/services/playback/feed-playback-handoff';

/**
 * PERF-2 (physical QA, 2026-09-15).
 *
 * The measured defect: the 50% viewability callback decided A -> B correctly,
 * but the media command travelled through a React state commit that does not
 * land until the fling settles - so `player.pause()` arrived ~620-676 ms late
 * and the outgoing episode stayed audible over a full-screen incoming card.
 *
 * Everything below is about the SYNCHRONOUS contract: by the time
 * `requestFeedPlaybackHandoff` returns, the outgoing item must already be
 * paused and a prepared incoming item must already be playing. The staleness
 * cases matter just as much - an imperative path that can be raced would be
 * worse than the delay it replaces.
 */

type FakeController = FeedPlaybackController & {
  readonly activateCalls: number[];
  deactivateCount: number;
  ready: boolean;
  videoId: string;
};

function makeController(videoId: string, options: { ready?: boolean } = {}): FakeController {
  const controller: FakeController = {
    videoId,
    activateCalls: [],
    deactivateCount: 0,
    ready: options.ready ?? true,
    activate(generation: number) {
      controller.activateCalls.push(generation);

      // Mirrors the real `commandPlay`: an activation only counts if it still
      // belongs to the latest requested handoff.
      return isFeedHandoffCurrent(controller.videoId, generation);
    },
    deactivate() {
      controller.deactivateCount += 1;
    },
    canStart() {
      return controller.ready;
    },
    describe() {
      return { hasUsableSource: controller.ready, playerStatus: 'readyToPlay' };
    },
  };

  return controller;
}

beforeEach(() => {
  resetFeedPlaybackHandoffForTests();
});

describe('feed playback imperative handoff', () => {
  it('revokes the outgoing item SYNCHRONOUSLY, before the call returns', () => {
    const a = makeController('video-a');
    const b = makeController('video-b');

    registerFeedPlaybackController('video-a', a);
    registerFeedPlaybackController('video-b', b);
    requestFeedPlaybackHandoff('video-a');

    a.deactivateCount = 0;

    // Act: exactly what the 50% callback does - nothing is awaited.
    requestFeedPlaybackHandoff('video-b');

    // Assert before yielding to the microtask queue, let alone to React.
    expect(a.deactivateCount).toBe(1);
    expect(b.activateCalls).toHaveLength(1);
  });

  it('starts a prepared target immediately, and leaves an unprepared one desired but stopped', () => {
    const a = makeController('video-a');
    const unprepared = makeController('video-b', { ready: false });

    registerFeedPlaybackController('video-a', a);
    registerFeedPlaybackController('video-b', unprepared);
    requestFeedPlaybackHandoff('video-a');
    a.deactivateCount = 0;

    requestFeedPlaybackHandoff('video-b');

    // A is stopped regardless of whether B could start: the outgoing episode
    // must never stay audible because the incoming one was not ready.
    expect(a.deactivateCount).toBe(1);
    expect(unprepared.activateCalls).toHaveLength(0);
    // ...and B stays the desired owner, so A cannot be restarted.
    expect(feedPlaybackDesiredOwner()).toBe('video-b');
    expect(isFeedPlaybackPermitted('video-a')).toBe(false);
  });

  it('starts a target through the SAME command path once it registers as ready', () => {
    const a = makeController('video-a');

    registerFeedPlaybackController('video-a', a);
    requestFeedPlaybackHandoff('video-a');

    // B is not mounted yet at handoff time.
    requestFeedPlaybackHandoff('video-b');
    expect(a.deactivateCount).toBe(1);

    // It mounts later and is ready: registration starts it through `activate`,
    // not through a second delayed playback mechanism.
    const b = makeController('video-b');

    registerFeedPlaybackController('video-b', b);

    expect(b.activateCalls).toHaveLength(1);
  });

  it('A -> B -> C: B can never acquire after C became desired', () => {
    const a = makeController('video-a');
    const b = makeController('video-b');
    const c = makeController('video-c');

    registerFeedPlaybackController('video-a', a);
    registerFeedPlaybackController('video-c', c);
    requestFeedPlaybackHandoff('video-a');

    // B is unmounted at handoff time, so the handoff cannot start it...
    requestFeedPlaybackHandoff('video-b');
    // ...and the viewer keeps swiping before B ever appears.
    requestFeedPlaybackHandoff('video-c');

    expect(feedPlaybackDesiredOwner()).toBe('video-c');

    // B mounts late. It must NOT take ownership.
    registerFeedPlaybackController('video-b', b);

    expect(b.activateCalls).toHaveLength(0);
    // Exactly one permitted owner.
    expect(isFeedPlaybackPermitted('video-b')).toBe(false);
    expect(isFeedPlaybackPermitted('video-a')).toBe(false);
    expect(isFeedPlaybackPermitted('video-c')).toBe(true);
  });

  it('refuses a late activation carrying a superseded generation', () => {
    const b = makeController('video-b');

    registerFeedPlaybackController('video-b', b);
    requestFeedPlaybackHandoff('video-b');

    const staleGeneration = b.activateCalls.at(-1) ?? 0;

    requestFeedPlaybackHandoff('video-c');

    expect(isFeedHandoffCurrent('video-b', staleGeneration)).toBe(false);
    expect(b.activate(staleGeneration)).toBe(false);
  });

  it('A -> B -> A cancelled swipe ends with A owning, and no stale B activation', () => {
    const a = makeController('video-a');
    const b = makeController('video-b');

    registerFeedPlaybackController('video-a', a);
    registerFeedPlaybackController('video-b', b);
    requestFeedPlaybackHandoff('video-a');

    requestFeedPlaybackHandoff('video-b');

    const generationWhenBStarted = b.activateCalls.at(-1) ?? 0;

    expect(a.deactivateCount).toBeGreaterThanOrEqual(1);

    // The viewer snaps back before completing the swipe.
    requestFeedPlaybackHandoff('video-a');

    // B was stopped, A owns again, and there is exactly one permitted owner.
    expect(b.deactivateCount).toBe(1);
    expect(feedPlaybackDesiredOwner()).toBe('video-a');
    expect(isFeedPlaybackPermitted('video-b')).toBe(false);
    // A late B activation from the earlier generation cannot resurrect it.
    expect(b.activate(generationWhenBStarted)).toBe(false);
  });

  it('is idempotent: re-requesting the current owner issues no commands at all', () => {
    const a = makeController('video-a');

    registerFeedPlaybackController('video-a', a);
    requestFeedPlaybackHandoff('video-a');

    const activations = a.activateCalls.length;

    a.deactivateCount = 0;
    requestFeedPlaybackHandoff('video-a');

    expect(a.activateCalls).toHaveLength(activations);
    expect(a.deactivateCount).toBe(0);
  });

  it('permits everything while no handoff has ever been requested', () => {
    // A DramaFeedItem rendered outside the feed keeps its original behaviour:
    // the gate can only ever narrow.
    expect(feedPlaybackDesiredOwner()).toBeNull();
    expect(isFeedPlaybackPermitted('video-anything')).toBe(true);
  });

  it('does not resurrect an unregistered controller', () => {
    const a = makeController('video-a');
    const unregister = registerFeedPlaybackController('video-a', a);

    requestFeedPlaybackHandoff('video-a');
    a.deactivateCount = 0;
    unregister();

    // Unmounted mid-swipe: the handoff has nothing to revoke, and must neither
    // throw nor invent an owner.
    expect(() => requestFeedPlaybackHandoff('video-b')).not.toThrow();
    expect(a.deactivateCount).toBe(0);
    expect(feedPlaybackDesiredOwner()).toBe('video-b');
  });
});
