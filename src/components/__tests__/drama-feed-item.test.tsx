import { render, fireEvent, act } from '@testing-library/react-native';
import { router } from 'expo-router';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { Platform } from 'react-native';

import { DramaFeedItem } from '@/components/drama-feed-item';
import type { Episode } from '@/types/series';
import type { Video } from '@/types/video';

function renderFeedItem(ui: ReactElement) {
  return render(ui);
}

// Models the real hook's contract: returns the default until the player
// emits the named event, then returns the emitted payload. Tests trigger
// emissions through the mock player's __emit helper (see the expo-video
// mock below), which is how "the native side confirmed the change" is
// simulated - e.g. proving the sheet's selected speed pill tracks the
// player's actual playbackRate event rather than an optimistic copy.
jest.mock('expo', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactModule = require('react');

  return {
    useEvent: jest.fn((player: unknown, eventName: string, defaultValue: unknown) => {
      const [payload, setPayload] = ReactModule.useState(defaultValue);

      ReactModule.useEffect(() => {
        const listenerHost = player as {
          __addMockListener?: (event: string, listener: (value: unknown) => void) => () => void;
        } | null;

        return listenerHost?.__addMockListener?.(eventName, setPayload);
      }, [player, eventName]);

      return payload;
    }),
  };
});

jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
}));

// expo-router/js-tabs pulls in expo-router's full Tabs implementation
// (native-tabs, splash, router-store, ...) which needs native modules
// unavailable under Jest. DramaFeedItem only needs the one hook it
// exports, so stub that directly with a fixed value.
jest.mock('expo-router/js-tabs', () => ({
  useBottomTabBarHeight: jest.fn(() => 56),
}));

jest.mock('expo-screen-orientation', () => ({
  OrientationLock: { PORTRAIT_UP: 'PORTRAIT_UP', LANDSCAPE: 'LANDSCAPE' },
  lockAsync: jest.fn(() => Promise.resolve()),
}));

jest.mock('expo-symbols', () => ({
  SymbolView: 'SymbolView',
}));

// The component reads the top safe-area inset to place the overflow button
// below the notch/status bar; the library's official jest mock supplies
// zero insets, which is all these layout-independent tests need.
jest.mock('react-native-safe-area-context', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('react-native-safe-area-context/jest/mock').default
);

// Phase 10, work unit 10-M2: the player now attaches an access token to the
// video source's headers (see drama-feed-item.tsx), and the "next episode"
// premium gate now also consults `useEntitlement()`. Both are mocked here
// rather than exercised for real, matching how this file already mocks
// every other cross-cutting dependency (auth/store wiring is not this
// component's own concern to re-test).
jest.mock('@/services/auth/token-store', () => ({
  getTokens: jest.fn(() => ({ accessToken: 'test-access-token', refreshToken: 'test-refresh' })),
}));

// Phase 11 (11-M3/11-M4): the component now emits analytics events; the
// real queue schedules flush timers and hits the network, so it is mocked
// like every other cross-cutting dependency in this file.
jest.mock('@/services/analytics/analytics-queue', () => ({
  trackEvent: jest.fn(),
}));

const mockUseEntitlement = jest.fn();

jest.mock('@/stores/entitlement', () => ({
  useEntitlement: () => mockUseEntitlement(),
}));

// Captured by the VideoView mock below so tests can trigger
// onFullscreenEnter/onFullscreenExit directly, and assert on the imperative
// exitFullscreen() call the component's unmount cleanup makes.
let mockLatestVideoViewProps: {
  onFullscreenEnter?: () => void;
  onFullscreenExit?: () => void;
} = {};
const mockEnterFullscreen = jest.fn(() => Promise.resolve());
const mockExitFullscreen = jest.fn(() => Promise.resolve());

type MockVideoPlayer = {
  loop: boolean;
  muted: boolean;
  playing: boolean;
  playbackRate: number;
  play: jest.Mock;
  pause: jest.Mock;
  replaceAsync: jest.Mock;
  __addMockListener: (event: string, listener: (value: unknown) => void) => () => void;
  __emit: (event: string, payload: unknown) => void;
};

