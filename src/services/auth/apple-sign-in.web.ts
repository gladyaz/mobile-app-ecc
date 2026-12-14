import type { AppleSignInResult } from '@/services/auth/apple-sign-in-contract';

export type { AppleSignInResult };

/**
 * The web counterpart to `apple-sign-in.ts`. Metro picks this file for
 * `platform: web` (the same `*.web.ts` convention already used by
 * `google-sign-in.web.ts`, `services/ads/interstitial-adapter.web.ts`,
 * `use-color-scheme.web.ts` and `animated-icon.web.tsx`), so
 * `expo-apple-authentication` is never RESOLVED into the web bundle at all.
 *
 * That build-time exclusion is the whole point of this file, and it is not
 * something a `Platform.OS` guard inside the native adapter could achieve:
 * Metro resolves the `require()` under such a guard at BUILD time whichever
 * branch would actually run. The Google adapter's web file explains the same
 * mechanism at length; the AdMob one learned it the hard way.
 *
 * Every import here is `import type`, so nothing survives into the emitted
 * web bundle beyond the three functions below. Adding a value import from the
 * native adapter would defeat the boundary -
 * `apple-web-import-boundary.test.ts` fails loudly if that happens.
 *
 * Note that Expo's own docs state `expo-apple-authentication` "does not yet
 * support Android or web", so this shim is not a temporary gap being papered
 * over - it is the permanent, correct answer for the platform.
 */

/** Web has no Sign in with Apple, so the login screen hides the button rather
 * than offering something it would then have to refuse. */
export function isAppleSignInSupported(): boolean {
  return false;
}

/** Always false on web. Mirrors the native adapter's async availability
 * check so callers need no platform branch of their own. */
export async function isAppleSignInAvailable(): Promise<boolean> {
  return false;
}

/** Mirrors the native adapter's contract: an expected, non-throwing outcome.
 * `stores/auth.tsx` maps `unsupported` to "no session, no error toast",
 * exactly as it does for a cancelled sheet. */
export async function signInWithApple(): Promise<AppleSignInResult> {
  return { status: 'unsupported' };
}
