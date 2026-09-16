import { act, render, waitFor } from '@testing-library/react-native';
import { Fragment, type ReactElement } from 'react';
import { View, type ViewToken } from 'react-native';

import HomeScreen from '@/app/(tabs)/index';
import { VideoCatalogProvider } from '@/features/videos/video-catalog-provider';
import { getVideoFeed } from '@/services/videos/video-service';
import { AuthProvider } from '@/stores/auth';
import { EntitlementProvider } from '@/stores/entitlement';
import { LanguageProvider } from '@/stores/language';
import { SeriesProgressProvider } from '@/stores/series-progress';
import { ToastProvider } from '@/stores/toast';
import { VideoInteractionsProvider } from '@/stores/video-interactions';
import type { Video } from '@/types/video';

/**
 * PERF-1 RENDER FANOUT (physical QA, 2026-09-14/15).
 *
 * Measured on device: ~570 ms of dead JS between PLAYBACK_ACTIVE_REQUESTED and
 * the first effect of the resulting commit - which is what delayed the outgoing
 * player's pause() (audible overlap 1.1-2.2 s) and the incoming player's play()
 * (599-681 ms). The cause was fanout: an ownership change re-rendered every
 * mounted cell, because Home minted seven fresh prop identities per cell per
 * render and nothing memoised the result.
 *
 * These cases pin the FANOUT rather than a millisecond number - a timing
 * assertion would be flaky under Jest, while "which cells re-rendered" is
 * exact. Home's prop construction and the `memo` wrapper are both real here;
 * only the item body is stubbed.
 */

const RENDERS = new Map<string, number>();
const mockLastProps = new Map<string, Record<string, unknown>>();

function mockRecordRender(videoId: string, props: Record<string, unknown>) {
  RENDERS.set(videoId, (RENDERS.get(videoId) ?? 0) + 1);
  mockLastProps.set(videoId, props);
}

type FeedListProps = {
  readonly data?: readonly Video[];
  readonly keyExtractor: (item: Video, index: number) => string;
  readonly renderItem: (info: { item: Video; index: number }) => ReactElement | null;
  readonly viewabilityConfigCallbackPairs?: unknown;
  readonly windowSize?: number;
  readonly initialNumToRender?: number;
};

let mockCapturedListProps: FeedListProps | null = null;

// See feed-playback-handoff.test.tsx for why this stands in for FlatList:
// `viewabilityConfigCallbackPairs` is consumed inside VirtualizedList and never
// reaches a host element, so the rendered tree cannot be queried for it.
function mockFeedListStandIn(props: FeedListProps) {
  mockCapturedListProps = props;

  return (
    <View testID="feed-list">
      {(props.data ?? []).map((item, index) => (
        <Fragment key={props.keyExtractor(item, index)}>
          {props.renderItem({ item, index })}
        </Fragment>
      ))}
    </View>
  );
}

jest.mock('react-native', () => {
  const RN = jest.requireActual('react-native');

  return new Proxy(RN, {
    get: (target, property, receiver) =>
      property === 'FlatList' ? mockFeedListStandIn : Reflect.get(target, property, receiver),
  });
});

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), navigate: jest.fn(), back: jest.fn() },
  useIsFocused: () => true,
  useLocalSearchParams: () => ({}),
}));

// PHASE 9 (physical QA, 2026-09-16): Home now reads the tab bar height itself
// (once, hoisted out of every feed cell - see `(tabs)/index.tsx`'s own
// comment), so this mock is required here even though `DramaFeedItem` is
// mocked away entirely below and never touches it.
jest.mock('expo-router/js-tabs', () => ({
  useBottomTabBarHeight: () => 56,
}));

jest.mock('expo-symbols', () => ({ SymbolView: 'SymbolView' }));

jest.mock('@/services/ads/ad-controller', () => ({
  onVideoTransition: jest.fn(),
  recordVideoWatched: jest.fn(),
}));

jest.mock('@/services/analytics/analytics-queue', () => ({ trackEvent: jest.fn() }));
jest.mock('@/services/videos/video-service', () => ({
  getVideoFeed: jest.fn(),
  // The two-ahead preparation hook fetches for mounted neighbours; the item
  // is mocked, so the request simply never resolves.
  getPlaybackAuthorization: jest.fn(() => new Promise(() => {})),
}));

/**
 * The item BODY is stubbed, but everything that decides whether it renders at
 * all - Home's prop construction and the `memo` wrapper Home applies to this
 * very export - is real. That is the whole subject of this file.
 */
jest.mock('@/components/drama-feed-item', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactModule = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text: RNText, View: RNView } = require('react-native');

  return {
    DramaFeedItem: (props: { video: Video; isActive: boolean }) => {
      mockRecordRender(props.video.id, props);

      return ReactModule.createElement(
        RNView,
        { testID: `feed-item-${props.video.id}` },
        ReactModule.createElement(
          RNText,
          { testID: `active-${props.video.id}` },
          String(props.isActive)
        )
      );
    },
  };
});

