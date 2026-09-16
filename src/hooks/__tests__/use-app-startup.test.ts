import { act, renderHook } from '@testing-library/react-native';

import { useAppStartup } from '@/hooks/use-app-startup';
import { warmPlaybackAuthorization } from '@/services/playback/playback-warmup-cache';
import { useVideoCatalog } from '@/features/videos/video-catalog-provider';
import { useAuth } from '@/stores/auth';
import { useSeriesProgress } from '@/stores/series-progress';
import { useVideoInteractions } from '@/stores/video-interactions';
import type { Video } from '@/types/video';

jest.mock('@/stores/auth', () => ({ useAuth: jest.fn() }));
jest.mock('@/stores/video-interactions', () => ({ useVideoInteractions: jest.fn() }));
jest.mock('@/stores/series-progress', () => ({ useSeriesProgress: jest.fn() }));
jest.mock('@/features/videos/video-catalog-provider', () => ({ useVideoCatalog: jest.fn() }));
jest.mock('@/services/playback/playback-warmup-cache', () => ({
  warmPlaybackAuthorization: jest.fn(),
}));

const mockedUseAuth = useAuth as jest.MockedFunction<typeof useAuth>;
const mockedUseVideoInteractions = useVideoInteractions as jest.MockedFunction<typeof useVideoInteractions>;
const mockedUseSeriesProgress = useSeriesProgress as jest.MockedFunction<typeof useSeriesProgress>;
const mockedUseVideoCatalog = useVideoCatalog as jest.MockedFunction<typeof useVideoCatalog>;
const mockedWarmPlaybackAuthorization = warmPlaybackAuthorization as jest.MockedFunction<
  typeof warmPlaybackAuthorization
>;

const VIDEO_1 = { id: 'video-1' } as Video;
const VIDEO_2 = { id: 'video-2' } as Video;

/** Every hook `useAppStartup` reads, with a sane "everything ready" default
 * each test case overrides from. */
function mockStartupInputs(overrides: {
  isHydrated?: boolean;
  videos?: readonly Video[];
  isLoading?: boolean;
  error?: Error | null;
}) {
  const isHydrated = overrides.isHydrated ?? true;

  mockedUseAuth.mockReturnValue({ isHydrated } as ReturnType<typeof useAuth>);
  mockedUseVideoInteractions.mockReturnValue({
    isHydrated,
  } as ReturnType<typeof useVideoInteractions>);
  mockedUseSeriesProgress.mockReturnValue({
    isHydrated,
  } as ReturnType<typeof useSeriesProgress>);
  mockedUseVideoCatalog.mockReturnValue({
    videos: overrides.videos ?? [VIDEO_1],
    // VISUAL-1: startup does not consult artwork, so an empty join is the
    // honest default here rather than a fixture the tests never read.
    seriesCoverUrlById: new Map<string, string>(),
    isLoading: overrides.isLoading ?? false,
    error: overrides.error ?? null,
    refresh: jest.fn(),
  } as ReturnType<typeof useVideoCatalog>);
}

beforeEach(() => {
  jest.useFakeTimers();
  mockedWarmPlaybackAuthorization.mockReset();
  mockedWarmPlaybackAuthorization.mockResolvedValue(true);
});

afterEach(() => {
  jest.useRealTimers();
});

describe('useAppStartup - fast path', () => {
  it('reaches "ready" with no artificial delay when everything is already settled (guest, no session)', async () => {
    mockStartupInputs({ isHydrated: true, videos: [VIDEO_1], isLoading: false });

    const { result } = await renderHook(() => useAppStartup());

    // No `act(() => jest.advanceTimersByTime(...))` anywhere in this test -
    // if the hook needed a timer tick to settle, this would still show
    // 'preparing-first-playback' here.
    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.phase).toBe('ready');
    expect(result.current.isReady).toBe(true);
    expect(mockedWarmPlaybackAuthorization).toHaveBeenCalledWith('video-1');
    expect(mockedWarmPlaybackAuthorization).toHaveBeenCalledTimes(1);
  });

  it('reaches "ready" the same way for a restored (authenticated) session', async () => {
    // The hook only reads `isHydrated`, never `isAuthenticated` - hydration
    // settling is identical whether it resolved to a guest or a restored
    // session; that distinction is the auth store's, not this gate's.
    mockStartupInputs({ isHydrated: true, videos: [VIDEO_1], isLoading: false });

    const { result } = await renderHook(() => useAppStartup());

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.phase).toBe('ready');
  });
});

