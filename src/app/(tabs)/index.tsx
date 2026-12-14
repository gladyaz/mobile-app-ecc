import { useIsFocused, useLocalSearchParams } from 'expo-router';
import { useBottomTabBarHeight } from 'expo-router/js-tabs';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  LayoutChangeEvent,
  ListRenderItem,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Platform,
  Pressable,
  Share,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  ViewToken,
  ViewabilityConfig,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { DramaFeedItem } from '@/components/drama-feed-item';
import { FontFamily, Palette, Radius, Typography } from '@/constants/theme';
import { useVideoCatalog } from '@/features/videos/video-catalog-provider';
import { useClearDisplayState } from '@/hooks/use-clear-display-state';
import { useFeedPagingGuard } from '@/hooks/use-feed-paging-guard';
import { useFeedPreparationWindow } from '@/hooks/use-feed-preparation-window';
import { useRequestedVideoAlignment } from '@/hooks/use-requested-video-alignment';
import { trackEvent } from '@/services/analytics/analytics-queue';
import { beginPlaybackTransition, rpqa } from '@/services/debug/playback-timeline';
import { requestFeedPlaybackHandoff } from '@/services/playback/feed-playback-handoff';
import { onVideoTransition } from '@/services/ads/ad-controller';
import { getNextEpisode, groupVideosIntoSeries } from '@/services/videos/series-service';
import { useSeriesProgress } from '@/stores/series-progress';
import { useToast } from '@/stores/toast';
import { useTranslation } from '@/stores/language';
import { useVideoInteractions } from '@/stores/video-interactions';
import type { Episode } from '@/types/series';
import type { Video } from '@/types/video';

/**
 * PERF-1 (physical QA, 2026-09-14/15).
 *
 * Plain `memo` with React's DEFAULT shallow comparison - deliberately NO custom
 * comparator. Every prop is compared, so nothing able to change visible UI or
 * playback behaviour can be skipped: `video`, `isActive`, `isScreenFocused`,
 * `isClearDisplay`, `resumePositionSeconds`, `prefetchedAuthorization` and the
 * rest all still gate a re-render exactly as before.
 *
 * Shallow comparison is SUFFICIENT only because the props below were fixed
 * first: Home now passes one stable handler set per video id and derives
 * `nextEpisode`/`firstFreeEpisodeInSeries` once per catalog, instead of minting
 * seven fresh identities per cell per render. Without that this memo could
 * never bail and would cost a comparison for nothing.
 *
 * Wrapped HERE rather than inside `drama-feed-item.tsx` on purpose. The fanout
 * is a property of how this screen renders its list, so the fix belongs at the
 * call site - and `drama-feed-item.test.tsx` drives simulated native events by
 * re-rendering with IDENTICAL props, which a memo on the component itself would
 * silently swallow. Memoising here keeps that suite exercising the real
 * component while the list still gets the bail-out.
 */
const MemoizedDramaFeedItem = memo(DramaFeedItem);

type WebShareNavigator = {
  readonly clipboard?: {
    readonly writeText: (text: string) => Promise<void>;
  };
  readonly share?: (data: { readonly title?: string; readonly text?: string; readonly url?: string }) => Promise<void>;
};

/**
 * OWNERSHIP HANDOFF (physical QA, 2026-09-14): 80% is the ANALYTICS
 * definition of "the viewer is watching this episode" and stays exactly
 * where it was - `video_play`, the interstitial pacing counter and the
 * resume-position write all still fire against it, so no reported number
 * moves.
 *
 * It was never the right threshold for PLAYBACK, though, and being the only
 * one is what produced the reported handoff: through the whole 0-80% of a
 * swipe the outgoing episode is still the active item, so it still owns the
 * player - audible, over an incoming card that is already most of the
 * screen. The pair below flips playback at the majority point instead.
 */
const ANALYTICS_VIEWABILITY_CONFIG: ViewabilityConfig = {
  itemVisiblePercentThreshold: 80,
};

/**
 * The PLAYBACK definition: whichever episode occupies most of the viewport
 * owns the single player. 50 is not a tuned constant - on a one-item-per-
 * screen pager it is the exact point where the incoming card becomes the one
 * the viewer is looking at, and it is the smallest value that still cannot
 * hand two items ownership at once.
 */
const PLAYBACK_VIEWABILITY_CONFIG: ViewabilityConfig = {
  itemVisiblePercentThreshold: 50,
};

// Mobile UI revision (2026-08-12): distance below the top safe-area inset at
// which the brand overlay sits. The per-item title block renders 44px below
// the same inset (see `drama-feed-item.tsx`, TITLE_OVERLAY_TOP_OFFSET), so
// brand and title form one upper-left hierarchy that clears the
// notch/Dynamic Island on every screen instead of relying on a fixed 64px.
const BRAND_OVERLAY_TOP_OFFSET = 10;

