import { act, render, waitFor } from '@testing-library/react-native';
import { Fragment, type ReactElement } from 'react';
import { View, type ViewToken } from 'react-native';

import HomeScreen from '@/app/(tabs)/index';
import { VideoCatalogProvider } from '@/features/videos/video-catalog-provider';
import { onVideoTransition } from '@/services/ads/ad-controller';
import { trackEvent } from '@/services/analytics/analytics-queue';
import { getVideoFeed } from '@/services/videos/video-service';
import { AuthProvider } from '@/stores/auth';
import { EntitlementProvider } from '@/stores/entitlement';
import { LanguageProvider } from '@/stores/language';
import { SeriesProgressProvider } from '@/stores/series-progress';
import { ToastProvider } from '@/stores/toast';
import { VideoInteractionsProvider } from '@/stores/video-interactions';
import type { Video } from '@/types/video';

/**
 * PLAYBACK OWNERSHIP HANDOFF (physical QA, 2026-09-14).
 *
 * The defect: a single 80% viewability threshold decided BOTH "this episode
 * is what the viewer is watching" (analytics, ad pacing, resume position)
 * AND "this episode owns the one player". The second question has a much
 * earlier honest answer than the first, and being forced to share the first
 * one's threshold is what kept the OUTGOING episode owning the player -
 * audible - across the whole 0-80% of a swipe, over an incoming card that
 * was already most of the screen.
 *
 * Everything below asserts the SPLIT: playback moves at the majority point,
 * and the 80% analytics contract is untouched by that move. The reported
 * numbers are what is most at risk from a fix like this, so they are what
 * most of these cases are about.
 */

type FeedListProps = {
  readonly data?: readonly Video[];
  readonly keyExtractor: (item: Video, index: number) => string;
  readonly renderItem: (info: { item: Video; index: number }) => ReactElement | null;
  readonly viewabilityConfigCallbackPairs?: unknown;
  readonly onViewableItemsChanged?: unknown;
  readonly viewabilityConfig?: unknown;
};

// `mock`-prefixed because jest hoists the factory below above both of these,
// and only allows out-of-scope access to names in that namespace.
let mockCapturedListProps: FeedListProps | null = null;

// A FUNCTION DECLARATION, not a const: the factory below runs while this
// module is first required, which is before any `const` on this line would
// have left its temporal dead zone. Declared out here rather than inside the
// factory so it can be typed at all - babel-plugin-jest-hoist rejects every
// out-of-scope identifier inside a factory, parameter names in type
// annotations included.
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

/**
 * `react-native`, with ONE component replaced: a FlatList stand-in that
 * records the props the screen hands it and renders every row.
 *
 * A Proxy rather than `{ ...RN, FlatList }`: spreading react-native's module
 * object evaluates every lazy getter on it, which pulls in native modules
 * this suite has no reason to load. Everything except `FlatList` is the real
 * export, reached on demand.
 *
 * Why mock at all: `viewabilityConfigCallbackPairs` is consumed inside
 * VirtualizedList and never reaches a host element, so the rendered tree
 * cannot be queried for it. The wiring - WHICH threshold drives playback -
 * is the entire subject of this file, so it has to be observed directly
 * rather than inferred.
 */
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

jest.mock('@/services/videos/video-service', () => ({ getVideoFeed: jest.fn() }));

// The player itself is covered by `components/__tests__/drama-feed-item.test.tsx`.
// Here the only thing an item has to report is the one this screen decides
// for it: whether it is the episode that owns playback.
jest.mock('@/components/drama-feed-item', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactModule = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text: RNText, View: RNView } = require('react-native');

  return {
    DramaFeedItem: ({ video, isActive }: { video: Video; isActive: boolean }) =>
      ReactModule.createElement(
        RNView,
        { testID: `feed-item-${video.id}` },
        ReactModule.createElement(
          RNText,
          { testID: `active-${video.id}` },
          isActive ? 'active' : 'inactive'
        )
      ),
  };
});

const FEED = Array.from({ length: 4 }, (_unused, index) => ({
  id: `video-${index + 1}`,
  seriesId: 'series-x',
  storageKey: `processed/ep-${index + 1}.mp4`,
  playbackUrl: `https://media.example.com/ep-${index + 1}.mp4`,
  thumbnailUrl: `https://cdn.example.com/ep-${index + 1}.jpg`,
  title: 'Series X',
  episodeNumber: index + 1,
  channelName: 'Channel',
  category: 'CEO',
  sourceLanguage: 'Mandarin',
  hasEmbeddedIndonesianSubtitle: true,
  processingStatus: 'ready',
  caption: 'caption',
  likeCount: 1,
  contentKind: 'drama',
  accessTier: 'free',
})) as unknown as readonly Video[];

const mockedGetVideoFeed = getVideoFeed as jest.MockedFunction<typeof getVideoFeed>;
const mockedTrackEvent = trackEvent as jest.MockedFunction<typeof trackEvent>;
const mockedOnVideoTransition = onVideoTransition as jest.MockedFunction<typeof onVideoTransition>;

type ViewabilityPair = {
  readonly viewabilityConfig: { readonly itemVisiblePercentThreshold?: number };
  readonly onViewableItemsChanged: (info: { viewableItems: ViewToken<Video>[] }) => void;
};

