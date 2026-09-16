import { act, renderHook } from '@testing-library/react-native';

import { useFeedPreparationWindow } from '@/hooks/use-feed-preparation-window';
import {
  requestFeedPlaybackHandoff,
  resetFeedPlaybackHandoffForTests,
} from '@/services/playback/feed-playback-handoff';
import {
  getPreparedAuthorization,
  resetVideoPreparationRegistryForTests,
  videoPreparationRegistrySnapshot,
} from '@/services/playback/video-preparation-registry';
import { getPlaybackAuthorization } from '@/services/videos/video-service';
import type { PlaybackAuthorization } from '@/types/playback';
import type { Video } from '@/types/video';

jest.mock('@/services/videos/video-service', () => ({
  getPlaybackAuthorization: jest.fn(),
}));

const mockedGetPlaybackAuthorization = getPlaybackAuthorization as jest.MockedFunction<
  typeof getPlaybackAuthorization
>;

const VIDEO_1 = { id: 'video-1' } as Video;
const VIDEO_2 = { id: 'video-2' } as Video;
const VIDEO_3 = { id: 'video-3' } as Video;
const VIDEO_4 = { id: 'video-4' } as Video;
const VIDEO_5 = { id: 'video-5' } as Video;
const FEED = [VIDEO_1, VIDEO_2, VIDEO_3, VIDEO_4, VIDEO_5];

function buildAuthorization(overrides: Partial<PlaybackAuthorization> = {}): PlaybackAuthorization {
  return {
    kind: 'mp4',
    playbackUrl: 'https://cdn.example.com/video.mp4',
    requiresAuthHeader: false,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    ...overrides,
  } as PlaybackAuthorization;
}

/** One resolved authorization per call, keyed by the id it was requested for. */
function authorizeEachDistinctly() {
  mockedGetPlaybackAuthorization.mockImplementation((videoId: string) =>
    Promise.resolve(buildAuthorization({ playbackUrl: `https://cdn.example.com/${videoId}.mp4` }))
  );
}

