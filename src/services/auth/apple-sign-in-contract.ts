import { Platform } from 'react-native';

/**
 * The platform-independent half of the Apple provider adapter: the result
 * shape both `apple-sign-in.ts` (native) and `apple-sign-in.web.ts` (web)
 * return, plus the support check they share.
 *
 * Nothing here imports the native module, so this module is safe on every
 * platform - see `apple-sign-in.web.ts` for why that separation is what keeps
 * the Expo Web bundle building. Mirrors `google-sign-in-contract.ts`
 * deliberately, so the two providers are one pattern rather than two.
 *
 * ================ WHY THERE IS NO `resolveAppleConfig()` HERE ================
 *
 * Its Google counterpart exists because Google sign-in needs project-specific
 * CLIENT IDS injected from the environment, and a build without them can only
 * fail at the moment somebody taps the button. Apple needs no such value: the
 * audience is the app's own BUNDLE ID, which is already in the binary, and
 * the capability is carried by an ENTITLEMENT rather than by configuration.
 *
 * So "is this build configured for Apple?" is not a question with a runtime
 * answer the way it is for Google - it is a question about the binary, and
 * `AppleAuthentication.isAvailableAsync()` is the only honest way to ask it.
 * Inventing an env-var check here would add a knob that could disagree with
 * the entitlement, which is strictly worse than having no knob.
 */

/**
 * What an Apple sign-in attempt produced. Every branch is something a caller
 * must be able to tell apart, and none of them is an invented success:
 *
 * - `success`     - Apple returned an identity token AND the raw nonce it was
 *                   bound to. Both still have to be exchanged with the Red
 *                   Panda backend before any session exists.
 * - `cancelled`   - the person dismissed the sheet. Not an error; show nothing.
 * - `unsupported` - this platform/OS cannot present Sign in with Apple at all
 *                   (Android, web, or an iOS version below 13). The button is
 *                   hidden rather than offered and then refused.
 * - `failed`      - the native module threw for any other reason. `reason` is
 *                   for logging, never for UI copy.
 *
 * NOTE THE ABSENT BRANCH: there is no `unconfigured`. See the module comment
 * above - Apple has nothing to configure at runtime, so a state that would
 * mean "this build has no Apple credentials" does not exist.
 */
export type AppleSignInResult =
  | {
      readonly status: 'success';
      /** The compact JWS Apple signed. One-shot: sent once, never persisted. */
      readonly identityToken: string;
      /**
       * The RAW nonce, whose SHA-256 was handed to Apple and which Apple
       * echoed (hashed) into the token's `nonce` claim.
       *
       * IT TRAVELS WITH THE TOKEN AND IS USELESS WITHOUT IT. The backend
       * re-hashes this and requires the result to equal the signed claim,
       * which is what stops a captured token from being replayed against a
       * different sign-in attempt.
       */
      readonly rawNonce: string;
      /**
       * The person's name, formatted from Apple's `fullName` parts.
       *
       * PRESENT ON THE FIRST AUTHORIZATION ONLY, and `undefined` on every
       * sign-in after it - that is Apple's documented behaviour, not a
       * failure. Consumers must never treat `undefined` as "this person has
       * no name" or write it over one that already exists.
       */
      readonly fullName?: string;
    }
  | { readonly status: 'cancelled' }
  | { readonly status: 'unsupported' }
  | { readonly status: 'failed'; readonly reason: string };

/**
 * Whether this platform could present Sign in with Apple at all, judged
 * WITHOUT loading the native module.
 *
 * A cheap, synchronous pre-filter, and deliberately not the whole answer: it
 * rules out the platforms where the feature cannot exist (anything that is
 * not iOS), while the authoritative per-DEVICE check is
 * `AppleAuthentication.isAvailableAsync()` in the native adapter, which also
 * accounts for the OS version. Keeping the coarse check here means the login
 * screen can decide whether to even ask the async question.
 *
 * `Platform.OS === 'ios'` rather than `!== 'web'`: unlike Google sign-in,
 * this genuinely does not exist on Android, so an Android build must not
 * render the button. That is an App Store requirement in reverse - Apple
 * requires the button on ITS platform, and Google Play would be showing users
 * a control that cannot work.
 */
export function isApplePlatform(): boolean {
  return Platform.OS === 'ios';
}