function renderFeed() {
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

/** The pairs the list was actually handed on its most recent render. */
function currentViewabilityPairs(): readonly ViewabilityPair[] {
  const pairs = mockCapturedListProps?.viewabilityConfigCallbackPairs;

  if (!Array.isArray(pairs)) {
    throw new Error('The feed list was not given viewabilityConfigCallbackPairs');
  }

  return pairs as readonly ViewabilityPair[];
}

/** The pair at a given threshold - looked up by threshold, never by index. */
function pairAtThreshold(threshold: number): ViewabilityPair {
  const pair = currentViewabilityPairs().find(
    (candidate) => candidate.viewabilityConfig.itemVisiblePercentThreshold === threshold
  );

  if (!pair) {
    throw new Error(`No viewability pair configured at ${threshold}%`);
  }

  return pair;
}

/** The viewability payload for "this one episode is the viewable one". */
function viewable(videoId: string) {
  const index = FEED.findIndex((video) => video.id === videoId);

  return {
    viewableItems: [
      { item: FEED[index], key: videoId, index, isViewable: true },
    ] as unknown as ViewToken<Video>[],
  };
}

function videoPlayEvents() {
  return mockedTrackEvent.mock.calls.filter(([eventName]) => eventName === 'video_play');
}

beforeEach(() => {
  mockCapturedListProps = null;
  mockedGetVideoFeed.mockResolvedValue(FEED as Video[]);
});

afterEach(() => {
  jest.clearAllMocks();
});

describe('feed playback ownership handoff', () => {
  it('configures playback and analytics as two independent viewability thresholds', async () => {
    const { getByTestId } = await renderFeed();

    await waitFor(() => {
      expect(getByTestId('feed-item-video-1')).toBeTruthy();
    });

    // The analytics threshold is the one thing this fix must not move.
    expect(pairAtThreshold(80)).toBeTruthy();
    // And playback gets an earlier one of its own.
    expect(pairAtThreshold(50)).toBeTruthy();
    expect(currentViewabilityPairs()).toHaveLength(2);

    // VirtualizedList throws outright if the single-callback props are
    // supplied alongside the pairs, so their absence is load-bearing.
    expect(mockCapturedListProps?.onViewableItemsChanged).toBeUndefined();
    expect(mockCapturedListProps?.viewabilityConfig).toBeUndefined();
  });

  it('hands the player to the next episode at the 50% pair, before analytics sees it', async () => {
    const { getByTestId } = await renderFeed();

    await waitFor(() => {
      expect(getByTestId('feed-item-video-1')).toBeTruthy();
    });

    expect(getByTestId('active-video-1').props.children).toBe('active');

    // Act: mid-swipe. Episode 2 is the majority of the screen, but nowhere
    // near the 80% the analytics pair waits for - so ONLY the playback pair
    // has fired.
    const playbackPair = pairAtThreshold(50);

    await act(async () => {
      playbackPair.onViewableItemsChanged(viewable('video-2'));
    });

    // Assert: the player has already moved. This is the whole fix - before
    // it, episode 1 stayed active (and audible) for the rest of the swipe.
    expect(getByTestId('active-video-2').props.children).toBe('active');
    expect(getByTestId('active-video-1').props.children).toBe('inactive');
  });

  it('never reports a play or an ad transition from the 50% pair', async () => {
    const { getByTestId } = await renderFeed();

    await waitFor(() => {
      expect(getByTestId('feed-item-video-1')).toBeTruthy();
    });

    const playbackPair = pairAtThreshold(50);

    mockedTrackEvent.mockClear();
    mockedOnVideoTransition.mockClear();

    // Act: a swipe that crosses 50% and is then abandoned - the case that
    // would corrupt every counter if playback and analytics shared a pair.
    await act(async () => {
      playbackPair.onViewableItemsChanged(viewable('video-2'));
      playbackPair.onViewableItemsChanged(viewable('video-1'));
    });

    // Assert: the viewer is credited with watching nothing new, and the
    // interstitial counter has not advanced.
    expect(videoPlayEvents()).toHaveLength(0);
    expect(mockedOnVideoTransition).not.toHaveBeenCalled();
  });

  it('still reports video_play and an ad transition at the unchanged 80% pair', async () => {
    const { getByTestId } = await renderFeed();

    await waitFor(() => {
      expect(getByTestId('feed-item-video-1')).toBeTruthy();
    });

    const analyticsPair = pairAtThreshold(80);

    // The first activation is deliberately not a "transition" (app opened on
    // episode 1), so it is established here and then cleared.
    await act(async () => {
      analyticsPair.onViewableItemsChanged(viewable('video-1'));
    });

    mockedTrackEvent.mockClear();
    mockedOnVideoTransition.mockClear();

    // Act: the swipe completes.
    await act(async () => {
      analyticsPair.onViewableItemsChanged(viewable('video-2'));
    });

    // Assert: exactly the behaviour the single 80% callback had.
    expect(videoPlayEvents()).toEqual([
      ['video_play', { videoId: 'video-2', seriesId: 'series-x', episodeNumber: 2 }],
    ]);
    expect(mockedOnVideoTransition).toHaveBeenCalledTimes(1);
  });

  it('keeps the pair array identity stable, which VirtualizedList requires', async () => {
    const { getByTestId } = await renderFeed();

    await waitFor(() => {
      expect(getByTestId('feed-item-video-1')).toBeTruthy();
    });

    const pairsAtMount = currentViewabilityPairs();

    // Act: a re-render driven by the very state these callbacks set.
    await act(async () => {
      pairAtThreshold(50).onViewableItemsChanged(viewable('video-3'));
    });

    // Assert: the same array object, not merely an equal one - swapping it
    // is what makes VirtualizedList throw "not supported on the fly".
    expect(currentViewabilityPairs()).toBe(pairsAtMount);
  });
});