describe('useAppStartup - phase transitions', () => {
  it('starts at "restoring-session" while hydration has not settled', async () => {
    mockStartupInputs({ isHydrated: false, isLoading: true });

    const { result } = await renderHook(() => useAppStartup());

    expect(result.current.phase).toBe('restoring-session');
    expect(result.current.isReady).toBe(false);
    expect(mockedWarmPlaybackAuthorization).not.toHaveBeenCalled();
  });

  it('does not deadlock on slow session restoration - eventually settles once hydration flips true', async () => {
    mockStartupInputs({ isHydrated: false, isLoading: true });

    const { result, rerender } = await renderHook(() => useAppStartup());

    expect(result.current.phase).toBe('restoring-session');

    // Hydration finally resolves, well after mount - simulating a slow
    // (but not stuck) AsyncStorage/SecureStore read.
    mockStartupInputs({ isHydrated: true, videos: [VIDEO_1], isLoading: false });
    await act(async () => {
      rerender({});
      await Promise.resolve();
    });

    expect(result.current.phase).toBe('ready');
  });

  it('moves to "loading-initial-feed" once session is restored but the feed is still in flight', async () => {
    mockStartupInputs({ isHydrated: true, isLoading: true });

    const { result } = await renderHook(() => useAppStartup());

    expect(result.current.phase).toBe('loading-initial-feed');
    expect(result.current.isReady).toBe(false);
    expect(mockedWarmPlaybackAuthorization).not.toHaveBeenCalled();
  });

  it('moves to "error-recoverable" immediately on feed failure, without waiting for the timeout', async () => {
    mockStartupInputs({
      isHydrated: true,
      isLoading: false,
      videos: [],
      error: new Error('network down'),
    });

    const { result } = await renderHook(() => useAppStartup());

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.phase).toBe('error-recoverable');
    expect(result.current.isReady).toBe(true);
    // Nothing to warm for a failed feed.
    expect(mockedWarmPlaybackAuthorization).not.toHaveBeenCalled();
  });

  it('does not fetch a playback contract for an empty (but successfully loaded) catalog', async () => {
    mockStartupInputs({ isHydrated: true, isLoading: false, videos: [] });

    const { result } = await renderHook(() => useAppStartup());

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.phase).toBe('ready');
    expect(mockedWarmPlaybackAuthorization).not.toHaveBeenCalled();
  });

  it('a playback-contract warmup failure does not trap startup - the gate still reaches "ready"', async () => {
    mockedWarmPlaybackAuthorization.mockResolvedValue(false);
    mockStartupInputs({ isHydrated: true, isLoading: false, videos: [VIDEO_1] });

    const { result } = await renderHook(() => useAppStartup());

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.phase).toBe('ready');
    expect(result.current.isReady).toBe(true);
  });
});

describe('useAppStartup - timeout / degraded mode', () => {
  it('releases the gate into "degraded-ready" once the max wait elapses with the feed still loading', async () => {
    mockStartupInputs({ isHydrated: true, isLoading: true });

    const { result } = await renderHook(() => useAppStartup());

    expect(result.current.phase).toBe('loading-initial-feed');

    await act(async () => {
      jest.advanceTimersByTime(5000);
      await Promise.resolve();
    });

    expect(result.current.phase).toBe('degraded-ready');
    expect(result.current.isReady).toBe(true);
  });

  it('does not time out before the max wait elapses', async () => {
    mockStartupInputs({ isHydrated: true, isLoading: true });

    const { result } = await renderHook(() => useAppStartup());

    await act(async () => {
      jest.advanceTimersByTime(4999);
      await Promise.resolve();
    });

    expect(result.current.phase).toBe('loading-initial-feed');
    expect(result.current.isReady).toBe(false);
  });

  it('never traps the user - the timeout still fires even when playback warmup never resolves', async () => {
    // A warmup promise that never settles: the gate must still escape via
    // the timeout rather than waiting on it forever.
    mockedWarmPlaybackAuthorization.mockReturnValue(new Promise(() => {}));
    mockStartupInputs({ isHydrated: true, isLoading: false, videos: [VIDEO_1] });

    const { result } = await renderHook(() => useAppStartup());

    expect(result.current.phase).toBe('preparing-first-playback');

    await act(async () => {
      jest.advanceTimersByTime(5000);
      await Promise.resolve();
    });

    expect(result.current.phase).toBe('degraded-ready');
    expect(result.current.isReady).toBe(true);
  });
});

