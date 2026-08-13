import { useEvent } from 'expo';
import { router } from 'expo-router';
import { useBottomTabBarHeight } from 'expo-router/js-tabs';
import * as ScreenOrientation from 'expo-screen-orientation';
import { SymbolView } from 'expo-symbols';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BrandMark } from '@/components/brand-mark';
import { PlaybackSettingsSheet } from '@/components/playback-settings-sheet';
import { PremiumPreviewModal } from '@/components/premium-preview-modal';
import { FontFamily, Palette, Radius } from '@/constants/theme';
import { trackEvent } from '@/services/analytics/analytics-queue';
import { recordVideoWatched } from '@/services/ads/ad-controller';
import { getTokens } from '@/services/auth/token-store';
import { useAdsStore } from '@/stores/ads-store';
import { useEntitlement } from '@/stores/entitlement';
import type { Episode } from '@/types/series';
import type { Video } from '@/types/video';

// GESTURE MAP (feed video surface) - keep this table current:
//   single tap on open video surface  -> toggle chrome (immersive/clean
//                                        display); purely presentational,
//                                        never touches the player
//   center play/pause button (76x76)  -> explicit play/pause intent
//                                        (pre-existing, unchanged)
//   tap on metadata block             -> navigate to Series Detail
//                                        (pre-existing, unchanged)
//   tap "Lebih banyak/sedikit"        -> expand/collapse caption
//                                        (pre-existing, unchanged)
//   vertical swipe                    -> feed paging (FlatList, unchanged)
//   top-right vertical-ellipsis       -> open Playback Settings sheet
// There is no double-tap or long-press gesture in this feed, so the
// single-tap chrome toggle introduces no gesture conflict: play/pause has
// always been the dedicated center button, never a whole-surface tap.

// How often the player emits a timeUpdate event, used to drive the
// bottom playback-progress bar - a throttle, not per-frame.
const TIME_UPDATE_INTERVAL_SECONDS = 0.25;

// Duration of the chrome (overlay UI) fade when entering/leaving the
// immersive clean display. Subtle by design - the video itself is never
// interrupted by this purely visual transition.
const CHROME_FADE_DURATION_MS = 200;

// Layout for the top-right overlay column: the vertical-ellipsis overflow
// button sits first (a 48pt hit target, below the safe-area inset so it
// never collides with the status bar/notch), and the pre-existing
// "Episode Berikutnya" button stacks below it instead of its old
// hardcoded top: 54 slot.
const OVERLAY_TOP_GAP = 8;
const OVERFLOW_BUTTON_SIZE = 48;
const NEXT_EPISODE_TOP_GAP = 10;

// useBottomTabBarHeight() (re-exported from expo-router's own vendored
// react-navigation/bottom-tabs) returns the tab bar's actual rendered
// height, safe-area inset already included, correct on both web and
// native - replaces the previous Platform.OS branch that guessed a fixed
// 56px on web and assumed native excludes the tab bar entirely from the
// content area (neither guess held up across real devices).
const BOTTOM_GAP = 12;

// Above this length, the 1-line-clamped caption is likely to actually
// truncate, so it's worth offering a "Lebih banyak" expand affordance.
const CAPTION_EXPAND_THRESHOLD = 60;

// Caps how tall an expanded caption can grow, so an unusually long caption
// can't cover most of the video or collide with the action rail.
const CAPTION_EXPANDED_MAX_LINES = 6;

// How often to persist playback progress while a video is actively
// playing - a throttle, not a per-frame write.
const PROGRESS_WRITE_INTERVAL_MS = 5000;

// Slice 15A-S1: how often to add to the accumulated-active-playing-time
// counter that decides when a watch "counts" for ad pacing purposes, and
// the cumulative threshold (seconds) at which it counts.
const AD_WATCH_ACCUMULATION_TICK_MS = 1000;
const AD_WATCHED_THRESHOLD_SECONDS = 5;

// screen-orientation lock is only meaningful where the OS actually exposes
// it (iOS/Android) - on web, lockAsync always rejects with a
// NotSupportedError, so it's skipped there entirely rather than caught
// after the fact.
function lockOrientation(orientation: ScreenOrientation.OrientationLock) {
  if (Platform.OS === 'web') {
    return;
  }

  ScreenOrientation.lockAsync(orientation).catch((lockError: unknown) => {
    if (__DEV__) {
      console.warn('[DramaFeedItem] Failed to lock screen orientation.', lockError);
    }
  });
}

// Above this viewport width (tablet-ish portrait), the metadata overlay's
// details block otherwise stretches to fill the full row width, which lets
// the title/caption text extend further down/across into the same lower
// portion of frame where a video's burned-in subtitle typically sits. Capping
// the block's width on wide screens keeps it compact without touching the
// bottom anchor or phone-width layout.
const WIDE_LAYOUT_BREAKPOINT = 700;
const DETAILS_MAX_WIDTH_WIDE = 440;

