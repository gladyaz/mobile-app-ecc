# Startup preload flow

How Red Panda goes from cold launch to a Home feed with its first video ready
to play, and what to check if that sequence looks slow or wrong.

## Sequence

```
native splash (app.json + SplashScreen.preventAutoHideAsync)
  -> RootLayout waits on useFonts()                          [unchanged]
  -> provider tree mounts; VideoCatalogProvider starts its
     one-and-only feed fetch here, independent of everything
     below                                                    [unchanged]
  -> AppContent: useAppStartup() gate (NEW)
       restoring-session      (auth + interactions + series-progress hydration)
       loading-initial-feed   (waiting on the feed fetch above)
       preparing-first-playback (warming videos[0]'s playback contract)
       -> ready | degraded-ready | error-recoverable
  -> AnimatedSplashOverlay plays out (hides native splash, ~600ms
     brand transition)                                        [unchanged]
  -> once BOTH the overlay has finished AND the gate is ready:
     Stack mounts -> (tabs) -> Home
```

The native splash and its brand-transition overlay
(`components/animated-icon.tsx`) are **unchanged**. The only new UI is
`StartupPreloadScreen`, which appears only when the overlay has already
finished but the gate has not - i.e. only on the slow path.

## The state machine

`hooks/use-app-startup.ts` (`StartupPhase`, `services/startup/startup-types.ts`).
Two conceptual earlier stages - native process start, and the font-load wait
- aren't part of this machine: they're owned by code that already existed
(`SplashScreen.preventAutoHideAsync()`, `RootLayout`'s `useFonts` gate) and
this hook can't observe them (it's a hook - it only runs once React does).

| Phase | Meaning | Home mounts? |
|---|---|---|
| `restoring-session` | waiting on auth/interactions/series-progress hydration | no |
| `loading-initial-feed` | session restored, feed fetch in flight | no |
| `preparing-first-playback` | feed loaded (1+ video), warming the first item's playback contract | no |
| `ready` | everything above finished naturally | yes |
| `degraded-ready` | the timeout elapsed before feed/warmup finished | yes |
| `error-recoverable` | the feed fetch itself failed | yes, immediately |

`isReady` is true for the last three. `AppContent` mounts the Stack (and
therefore Home) exactly once, the first time `isReady` becomes true - never
before, never a second time.

**The result latches.** Once `isReady` first becomes true, `useAppStartup`
freezes `phase`/`isReady` permanently for the rest of that JS instance's
life, regardless of what the feed/hydration inputs do afterward. This
matters concretely: tapping Retry on Home's own error state flips
`useVideoCatalog().isLoading` back to `true`, which - without the latch -
would recompute the gate back to `loading-initial-feed` and unmount the
entire `<Stack>` (Home, navigation, everything) out from under the user.
The gate is a one-time decision made at cold start; every reload after that
is Home's own existing loading/error UI's job, not this gate's.

## Readiness boundary (Phase 8 of the spec)

