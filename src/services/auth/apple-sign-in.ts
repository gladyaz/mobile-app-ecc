import { createRawNonce, hashNonce } from '@/services/auth/apple-nonce';
import {
  isApplePlatform,
  type AppleSignInResult,
} from '@/services/auth/apple-sign-in-contract';

export type { AppleSignInResult };

/**
 * The native (iOS) Apple provider adapter, and the ONLY module allowed to
 * import `expo-apple-authentication`.
 *
 * Web never reaches this file: `apple-sign-in.web.ts` sits next to it and
 * Metro resolves that one for `platform: web`, so the native module is
 * excluded from the web bundle at BUILD time. This mirrors exactly what
 * `google-sign-in.ts` does for the Google SDK - including why the `require()`
 * stays inside the function body - and
 * `apple-web-import-boundary.test.ts` fails loudly if the boundary is broken.
 *
 * Library choice (checked 2026-09-22 against the SDK 57 docs at
 * https://docs.expo.dev/versions/v57.0.0/sdk/apple-authentication/, not from
 * memory): `expo-apple-authentication` is Expo's own module for this and the
 * one the docs point at. Its pinned SDK 57 version comes from
 * `expo/bundledNativeModules.json`. It supports iOS only - the docs state it
 * "does not yet support Android or web" - which is why every entry point here
 * is gated on `isApplePlatform()` rather than on a generic "not web" test.
 *
 * What this adapter is and is not: it obtains an Apple IDENTITY TOKEN and the
 * raw nonce it is bound to, and hands both back. It never becomes the app's
 * session. `stores/auth.tsx` exchanges them for the app's own access/refresh
 * pair through `provider-auth-service.ts`, and only that pair is persisted.
 */

type AppleAuthenticationModule = typeof import('expo-apple-authentication');

function loadModule(): AppleAuthenticationModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('expo-apple-authentication') as AppleAuthenticationModule;
}

/**
 * Apple's documented rejection code when the person dismisses the sheet.
 *
 * A CANCEL ARRIVES AS A THROWN ERROR, not as a result value - which is the
 * one place this adapter's shape differs from the Google one, where the SDK
 * returns a `isCancelledResponse` branch. Translating it back into an
 * ordinary outcome here is what keeps `AppleSignInResult` honest: dismissing
 * a sheet is not a failure, and a caller must not have to distinguish it from
 * one inside a `catch`.
 */
const CANCELLED_ERROR_CODE = 'ERR_REQUEST_CANCELED';

function isCancellation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === CANCELLED_ERROR_CODE
  );
}

/**
 * Whether this platform can present Sign in with Apple at all. Synchronous
 * and coarse - it answers for the PLATFORM. The per-device answer (which also
 * accounts for the iOS version) is `isAppleSignInAvailable()`.
 */
export function isAppleSignInSupported(): boolean {
  return isApplePlatform();
}

/**
 * Whether THIS DEVICE can present Sign in with Apple, per Apple itself.
 *
 * Asynchronous because the underlying check is, and authoritative in a way no
 * synchronous test can be: it accounts for the OS version, not just the
 * platform. The login screen resolves this once on mount and hides the button
 * unless it answers true, so the control is never offered to a device that
 * would refuse it.
 *
 * Returns false rather than throwing if the native module is unavailable for
 * any reason - a build that somehow lacks it must hide the button, not crash
 * the login screen.
 */
export async function isAppleSignInAvailable(): Promise<boolean> {
  if (!isAppleSignInSupported()) {
    return false;
  }

  try {
    return await loadModule().isAvailableAsync();
  } catch {
    return false;
  }
}

/**
 * Formats Apple's tokenized name parts into one display string.
 *
 * Apple delivers a `fullName` OBJECT (`givenName`, `familyName`, and four
 * more parts, each independently nullable) rather than a string, and only on
 * the FIRST authorization. Given name and family name are the only two parts
 * joined here: prefixes, suffixes and nicknames are real fields but including
 * them produces labels nobody wants to see in a profile header, and the
 * middle name adds length without adding recognition.
 *
 * Returns `undefined` - never an empty string - when Apple sent nothing
 * usable, so the caller's "Apple said nothing this time" branch is a simple
 * absence check. See `AppleSignInResult.fullName` for why that case is
 * ordinary rather than exceptional.
 */
function formatFullName(
  fullName: { givenName: string | null; familyName: string | null } | null
): string | undefined {
  if (!fullName) {
    return undefined;
  }

  const combined = [fullName.givenName, fullName.familyName]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .map((part) => part.trim())
    .join(' ');

  return combined.length > 0 ? combined : undefined;
}

/**
 * Runs the native Sign in with Apple sheet and returns its identity token
 * plus the raw nonce that token is bound to.
 *
 * Never throws for an expected outcome - a cancel, an unsupported platform,
 * or a native failure each come back as their own `AppleSignInResult` branch,
 * so the caller can react without a try/catch around control flow. Same
 * contract `signInWithGoogle` establishes.
 *
 * THE NONCE IS GENERATED HERE, PER CALL, and is never cached: the raw value
 * is what binds this one token to this one attempt (see `apple-nonce.ts`).
 * The HASH goes to Apple; the RAW value is returned for the backend.
 *
 * Scopes requested are `FULL_NAME` and `EMAIL`. Both are honoured only on the
 * first authorization - Apple returns neither on subsequent ones, and the
 * email additionally may be a Private Relay alias. Neither is a failure, and
 * neither is relied on: the backend reads the email out of the verified
 * token, and the name is a display string only.
 */
export async function signInWithApple(): Promise<AppleSignInResult> {
  if (!isAppleSignInSupported()) {
    return { status: 'unsupported' };
  }

  const AppleAuthentication = loadModule();

  try {
    // Asked again here, not just at render time: the screen's cached answer
    // could be stale, and presenting the sheet on a device that cannot show
    // it produces a far less legible native error than this branch.
    if (!(await AppleAuthentication.isAvailableAsync())) {
      return { status: 'unsupported' };
    }

    const rawNonce = createRawNonce();

    const credential = await AppleAuthentication.signInAsync({
      requestedScopes: [
        AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
        AppleAuthentication.AppleAuthenticationScope.EMAIL,
      ],
      // THE HASH, NOT THE RAW VALUE. Apple echoes whatever is passed here
      // verbatim into the token's `nonce` claim, and the backend expects to
      // find SHA-256(rawNonce) there. Passing `rawNonce` directly is the
      // single most likely way to break this flow - see `apple-nonce.ts`.
      nonce: await hashNonce(rawNonce),
    });

    const { identityToken } = credential;

    if (!identityToken) {
      // Documented as nullable by the module. There is no useful recovery:
      // without the token there is nothing to exchange, and the backend is
      // the only thing that can turn one into a session.
      return {
        status: 'failed',
        reason: 'Apple returned no identity token.',
      };
    }

    return {
      status: 'success',
      identityToken,
      rawNonce,
      fullName: formatFullName(credential.fullName),
    };
  } catch (error) {
    if (isCancellation(error)) {
      return { status: 'cancelled' };
    }

    return {
      status: 'failed',
      reason: error instanceof Error ? error.message : 'Apple sign-in failed.',
    };
  }
}