jest.mock('expo-video', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactModule = require('react');

  return {
    // Mirrors the real hook's key contract: ONE stable player instance per
    // component mount, regardless of how many times the component
    // re-renders. The chrome-toggle/source-identity regression tests below
    // rely on this fidelity - a per-render instance would make "the player
    // was never recreated" impossible to assert.
    useVideoPlayer: jest.fn((_source: unknown, configure?: (player: unknown) => void) => {
      const playerRef = ReactModule.useRef(null);

      if (!playerRef.current) {
        const listeners = new Map<string, Set<(value: unknown) => void>>();
        const player = {
          loop: false,
          muted: false,
          playing: false,
          playbackRate: 1,
          play: jest.fn(),
          pause: jest.fn(),
          replaceAsync: jest.fn(() => Promise.resolve()),
          __addMockListener: (event: string, listener: (value: unknown) => void) => {
            const eventListeners = listeners.get(event) ?? new Set();

            eventListeners.add(listener);
            listeners.set(event, eventListeners);

            return () => {
              eventListeners.delete(listener);
            };
          },
          __emit: (event: string, payload: unknown) => {
            listeners.get(event)?.forEach((listener) => listener(payload));
          },
        };
        configure?.(player);
        playerRef.current = player;
      }

      return playerRef.current;
    }),
    VideoView: ReactModule.forwardRef(
      (
        props: { onFullscreenEnter?: () => void; onFullscreenExit?: () => void },
        ref: unknown
      ) => {
        mockLatestVideoViewProps = props;
        ReactModule.useImperativeHandle(ref, () => ({
          enterFullscreen: mockEnterFullscreen,
          exitFullscreen: mockExitFullscreen,
        }));
        return null;
      }
    ),
  };
});

// PremiumPreviewModal is already covered by its own unit tests; the real
// react-native Modal it renders is unnecessary noise here.
jest.mock('@/components/premium-preview-modal', () => {
  // require() is necessary here: jest hoists jest.mock() factories above
  // ES imports, so a top-level import would be accessed before initialization.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ReactModule = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text: RNText } = require('react-native');

  return {
    PremiumPreviewModal: ({
      visible,
      onDismiss,
      onGoToFreeEpisode,
    }: {
      visible: boolean;
      onDismiss: () => void;
      onGoToFreeEpisode?: () => void;
    }) => {
      if (!visible) {
        return null;
      }

      return ReactModule.createElement(
        ReactModule.Fragment,
        null,
        ReactModule.createElement(RNText, null, 'Episode ini termasuk konten premium.'),
        ReactModule.createElement(RNText, { onPress: onDismiss }, 'Segera Hadir'),
        onGoToFreeEpisode
          ? ReactModule.createElement(RNText, { onPress: onGoToFreeEpisode }, 'Kembali ke Episode Gratis')
          : null
      );
    },
  };
});

function buildVideo(overrides: Partial<Video> = {}): Video {
  return {
    id: 'video-1',
    seriesId: 'series-ceo-dingin',
    storageKey: 'key',
    playbackUrl: 'https://media.example.com/video-1.mp4',
    thumbnailUrl: 'https://cdn.example.com/video-1.jpg',
    title: 'Kontrak Cinta CEO Dingin',
    episodeNumber: 1,
    channelName: 'Mandarin Drama ID',
    category: 'CEO',
    sourceLanguage: 'Mandarin',
    hasEmbeddedIndonesianSubtitle: true,
    processingStatus: 'completed',
    caption: 'Pertemuan pertama yang mengubah hidup Lin Yue.',
    likeCount: 12800,
    isSaved: false,
    ...overrides,
  };
}

function buildEpisode(overrides: Partial<Episode> = {}): Episode {
  return {
    videoId: 'video-2',
    seriesId: 'series-ceo-dingin',
    episodeNumber: 2,
    title: 'Kontrak Cinta CEO Dingin - Episode 2',
    thumbnailUrl: 'https://cdn.example.com/video-2.jpg',
    playbackUrl: 'https://media.example.com/video-2.mp4',
    accessType: 'free',
    isAvailable: true,
    hasEmbeddedIndonesianSubtitle: true,
    ...overrides,
  };
}

const baseProps = {
  height: 800,
  isActive: true,
  isScreenFocused: true,
  isLiked: false,
  isSaved: false,
  isMuted: false,
  isChromeVisible: true,
  likeCount: 12800,
  onShare: jest.fn(),
  onToggleLike: jest.fn(),
  onToggleSave: jest.fn(),
  onToggleMute: jest.fn(),
  onToggleChrome: jest.fn(),
};

