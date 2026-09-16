import {
  MAX_SOURCE_BEARING_FEED_PLAYERS,
  currentFeedSourceWindowForTests,
  feedSourceRankFor,
  feedSourceWindowGeneration,
  isFeedSourceAllowed,
  publishFeedSourceWindow,
  resetFeedSourceWindowForTests,
  subscribeFeedSourceWindow,
} from '@/services/playback/feed-source-window';

/**
 * PLAYER-LIFECYCLE-1. The window is the whole retention policy: exactly
 * N-1 / N / N+1 / N+2 may hold a media source, nothing else, and the bound
 * can only narrow (an item outside any feed stays unbounded).
 */

beforeEach(() => {
  resetFeedSourceWindowForTests();
});

describe('feed source window', () => {
  it('is UNBOUNDED for every id before any window has been published', () => {
    expect(feedSourceRankFor('anything')).toBe('UNBOUNDED');
    expect(isFeedSourceAllowed('UNBOUNDED')).toBe(true);
  });

  it('ranks exactly N-1, N, N+1, N+2 and marks everything else OUTSIDE_WINDOW', () => {
    publishFeedSourceWindow({ activeId: 'v3', previousId: 'v2', nextIds: ['v4', 'v5'] });

    expect(feedSourceRankFor('v3')).toBe('ACTIVE');
    expect(feedSourceRankFor('v2')).toBe('PREVIOUS');
    expect(feedSourceRankFor('v4')).toBe('NEXT_1');
    expect(feedSourceRankFor('v5')).toBe('NEXT_2');
    expect(feedSourceRankFor('v1')).toBe('OUTSIDE_WINDOW');
    expect(feedSourceRankFor('v6')).toBe('OUTSIDE_WINDOW');
    expect(isFeedSourceAllowed('OUTSIDE_WINDOW')).toBe(false);
    for (const rank of ['ACTIVE', 'PREVIOUS', 'NEXT_1', 'NEXT_2'] as const) {
      expect(isFeedSourceAllowed(rank)).toBe(true);
    }
  });

  it('never admits more than the two-ahead targets, so the source-bearing bound is four', () => {
    publishFeedSourceWindow({ activeId: 'v1', previousId: null, nextIds: ['v2', 'v3', 'v4'] });

    expect(currentFeedSourceWindowForTests().nextIds).toEqual(['v2', 'v3']);
    expect(feedSourceRankFor('v4')).toBe('OUTSIDE_WINDOW');
    expect(MAX_SOURCE_BEARING_FEED_PLAYERS).toBe(4);
  });

  it('a forward swipe moves the old active to PREVIOUS and the old previous OUTSIDE', () => {
    publishFeedSourceWindow({ activeId: 'v2', previousId: 'v1', nextIds: ['v3', 'v4'] });
    publishFeedSourceWindow({ activeId: 'v3', previousId: 'v2', nextIds: ['v4', 'v5'] });

    expect(feedSourceRankFor('v1')).toBe('OUTSIDE_WINDOW');
    expect(feedSourceRankFor('v2')).toBe('PREVIOUS');
    expect(feedSourceRankFor('v3')).toBe('ACTIVE');
  });

  it('a backward swipe brings a far-behind id back inside as PREVIOUS', () => {
    publishFeedSourceWindow({ activeId: 'v3', previousId: 'v2', nextIds: ['v4', 'v5'] });
    expect(feedSourceRankFor('v1')).toBe('OUTSIDE_WINDOW');

    publishFeedSourceWindow({ activeId: 'v2', previousId: 'v1', nextIds: ['v3', 'v4'] });

    expect(feedSourceRankFor('v1')).toBe('PREVIOUS');
    expect(feedSourceRankFor('v5')).toBe('OUTSIDE_WINDOW');
  });

  it('notifies subscribers only when the window actually changes, bumping the generation each time', () => {
    const listener = jest.fn();

    subscribeFeedSourceWindow(listener);
    publishFeedSourceWindow({ activeId: 'v1', previousId: null, nextIds: ['v2', 'v3'] });
    expect(feedSourceWindowGeneration()).toBe(1);
    expect(listener).toHaveBeenCalledTimes(1);

    // Identical window: a no-op, so a re-render of Home never fans out.
    publishFeedSourceWindow({ activeId: 'v1', previousId: null, nextIds: ['v2', 'v3'] });
    expect(feedSourceWindowGeneration()).toBe(1);
    expect(listener).toHaveBeenCalledTimes(1);

    publishFeedSourceWindow({ activeId: 'v2', previousId: 'v1', nextIds: ['v3', 'v4'] });
    expect(feedSourceWindowGeneration()).toBe(2);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('an unsubscribed listener is not called again', () => {
    const listener = jest.fn();
    const unsubscribe = subscribeFeedSourceWindow(listener);

    unsubscribe();
    publishFeedSourceWindow({ activeId: 'v1', previousId: null, nextIds: [] });

    expect(listener).not.toHaveBeenCalled();
  });

  it('rapid A -> B -> C -> D leaves exactly four source-bearing ranks, pruning every older one', () => {
    const feed = Array.from({ length: 9 }, (_unused, index) => `v${index + 1}`);
    const windowAt = (active: number) => ({
      activeId: feed[active],
      previousId: feed[active - 1] ?? null,
      nextIds: feed.slice(active + 1, active + 3),
    });

    for (const active of [1, 2, 3, 4]) {
      publishFeedSourceWindow(windowAt(active));
    }

    const sourceBearing = feed.filter((id) => isFeedSourceAllowed(feedSourceRankFor(id)));

    expect(sourceBearing).toEqual(['v4', 'v5', 'v6', 'v7']);
    expect(sourceBearing).toHaveLength(MAX_SOURCE_BEARING_FEED_PLAYERS);
  });

  it('a short feed (no previous, fewer than two ahead) still ranks correctly', () => {
    publishFeedSourceWindow({ activeId: 'v1', previousId: null, nextIds: ['v2'] });

    expect(feedSourceRankFor('v1')).toBe('ACTIVE');
    expect(feedSourceRankFor('v2')).toBe('NEXT_1');
    expect(feedSourceRankFor('v3')).toBe('OUTSIDE_WINDOW');
  });
});