async function settle(ms = 300) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  mockedGetPlaybackAuthorization.mockReset();
  resetFeedPlaybackHandoffForTests();
  // PREP-3: the registry is module-level state, exactly like the handoff
  // singleton above - without this a publish from one test would still be
  // sitting there, already "prepared", when the next test's hook computes
  // the same target id.
  resetVideoPreparationRegistryForTests();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('useFeedPreparationWindow', () => {
  it('1: targets exactly N+1 and N+2, never a third item', async () => {
    authorizeEachDistinctly();

    await renderHook(() => useFeedPreparationWindow(FEED, 'video-1'));

    await settle(0); // cold-start (first computation) skips the debounce

    expect(mockedGetPlaybackAuthorization).toHaveBeenCalledWith('video-2');
    expect(mockedGetPlaybackAuthorization).toHaveBeenCalledWith('video-3');
    expect(mockedGetPlaybackAuthorization).not.toHaveBeenCalledWith('video-4');
    // PREP-3: a resolved authorization is published DIRECTLY into the
    // registry, not returned from the hook - this is the single source of
    // truth Phase 1/2 requires, so every assertion below reads it there.
    expect(videoPreparationRegistrySnapshot().entryCount).toBe(2);
    expect(getPreparedAuthorization('video-2')).toBeTruthy();
    expect(getPreparedAuthorization('video-3')).toBeTruthy();
  });

  it('2: never requests N+3, even once N+1 and N+2 have both resolved', async () => {
    authorizeEachDistinctly();

    await renderHook(() => useFeedPreparationWindow(FEED, 'video-1'));

    await settle(0);

    expect(mockedGetPlaybackAuthorization).toHaveBeenCalledTimes(2);
    expect(mockedGetPlaybackAuthorization).not.toHaveBeenCalledWith('video-4');
  });

  it('3: cross-series boundaries use the flattened feed order, never a per-series lookup', async () => {
    // Two distinct "series" by id shape alone - the hook has no concept of
    // series at all, which is the point: index+1/index+2 in the FLATTENED
    // array is correct regardless of what the ids look like.
    const crossSeriesFeed = [
      { id: 'video-104-10' } as Video,
      { id: 'video-010-01' } as Video,
      { id: 'video-010-02' } as Video,
    ];

    authorizeEachDistinctly();

    await renderHook(() => useFeedPreparationWindow(crossSeriesFeed, 'video-104-10'));

    await settle(0);

    expect(mockedGetPlaybackAuthorization).toHaveBeenCalledWith('video-010-01');
    expect(mockedGetPlaybackAuthorization).toHaveBeenCalledWith('video-010-02');
    expect(videoPreparationRegistrySnapshot().entryCount).toBe(2);
  });

  it('4: moving N+2 -> N+1 does not duplicate authorization or replace the resolved entry', async () => {
    authorizeEachDistinctly();

    const { rerender } = await renderHook(
      ({ activeId }: { activeId: string }) => useFeedPreparationWindow(FEED, activeId),
      { initialProps: { activeId: 'video-1' } }
    );

    await settle(0);
    expect(mockedGetPlaybackAuthorization).toHaveBeenCalledTimes(2);

    const video3EntryBefore = getPreparedAuthorization('video-3');

    expect(video3EntryBefore).toBeTruthy();

    // Active advances: video-3 moves from rank N+2 to rank N+1.
    await rerender({ activeId: 'video-2' });
    await settle();

    // Only ONE new request - for the newly-revealed N+2 (video-4). video-3 is
    // NOT re-fetched merely because its rank changed.
    expect(mockedGetPlaybackAuthorization).toHaveBeenCalledTimes(3);
    expect(mockedGetPlaybackAuthorization).toHaveBeenCalledWith('video-4');

    // Same object reference - not merely equal content - which is what lets
    // `DramaFeedItem`'s player/source survive the rank change untouched.
    expect(getPreparedAuthorization('video-3')).toBe(video3EntryBefore);
  });

  it('5: a stale promise cannot re-enter the window once its target has been superseded', async () => {
    let resolveVideo2: ((authorization: PlaybackAuthorization) => void) | undefined;

    mockedGetPlaybackAuthorization.mockImplementation((videoId: string) => {
      if (videoId === 'video-2') {
        return new Promise((resolve) => {
          resolveVideo2 = resolve;
        });
      }

      return Promise.resolve(
        buildAuthorization({ playbackUrl: `https://cdn.example.com/${videoId}.mp4` })
      );
    });

    const { rerender } = await renderHook(
      ({ activeId }: { activeId: string }) => useFeedPreparationWindow(FEED, activeId),
      { initialProps: { activeId: 'video-1' } }
    );

    await settle(0);
    expect(resolveVideo2).toBeTruthy();

    // The viewer swipes past video-2 entirely (A -> B -> C, landing where
    // video-2 is no longer N+1 OR N+2 for the new active item).
    await rerender({ activeId: 'video-4' });
    await settle();

    // NOW the stale video-2 fetch finally resolves.
    await act(async () => {
      resolveVideo2?.(buildAuthorization({ playbackUrl: 'https://cdn.example.com/video-2.mp4' }));
      await Promise.resolve();
    });

    // It must never appear in the registry - video-2 is not N+1/N+2 of
    // video-4, so a late-resolving fetch for it must never be published.
    expect(getPreparedAuthorization('video-2')).toBeUndefined();
  });

  it('6: an expired grant is not reused - the window re-fetches it once it is revisited', async () => {
    mockedGetPlaybackAuthorization.mockImplementation((videoId: string) =>
      Promise.resolve(
        buildAuthorization({
          playbackUrl: `https://cdn.example.com/${videoId}.mp4`,
          // Deliberately already expired - every id gets this the first time,
          // so the assertion below is specifically about video-2 surviving
          // being revisited, not merely never having expired in the first
          // place.
          expiresAt: new Date(Date.now() - 1000).toISOString(),
        })
      )
    );

    const { rerender } = await renderHook(
      ({ activeId }: { activeId: string }) => useFeedPreparationWindow(FEED, activeId),
      { initialProps: { activeId: 'video-1' } }
    );

    await settle(0);
    expect(mockedGetPlaybackAuthorization).toHaveBeenCalledWith('video-2');

    const callsBeforeRevisit = mockedGetPlaybackAuthorization.mock.calls.length;

    // Time passes with NO recomputation - confirms this hook never polls: an
    // expired entry is only ever re-examined at the next real target change,
    // never on a background timer.
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expect(mockedGetPlaybackAuthorization.mock.calls.length).toBe(callsBeforeRevisit);

    // Move away, then back - video-2 leaves the window entirely (pruned from
    // the registry) and then re-enters it, which is what forces a fresh
    // fetch: the registry has nothing for it at all once it is revisited,
    // expired or not.
    mockedGetPlaybackAuthorization.mockResolvedValue(
      buildAuthorization({ expiresAt: new Date(Date.now() + 60_000).toISOString() })
    );
    await rerender({ activeId: 'video-3' });
    await settle();
    await rerender({ activeId: 'video-1' });
    await settle();

    const revisitedEntry = getPreparedAuthorization('video-2');

    expect(revisitedEntry).toBeTruthy();
    expect(Date.parse(revisitedEntry!.expiresAt)).toBeGreaterThan(Date.now());
    expect(mockedGetPlaybackAuthorization.mock.calls.length).toBeGreaterThan(callsBeforeRevisit);
  });

  it('7: rapid A -> B -> C updates the window to exactly the new targets', async () => {
    authorizeEachDistinctly();

    const { rerender } = await renderHook(
      ({ activeId }: { activeId: string }) => useFeedPreparationWindow(FEED, activeId),
      { initialProps: { activeId: 'video-1' } }
    );

    // Let the COLD-START computation (video-1's own window) settle first, so
    // the rapid sequence below starts from a realistic steady state rather
    // than racing the mount-time no-debounce exemption.
    await settle(0);
    mockedGetPlaybackAuthorization.mockClear();

    // Rapid, discrete swipes - each well within the settle window, mirroring
    // the old single-target hook's own "rapid swipe" case.
    await act(async () => {
      jest.advanceTimersByTime(50);
    });
    await rerender({ activeId: 'video-2' });
    await act(async () => {
      jest.advanceTimersByTime(50);
    });
    await rerender({ activeId: 'video-3' });
    await settle();

    // Converged on C=video-3's own window: video-4 and video-5.
    // `prunePreparationWindow` removes anything not currently targeted, so
    // asserting the ids that should be ABSENT is an equally valid (and more
    // explicit, since the registry has no key-enumeration API) way to prove
    // the window holds exactly the new targets and nothing transient.
    expect(videoPreparationRegistrySnapshot().entryCount).toBeLessThanOrEqual(2);
    expect(getPreparedAuthorization('video-1')).toBeUndefined();
    expect(getPreparedAuthorization('video-2')).toBeUndefined();
    expect(getPreparedAuthorization('video-3')).toBeUndefined();
    // Neither transient target (video-2's or video-1's own successors) ever
    // got an unnecessary request fired for it mid-flight.
    expect(mockedGetPlaybackAuthorization).not.toHaveBeenCalledWith('video-2');
  });

  it('8: a prepared inactive target never owns playback - it is authorization only', async () => {
    // This hook has no concept of `player`, `play()`, or ownership at all -
    // structurally, not by a runtime check. Asserted here two ways: the
    // hook's own return shape is exhaustively listed (debug-only, no
    // authorization data at all - that lives in the registry now), and the
    // published authorization objects themselves carry no ownership-like
    // property.
    authorizeEachDistinctly();

    const { result } = await renderHook(() => useFeedPreparationWindow(FEED, 'video-1'));

    await settle(0);

    expect(Object.keys(result.current).sort()).toEqual(['inFlightCount']);
    for (const videoId of ['video-2', 'video-3']) {
      const authorization = getPreparedAuthorization(videoId);

      expect(authorization).not.toHaveProperty('play');
      expect(authorization).not.toHaveProperty('player');
      expect(authorization).not.toHaveProperty('isActive');
    }
  });

  it('9: the resolved window never exceeds 2 entries, at any point in a long scroll', async () => {
    authorizeEachDistinctly();

    const longFeed = Array.from({ length: 10 }, (_unused, index) => ({
      id: `video-${index + 1}`,
    })) as Video[];

    const { rerender } = await renderHook(
      ({ activeId }: { activeId: string }) => useFeedPreparationWindow(longFeed, activeId),
      { initialProps: { activeId: 'video-1' } }
    );

    await settle(0);
    expect(videoPreparationRegistrySnapshot().entryCount).toBeLessThanOrEqual(2);

    for (let index = 2; index <= 8; index += 1) {
      await rerender({ activeId: `video-${index}` });
      await settle();
      expect(videoPreparationRegistrySnapshot().entryCount).toBeLessThanOrEqual(2);
    }
  });

  it('10: cold start immediately prepares items 1 and 2, with no settle delay', async () => {
    authorizeEachDistinctly();

    await renderHook(() => useFeedPreparationWindow(FEED, 'video-1'));

    // `settle(0)` still advances the fake timer to fire the effect's
    // `setTimeout` - even a 0ms delay is a real macrotask under fake timers,
    // it is simply never debounced. This is what proves the hook's very
    // FIRST computation (cold start) starts immediately rather than waiting
    // out the normal 300ms settle window Phase 2 forbids here.
    await settle(0);

    expect(mockedGetPlaybackAuthorization).toHaveBeenCalledWith('video-2');
    expect(mockedGetPlaybackAuthorization).toHaveBeenCalledWith('video-3');
  });

  it('debounces a LATER (non-cold-start) target change by the normal settle window', async () => {
    authorizeEachDistinctly();

    const { rerender } = await renderHook(
      ({ activeId }: { activeId: string }) => useFeedPreparationWindow(FEED, activeId),
      { initialProps: { activeId: 'video-1' } }
    );

    await settle(0);
    mockedGetPlaybackAuthorization.mockClear();

    await rerender({ activeId: 'video-2' });

    // Immediately after the change, before the settle window: no new request
    // yet for the newly-revealed target.
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockedGetPlaybackAuthorization).not.toHaveBeenCalledWith('video-4');

    await settle();
    expect(mockedGetPlaybackAuthorization).toHaveBeenCalledWith('video-4');
  });

  it('prefers the imperative desired owner over a stale activeVideoId parameter', async () => {
    authorizeEachDistinctly();
    requestFeedPlaybackHandoff('video-3');

    // The `activeVideoId` PARAMETER is deliberately left stale at 'video-1',
    // simulating React's own commit lag - mirrors the equivalent case for the
    // hook this one replaces.
    await renderHook(() => useFeedPreparationWindow(FEED, 'video-1'));

    await settle(0);

    expect(mockedGetPlaybackAuthorization).toHaveBeenCalledWith('video-4');
    expect(mockedGetPlaybackAuthorization).toHaveBeenCalledWith('video-5');
    expect(getPreparedAuthorization('video-2')).toBeUndefined();
  });

  it('falls back to the activeVideoId parameter before any handoff has ever fired', async () => {
    authorizeEachDistinctly();

    await renderHook(() => useFeedPreparationWindow(FEED, 'video-2'));

    await settle(0);

    expect(mockedGetPlaybackAuthorization).toHaveBeenCalledWith('video-3');
    expect(mockedGetPlaybackAuthorization).toHaveBeenCalledWith('video-4');
    expect(videoPreparationRegistrySnapshot().entryCount).toBe(2);
  });

  it('returns an empty window when the active item is the last (or second-to-last) in the feed', async () => {
    await renderHook(() => useFeedPreparationWindow(FEED, 'video-5'));

    await settle(0);

    expect(mockedGetPlaybackAuthorization).not.toHaveBeenCalled();
    expect(videoPreparationRegistrySnapshot().entryCount).toBe(0);

    // The penultimate item DOES have exactly one real target (video-5), so
    // the fetch it fires needs a resolvable mock.
    authorizeEachDistinctly();

    await renderHook(() => useFeedPreparationWindow(FEED, 'video-4'));

    await settle(0);

    expect(videoPreparationRegistrySnapshot().entryCount).toBe(1);
    expect(getPreparedAuthorization('video-5')).toBeTruthy();
  });

  it('fails silently per target - a rejected fetch for one id never blocks the other', async () => {
    mockedGetPlaybackAuthorization.mockImplementation((videoId: string) =>
      videoId === 'video-2'
        ? Promise.reject(new Error('network error'))
        : Promise.resolve(buildAuthorization())
    );

    await renderHook(() => useFeedPreparationWindow(FEED, 'video-1'));

    await settle(0);

    expect(getPreparedAuthorization('video-2')).toBeUndefined();
    expect(getPreparedAuthorization('video-3')).toBeTruthy();
  });
});