function getStablePlayer(): MockVideoPlayer {
  const { useVideoPlayer } = jest.requireMock<typeof import('expo-video')>('expo-video');

  return (useVideoPlayer as jest.Mock).mock.results.at(-1)?.value as MockVideoPlayer;
}

/**
 * Owns isChromeVisible the way HomeScreen does (single lifted state, one
 * toggle callback shared by the tap surface AND the sheet's Immersive
 * switch), so tests can exercise the full hide -> restore cycle through
 * real presses instead of prop rewiring.
 */
function ChromeStateHarness({
  video,
  initialChromeVisible = true,
  isActive = true,
}: {
  video: Video;
  initialChromeVisible?: boolean;
  isActive?: boolean;
}) {
  const [isChromeVisible, setIsChromeVisible] = useState(initialChromeVisible);

  return (
    <DramaFeedItem
      {...baseProps}
      isActive={isActive}
      isChromeVisible={isChromeVisible}
      onToggleChrome={() => setIsChromeVisible((current) => !current)}
      video={video}
    />
  );
}

describe('DramaFeedItem', () => {
  beforeEach(() => {
    mockUseEntitlement.mockReturnValue({ isPremium: false, refresh: jest.fn() });
  });

  it('clamps title to 2 lines and caption to 1 line by default', async () => {
    const video = buildVideo();
    const { getByText } = await renderFeedItem(<DramaFeedItem video={video} {...baseProps} />);

    expect(getByText(video.title).props.numberOfLines).toBe(2);
    expect(getByText(video.caption).props.numberOfLines).toBe(1);
  });

  it('expands a long caption when "Lebih banyak" is pressed', async () => {
    const longCaption =
      'Sebuah rahasia besar terungkap ketika keluarga itu kembali ke kampung halaman setelah bertahun-tahun pergi.';
    const video = buildVideo({ caption: longCaption });
    const { getByText, queryByText } = await renderFeedItem(
      <DramaFeedItem video={video} {...baseProps} />
    );

    expect(getByText('Lebih banyak')).toBeTruthy();

    await fireEvent.press(getByText('Lebih banyak'));

    expect(queryByText('Lebih banyak')).toBeNull();
    expect(getByText('Lebih sedikit')).toBeTruthy();
  });

  it('caps an expanded caption to a maximum number of lines', async () => {
    const longCaption =
      'Sebuah rahasia besar terungkap ketika keluarga itu kembali ke kampung halaman setelah bertahun-tahun pergi.';
    const video = buildVideo({ caption: longCaption });
    const { getByText } = await renderFeedItem(<DramaFeedItem video={video} {...baseProps} />);

    await fireEvent.press(getByText('Lebih banyak'));

    expect(getByText(longCaption, { exact: false }).props.numberOfLines).toBe(6);
  });

  it('calls the provided handlers when Like, Save, and Share are pressed', async () => {
    const video = buildVideo();
    const onToggleLike = jest.fn();
    const onToggleSave = jest.fn();
    const onShare = jest.fn();
    const { getByLabelText } = await renderFeedItem(
      <DramaFeedItem
        video={video}
        {...baseProps}
        onShare={onShare}
        onToggleLike={onToggleLike}
        onToggleSave={onToggleSave}
      />
    );

    await fireEvent.press(getByLabelText('Like'));
    await fireEvent.press(getByLabelText('Save'));
    await fireEvent.press(getByLabelText('Share'));

    expect(onToggleLike).toHaveBeenCalledTimes(1);
    expect(onToggleSave).toHaveBeenCalledTimes(1);
    expect(onShare).toHaveBeenCalledTimes(1);
  });

  it('labels the sound control "Mute" when audible and calls onToggleMute when pressed', async () => {
    const video = buildVideo();
    const onToggleMute = jest.fn();
    const { getByLabelText } = await renderFeedItem(
      <DramaFeedItem video={video} {...baseProps} isMuted={false} onToggleMute={onToggleMute} />
    );

    const muteButton = getByLabelText('Mute');

    await fireEvent.press(muteButton);

    expect(onToggleMute).toHaveBeenCalledTimes(1);
  });

  it('labels the sound control "Unmute" when muted', async () => {
    const video = buildVideo();
    const { getByLabelText } = await renderFeedItem(
      <DramaFeedItem video={video} {...baseProps} isMuted={true} />
    );

    expect(getByLabelText('Unmute')).toBeTruthy();
  });

  it('syncs the player mute state to the isMuted prop', async () => {
    const { useVideoPlayer } = jest.requireMock<typeof import('expo-video')>('expo-video');
    const video = buildVideo();

    await renderFeedItem(<DramaFeedItem video={video} {...baseProps} isMuted={true} />);

    const createdPlayer = (useVideoPlayer as jest.Mock).mock.results.at(-1)?.value as {
      muted: boolean;
    };

    expect(createdPlayer.muted).toBe(true);
  });

  it('attaches the current access token as an Authorization header on the video source (Phase 10, work unit 10-M2)', async () => {
    const { useVideoPlayer } = jest.requireMock<typeof import('expo-video')>('expo-video');
    const video = buildVideo({ playbackUrl: 'https://media.example.com/video-1.mp4' });

    await renderFeedItem(<DramaFeedItem video={video} {...baseProps} />);

    const lastSource = (useVideoPlayer as jest.Mock).mock.calls.at(-1)?.[0] as {
      uri: string;
      headers: Record<string, string>;
    };

    // Reverting drama-feed-item.tsx to pass a bare `video.playbackUrl`
    // string here (dropping the auth header) would fail this assertion —
    // the backend now requires Authorization on every stream request, so
    // this is the regression test for "all playback silently breaks."
    expect(lastSource).toEqual({
      uri: 'https://media.example.com/video-1.mp4',
      headers: { Authorization: 'Bearer test-access-token' },
    });
  });

  it('shows the existing "Video unavailable" error state (not a crash or stuck player) when logged out with no access token', async () => {
    const { getTokens } = jest.requireMock<typeof import('@/services/auth/token-store')>(
      '@/services/auth/token-store'
    );
    (getTokens as jest.Mock).mockReturnValueOnce(null);

    const video = buildVideo();
    const { getByText } = await renderFeedItem(<DramaFeedItem video={video} {...baseProps} />);

    expect(getByText('Video unavailable')).toBeTruthy();
  });

  it('pressing the sound control does not trigger Like, Save, or navigation', async () => {
    const video = buildVideo();
    const onToggleLike = jest.fn();
    const onToggleSave = jest.fn();
    const { getByLabelText } = await renderFeedItem(
      <DramaFeedItem
        video={video}
        {...baseProps}
        onToggleLike={onToggleLike}
        onToggleSave={onToggleSave}
      />
    );

    await fireEvent.press(getByLabelText('Mute'));

    expect(onToggleLike).not.toHaveBeenCalled();
    expect(onToggleSave).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('navigates to the free next episode when Episode Berikutnya is pressed', async () => {
    const video = buildVideo();
    const nextEpisode = buildEpisode({ accessType: 'free', videoId: 'video-2' });
    const { getByText } = await renderFeedItem(
      <DramaFeedItem video={video} {...baseProps} nextEpisode={nextEpisode} />
    );

    await fireEvent.press(getByText('Episode Berikutnya'));

    expect(router.push).toHaveBeenCalledWith({
      pathname: '/',
      params: { videoId: 'video-2' },
    });
  });

  it('opens the premium modal instead of navigating for a premium next episode', async () => {
    const video = buildVideo();
    const nextEpisode = buildEpisode({ accessType: 'premium', videoId: 'video-6' });
    const { getByText } = await renderFeedItem(
      <DramaFeedItem video={video} {...baseProps} nextEpisode={nextEpisode} />
    );

    await fireEvent.press(getByText('Episode Berikutnya'));

    expect(router.push).not.toHaveBeenCalled();
    expect(getByText('Episode ini termasuk konten premium.')).toBeTruthy();
  });

  it('emits a premium_gate_hit analytics event when the premium modal blocks navigation (Phase 11)', async () => {
    const { trackEvent } = jest.requireMock<
      typeof import('@/services/analytics/analytics-queue')
    >('@/services/analytics/analytics-queue');
    const video = buildVideo();
    const nextEpisode = buildEpisode({ accessType: 'premium', videoId: 'video-6' });
    const { getByText } = await renderFeedItem(
      <DramaFeedItem video={video} {...baseProps} nextEpisode={nextEpisode} />
    );

    await fireEvent.press(getByText('Episode Berikutnya'));

    expect(trackEvent).toHaveBeenCalledWith('premium_gate_hit', {
      videoId: 'video-6',
      seriesId: nextEpisode.seriesId,
      episodeNumber: nextEpisode.episodeNumber,
      source: 'feed-next-episode',
    });
  });

  it('emits an episode_navigate analytics event when navigating to a free next episode (Phase 11)', async () => {
    const { trackEvent } = jest.requireMock<
      typeof import('@/services/analytics/analytics-queue')
    >('@/services/analytics/analytics-queue');
    const video = buildVideo();
    const nextEpisode = buildEpisode({ accessType: 'free', videoId: 'video-2' });
    const { getByText } = await renderFeedItem(
      <DramaFeedItem video={video} {...baseProps} nextEpisode={nextEpisode} />
    );

    await fireEvent.press(getByText('Episode Berikutnya'));

    expect(trackEvent).toHaveBeenCalledWith('episode_navigate', {
      videoId: 'video-2',
      seriesId: nextEpisode.seriesId,
      episodeNumber: nextEpisode.episodeNumber,
      source: 'feed-next-episode',
    });
  });

  it('navigates directly to a premium next episode for an entitled user, without the modal (Phase 10)', async () => {
    mockUseEntitlement.mockReturnValue({ isPremium: true, refresh: jest.fn() });
    const video = buildVideo();
    const nextEpisode = buildEpisode({ accessType: 'premium', videoId: 'video-6' });
    const { getByText, queryByText } = await renderFeedItem(
      <DramaFeedItem video={video} {...baseProps} nextEpisode={nextEpisode} />
    );

    await fireEvent.press(getByText('Episode Berikutnya'));

    expect(queryByText('Episode ini termasuk konten premium.')).toBeNull();
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/',
      params: { videoId: 'video-6' },
    });
  });

  it('offers Fullscreen inside the playback-settings sheet for a horizontal video', async () => {
    const video = buildVideo({ width: 1280, height: 720 });
    const { getByLabelText, getByText } = await renderFeedItem(
      <DramaFeedItem video={video} {...baseProps} />
    );

    await fireEvent.press(getByLabelText('Playback settings'));

    expect(getByText('Fullscreen')).toBeTruthy();
  });

  it('does not offer Fullscreen in the sheet for a vertical video', async () => {
    const video = buildVideo({ width: 720, height: 1280 });
    const { getByLabelText, queryByText } = await renderFeedItem(
      <DramaFeedItem video={video} {...baseProps} />
    );

    await fireEvent.press(getByLabelText('Playback settings'));

    expect(queryByText('Fullscreen')).toBeNull();
  });

  it('locks landscape orientation when entering native fullscreen', async () => {
    const { lockAsync, OrientationLock } =
      jest.requireMock<typeof import('expo-screen-orientation')>('expo-screen-orientation');
    const video = buildVideo({ width: 1280, height: 720 });
    await renderFeedItem(<DramaFeedItem video={video} {...baseProps} />);

    mockLatestVideoViewProps.onFullscreenEnter?.();

    expect(lockAsync).toHaveBeenCalledWith(OrientationLock.LANDSCAPE);
  });

  it('restores portrait orientation when exiting native fullscreen', async () => {
    const { lockAsync, OrientationLock } =
      jest.requireMock<typeof import('expo-screen-orientation')>('expo-screen-orientation');
    const video = buildVideo({ width: 1280, height: 720 });
    await renderFeedItem(<DramaFeedItem video={video} {...baseProps} />);

    mockLatestVideoViewProps.onFullscreenEnter?.();
    mockLatestVideoViewProps.onFullscreenExit?.();

    expect(lockAsync).toHaveBeenLastCalledWith(OrientationLock.PORTRAIT_UP);
  });

  it('exits fullscreen and restores portrait orientation on unmount while still fullscreen', async () => {
    const { lockAsync, OrientationLock } =
      jest.requireMock<typeof import('expo-screen-orientation')>('expo-screen-orientation');
    const video = buildVideo({ width: 1280, height: 720 });
    const { unmount } = await renderFeedItem(<DramaFeedItem video={video} {...baseProps} />);

    await act(async () => {
      mockLatestVideoViewProps.onFullscreenEnter?.();
    });
    await act(async () => {
      unmount();
    });

    expect(mockExitFullscreen).toHaveBeenCalledTimes(1);
    expect(lockAsync).toHaveBeenLastCalledWith(OrientationLock.PORTRAIT_UP);
  });

  it('does not touch fullscreen or orientation on unmount when never entered fullscreen', async () => {
    const video = buildVideo({ width: 1280, height: 720 });
    const { unmount } = await renderFeedItem(<DramaFeedItem video={video} {...baseProps} />);

    unmount();

    expect(mockExitFullscreen).not.toHaveBeenCalled();
  });

  it('skips the orientation lock call on web without an unhandled rejection', async () => {
    const originalOS = Platform.OS;
    Platform.OS = 'web';

    const { lockAsync } =
      jest.requireMock<typeof import('expo-screen-orientation')>('expo-screen-orientation');
    (lockAsync as jest.Mock).mockClear();

    const unhandledRejectionSpy = jest.fn();
    process.on('unhandledRejection', unhandledRejectionSpy);

    try {
      const video = buildVideo({ width: 1280, height: 720 });
      await renderFeedItem(<DramaFeedItem video={video} {...baseProps} />);

      mockLatestVideoViewProps.onFullscreenEnter?.();
      mockLatestVideoViewProps.onFullscreenExit?.();

      // Give any (incorrectly) unhandled promise rejection a microtask/tick
      // to surface before asserting.
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(lockAsync).not.toHaveBeenCalled();
      expect(unhandledRejectionSpy).not.toHaveBeenCalled();
    } finally {
      process.removeListener('unhandledRejection', unhandledRejectionSpy);
      Platform.OS = originalOS;
    }
  });

  describe('immersive / clean display (chrome toggle)', () => {
    it('renders the vertical three-dot kebab as the overflow trigger', async () => {
      const video = buildVideo();
      const { getByLabelText, getByTestId } = await renderFeedItem(
        <DramaFeedItem video={video} {...baseProps} />
      );

      expect(getByLabelText('Playback settings')).toBeTruthy();

      // Drawn as a COLUMN of three dots (kebab), never a horizontal
      // ellipsis: the container must not lay its dots out in a row.
      const kebab = getByTestId('overflow-kebab-vertical');

      expect(kebab.children).toHaveLength(3);
      expect(kebab.props.style?.flexDirection).not.toBe('row');
    });

    it('hides chrome on a single surface tap and restores it on a second tap', async () => {
      const video = buildVideo();
      const { getByLabelText, getByText, queryByText, queryByLabelText } = await renderFeedItem(
        <ChromeStateHarness video={video} />
      );

      // Chrome starts visible: title, rail, and overflow trigger present.
      expect(getByText(video.title)).toBeTruthy();
      expect(getByLabelText('Like')).toBeTruthy();
      expect(getByLabelText('Playback settings')).toBeTruthy();

      await fireEvent.press(getByLabelText('Hide video overlays', { includeHiddenElements: true }));

      // RNTL excludes accessibility-hidden elements from queries, so the
      // chrome genuinely disappearing here proves both the visual and the
      // screen-reader side of immersive mode.
      expect(queryByText(video.title)).toBeNull();
      expect(queryByLabelText('Like')).toBeNull();
      expect(queryByLabelText('Playback settings')).toBeNull();

      await fireEvent.press(getByLabelText('Show video overlays'));

      expect(getByText(video.title)).toBeTruthy();
      expect(getByLabelText('Like')).toBeTruthy();
      expect(getByLabelText('Playback settings')).toBeTruthy();
    });

    it('keeps hidden chrome untouchable so taps fall through to the restore surface', async () => {
      const video = buildVideo();
      const { getByLabelText, getByTestId } = await renderFeedItem(
        <ChromeStateHarness video={video} initialChromeVisible={false} />
      );

      const chromeLayer = getByTestId('playback-chrome-layer', { includeHiddenElements: true });
      const chromeLayerStyle = chromeLayer.props.style;
      const flattenedStyle = Array.isArray(chromeLayerStyle)
        ? Object.assign({}, ...chromeLayerStyle.flat())
        : chromeLayerStyle;

      expect(flattenedStyle.pointerEvents).toBe('none');
      expect(chromeLayer.props.accessibilityElementsHidden).toBe(true);
      expect(getByLabelText('Show video overlays')).toBeTruthy();
    });

    it('does not pause the player when chrome is hidden', async () => {
      const video = buildVideo();
      const { getByLabelText } = await renderFeedItem(<ChromeStateHarness video={video} />);
      const player = getStablePlayer();

      await fireEvent.press(getByLabelText('Hide video overlays', { includeHiddenElements: true }));

      expect(player.pause).not.toHaveBeenCalled();
    });

    it('does not recreate the player or its source across a full chrome toggle cycle', async () => {
      const { useVideoPlayer } = jest.requireMock<typeof import('expo-video')>('expo-video');
      const video = buildVideo();
      const { getByLabelText } = await renderFeedItem(<ChromeStateHarness video={video} />);

      await fireEvent.press(getByLabelText('Hide video overlays', { includeHiddenElements: true }));
      await fireEvent.press(getByLabelText('Show video overlays'));

      const results = (useVideoPlayer as jest.Mock).mock.results;
      const distinctPlayers = new Set(results.map((result) => result.value));

      // Note: the mock caches per-mount, so this line alone can't catch a
      // regression - the source-equality loop below is the real guard,
      // because production's useVideoPlayer keys player identity on the
      // serialized VALUE of the source (JSON.stringify), not its reference.
      expect(distinctPlayers.size).toBe(1);

      const player = getStablePlayer();

      expect(player.replaceAsync).not.toHaveBeenCalled();

      // Every render passed the identical source value - nothing ever
      // asked the player to load anything new.
      const sources = (useVideoPlayer as jest.Mock).mock.calls.map((call) => call[0]);

      for (const source of sources) {
        expect(source).toEqual(sources[0]);
      }
    });

    it('leaves an inactive item\'s player completely alone when chrome toggles', async () => {
      const video = buildVideo();
      const { getByLabelText } = await renderFeedItem(
        <ChromeStateHarness video={video} isActive={false} />
      );
      const player = getStablePlayer();

      await fireEvent.press(getByLabelText('Hide video overlays', { includeHiddenElements: true }));
      await fireEvent.press(getByLabelText('Show video overlays'));

      expect(player.play).not.toHaveBeenCalled();
      expect(player.pause).not.toHaveBeenCalled();
    });
  });

  describe('playback settings sheet', () => {
    it('opens the sheet from the overflow trigger without pausing playback', async () => {
      const video = buildVideo();
      const { getByLabelText, getByText, queryByText } = await renderFeedItem(
        <DramaFeedItem video={video} {...baseProps} />
      );
      const player = getStablePlayer();

      expect(queryByText('Playback Settings')).toBeNull();

      await fireEvent.press(getByLabelText('Playback settings'));

      expect(getByText('Playback Settings')).toBeTruthy();
      expect(player.pause).not.toHaveBeenCalled();
      expect(player.replaceAsync).not.toHaveBeenCalled();
    });

    it('drives the existing player playbackRate state from the Speed entries', async () => {
      const video = buildVideo();
      const { getByLabelText } = await renderFeedItem(
        <DramaFeedItem video={video} {...baseProps} />
      );
      const player = getStablePlayer();

      await fireEvent.press(getByLabelText('Playback settings'));
      await fireEvent.press(getByLabelText('Speed 1.5×'));

      expect(player.playbackRate).toBe(1.5);
      expect(player.pause).not.toHaveBeenCalled();
      expect(player.replaceAsync).not.toHaveBeenCalled();
    });

    it('shares the exact same chrome state between the Immersive switch and the tap gesture', async () => {
      const video = buildVideo();
      const { getByLabelText, getByText, queryByText } = await renderFeedItem(
        <ChromeStateHarness video={video} />
      );

      await fireEvent.press(getByLabelText('Playback settings'));
      await fireEvent(getByLabelText('Immersive Mode'), 'valueChange', true);

      // The switch closed the sheet and hid chrome via the SAME lifted
      // state the tap gesture uses...
      expect(queryByText('Playback Settings')).toBeNull();
      expect(queryByText(video.title)).toBeNull();

      // ...so a plain surface tap restores it.
      await fireEvent.press(getByLabelText('Show video overlays'));

      expect(getByText(video.title)).toBeTruthy();
    });

    it('reflects the player-confirmed speed as the selected sheet entry', async () => {
      const video = buildVideo();
      const { getByLabelText } = await renderFeedItem(
        <DramaFeedItem video={video} {...baseProps} />
      );
      const player = getStablePlayer();

      await fireEvent.press(getByLabelText('Playback settings'));
      await fireEvent.press(getByLabelText('Speed 1.5×'));

      // Both native platforms emit playbackRateChange from their rate
      // setters; the sheet's selection must track that event (the player's
      // real state), not an optimistic parallel copy.
      await act(async () => {
        player.__emit('playbackRateChange', { playbackRate: 1.5, oldPlaybackRate: 1 });
      });

      expect(getByLabelText('Speed 1.5×').props.accessibilityState.selected).toBe(true);
      expect(getByLabelText('Speed 1×').props.accessibilityState.selected).toBe(false);
      expect(getByLabelText('Speed 2×').props.accessibilityState.selected).toBe(false);
    });

    it('invokes the existing fullscreen action from the sheet Fullscreen entry, deferred on iOS until the sheet Modal finishes dismissing', async () => {
      const video = buildVideo({ width: 1280, height: 720 });
      const { getByLabelText, getByTestId } = await renderFeedItem(
        <DramaFeedItem video={video} {...baseProps} />
      );

      await fireEvent.press(getByLabelText('Playback settings'));

      // The host Modal element disappears from the tree the moment the
      // sheet closes, so grab its onDismiss wiring while it's still open.
      const sheetModalOnDismiss = getByTestId('playback-settings-modal').props.onDismiss as
        | (() => void)
        | undefined;

      await fireEvent.press(getByLabelText('Fullscreen'));

      // jest-expo runs as iOS: presenting fullscreen while the sheet Modal
      // is mid-dismissal is a UIKit conflict, so the call must NOT happen
      // synchronously with the press...
      expect(mockEnterFullscreen).not.toHaveBeenCalled();

      // ...but fires exactly once when the Modal reports its dismissal
      // transition finished.
      await act(async () => {
        sheetModalOnDismiss?.();
      });

      expect(mockEnterFullscreen).toHaveBeenCalledTimes(1);
    });

    it('enters fullscreen immediately from the sheet on Android (no Modal onDismiss there)', async () => {
      const originalOS = Platform.OS;
      Platform.OS = 'android';

      try {
        const video = buildVideo({ width: 1280, height: 720 });
        const { getByLabelText } = await renderFeedItem(
          <DramaFeedItem video={video} {...baseProps} />
        );

        await fireEvent.press(getByLabelText('Playback settings'));
        await fireEvent.press(getByLabelText('Fullscreen'));

        expect(mockEnterFullscreen).toHaveBeenCalledTimes(1);
      } finally {
        Platform.OS = originalOS;
      }
    });
  });

  describe('social action rail', () => {
    it('keeps exactly the social actions - Mute, Like, Save, Share - in the rail', async () => {
      const video = buildVideo();
      const { getByLabelText } = await renderFeedItem(
        <DramaFeedItem video={video} {...baseProps} />
      );

      expect(getByLabelText('Mute')).toBeTruthy();
      expect(getByLabelText('Like')).toBeTruthy();
      expect(getByLabelText('Save')).toBeTruthy();
      expect(getByLabelText('Share')).toBeTruthy();
    });

    it('no longer duplicates Fullscreen (or any playback setting) outside the sheet', async () => {
      const video = buildVideo({ width: 1280, height: 720 });
      const { queryByText, queryByLabelText } = await renderFeedItem(
        <DramaFeedItem video={video} {...baseProps} />
      );

      // Sheet is closed: no Fullscreen or Speed entry anywhere on the feed
      // surface - playback settings live exclusively behind the kebab.
      expect(queryByText('Fullscreen')).toBeNull();
      expect(queryByLabelText('Fullscreen')).toBeNull();
      expect(queryByText(/1\.5×/)).toBeNull();
    });
  });

  it('logs (without throwing) when the native orientation lock rejects for a real reason', async () => {
    const { lockAsync, OrientationLock } =
      jest.requireMock<typeof import('expo-screen-orientation')>('expo-screen-orientation');
    (lockAsync as jest.Mock).mockImplementationOnce(() =>
      Promise.reject(new Error('hardware unavailable'))
    );
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const video = buildVideo({ width: 1280, height: 720 });
    await renderFeedItem(<DramaFeedItem video={video} {...baseProps} />);

    await act(async () => {
      mockLatestVideoViewProps.onFullscreenEnter?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(lockAsync).toHaveBeenCalledWith(OrientationLock.LANDSCAPE);
    expect(warnSpy).toHaveBeenCalled();

    warnSpy.mockRestore();
  });
});