Home is not gated on an actual rendered first frame - that would be circular
(Home has to exist for its player to render). The boundary is: **feed data
available + first item's playback contract resolved (or definitively
unavailable) + player/source prepared enough for Home to take ownership.**
"Prepared enough" does *not* mean a second player is created ahead of time
(see [HLS warmup scope](#hls-warmup-scope) below) - it means the contract is
already resolved and cached, so `DramaFeedItem`'s own, single player gets a
real source on its very first render instead of waiting through its normal
fetch pipeline.

## Timeout / degraded mode

One bounded wait, `MAX_STARTUP_GATE_MS` (5000ms, `hooks/use-app-startup.ts`),
started the moment session restoration finishes. If the feed and/or the
playback warmup haven't both settled by then, the gate releases into
`degraded-ready` (or `error-recoverable` if the feed already failed) and Home
mounts anyway - its own existing loading spinner / error+retry UI
(`app/(tabs)/index.tsx`) takes over from there. 5s is a soft UX budget, well
inside the API client's own 20s hard request timeout
(`services/api/client.ts`) - nobody waits the full 20s staring at a splash.

## Guest-first

Unchanged and untouched: there is no auth check anywhere in this gate.
`restoring-session` waits on hydration *settling* (guest or restored,
either outcome), never on being signed in. Google Sign-In remains
button-triggered only; WhatsApp remains gated by
`EXPO_PUBLIC_WHATSAPP_AUTH_ENABLED` exactly as before - this feature does not
touch either.

## HLS warmup scope

`services/playback/playback-warmup-cache.ts`. Once the feed loads, the gate
calls `getPlaybackAuthorization(videos[0].id)` **once**, for the first item
only - never its FlatList neighbors (`drama-feed-item.tsx`'s own comments
document a real 429-storm regression from over-eager neighbor fetching; this
warmup deliberately stays outside that risk). The resolved contract is
cached and consumed by `DramaFeedItem.requestAuthorization` the first time it
runs for that same video id, instead of firing a duplicate network request -
a cache miss (wrong id, no warmup, or an expired grant) falls through to the
exact same fetch path that existed before this feature. No second player is
ever created; the native manifest fetch still happens exactly once, inside
`expo-video`'s own player, when `DramaFeedItem` mounts.

## Cold start vs. warm resume

No `AppState` logic was added anywhere in this feature, on purpose. The
gate's state lives in `AppContent`, which - like the `isHydrated` check it
replaced - mounts once for the life of the JS instance and is never
unmounted by backgrounding/foregrounding. A warm resume therefore never
re-enters `restoring-session`; it simply finds the gate already settled.
**Do not** wire an `AppState` subscription into `useAppStartup` - that would
reintroduce a full cold-start replay on every app switch.

## Debugging startup performance

In `__DEV__`, `useAppStartup` logs one line to the console once the gate
reaches `ready`/`degraded-ready`/`error-recoverable`:

```
[startup] ready {
  sessionRestoreToFeedReady: '42ms',
  feedReadyToPlaybackPrepared: '118ms',
  totalFromSessionRestored: '160ms',
}
```

Relative durations only - never a URL, token, or signed playback link.
Production logs are unaffected (the check is `__DEV__`-gated, no new
telemetry provider).

## Physical Android QA checklist

Not yet run against a physical device as part of this change - the items
below are what to walk through before sign-off. Watch for: the native
splash, whether the new preload screen appears (or is correctly skipped),
Home's actual appearance, first playable content, black screens, duplicate
audio/video, spinner behavior, retry behavior, and crashes.

- [ ] **A. Cold launch - Wi-Fi**: fast path expected; preload screen should
      not appear, or only briefly.
- [ ] **B. Cold launch - mobile data**: same as A, allow for higher latency.
- [ ] **C. Cold launch - throttled/slow network** (Android Studio network
      profile, or a real slow connection): preload screen should appear and
      hold branding steady (no flicker) until Home appears with content
      already loaded or already loading.
- [ ] **D. Cold launch - fully offline**: expect the gate to release into
      `degraded-ready` after ~5s, landing on Home's existing error/retry
      state - never stuck on the preload screen indefinitely.
- [ ] **E. Guest user** (no prior login): confirm Home is reachable with no
      login prompt anywhere in the sequence.
- [ ] **F. Persisted authenticated user**: confirm the same sequence timing,
      with the correct signed-in state visible once Home appears.
- [ ] **G. Kill app -> reopen**: a true cold start; confirm the full sequence
      re-runs correctly (this is expected and correct - it's a new JS
      instance).
- [ ] **H. Background -> resume**: confirm the preload/native splash never
      reappears and the feed/player state is exactly as left.
- [ ] **I. First video playback**: confirm the first item begins playing
      promptly once Home appears, with no duplicate audio and no black
      frame.
- [ ] **J. Swipe immediately after Home appears**: confirm the swipe is not
      swallowed and does not double-trigger a playback-contract fetch for
      either item.
- [ ] **K. HLS recovery after a brief network interruption**: confirm the
      existing recovery/retry mechanism still engages exactly as before -
      this feature does not touch it.

Do not generate production ad traffic while running this checklist.