// UI polish (2026-08-22): the brand mark is bounded to the same 1.3 text-scale
// cap the tab bar labels and the feed's episode cluster already use. It sits
// 34px above the per-item title block, so an unbounded OS text size is the one
// input that could grow it down INTO that title.
const BRAND_OVERLAY_MAX_FONT_SCALE = 1.3;

export default function HomeScreen() {
  const { t } = useTranslation();
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const isScreenFocused = useIsFocused();
  // PHASE 9 (physical QA, 2026-09-15/16): read ONCE here, not inside every
  // mounted feed cell. `BottomTabBarHeightContext` (expo-router's, not ours -
  // never patched) was found to re-render EVERY mounted `DramaFeedItem` in
  // lockstep roughly every 700-900ms, because Context propagation reaches
  // every consumer regardless of `memo`'s prop-shallow-comparison. Hoisting
  // the ONE subscription here and passing the resulting NUMBER down turns
  // that into a plain primitive prop: when the number itself is unchanged
  // (the common case - the tab bar's actual height rarely moves), `memo`
  // correctly bails for every item again, exactly as it does for every other
  // stable prop. Home itself still re-renders on the same cadence - that is
  // fine and expected; the fix is architectural isolation of the FAN-OUT, not
  // elimination of the underlying Context churn (which lives in a vendored
  // dependency this repo does not patch).
  const tabBarHeight = useBottomTabBarHeight();

  // Phase 11 (11-M3): one feed_view event per time the Home feed gains
  // focus (mount and tab-switch-back alike). trackEvent is a plain module
  // function — silent no-op while logged out.
  useEffect(() => {
    if (isScreenFocused) {
      trackEvent('feed_view');
    }
  }, [isScreenFocused]);
  // `videoId` is the canonical target - the id of the exact episode that was
  // selected, never an episode number or a position. `videoRequestId`
  // identifies the SELECTION, so re-picking the same episode is a new request
  // while the same params merely surviving on the route is not (see
  // `video-request-id.ts`); a deep link that carries only `videoId` still
  // works, keyed on the id itself.
  const { videoId: requestedVideoId, videoRequestId } = useLocalSearchParams<{
    videoId?: string;
    videoRequestId?: string;
  }>();
  const { videos, seriesCoverUrlById, isLoading, error, refresh } = useVideoCatalog();
  const { getInteraction, getLikeCount, toggleLike, toggleSave } = useVideoInteractions();
  const { getProgress, recordProgress } = useSeriesProgress();
  const { showToast } = useToast();
  // The feed's REAL page: the height of this screen's own box, which the tabs
  // navigator has already shortened by the in-flow tab bar below it. `null`
  // until `onLayout` reports it, because the window height is NOT a usable
  // stand-in - it is exactly the wrong number that misaligned every
  // programmatic episode jump (see `utils/feed-alignment.ts`). The window is
  // used only as the first-frame render size, never to compute a scroll.
  const [measuredPageExtent, setMeasuredPageExtent] = useState<number | null>(null);
  const pageExtent = measuredPageExtent ?? height;
  const [activeVideoId, setActiveVideoId] = useState<string | undefined>(undefined);
  // Web browsers block audible autoplay without a prior user gesture, so
  // the feed has to start muted there and let the sound toggle be the
  // gesture that turns audio on; native platforms aren't subject to that
  // restriction, so they can start audible. Lifted here (not local state
  // inside DramaFeedItem) so the preference survives each item unmounting
  // as it scrolls out of the FlatList's render window.
  const [isMuted, setIsMuted] = useState(Platform.OS === 'web');
  const requestedVideoIsInCatalog =
    requestedVideoId != null && videos.some((video) => video.id === requestedVideoId);
  const resolvedActiveVideoId =
    activeVideoId ?? (requestedVideoIsInCatalog ? requestedVideoId : videos[0]?.id);
  // TWO-AHEAD / PREP-3 (product correction, 2026-09-16): resolves playback
  // authorization for the two items immediately after the viewer's current
  // one - see the hook's own doc comment for the bound and the dedup
  // contract. Called here purely for its side effect (deciding the window,
  // firing/deduping authorization fetches, publishing results into
  // `video-preparation-registry.ts`) - Home has no rendering use for the
  // result, so nothing is destructured from it. Each `DramaFeedItem`
  // subscribes directly to the registry for its OWN id; see that
  // component's own `subscribePreparedAuthorization` usage.
  useFeedPreparationWindow(videos, resolvedActiveVideoId);
  // Clear display lives here rather than inside a feed item so it survives
  // swiping between episodes. The hook adds the origin rule for the idle
  // auto-hide: a MANUAL clear persists across swipes exactly as before,
  // while an AUTO (idle-timer) clear un-clears when the active video
  // changes, so every newly-active video starts with visible chrome and its
  // own fresh countdown.
  const { isClearDisplay, setClearDisplay } = useClearDisplayState(resolvedActiveVideoId);
  const flatListRef = useRef<FlatList<Video>>(null);
  const videoIds = useMemo(() => videos.map((video) => video.id), [videos]);

  // A Series Detail episode selection returns here with ?videoId=... so the
  // selected episode plays in the existing feed player instead of a second,
  // duplicate player screen. The hook waits until the feed actually holds that
  // video AND the viewport has been measured, then performs exactly one
  // deterministic, non-animated alignment - and reports it, so the requested
  // episode becomes the active item at that instant rather than a viewability
  // callback later.
  // [RPQA] The ONE funnel through which playback ownership may change. Every
  // writer of `activeVideoId` goes through it, so a capture can attribute a
  // handoff to the callback that caused it instead of inferring it - and so
  // the transition sequence id stamped on every other component's lines is
  // opened in exactly one place. Mirrors, never replaces, the state: the
  // `setActiveVideoId` call below is unconditional, so behaviour is identical
  // whether or not `__DEV__` is on.
  const playbackActiveIdRef = useRef<string | undefined>(undefined);

  const requestPlaybackActive = useCallback((nextVideoId: string, source: string) => {
    const previousVideoId = playbackActiveIdRef.current;
    const isChange = previousVideoId !== nextVideoId;

    if (isChange) {
      beginPlaybackTransition();
      playbackActiveIdRef.current = nextVideoId;
    }

    rpqa('PLAYBACK_ACTIVE_REQUESTED', {
      previous: previousVideoId ?? 'none',
      next: nextVideoId,
      source,
      changed: isChange,
    });

    setActiveVideoId(nextVideoId);
  }, []);

  const handleRequestedVideoAligned = useCallback(
    (alignedVideoId: string) => requestPlaybackActive(alignedVideoId, 'requested-video-alignment'),
    [requestPlaybackActive]
  );

  const requestKey = videoRequestId ?? requestedVideoId;
  const { pendingVideoId } = useRequestedVideoAlignment({
    flatListRef,
    requestKey,
    requestedVideoId,
    videoIds,
    pageExtent: measuredPageExtent,
    onAligned: handleRequestedVideoAligned,
  });

  // [RPQA] The post-commit half of the pair above: `PLAYBACK_ACTIVE_REQUESTED`
  // is what a callback ASKED for; this is what React actually committed, and
  // therefore what `isActive` now is for every cell. The interval between the
  // two is the JS ownership delay the brief asks us to isolate.
  useEffect(() => {
    rpqa('PLAYBACK_ACTIVE_COMMITTED', { active: resolvedActiveVideoId ?? 'none' });
  }, [resolvedActiveVideoId]);

  // FlatList throws if onViewableItemsChanged's identity ever changes after
  // mount ("Changing onViewableItemsChanged on the fly is not supported"),
  // so this callback's own deps must stay stable - getProgress can't be a
  // dependency since its identity changes with every progress update.
  // Reading it through a ref keeps the callback stable while still seeing
  // fresh progress.
  const getProgressRef = useRef(getProgress);

  useEffect(() => {
    getProgressRef.current = getProgress;
  }, [getProgress]);

  // Same instability class as getProgress above, and for the same
  // underlying reason: series-progress.tsx's recordProgress (transitively,
  // via enqueueCommand/drainQueue) depends on the current identity key,
  // which changes from the guest sentinel to the real user id at the exact
  // moment a login completes - crashing this screen's mounted FlatList if
  // a login happens while Home is on screen (found during Phase 10 manual
  // QA; this identity-key dependency chain predates Phase 10 and is
  // unrelated to it, just previously unobserved because no prior manual QA
  // pass logged in from an already-mounted Home feed).
  const recordProgressRef = useRef(recordProgress);

  useEffect(() => {
    recordProgressRef.current = recordProgress;
  }, [recordProgress]);

  // Slice 15A-S1: tracks the last video id this callback already evaluated
  // for ad pacing, so a repeated fire for the SAME item (initial layout,
  // the onLayout height change, re-entry into the 80% viewport - none of
  // which are a real transition) doesn't over-count. `undefined` means
  // "nothing evaluated yet in this mount," which also deliberately skips
  // the very first activation (app opened on video 1 is not a
  // "transition"). Resets on every HomeScreen remount, matching the
  // existing handledRequestedVideoIdRef idiom above.
  const lastAdCheckedVideoIdRef = useRef<string | undefined>(undefined);

  // OWNERSHIP HANDOFF: the 50% pair. Deliberately does NOTHING but name the
  // episode that owns the player - no analytics, no ad pacing, no progress
  // write, so moving playback earlier cannot move a single reported number.
  const handlePlaybackViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: ViewToken<Video>[] }) => {
      const playingItem = viewableItems.find((viewableItem) => viewableItem.isViewable);

      if (!playingItem?.item) {
        return;
      }

      rpqa('PLAYBACK_VIEWABILITY_CALLBACK', {
        threshold: 50,
        candidate: playingItem.item.id,
        // `>=` in RN's ViewabilityHelper means TWO items can be viewable at
        // the 50/50 midpoint, and `.find()` takes the lowest index - so this
        // count is what tells a one-frame ambiguity apart from a real move.
        viewableCount: viewableItems.filter((entry) => entry.isViewable).length,
      });

      // PERF-2: the MEDIA handoff happens here, synchronously, before any
      // React state is touched. Measured on device, the setState path below
      // does not reach a player for ~620-676 ms because its commit waits out
      // the fling; this call pauses the outgoing episode and starts a prepared
      // incoming one in the same tick as the decision.
      requestFeedPlaybackHandoff(playingItem.item.id);

      // React state still updates, for `isActive`, prefetch targeting, chrome
      // and everything else declarative. It is now allowed to be late.
      requestPlaybackActive(playingItem.item.id, 'playback-viewability-50');
    },
    [requestPlaybackActive]
  );

  const handleAnalyticsViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: ViewToken<Video>[] }) => {
      const activeItem = viewableItems.find((viewableItem) => viewableItem.isViewable);

      if (!activeItem?.item) {
        return;
      }

      // [RPQA] `writesPlaybackState:false` is an assertion, not a note: this
      // callback must never be able to move playback ownership. If a capture
      // ever shows a PLAYBACK_ACTIVE_REQUESTED whose source is this callback,
      // the separation has regressed.
      rpqa('ANALYTICS_VIEWABILITY_CALLBACK', {
        threshold: 80,
        analyticsVideoId: activeItem.item.id,
        writesPlaybackState: false,
      });

      // Slice 15A-S1: onVideoTransition() is the counter-based interstitial
      // ad gate's entry point - it must fire exactly once per genuine
      // change of active video, never on a repeat fire for the same item,
      // and never for the very first activation. Module-level import, same
      // as trackEvent below — adds no dependency to this deliberately-
      // stable callback.
      if (lastAdCheckedVideoIdRef.current !== undefined
        && lastAdCheckedVideoIdRef.current !== activeItem.item.id) {
        onVideoTransition();
      }
      lastAdCheckedVideoIdRef.current = activeItem.item.id;

      // Phase 11 (11-M3): the definition of video_play is "this video
      // became the active feed item." Module-level import — adds no
      // dependency to this deliberately-stable callback.
      trackEvent('video_play', {
        videoId: activeItem.item.id,
        seriesId: activeItem.item.seriesId,
        episodeNumber: activeItem.item.episodeNumber,
      });

      // A video becoming viewable (e.g. on mount, or a scroll past it) only
      // confirms it as the last-watched item - it must not reset an
      // already-tracked playback position back to 0, or a resumed position
      // would be clobbered moments after being restored from storage.
      const existingProgress = getProgressRef.current(activeItem.item.seriesId);
      const isSameVideo = existingProgress?.lastWatchedVideoId === activeItem.item.id;

      recordProgressRef.current(
        activeItem.item.seriesId,
        activeItem.item.id,
        activeItem.item.episodeNumber,
        isSameVideo ? existingProgress.positionSeconds : 0,
        isSameVideo ? existingProgress.durationSeconds : undefined
      );
    },
    []
  );

  // VirtualizedList captures this array ONCE, in its constructor, and throws
  // if it is ever swapped afterwards - the same "not supported on the fly"
  // rule the two callbacks above are already written to satisfy. Lazy
  // `useState` (never read back, never set) rather than `useMemo`, which
  // React is explicitly free to discard and recompute: this needs a
  // guarantee of one identity for the life of the component, not a hint.
  const [viewabilityPairs] = useState(() => [
    {
      viewabilityConfig: PLAYBACK_VIEWABILITY_CONFIG,
      onViewableItemsChanged: handlePlaybackViewableItemsChanged,
    },
    {
      viewabilityConfig: ANALYTICS_VIEWABILITY_CONFIG,
      onViewableItemsChanged: handleAnalyticsViewableItemsChanged,
    },
  ]);

  // Re-snap after the page extent changes - which is what a rotation does,
  // most visibly when returning from native fullscreen. `snapToInterval` and
  // `getItemLayout` are both derived from it, so once it changes the list's
  // current scroll offset was computed against the OLD extent and the feed
  // comes to rest between two items, showing a slice of each. Scrolling back
  // to the active index restores the one-item-per-screen invariant the pager
  // depends on.
  const previousPageExtentRef = useRef<number | null>(null);
  // Which episode selection the alignment above is answering, as of the last
  // time this effect ran. Both refs are only ever read and written HERE, in
  // the effect - never during render.
  const previousRequestKeyRef = useRef(requestKey);

  useEffect(() => {
    const isNewRequest = previousRequestKeyRef.current !== requestKey;

    previousRequestKeyRef.current = requestKey;

    if (measuredPageExtent === null) {
      return;
    }

    const previousPageExtent = previousPageExtentRef.current;

    // The FIRST measurement is not a change to re-snap for: the list is still
    // at offset 0, which is the right offset for any extent.
    if (previousPageExtent === null) {
      previousPageExtentRef.current = measuredPageExtent;
      return;
    }

    if (previousPageExtent === measuredPageExtent) {
      return;
    }

    // The alignment owns the scroll in any commit where it still owes one, or
    // where a new selection just arrived: it targets the REQUESTED episode,
    // while this effect can only see the previously active one - `onAligned`'s
    // state update does not land until the next render. Both firing in one
    // commit would let this one win with the stale target. The extent change
    // is deliberately NOT recorded below in that case, so the correction stays
    // owed and is made on the next run instead of being silently dropped.
    if (pendingVideoId !== undefined || isNewRequest) {
      return;
    }

    const activeIndex = videos.findIndex((video) => video.id === resolvedActiveVideoId);

    if (activeIndex < 0) {
      return;
    }

    previousPageExtentRef.current = measuredPageExtent;

    flatListRef.current?.scrollToOffset({
      offset: measuredPageExtent * activeIndex,
      animated: false,
    });
  }, [measuredPageExtent, videos, resolvedActiveVideoId, pendingVideoId, requestKey]);

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const nextHeight = event.nativeEvent.layout.height;

    // A zero/degenerate height is a transient layout state, not a page size.
    // Accepting one would hand every consumer below a meaningless extent.
    if (!Number.isFinite(nextHeight) || nextHeight <= 0) {
      return;
    }

    setMeasuredPageExtent((currentExtent) =>
      currentExtent === nextHeight ? currentExtent : nextHeight
    );
  }, []);

  // Issue 2 (11R physical-QA remediation): a single continuous swipe/flick,
  // at any velocity, must move the feed by at most ±1 index from wherever it
  // started. `disableIntervalMomentum` below is the right platform primitive
  // but is not itself a guarantee - see `feed-paging.ts` and
  // `use-feed-paging-guard.ts` for why a deterministic corrective backstop
  // is still needed.
  const { onScrollBeginDrag, onMomentumScrollEnd } = useFeedPagingGuard({
    flatListRef,
    itemHeight: pageExtent,
    itemCount: videos.length,
  });

  // [RPQA] Pass-through wrappers: the guard's own handlers are called
  // unchanged and first, so paging behaviour is untouched. They bracket every
  // swipe in the capture, which is what turns a stream of events into
  // per-swipe timelines. `MOMENTUM_SCROLL_END` matters twice over - RN's
  // VirtualizedList does NOT recompute viewability at momentum end, so the
  // settled owner is whatever the last mid-flight frame decided.
  const handleScrollBeginDrag = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      onScrollBeginDrag(event);
      rpqa('FEED_SCROLL_BEGIN', {
        offsetY: event.nativeEvent.contentOffset.y,
        index: pageExtent > 0 ? Math.round(event.nativeEvent.contentOffset.y / pageExtent) : -1,
        active: resolvedActiveVideoId ?? 'none',
      });
    },
    [onScrollBeginDrag, pageExtent, resolvedActiveVideoId]
  );

  const handleMomentumScrollEnd = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const offsetY = event.nativeEvent.contentOffset.y;
      const landedIndex = pageExtent > 0 ? Math.round(offsetY / pageExtent) : -1;

      onMomentumScrollEnd(event);
      rpqa('MOMENTUM_SCROLL_END', {
        offsetY,
        landedIndex,
        landedVideoId: videos[landedIndex]?.id ?? 'none',
        active: resolvedActiveVideoId ?? 'none',
        // The mismatch to watch: the feed has settled on `landedVideoId` but
        // playback still belongs to `active`.
        ownerMatchesLanding: videos[landedIndex]?.id === resolvedActiveVideoId,
      });
    },
    [onMomentumScrollEnd, pageExtent, resolvedActiveVideoId, videos]
  );

  const handleShare = useCallback(async (video: Video) => {
    const message = `${video.title} - Episode ${video.episodeNumber}\n${video.caption}\n${video.playbackUrl}`;

    try {
      if (Platform.OS === 'web') {
        const webNavigator = (globalThis as { readonly navigator?: WebShareNavigator }).navigator;

        if (webNavigator?.share) {
          await webNavigator.share({
            title: video.title,
            text: message,
            url: video.playbackUrl,
          });
          return;
        }

        if (webNavigator?.clipboard?.writeText) {
          await webNavigator.clipboard.writeText(message);
          showToast(t('home.linkCopied'));
          return;
        }

        Alert.alert('Share', message);
        return;
      }

      await Share.share(
        {
          title: video.title,
          message,
          url: video.playbackUrl,
        },
        {
          dialogTitle: video.title,
        }
      );
    } catch {
      Alert.alert(t('home.shareUnavailable'), t('home.shareUnavailableHint'));
    }
  }, [showToast, t]);

  const handleToggleMute = useCallback(() => {
    setIsMuted((current) => !current);
  }, []);

  /**
   * PERF-1: one stable handler set per video id, rebuilt only when the catalog
   * or one of the stores it calls actually changes identity - never merely
   * because the active video moved, which is the case that matters.
   *
   * These were five fresh closures per cell per render, which is precisely why
   * `React.memo` could not bail out for the ~8 mounted cells a playback handoff
   * does not concern - and that fanout is the measured ~570 ms of JS between
   * PLAYBACK_ACTIVE_REQUESTED and the first effect running.
   *
   * The store functions are real dependencies rather than ref-mirrored reads:
   * an honest dependency list is what keeps a handler from calling a stale
   * store, and `react-hooks/refs` rightly rejects reading a ref here anyway.
   * If one of these ever starts churning per render it will show up as a
   * fanout regression in `feed-render-fanout.test.tsx` rather than silently.
   */
  const itemHandlers = useMemo(() => {
    const handlers = new Map<
      string,
      {
        readonly onShare: () => void;
        readonly onToggleLike: () => void;
        readonly onToggleSave: () => void;
        readonly onRecordProgress: (positionSeconds: number, durationSeconds?: number) => void;
      }
    >();

    for (const item of videos) {
      handlers.set(item.id, {
        onShare: () => {
          void handleShare(item);
        },
        onToggleLike: () => {
          // Read BEFORE toggling, so the reported value is identical to the
          // one the previous inline closure captured at render time.
          const wasLiked = getInteraction(item.id).isLiked;

          toggleLike(item.id);
          trackEvent('video_like', { videoId: item.id, value: !wasLiked });
        },
        onToggleSave: () => {
          const wasSaved = getInteraction(item.id).isSaved;

          toggleSave(item.id);
          trackEvent('video_save', { videoId: item.id, value: !wasSaved });
          showToast(wasSaved ? t('home.removedFromSaved') : t('home.addedToSaved'));
        },
        onRecordProgress: (positionSeconds: number, durationSeconds?: number) => {
          recordProgress(
            item.seriesId,
            item.id,
            item.episodeNumber,
            positionSeconds,
            durationSeconds
          );
        },
      });
    }

    return handlers;
  }, [videos, getInteraction, toggleLike, toggleSave, showToast, t, handleShare, recordProgress]);

  /**
   * PERF-1: `getSeriesById` runs `buildSeries`, which rebuilds the whole Series
   * AND every Episode object in it on every call - so these two props were new
   * identities on every render of every cell, and callback stabilisation alone
   * would never have let a shallow comparison bail.
   *
   * Deriving them once per catalog also removes an O(n) filter+sort+map per
   * cell per render, which is work the old code did ~10 times per swipe.
   */
  const episodeContextByVideoId = useMemo(() => {
    const context = new Map<
      string,
      { readonly nextEpisode?: Episode; readonly firstFreeEpisodeInSeries?: Episode }
    >();
    const seriesById = new Map(
      groupVideosIntoSeries(videos).map((series) => [series.id, series] as const)
    );

    for (const item of videos) {
      const series = seriesById.get(item.seriesId);

      context.set(item.id, {
        nextEpisode: series ? getNextEpisode(series, item.episodeNumber) : undefined,
        firstFreeEpisodeInSeries: series?.episodes.find(
          (episode) => episode.accessType === 'free' && episode.isAvailable
        ),
      });
    }

    return context;
  }, [videos]);

  const renderItem: ListRenderItem<Video> = useCallback(
    ({ item }) => {
      const interaction = getInteraction(item.id);
      const episodeContext = episodeContextByVideoId.get(item.id);
      const handlers = itemHandlers.get(item.id);
      const progress = getProgress(item.seriesId);
      const resumePositionSeconds =
        progress?.lastWatchedVideoId === item.id ? progress.positionSeconds : 0;

      // Both maps above are derived from `videos`, the same array this list
      // renders from, and both are recomputed in the same render that changes
      // it - so a rendered item always has an entry. This keeps the types
      // honest without a non-null assertion; it is unreachable in practice.
      if (!handlers) {
        return null;
      }

      return (
        <MemoizedDramaFeedItem
          video={item}
          height={pageExtent}
          // VISUAL-1: the real artwork the feed contract lacks. Looked up from
          // the one catalog-level join, never fetched per cell.
          seriesCoverUrl={seriesCoverUrlById.get(item.seriesId)}
          // REAL-FRAME-PRELOAD (product correction, 2026-09-15): the
          // immersive feed's product target is TikTok/Reels-style continuous
          // video - the incoming item's own decoded frame, never artwork
          // standing in for it. See the prop's own doc comment in
          // drama-feed-item.tsx.
          showPosterOverlay={false}
          isActive={item.id === resolvedActiveVideoId}
          isScreenFocused={isScreenFocused}
          isLiked={interaction.isLiked}
          isSaved={interaction.isSaved}
          isMuted={isMuted}
          likeCount={getLikeCount(item)}
          nextEpisode={episodeContext?.nextEpisode}
          firstFreeEpisodeInSeries={episodeContext?.firstFreeEpisodeInSeries}
          resumePositionSeconds={resumePositionSeconds}
          isClearDisplay={isClearDisplay}
          onToggleClearDisplay={setClearDisplay}
          tabBarHeight={tabBarHeight}
          onShare={handlers.onShare}
          onToggleLike={handlers.onToggleLike}
          onToggleSave={handlers.onToggleSave}
          onToggleMute={handleToggleMute}
          onRecordProgress={handlers.onRecordProgress}
        />
      );
    },
    [
      itemHandlers,
      seriesCoverUrlById,
      episodeContextByVideoId,
      handleToggleMute,
      resolvedActiveVideoId,
      tabBarHeight,
      isScreenFocused,
      pageExtent,
      isClearDisplay,
      setClearDisplay,
      getInteraction,
      getLikeCount,
      getProgress,
      isMuted,
    ]
  );

  if (isLoading && videos.length === 0) {
    return (
      <View style={[styles.container, styles.centerState]}>
        <ActivityIndicator color={Palette.primary} size="large" />
      </View>
    );
  }

  if (error) {
    return (
      <View style={[styles.container, styles.centerState]}>
        <Text style={styles.stateTitle}>{t('home.loadError')}</Text>
        {__DEV__ ? <Text style={styles.stateDetail}>{error.message}</Text> : null}
        <Pressable
          accessibilityRole="button"
          onPress={refresh}
          style={({ pressed }) => [styles.retryButton, pressed && styles.buttonPressed]}>
          <Text style={styles.retryButtonText}>{t('common.retry')}</Text>
        </Pressable>
      </View>
    );
  }

  if (videos.length === 0) {
    return (
      <View style={[styles.container, styles.centerState]}>
        <Text style={styles.stateTitle}>{t('home.empty')}</Text>
      </View>
    );
  }

  return (
    <View onLayout={handleLayout} style={styles.container} testID="feed-viewport">
      <FlatList
        ref={flatListRef}
        testID="feed-list"
        data={videos}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        // Cells are memoised, so both pieces of state that change how an item
        // renders have to be declared here or clear display would only take
        // effect on the next re-mount.
        extraData={`${resolvedActiveVideoId}:${isClearDisplay}`}
        pagingEnabled
        snapToAlignment="start"
        snapToInterval={pageExtent}
        decelerationRate="fast"
        // Issue 2: the platform-level guard against a fast fling's momentum
        // carrying the scroll view past the next snap interval. Necessary,
        // but - see `useFeedPagingGuard` - not sufficient on its own, which
        // is why `onScrollBeginDrag`/`onMomentumScrollEnd` below add a
        // deterministic correction on top of it.
        disableIntervalMomentum
        showsVerticalScrollIndicator={false}
        // BOUNDS HOW MANY NATIVE VIDEO PLAYERS EXIST AT ONCE.
        //
        // Every rendered cell is a `DramaFeedItem`, and every DramaFeedItem
        // owns an `expo-video` player - a real native decoder and its buffers,
        // not a cheap view. FlatList's default `windowSize` is 21 (ten
        // viewports either side of the visible one), so a viewer who had
        // scrolled a little way into the feed could be holding around twenty
        // of them. That is invisible on a development handset and is exactly
        // the shape of failure a 2 GB device meets first: memory pressure, then
        // decoder exhaustion, then a black frame or a kill.
        //
        // 5 keeps TWO pages either side mounted. 3 (the previous value) kept
        // only one, which silently broke the two-ahead preparation window
        // deeper than the initial batch: measured on device (HLS-STARTUP-1,
        // 2026-09-15), the N+2 target had a mounted item - and therefore a
        // player that could receive its prepared source - at publish time in
        // only 4 of 26 transitions with 3, versus 30 of 30 with 5. The cost,
        // same device: ~+60 MB PSS at rest and ~+14 MB after ten swipes.
        // `getItemLayout` above means a jump to an arbitrary index (Series
        // Detail -> a specific episode) still works exactly as before,
        // because FlatList can compute the offset without having rendered
        // the rows in between.
        //
        // `initialNumToRender` is deliberately LEFT at its default. Lowering it
        // to 1 is the usual companion to this and does bound the cold-start
        // burst too, but it also stops the episode-navigation and guest-entry
        // suites from mounting the rows they assert on - and those are the only
        // automated proof that a Series Detail tap lands on the right episode.
        // Trading that proof for a smaller first batch is a bad deal: the
        // steady-state window is what actually grows without bound as somebody
        // scrolls a long feed, and that is what `windowSize` fixes.
        //
        // `removeClippedSubviews` is deliberately NOT set: on Android it is a
        // known source of blank cells with complex children, and there is no
        // device here to prove it safe.
        windowSize={5}
        initialNumToRender={3}
        // Explicit, because the comment above is only half-true on device:
        // FlatList DEFAULTS this to `true` on Android
        // (`removeClippedSubviewsOrDefault` => `Platform.OS === 'android'`), so
        // "deliberately not set" was in fact leaving Android subview clipping
        // ON - detaching the already-mounted next cell from the native view
        // hierarchy and re-attaching it as it scrolls in, with no buffer.
        // Passing false makes the code do what that comment already intends.
        // No mount-set change: `removeClippedSubviews` is not read by
        // VirtualizedList's windowing at all, only forwarded to the native
        // scroll content view, so this costs no extra players.
        removeClippedSubviews={false}
        // OWNERSHIP HANDOFF: two independent thresholds, which is precisely
        // what this FlatList prop exists for. It cannot be combined with
        // `viewabilityConfig`/`onViewableItemsChanged` (VirtualizedList
        // throws), so the single 80% pair those used to carry now lives at
        // index 1 here, byte-for-byte identical in behaviour.
        viewabilityConfigCallbackPairs={viewabilityPairs}
        onScrollBeginDrag={handleScrollBeginDrag}
        onMomentumScrollEnd={handleMomentumScrollEnd}
        getItemLayout={(_data, index) => ({
          length: pageExtent,
          offset: pageExtent * index,
          index,
        })}
      />
      <View
        pointerEvents="none"
        style={[
          styles.brandOverlay,
          { top: insets.top + BRAND_OVERLAY_TOP_OFFSET },
          isClearDisplay && styles.brandOverlayHidden,
        ]}>
        <Text maxFontSizeMultiplier={BRAND_OVERLAY_MAX_FONT_SCALE} style={styles.brandOverlayText}>
          Red Panda
        </Text>
        <View style={styles.brandOverlayDot} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Palette.background,
  },
  centerState: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    paddingHorizontal: 32,
  },
  stateTitle: {
    fontSize: 17,
    fontFamily: FontFamily.bold,
    color: Palette.text,
    textAlign: 'center',
  },
  stateDetail: {
    fontSize: 13,
    lineHeight: 18,
    fontFamily: FontFamily.regular,
    color: Palette.textSecondary,
    textAlign: 'center',
  },
  retryButton: {
    marginTop: 8,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: Radius.md,
    backgroundColor: Palette.primary,
  },
  retryButtonText: {
    fontSize: 15,
    fontFamily: FontFamily.bold,
    color: Palette.text,
  },
  buttonPressed: {
    opacity: 0.7,
  },
  brandOverlayHidden: {
    opacity: 0,
  },
  brandOverlay: {
    position: 'absolute',
    left: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  brandOverlayText: {
    // UI polish (2026-08-22): the brand mark used to be 16/extraBold - a
    // second heavyweight line stacked directly above an 18/extraBold title,
    // so the upper-left read as one oversized text block competing with the
    // video. Dropping it to `Typography.body` (14/regular) keeps the wordmark
    // legible over moving footage (the shadow below does that work) while
    // making the TITLE unambiguously the strongest text on screen. Taken from
    // the shared token rather than a new literal, so the brand line and every
    // other body-sized string move together.
    ...Typography.body,
    color: Palette.text,
    textShadowColor: 'rgba(0, 0, 0, 0.7)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  brandOverlayDot: {
    width: 6,
    height: 6,
    borderRadius: Radius.pill,
    backgroundColor: Palette.brandRed,
  },
});