const FEED = Array.from({ length: 6 }, (_unused, index) => ({
  id: `video-${index + 1}`,
  seriesId: 'series-x',
  storageKey: `processed/ep-${index + 1}.mp4`,
  playbackUrl: `https://media.example.com/ep-${index + 1}.mp4`,
  // Empty on purpose: mirrors the real feed contract, where 40/40 videos carry
  // no thumbnail.
  thumbnailUrl: '',
  title: `Series X - Episode ${index + 1}`,
  episodeNumber: index + 1,
  channelName: 'Channel',
  category: 'CEO',
  sourceLanguage: 'Mandarin',
  hasEmbeddedIndonesianSubtitle: true,
  processingStatus: 'completed',
  caption: 'caption',
  likeCount: 1,
  isSaved: false,
  contentKind: 'drama',
  accessTier: 'free',
})) as unknown as readonly Video[];

const mockedGetVideoFeed = getVideoFeed as jest.MockedFunction<typeof getVideoFeed>;

type ViewabilityPair = {
  readonly viewabilityConfig: { readonly itemVisiblePercentThreshold?: number };
  readonly onViewableItemsChanged: (info: { viewableItems: ViewToken<Video>[] }) => void;
};

function renderFeed() {
  mockedGetVideoFeed.mockResolvedValue(FEED as Video[]);

  return render(
    <LanguageProvider>
      <ToastProvider>
        <AuthProvider>
          <EntitlementProvider>
            <VideoCatalogProvider>
              <VideoInteractionsProvider>
                <SeriesProgressProvider>
                  <HomeScreen />
                </SeriesProgressProvider>
              </VideoInteractionsProvider>
            </VideoCatalogProvider>
          </EntitlementProvider>
        </AuthProvider>
      </ToastProvider>
    </LanguageProvider>
  );
}

function playbackPair(): ViewabilityPair {
  const pairs = mockCapturedListProps?.viewabilityConfigCallbackPairs as
    | readonly ViewabilityPair[]
    | undefined;
  const pair = pairs?.find((entry) => entry.viewabilityConfig.itemVisiblePercentThreshold === 50);

  if (!pair) {
    throw new Error('No 50% playback viewability pair configured');
  }

  return pair;
}

function viewable(videoId: string) {
  const index = FEED.findIndex((video) => video.id === videoId);

  return {
    viewableItems: [
      { item: FEED[index], key: videoId, index, isViewable: true },
    ] as unknown as ViewToken<Video>[],
  };
}

function snapshotCounts() {
  return new Map(RENDERS);
}

/** Renders since a snapshot, as a plain object so failures read clearly. */
function countsSince(baseline: Map<string, number>) {
  const delta: Record<string, number> = {};

  for (const [id, total] of RENDERS) {
    delta[id] = total - (baseline.get(id) ?? 0);
  }

  return delta;
}

beforeEach(() => {
  RENDERS.clear();
  mockLastProps.clear();
  mockCapturedListProps = null;
});

afterEach(() => {
  jest.clearAllMocks();
});

