/**
 * The web counterpart to `apple-sign-in-button.tsx`. Metro resolves this file
 * for `platform: web`, so `expo-apple-authentication` is never pulled into
 * the web bundle - the same build-time exclusion
 * `services/auth/apple-sign-in.web.ts` performs for the adapter, and the same
 * `*.web.tsx` convention `components/animated-icon.web.tsx` already uses.
 *
 * It renders nothing because there is nothing to render: Expo's docs state
 * the module "does not yet support Android or web", and
 * `services/auth/provider-availability.ts` already keeps the login screen
 * from offering the method here. This component existing at all is what lets
 * the screen import it unconditionally instead of branching on platform at
 * the call site.
 */

type AppleSignInButtonProps = {
  readonly onPress: () => void;
  readonly testID?: string;
};

export function AppleSignInButton(_props: AppleSignInButtonProps) {
  return null;
}
