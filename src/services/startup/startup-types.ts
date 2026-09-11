/**
 * The startup gate's own state machine, replacing the scattered
 * `if (!isHydrated) return null` / `isLoading` booleans that used to decide,
 * independently and inconsistently, when the app was "ready enough" to show.
 *
 * Two earlier stages are NOT modeled here because this machine cannot observe
 * them - `useAppStartup` (the only producer of this type) is a hook, so it
 * cannot run before React itself is mounted, and RootLayout's existing
 * `useFonts` gate (`app/_layout.tsx`) already blocks rendering until the
 * brand font loads:
 *   - BOOTING: native process start through JS bundle load. Owned by the
 *     native splash screen (app.json's expo-splash-screen config) and
 *     `SplashScreen.preventAutoHideAsync()`; unchanged by this work.
 *   - (the brand-font wait): RootLayout's `if (!fontsLoaded) return null`;
 *     unchanged by this work.
 *
 * Every value below IS reachable from `useAppStartup`:
 *   - 'restoring-session': waiting on the auth/interactions/series-progress
 *     hydration flags - the exact condition `AppContent` used to gate on
 *     directly.
 *   - 'loading-initial-feed': session restored, the video catalog's first
 *     fetch is still in flight.
 *   - 'preparing-first-playback': feed loaded successfully with at least one
 *     video; warming the first item's playback authorization (Phase 7 HLS
 *     warmup).
 *   - 'ready': everything above finished naturally, within the startup gate's
 *     timeout.
 *   - 'degraded-ready': the startup gate's timeout elapsed before feed load
 *     and/or playback warmup finished. Home mounts anyway - its own existing
 *     loading/error/retry UI (`app/(tabs)/index.tsx`) takes over from here.
 *   - 'error-recoverable': the feed fetch itself failed. Home mounts anyway
 *     and renders its existing error+retry state immediately, without
 *     waiting out the timeout - there is nothing left to wait for.
 */
export type StartupPhase =
  | 'restoring-session'
  | 'loading-initial-feed'
  | 'preparing-first-playback'
  | 'ready'
  | 'degraded-ready'
  | 'error-recoverable';

/**
 * Millisecond timestamps (`Date.now()`) for each milestone the gate actually
 * observes, `null` until reached. Dev-only - see `useAppStartup`'s timing log
 * - never persisted, never sent to any telemetry provider.
 */
export type StartupTimings = {
  readonly sessionRestoredAt: number | null;
  readonly feedReadyAt: number | null;
  readonly playbackPreparedAt: number | null;
  readonly readyAt: number | null;
};

export const READY_STARTUP_PHASES: ReadonlySet<StartupPhase> = new Set([
  'ready',
  'degraded-ready',
  'error-recoverable',
]);