describe('feed render fanout during playback ownership handoff', () => {
  it('re-renders ONLY the items whose own props changed, never every mounted cell', async () => {
    const { getByTestId } = await renderFeed();

    await waitFor(() => {
      expect(getByTestId('feed-item-video-1')).toBeTruthy();
    });

    const baseline = snapshotCounts();

    // Act: the exact transition measured on device - video-1 hands playback to
    // video-2 through the 50% pair.
    await act(async () => {
      playbackPair().onViewableItemsChanged(viewable('video-2'));
    });

    const delta = countsSince(baseline);

    // The two items that genuinely changed must re-render...
    expect(delta['video-1']).toBeGreaterThanOrEqual(1);
    expect(delta['video-2']).toBeGreaterThanOrEqual(1);

    // ...and every other mounted cell must not, however many times Home
    // itself re-rendered. This is the ~570 ms of fanout, stated exactly.
    //
    // PREP-3: video-3 (the new active item's successor) is no longer
    // excluded here. Preparation delivery no longer flows through a
    // Home-constructed prop at all - it publishes directly into the
    // per-video registry, which this mocked `DramaFeedItem` never
    // subscribes to - so video-3 now has exactly as little reason to
    // re-render as video-4/5/6.
    expect(delta['video-3']).toBe(0);
    expect(delta['video-4']).toBe(0);
    expect(delta['video-5']).toBe(0);
    expect(delta['video-6']).toBe(0);
  });

  it('hands every cell referentially stable callbacks and episode context across a handoff', async () => {
    const { getByTestId } = await renderFeed();

    await waitFor(() => {
      expect(getByTestId('feed-item-video-1')).toBeTruthy();
    });

    // The exact props that used to be minted fresh per cell per render. If any
    // regresses to a new identity, memo stops bailing and the fanout returns -
    // so this asserts the CAUSE, not merely the symptom.
    const previouslyUnstable = [
      'onShare',
      'onToggleLike',
      'onToggleSave',
      'onToggleMute',
      'onRecordProgress',
      'nextEpisode',
      'firstFreeEpisodeInSeries',
    ] as const;
    const before = { ...mockLastProps.get('video-5') };

    await act(async () => {
      playbackPair().onViewableItemsChanged(viewable('video-2'));
    });
    await act(async () => {
      playbackPair().onViewableItemsChanged(viewable('video-3'));
    });

    const after = mockLastProps.get('video-5') ?? {};

    for (const prop of previouslyUnstable) {
      // Encoded into the expected value so a failure names the offending prop.
      expect(`${prop}=${Object.is(before[prop], after[prop])}`).toBe(`${prop}=true`);
    }
  });

  it('still re-renders an item when its own playback-relevant prop changes', async () => {
    const { getByTestId } = await renderFeed();

    await waitFor(() => {
      expect(getByTestId('feed-item-video-1')).toBeTruthy();
    });

    expect(getByTestId('active-video-1').props.children).toBe('true');

    const baseline = snapshotCounts();

    await act(async () => {
      playbackPair().onViewableItemsChanged(viewable('video-3'));
    });

    // Memoisation must never cost correctness: the newly active item really did
    // re-render, and the outgoing one really did give up ownership.
    expect(countsSince(baseline)['video-3']).toBeGreaterThanOrEqual(1);
    expect(getByTestId('active-video-3').props.children).toBe('true');
    expect(getByTestId('active-video-1').props.children).toBe('false');
  });

  it('re-renders a cell whose clear-display state changes, for every mounted cell', async () => {
    const { getByTestId } = await renderFeed();

    await waitFor(() => {
      expect(getByTestId('feed-item-video-1')).toBeTruthy();
    });

    const baseline = snapshotCounts();
    const toggle = mockLastProps.get('video-1')?.onToggleClearDisplay as
      | ((next: boolean) => void)
      | undefined;

    expect(toggle).toBeTruthy();

    await act(async () => {
      toggle?.(true);
    });

    // Clear display is a feed-wide prop, so unlike an ownership change EVERY
    // cell legitimately re-renders. Memo must not suppress that.
    const delta = countsSince(baseline);

    for (const id of ['video-1', 'video-2', 'video-4', 'video-6']) {
      expect(`${id}=${delta[id] >= 1}`).toBe(`${id}=true`);
    }
    expect(mockLastProps.get('video-4')?.isClearDisplay).toBe(true);
  });

  it('HLS-STARTUP-1: keeps the two-ahead target (N+2) mounted - windowSize is 5, not 3', async () => {
    const { getByTestId } = await renderFeed();

    await waitFor(() => {
      expect(getByTestId('feed-item-video-1')).toBeTruthy();
    });

    // Measured on device (2026-09-15): with windowSize={3} the N+2 target
    // had a mounted DramaFeedItem - hence a player able to receive its
    // prepared source - at publish time in only 4 of 26 transitions deeper
    // than the initial batch; with 5 it was mounted in 30 of 30. Two-ahead
    // preparation is pointless for an unmounted N+2, so this is part of the
    // preparation contract, not a tuning knob.
    expect(mockCapturedListProps?.windowSize).toBe(5);
  });

  it('PLAYER-LIFECYCLE-1: renders an initial batch of exactly 3 (active + N+1 + N+2), which FlatList retains forever', async () => {
    const { getByTestId } = await renderFeed();

    await waitFor(() => {
      expect(getByTestId('feed-item-video-1')).toBeTruthy();
    });

    // VirtualizedList re-adds `_initialRenderRegion` to every render mask
    // ("retained as part of the scroll-to-top optimization"), so whatever
    // this batch is stays mounted for the life of the list. The default of
    // 10 kept ten full-screen players alive; measured on device the memory
    // plateaued only once the batch was cut to the three items cold start
    // actually needs.
    expect(mockCapturedListProps?.initialNumToRender).toBe(3);
  });

  it('PREP-3: never routes a prefetchedAuthorization prop through Home - delivery is direct via the registry', async () => {
    const { getByTestId } = await renderFeed();

    await waitFor(() => {
      expect(getByTestId('feed-item-video-1')).toBeTruthy();
    });

    await act(async () => {
      playbackPair().onViewableItemsChanged(viewable('video-2'));
    });

    // Home used to construct a `prefetchedAuthorization` prop per cell from
    // its own `preparedByVideoId` state - exactly the Home-render-gated path
    // PREP-3 removes (see `video-preparation-registry.ts`'s doc comment for
    // the measured cost). Preparation now publishes directly into the
    // registry; a mounted `DramaFeedItem` subscribes to its OWN id there, not
    // through any prop Home hands it. If this prop reappears on ANY cell, the
    // direct-delivery architecture has regressed back to prop propagation.
    for (const props of mockLastProps.values()) {
      expect(props).not.toHaveProperty('prefetchedAuthorization');
    }
  });
});