describe('useAppStartup - warm-resume safety', () => {
  it('does not re-run warmup or leave "ready" on a re-render after settling (nothing in this hook reacts to AppState)', async () => {
    mockStartupInputs({ isHydrated: true, isLoading: false, videos: [VIDEO_1] });

    const { result, rerender } = await renderHook(() => useAppStartup());

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.phase).toBe('ready');
    expect(mockedWarmPlaybackAuthorization).toHaveBeenCalledTimes(1);

    // Simulates the only thing a background/foreground cycle could do to
    // this hook: a re-render with the exact same settled inputs.
    await act(async () => {
      rerender({});
      await Promise.resolve();
    });

    expect(result.current.phase).toBe('ready');
    expect(mockedWarmPlaybackAuthorization).toHaveBeenCalledTimes(1);
  });

  it('does not re-warm for a second video once the first has already been warmed for this session', async () => {
    mockStartupInputs({ isHydrated: true, isLoading: false, videos: [VIDEO_1] });

    const { rerender } = await renderHook(() => useAppStartup());

    await act(async () => {
      await Promise.resolve();
    });

    expect(mockedWarmPlaybackAuthorization).toHaveBeenCalledTimes(1);

    // The catalog re-resolving to a different first item (e.g. a retry
    // after a transient error) is out of this test's scope - what matters
    // here is that an unrelated re-render with an unchanged `videos` array
    // never re-issues the warmup for the SAME id.
    mockStartupInputs({ isHydrated: true, isLoading: false, videos: [VIDEO_1, VIDEO_2] });
    await act(async () => {
      rerender({});
      await Promise.resolve();
    });

    expect(mockedWarmPlaybackAuthorization).toHaveBeenCalledTimes(1);
  });

  it('REGRESSION: a feed retry after error-recoverable never un-readies the gate (must not unmount Home)', async () => {
    // Reproduces the exact sequence a Home Retry tap produces: feed fails
    // fast -> error-recoverable/isReady -> user taps Retry ->
    // VideoCatalogProvider.refresh() flips isLoading back to true while the
    // retried fetch is in flight. `isReady` must stay true throughout -
    // AppContent unmounts the entire Stack/Home whenever it goes false.
    mockStartupInputs({
      isHydrated: true,
      isLoading: false,
      videos: [],
      error: new Error('network down'),
    });

    const { result, rerender } = await renderHook(() => useAppStartup());

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.phase).toBe('error-recoverable');
    expect(result.current.isReady).toBe(true);

    // The retry: isLoading flips back to true, error clears synchronously
    // (mirrors video-catalog-provider.tsx's refresh()).
    mockStartupInputs({ isHydrated: true, isLoading: true, videos: [], error: null });
    await act(async () => {
      rerender({});
      await Promise.resolve();
    });

    expect(result.current.isReady).toBe(true);
    expect(result.current.phase).toBe('error-recoverable');

    // The retry succeeds with a real first video - still must not disturb
    // the already-latched result, and must not start a second warmup for
    // it (Home already owns the screen; that item's own DramaFeedItem will
    // fetch its contract normally once it mounts and becomes active).
    mockStartupInputs({ isHydrated: true, isLoading: false, videos: [VIDEO_1], error: null });
    await act(async () => {
      rerender({});
      await Promise.resolve();
    });

    expect(result.current.isReady).toBe(true);
    expect(result.current.phase).toBe('error-recoverable');
    expect(mockedWarmPlaybackAuthorization).not.toHaveBeenCalled();
  });
});