type DramaFeedItemProps = {
  readonly video: Video;
  readonly height: number;
  readonly isActive: boolean;
  readonly isScreenFocused: boolean;
  readonly isLiked: boolean;
  readonly isSaved: boolean;
  readonly isMuted: boolean;
  // Whether the playback chrome (title/metadata, action rail, top-right
  // overlays) is visible. Lifted to Home - like isMuted - so the tap
  // gesture and the sheet's "Immersive Mode" switch share ONE state that
  // survives items recycling in and out of the FlatList render window.
  readonly isChromeVisible: boolean;
  readonly likeCount: number;
  readonly nextEpisode?: Episode;
  readonly firstFreeEpisodeInSeries?: Episode;
  readonly resumePositionSeconds?: number;
  readonly onShare: () => void;
  readonly onToggleLike: () => void;
  readonly onToggleSave: () => void;
  readonly onToggleMute: () => void;
  readonly onToggleChrome: () => void;
  readonly onRecordProgress?: (positionSeconds: number, durationSeconds?: number) => void;
};

export function formatLikeCount(likeCount: number) {
  if (likeCount >= 1000) {
    return `${(likeCount / 1000).toFixed(1)}K`;
  }

  return `${likeCount}`;
}

export function DramaFeedItem({
  video,
  height,
  isActive,
  isScreenFocused,
  isLiked,
  isSaved,
  isMuted,
  isChromeVisible,
  likeCount,
  nextEpisode,
  firstFreeEpisodeInSeries,
  resumePositionSeconds,
  onShare,
  onToggleLike,
  onToggleSave,
  onToggleMute,
  onToggleChrome,
  onRecordProgress,
}: DramaFeedItemProps) {
  const tabBarHeight = useBottomTabBarHeight();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const isWideLayout = windowWidth >= WIDE_LAYOUT_BREAKPOINT;
  const metadataBottomOffset = tabBarHeight + BOTTOM_GAP;
  const { isPremium } = useEntitlement();
  // Slice 15A-S1: whether an interstitial ad is currently on screen.
  // Folded into the existing autoplay effect below (rather than a second,
  // separate imperative pause/resume effect) so it composes correctly with
  // `isManuallyPaused` — an ad closing must never force-resume a video the
  // user had already paused themselves.
  const adVisible = useAdsStore((state) => state.adVisible);
  const [isManuallyPaused, setIsManuallyPaused] = useState(false);
  const [isInFullscreen, setIsInFullscreen] = useState(false);
  const [isPremiumModalVisible, setIsPremiumModalVisible] = useState(false);
  const [isSettingsSheetVisible, setIsSettingsSheetVisible] = useState(false);
  const [isIndicatorVisible, setIsIndicatorVisible] = useState(true);
  const [isCaptionExpanded, setIsCaptionExpanded] = useState(false);
  // Phase 10, work unit 10-B3 (backend) / 10-M2 (mobile): `GET
  // /videos/:id/stream` now requires `Authorization: Bearer <accessToken>`.
  // `useVideoPlayer` doesn't go through `services/api/client.ts`'s
  // `request()` helper (it's the native player, not a fetch call), so the
  // token has to be attached directly via expo-video's own `headers`
  // option. Reading `token-store.ts` directly (not `useAuth()`) matches
  // that module's existing design: it's the shared, React-free source of
  // truth for the current token pair specifically so non-React callers
  // like this one don't need to thread the token through props.
  //
  // `hasPlaybackUrl` folds in "do we actually have a token to attach" too
  // (not just "is the URL string non-empty") — every downstream usage of
  // this flag (autoplay guard, progress-recording guard, the error-state
  // UI) already means "is there a real playable source," so a logged-out
  // guest correctly falls straight into the existing error-state UI
  // instead of a silently-stuck idle player with no source and no message.
  const accessToken = getTokens()?.accessToken;
  const hasPlaybackUrl = video.playbackUrl.length > 0 && Boolean(accessToken);
  const videoViewRef = useRef<VideoView>(null);
  const isInFullscreenRef = useRef(false);
  const hasSeekedToResumeRef = useRef(false);
  const playbackSource = hasPlaybackUrl
    ? { uri: video.playbackUrl, headers: { Authorization: `Bearer ${accessToken}` } }
    : null;
  const player = useVideoPlayer(playbackSource, (nextPlayer) => {
    nextPlayer.loop = true;
    nextPlayer.timeUpdateEventInterval = TIME_UPDATE_INTERVAL_SECONDS;
  });

  // The setup callback above only runs once at player creation, so it can't
  // react to the isMuted preference changing (e.g. the user tapping the
  // sound toggle, or scrolling to a new active item) - that has to be a
  // separate effect kept in sync with the prop.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/immutability
    player.muted = isMuted;
  }, [isMuted, player]);
  const { isPlaying } = useEvent(player, 'playingChange', { isPlaying: player.playing });
  const { status, error } = useEvent(player, 'statusChange', {
    status: player.status,
    error: undefined,
  });
  const { videoTrack } = useEvent(player, 'videoTrackChange', { videoTrack: null });
  // The player's own playbackRate is the single source of truth for speed;
  // the settings sheet is just a UI entry point over it. Subscribing to the
  // player event (rather than mirroring the rate into React state) means
  // speed can never drift from what the player is actually doing.
  const { playbackRate } = useEvent(player, 'playbackRateChange', {
    playbackRate: player.playbackRate,
    oldPlaybackRate: player.playbackRate,
  });
  const { currentTime: playbackPositionSeconds } = useEvent(player, 'timeUpdate', {
    currentTime: player.currentTime,
    currentLiveTimestamp: null,
    currentOffsetFromLive: null,
    bufferedPosition: 0,
  });
  const playbackProgressRatio =
    player.duration > 0 ? Math.min(1, Math.max(0, playbackPositionSeconds / player.duration)) : 0;
  const hasPlaybackError = !hasPlaybackUrl || status === 'error';
  const hasLoggedErrorRef = useRef(false);

  // Prefer backend-provided dimensions (instant); fall back to the actual
  // decoded video track once it loads; default to false (no fullscreen
  // button) when orientation genuinely cannot be determined.
  const metadataIsHorizontal =
    video.width != null && video.height != null ? video.width > video.height : undefined;
  const runtimeIsHorizontal =
    videoTrack?.size != null ? videoTrack.size.width > videoTrack.size.height : undefined;
  const isHorizontal = metadataIsHorizontal ?? runtimeIsHorizontal ?? false;

  // Home passes a fresh onRecordProgress closure on every render (it's an
  // inline arrow per feed item), so reading it directly would make
  // flushProgress's identity churn every render too - and since
  // flushProgress is an effect dependency below, that churn combined with
  // recordProgress triggering a re-render caused an infinite update loop.
  // Storing it in a ref keeps flushProgress's own identity stable.
  const onRecordProgressRef = useRef(onRecordProgress);

  useEffect(() => {
    onRecordProgressRef.current = onRecordProgress;
  }, [onRecordProgress]);

  const flushProgress = useCallback(() => {
    if (!onRecordProgressRef.current || !hasPlaybackUrl) {
      return;
    }

    try {
      onRecordProgressRef.current(player.currentTime, player.duration || undefined);
    } catch {
      // On native, the underlying player's shared object can already be
      // released by the time this runs on final unmount teardown, throwing
      // "Unable to find the native shared object". Nothing left to flush
      // to in that case, so skip rather than crash.
    }
  }, [hasPlaybackUrl, player]);

  // Resume once per mount, as soon as the player has a real duration to seek
  // within. Guarded by a ref so this never re-fires from later renders.
  useEffect(() => {
    if (
      hasSeekedToResumeRef.current ||
      !resumePositionSeconds ||
      resumePositionSeconds <= 0 ||
      status !== 'readyToPlay'
    ) {
      return;
    }

    hasSeekedToResumeRef.current = true;
    // seekBy is relative; currentTime is ~0 right as the player becomes
    // ready (before any playback has elapsed), so seeking forward by the
    // resume position lands at the right absolute spot.
    player.seekBy(resumePositionSeconds - player.currentTime);
  }, [status, resumePositionSeconds, player]);

  // Throttled progress write while this item is the one actually playing -
  // not on every frame, and cleared whenever it stops being active/playing.
  useEffect(() => {
    if (!isActive || !isScreenFocused || !isPlaying) {
      return;
    }

    const intervalId = setInterval(flushProgress, PROGRESS_WRITE_INTERVAL_MS);

    return () => clearInterval(intervalId);
  }, [isActive, isScreenFocused, isPlaying, flushProgress]);

  // Flush immediately on unmount (e.g. scrolled far enough away to be
  // recycled) so the last few seconds of watching aren't lost to the next
  // throttled interval tick. Reads flushProgress via a ref and uses an
  // empty dependency array deliberately: keying this on [flushProgress]
  // means the cleanup re-fires whenever that identity changes (e.g. a
  // spurious effect re-run), which calls recordProgress with the current
  // (still advancing) playback position, triggers a real state update, and
  // re-renders - causing an infinite loop instead of a genuine unmount flush.
  const flushProgressRef = useRef(flushProgress);

  useEffect(() => {
    flushProgressRef.current = flushProgress;
  }, [flushProgress]);

  useEffect(() => {
    return () => {
      flushProgressRef.current();
    };
  }, []);

  useEffect(() => {
    isInFullscreenRef.current = isInFullscreen;
  }, [isInFullscreen]);

  useEffect(() => {
    const videoView = videoViewRef.current;

    return () => {
      if (isInFullscreenRef.current) {
        void videoView?.exitFullscreen();
        lockOrientation(ScreenOrientation.OrientationLock.PORTRAIT_UP);
      }
    };
  }, []);

  useEffect(() => {
    if (!hasPlaybackError) {
      hasLoggedErrorRef.current = false;
      return;
    }

    if (!__DEV__ || hasLoggedErrorRef.current) {
      return;
    }

    hasLoggedErrorRef.current = true;
    console.warn(
      `[DramaFeedItem] Unable to play "${video.title}". playbackUrl=${
        video.playbackUrl || '(empty)'
      }${error ? ` error=${error.message}` : ''}`
    );
  }, [error, hasPlaybackError, video.playbackUrl, video.title]);

  useEffect(() => {
    if (!hasPlaybackUrl || isInFullscreen) {
      return;
    }

    // Skip redundant play()/pause() calls when already in the desired
    // state - repeated calls during fast swiping are a likely source of
    // the player's "play() request was interrupted" console errors.
    // Slice 15A-S1: `!adVisible` gates this the same way - a video paused
    // for an ad resumes automatically when the ad closes (adVisible flips
    // false and this effect re-runs), without needing a second effect that
    // could otherwise race this one.
    if (isActive && isScreenFocused && !isManuallyPaused && !adVisible) {
      if (!player.playing) {
        player.play();
      }
      return;
    }

    if (player.playing) {
      player.pause();
    }
  }, [hasPlaybackUrl, isActive, isScreenFocused, isManuallyPaused, isInFullscreen, adVisible, player]);

  // Slice 15A-S1: resets the accumulated-watch-time counter whenever this
  // item stops being active, so the NEXT activation starts from zero and
  // `recordVideoWatched` can fire at most once per activation.
  const watchedSecondsRef = useRef(0);
  const hasRecordedAdWatchRef = useRef(false);

  useEffect(() => {
    if (isActive) {
      return;
    }

    watchedSecondsRef.current = 0;
    hasRecordedAdWatchRef.current = false;
  }, [isActive]);

  // Accumulates ACTIVE PLAYING time (not merely "active" - a manual pause
  // or a buffering stall stops the clock, but doesn't reset it) toward the
  // ad-pacing "this video counted as watched" threshold. Deliberately does
  // NOT use `playbackPositionSeconds`/`player.currentTime` as a proxy:
  // `player.loop = true` above wraps it, and the resume-seek effect makes
  // it non-monotonic on mount.
  useEffect(() => {
    if (!isActive || !isScreenFocused || !isPlaying) {
      return;
    }

    const intervalId = setInterval(() => {
      watchedSecondsRef.current += AD_WATCH_ACCUMULATION_TICK_MS / 1000;

      if (
        !hasRecordedAdWatchRef.current &&
        watchedSecondsRef.current >= AD_WATCHED_THRESHOLD_SECONDS
      ) {
        hasRecordedAdWatchRef.current = true;
        recordVideoWatched(video.id);
      }
    }, AD_WATCH_ACCUMULATION_TICK_MS);

    return () => clearInterval(intervalId);
  }, [isActive, isScreenFocused, isPlaying, video.id]);

  useEffect(() => {
    if (status === 'error' && isInFullscreen) {
      void videoViewRef.current?.exitFullscreen();
    }
  }, [status, isInFullscreen]);

  // Auto-hide the play/pause icon shortly after playback starts, so it's a
  // brief confirmation rather than a permanent obstruction. While paused it
  // stays visible (set directly by handlePlayPause) so tapping-to-resume is
  // always discoverable.
  useEffect(() => {
    if (!isPlaying) {
      return;
    }

    const timeoutId = setTimeout(() => setIsIndicatorVisible(false), 900);

    return () => clearTimeout(timeoutId);
  }, [isPlaying]);

  const handlePlayPause = useCallback(() => {
    setIsIndicatorVisible(true);

    if (isPlaying) {
      player.pause();
      setIsManuallyPaused(true);
      flushProgress();
      return;
    }

    player.play();
    setIsManuallyPaused(false);
  }, [isPlaying, player, flushProgress]);

  const handleEnterFullscreen = useCallback(() => {
    videoViewRef.current?.enterFullscreen().catch((fullscreenError: unknown) => {
      if (__DEV__) {
        console.warn('[DramaFeedItem] Failed to enter fullscreen.', fullscreenError);
      }
    });
  }, []);

  // Chrome visibility is purely presentational: this animated opacity (and
  // the pointerEvents/accessibility flags on the chrome layer below) are
  // the ONLY things that change when toggling immersive display. The
  // player, its source, position, speed, and the active item are never
  // touched from this path. Lazy useState (not useRef.current, which the
  // react-hooks/refs rule forbids reading during render) keeps ONE stable
  // Animated.Value for the component's lifetime.
  const [chromeOpacity] = useState(() => new Animated.Value(isChromeVisible ? 1 : 0));

  useEffect(() => {
    Animated.timing(chromeOpacity, {
      toValue: isChromeVisible ? 1 : 0,
      duration: CHROME_FADE_DURATION_MS,
      useNativeDriver: true,
    }).start();
  }, [isChromeVisible, chromeOpacity]);

  const handleOpenSettingsSheet = useCallback(() => {
    setIsSettingsSheetVisible(true);
  }, []);

  const handleCloseSettingsSheet = useCallback(() => {
    setIsSettingsSheetVisible(false);
  }, []);

  const handleSelectPlaybackRate = useCallback(
    (rate: number) => {
      // Direct property assignment is expo-video's speed API - it affects
      // only this item's player and never pauses/reloads the source.
      // Deliberately per-video scope (unlike the lifted isMuted /
      // isChromeVisible): the slice's contract is "changing speed affects
      // only the active player," so the rate intentionally resets to 1x on
      // a fresh player rather than silently fast-forwarding every
      // subsequent episode.
      // eslint-disable-next-line react-hooks/immutability
      player.playbackRate = rate;
    },
    [player]
  );

  // The sheet's "Immersive Mode" switch drives the exact same lifted state
  // as the tap gesture (one implementation, two entry points). Closing the
  // sheet on toggle lets the user immediately see the chrome change.
  const handleToggleImmersiveFromSheet = useCallback(() => {
    setIsSettingsSheetVisible(false);
    onToggleChrome();
  }, [onToggleChrome]);

  // Same fullscreen function the feed has always used - the sheet is just
  // its new (only) entry point. On iOS, presenting the native fullscreen
  // view controller while the sheet Modal is still animating its dismissal
  // is a UIKit presentation conflict ("presentation in progress"), so the
  // actual enterFullscreen call is deferred to the Modal's onDismiss
  // (which fires only after the dismissal transition completes, and only
  // exists on iOS). Other platforms don't contend for that presentation
  // stack and enter immediately.
  const pendingFullscreenRef = useRef(false);

  const handleEnterFullscreenFromSheet = useCallback(() => {
    if (Platform.OS === 'ios') {
      pendingFullscreenRef.current = true;
      setIsSettingsSheetVisible(false);
      return;
    }

    setIsSettingsSheetVisible(false);
    handleEnterFullscreen();
  }, [handleEnterFullscreen]);

  const handleSettingsSheetDismissed = useCallback(() => {
    if (!pendingFullscreenRef.current) {
      return;
    }

    pendingFullscreenRef.current = false;
    handleEnterFullscreen();
  }, [handleEnterFullscreen]);

  // If playback errors while the sheet is open, the sheet unmounts (see
  // the render gate below) - drop the "open" flag too, so a later
  // error-recovery render doesn't resurrect a sheet nobody asked for.
  // Setting state here is deliberate sync-with-an-external-system: the
  // trigger is the native player's status flipping to error, it runs only
  // on that rare transition, and the single setState cannot cascade.
  useEffect(() => {
    if (hasPlaybackError) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setIsSettingsSheetVisible(false);
      pendingFullscreenRef.current = false;
    }
  }, [hasPlaybackError]);

  const handleNextEpisode = useCallback(() => {
    if (!nextEpisode) {
      return;
    }

    if (nextEpisode.accessType === 'premium' && !isPremium) {
      trackEvent('premium_gate_hit', {
        videoId: nextEpisode.videoId,
        seriesId: nextEpisode.seriesId,
        episodeNumber: nextEpisode.episodeNumber,
        source: 'feed-next-episode',
      });
      setIsPremiumModalVisible(true);
      return;
    }

    trackEvent('episode_navigate', {
      videoId: nextEpisode.videoId,
      seriesId: nextEpisode.seriesId,
      episodeNumber: nextEpisode.episodeNumber,
      source: 'feed-next-episode',
    });
    router.push({ pathname: '/', params: { videoId: nextEpisode.videoId } });
  }, [nextEpisode, isPremium]);

  const handleGoToFreeEpisode = useCallback(() => {
    setIsPremiumModalVisible(false);

    if (firstFreeEpisodeInSeries) {
      router.push({ pathname: '/', params: { videoId: firstFreeEpisodeInSeries.videoId } });
    }
  }, [firstFreeEpisodeInSeries]);

  const handleFullscreenEnter = useCallback(() => {
    setIsInFullscreen(true);
    lockOrientation(ScreenOrientation.OrientationLock.LANDSCAPE);
  }, []);

  const handleFullscreenExit = useCallback(() => {
    setIsInFullscreen(false);
    lockOrientation(ScreenOrientation.OrientationLock.PORTRAIT_UP);
    flushProgress();
  }, [flushProgress]);

  return (
    <View style={[styles.container, { height }]}>
      <View style={styles.videoLayer}>
        {hasPlaybackError ? (
          <View style={styles.errorState}>
            <Text style={styles.errorTitle}>Video unavailable</Text>
            <Text style={styles.errorHint}>Check the local media server connection.</Text>
          </View>
        ) : (
          <VideoView
            contentFit={isHorizontal ? 'contain' : 'cover'}
            fullscreenOptions={{
              enable: isHorizontal,
              orientation: 'landscape',
              autoExitOnRotate: true,
            }}
            nativeControls={false}
            onFullscreenEnter={handleFullscreenEnter}
            onFullscreenExit={handleFullscreenExit}
            player={player}
            playsInline
            ref={videoViewRef}
            style={styles.video}
          />
        )}
      </View>

      {/* Whole-surface single-tap target for the immersive/clean display
          toggle. Sits UNDER every interactive overlay (each overlay wins
          the touch when visible), so it only receives taps on otherwise
          open video area - and, with chrome hidden, taps anywhere outside
          the center play/pause control. Rendered in the error state too so
          feed-wide hidden chrome can always be restored. */}
      <Pressable
        accessibilityLabel={isChromeVisible ? 'Hide video overlays' : 'Show video overlays'}
        accessibilityRole="button"
        // While chrome is visible this full-bleed surface stays OUT of the
        // screen-reader order - otherwise it would be the first stop on
        // every feed item, ahead of Like/Save/Share (assistive users reach
        // immersive mode through the sheet's labeled switch instead). Once
        // chrome is hidden it becomes the accessible restore control.
        accessible={!isChromeVisible}
        importantForAccessibility={isChromeVisible ? 'no' : 'yes'}
        onPress={onToggleChrome}
        style={styles.chromeToggleSurface}
      />

      {hasPlaybackError ? null : (
        <Pressable
          accessibilityRole="button"
          onPress={handlePlayPause}
          style={({ pressed }) => [styles.playPauseButton, pressed && styles.buttonPressed]}>
          {isIndicatorVisible ? (
            <View style={styles.playPauseCircle}>
              <SymbolView
                name={{ ios: isPlaying ? 'pause.fill' : 'play.fill', android: isPlaying ? 'pause' : 'play_arrow', web: isPlaying ? 'pause' : 'play_arrow' }}
                size={30}
                tintColor="#fff"
              />
            </View>
          ) : null}
        </Pressable>
      )}

      {hasPlaybackError ? null : (
        <View style={[styles.progressTrack, { bottom: metadataBottomOffset - BOTTOM_GAP }]}>
          <View style={[styles.progressFill, { width: `${playbackProgressRatio * 100}%` }]} />
        </View>
      )}

      {/* Everything inside this layer is "chrome": it fades as one unit
          when toggling immersive display, stops receiving touches while
          hidden (so taps fall through to the surface toggle above), and is
          hidden from screen readers while invisible. The thin progress bar
          and the center play/pause control are deliberately NOT chrome -
          they are core playback feedback/controls. */}
      <Animated.View
        accessibilityElementsHidden={!isChromeVisible}
        importantForAccessibility={isChromeVisible ? 'auto' : 'no-hide-descendants'}
        testID="playback-chrome-layer"
        style={[
          styles.chromeLayer,
          { opacity: chromeOpacity, pointerEvents: isChromeVisible ? 'box-none' : 'none' },
        ]}>
        {hasPlaybackError ? null : (
          <Pressable
            accessibilityLabel="Playback settings"
            accessibilityRole="button"
            accessibilityState={{ expanded: isSettingsSheetVisible }}
            onPress={handleOpenSettingsSheet}
            style={({ pressed }) => [
              styles.overflowButton,
              { top: insets.top + OVERLAY_TOP_GAP },
              pressed && styles.buttonPressed,
            ]}>
            {/* Vertical three-dot (kebab) glyph, drawn as stacked dots so it
                can never render as a horizontal ellipsis on any platform. */}
            <View style={styles.overflowKebab} testID="overflow-kebab-vertical">
              <View style={styles.overflowKebabDot} />
              <View style={styles.overflowKebabDot} />
              <View style={styles.overflowKebabDot} />
            </View>
          </Pressable>
        )}

        {nextEpisode ? (
          <Pressable
            accessibilityRole="button"
            onPress={handleNextEpisode}
            style={({ pressed }) => [
              styles.nextEpisodeButton,
              { top: insets.top + OVERLAY_TOP_GAP + OVERFLOW_BUTTON_SIZE + NEXT_EPISODE_TOP_GAP },
              pressed && styles.buttonPressed,
            ]}>
            <Text style={styles.nextEpisodeText}>Episode Berikutnya</Text>
          </Pressable>
        ) : null}

        <View style={[styles.content, { bottom: metadataBottomOffset }]}>
        <Pressable
          accessibilityRole="button"
          onPress={() =>
            router.push({ pathname: '/series/[id]', params: { id: video.seriesId } })
          }
          style={({ pressed }) => [
            styles.details,
            isWideLayout && styles.detailsWide,
            pressed && styles.buttonPressed,
          ]}>
          <View style={styles.channelRow}>
            <BrandMark size={26} />
            <Text style={[styles.channel, styles.textShadow]}>{video.channelName}</Text>
          </View>
          <Text numberOfLines={2} style={[styles.title, styles.textShadow]}>
            {video.title}
          </Text>
          <View style={styles.metaRow}>
            <Text style={[styles.episodeBadge, styles.textShadow]}>
              EP {video.episodeNumber}
            </Text>
            <Text style={[styles.categoryChip, styles.textShadow]}>{video.category}</Text>
          </View>
          <Text
            numberOfLines={isCaptionExpanded ? CAPTION_EXPANDED_MAX_LINES : 1}
            style={[styles.caption, styles.textShadow]}>
            {video.caption}
            {video.caption.length > CAPTION_EXPAND_THRESHOLD ? (
              <Text
                onPress={(event) => {
                  event.stopPropagation();
                  setIsCaptionExpanded((current) => !current);
                }}
                style={[styles.captionExpandToggle, styles.textShadow]}>
                {isCaptionExpanded ? '  Lebih sedikit' : '  Lebih banyak'}
              </Text>
            ) : null}
          </Text>
        </Pressable>

        <View style={styles.actions}>
          {hasPlaybackError ? null : (
            <Pressable
              accessibilityLabel={isMuted ? 'Unmute' : 'Mute'}
              accessibilityRole="button"
              onPress={onToggleMute}
              style={({ pressed }) => [styles.actionButton, pressed && styles.buttonPressed]}>
              <SymbolView
                name={{
                  ios: isMuted ? 'speaker.slash.fill' : 'speaker.wave.2.fill',
                  android: isMuted ? 'volume_off' : 'volume_up',
                  web: isMuted ? 'volume_off' : 'volume_up',
                }}
                size={22}
                tintColor="#fff"
              />
            </Pressable>
          )}
          <Pressable
            accessibilityLabel={isLiked ? 'Unlike' : 'Like'}
            accessibilityRole="button"
            onPress={onToggleLike}
            style={({ pressed }) => [styles.actionButton, pressed && styles.buttonPressed]}>
            <SymbolView
              name={{
                ios: isLiked ? 'heart.fill' : 'heart',
                android: isLiked ? 'favorite' : 'favorite_border',
                web: isLiked ? 'favorite' : 'favorite_border',
              }}
              size={24}
              tintColor={isLiked ? Palette.primary : '#fff'}
            />
            <Text style={[styles.actionValue, styles.textShadow]}>
              {formatLikeCount(likeCount)}
            </Text>
          </Pressable>
          <Pressable
            accessibilityLabel={isSaved ? 'Unsave' : 'Save'}
            accessibilityRole="button"
            onPress={onToggleSave}
            style={({ pressed }) => [styles.actionButton, pressed && styles.buttonPressed]}>
            <SymbolView
              name={{
                ios: isSaved ? 'bookmark.fill' : 'bookmark',
                android: isSaved ? 'bookmark' : 'bookmark_border',
                web: isSaved ? 'bookmark' : 'bookmark_border',
              }}
              size={22}
              tintColor={isSaved ? Palette.primary : '#fff'}
            />
          </Pressable>
          <Pressable
            accessibilityLabel="Share"
            accessibilityRole="button"
            onPress={onShare}
            style={({ pressed }) => [styles.actionButton, pressed && styles.buttonPressed]}>
            <SymbolView
              name={{ ios: 'square.and.arrow.up', android: 'share', web: 'share' }}
              size={22}
              tintColor="#fff"
            />
          </Pressable>
        </View>
        </View>
      </Animated.View>

      <PremiumPreviewModal
        onDismiss={() => setIsPremiumModalVisible(false)}
        onGoToFreeEpisode={firstFreeEpisodeInSeries ? handleGoToFreeEpisode : undefined}
        visible={isPremiumModalVisible}
      />

      {hasPlaybackError ? null : (
        <PlaybackSettingsSheet
          isImmersive={!isChromeVisible}
          onClose={handleCloseSettingsSheet}
          onDismissed={handleSettingsSheetDismissed}
          onEnterFullscreen={isHorizontal ? handleEnterFullscreenFromSheet : undefined}
          onSelectPlaybackRate={handleSelectPlaybackRate}
          onToggleImmersive={handleToggleImmersiveFromSheet}
          playbackRate={playbackRate}
          visible={isSettingsSheetVisible}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'relative',
    backgroundColor: Palette.background,
  },
  videoLayer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#000',
  },
  video: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    width: '100%',
    height: '100%',
  },
  errorState: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 32,
  },
  errorTitle: {
    fontSize: 16,
    fontFamily: FontFamily.bold,
    color: Palette.text,
  },
  errorHint: {
    fontSize: 13,
    lineHeight: 18,
    fontFamily: FontFamily.regular,
    color: Palette.textSecondary,
    textAlign: 'center',
  },
  playPauseButton: {
    position: 'absolute',
    top: '50%',
    left: '50%',
    marginTop: -38,
    marginLeft: -38,
    width: 76,
    height: 76,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playPauseCircle: {
    width: 76,
    height: 76,
    borderRadius: Radius.pill,
    backgroundColor: 'rgba(13, 13, 15, 0.55)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  chromeToggleSurface: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  chromeLayer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  overflowButton: {
    position: 'absolute',
    right: 12,
    width: OVERFLOW_BUTTON_SIZE,
    height: OVERFLOW_BUTTON_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.pill,
    // Light translucent scrim (NOT the old heavy 0.9-alpha circles): RN's
    // shadow* styles are iOS-only, so Android needs a real backdrop for
    // the white glyph to stay discoverable over bright footage. 45%
    // alpha (matching the next-episode button) keeps the control quiet
    // while clearing the 3:1 WCAG bar for UI glyphs even over pure-white
    // frames, on both platforms.
    backgroundColor: 'rgba(13, 13, 15, 0.45)',
  },
  overflowKebab: {
    alignItems: 'center',
    gap: 3.5,
  },
  overflowKebabDot: {
    width: 4.5,
    height: 4.5,
    borderRadius: Radius.pill,
    backgroundColor: '#fff',
    // Extra iOS-only halo on top of the scrim; no-op on Android.
    shadowColor: '#000',
    shadowOpacity: 0.55,
    shadowRadius: 2.5,
    shadowOffset: { width: 0, height: 1 },
  },
  nextEpisodeButton: {
    position: 'absolute',
    right: 18,
    minWidth: 74,
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: Radius.sm,
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
  },
  nextEpisodeText: {
    fontSize: 12,
    fontFamily: FontFamily.bold,
    color: Palette.text,
  },
  progressTrack: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 2.5,
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
  },
  progressFill: {
    height: '100%',
    backgroundColor: Palette.primary,
  },
  content: {
    position: 'absolute',
    right: 0,
    left: 0,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 18,
    paddingHorizontal: 18,
  },
  details: {
    flex: 1,
    paddingRight: 4,
  },
  detailsWide: {
    flex: 0,
    maxWidth: DETAILS_MAX_WIDTH_WIDE,
  },
  channelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  metaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    marginTop: 7,
  },
  textShadow: {
    textShadowColor: 'rgba(0, 0, 0, 0.75)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 3,
  },
  episodeBadge: {
    fontSize: 10.5,
    fontFamily: FontFamily.bold,
    letterSpacing: 0.5,
    color: Palette.text,
    backgroundColor: 'rgba(255, 122, 26, 0.92)',
    borderRadius: Radius.sm - 2,
    paddingHorizontal: 8,
    paddingVertical: 3,
    overflow: 'hidden',
  },
  categoryChip: {
    fontSize: 11,
    fontFamily: FontFamily.semiBold,
    color: Palette.textSecondary,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.25)',
    borderRadius: Radius.sm - 2,
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    overflow: 'hidden',
  },
  title: {
    marginTop: 8,
    fontSize: 18,
    lineHeight: 23,
    fontFamily: FontFamily.extraBold,
    color: Palette.text,
  },
  channel: {
    fontSize: 13,
    fontFamily: FontFamily.bold,
    color: Palette.text,
  },
  caption: {
    marginTop: 6,
    fontSize: 12.5,
    lineHeight: 18,
    fontFamily: FontFamily.regular,
    color: Palette.textSecondary,
  },
  captionExpandToggle: {
    fontSize: 12.5,
    fontFamily: FontFamily.bold,
    color: Palette.text,
  },
  actions: {
    alignItems: 'center',
    gap: 14,
  },
  // Social rail buttons keep their full 48pt hit target but swap the old
  // heavy 0.9-alpha dark circles for a much lighter 45% scrim. The scrim
  // (rather than shadow alone) is what guarantees legibility on Android,
  // where RN's shadow* styles don't render; the shadow adds an extra halo
  // on iOS.
  actionButton: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.pill,
    backgroundColor: 'rgba(13, 13, 15, 0.45)',
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
  },
  actionValue: {
    marginTop: 4,
    fontSize: 11,
    fontFamily: FontFamily.bold,
    color: Palette.text,
  },
  buttonPressed: {
    opacity: 0.7,
  },
});
