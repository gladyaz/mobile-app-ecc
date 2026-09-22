import * as AppleAuthentication from 'expo-apple-authentication';
import { StyleSheet } from 'react-native';

import { Radius } from '@/constants/theme';

/**
 * Apple's own "Continue with Apple" button, rendered by the system.
 *
 * ================== WHY THIS IS NOT AN `AuthProviderButton` ==================
 *
 * Every other provider on the login screen uses this app's own
 * `AuthProviderButton` - a bordered row with a coloured badge. Apple is the
 * one that may not: the Human Interface Guidelines require Apple's approved
 * title, the official logo asset, approved colours and proportions, and the
 * App Store Review Guidelines treat a home-made Apple button as a rejection
 * reason. `ASAuthorizationAppleIDButton` - which this wraps - is automatically
 * approved, automatically LOCALIZED (it says "Continue with Apple" in the
 * viewer's language with no work from us) and automatically accessible.
 *
 * So the deliberate trade is: visual consistency with the other provider rows
 * loses to compliance. What IS matched is the geometry - the same
 * `CONTROL_HEIGHT` and corner radius as every other control in the auth stack
 * - so the button sits in the rhythm of the screen even though its interior
 * is Apple's.
 *
 * ============ TWO STYLE PROPERTIES THAT ARE NOT OURS TO SET ============
 *
 * `backgroundColor` and `borderRadius` must NOT be set through `style`. Expo's
 * own docs state this plainly: it does not work, and it is against the App
 * Store Guidelines. The colour is chosen with `buttonStyle` (from Apple's
 * three approved options) and the radius with the dedicated `cornerRadius`
 * prop. Height and width DO have to come from `style` - without them the
 * native button does not appear at all, which is the single most common way
 * this component ends up invisible.
 *
 * ==================== RENDERING IS ALREADY FAIL-SAFE ====================
 *
 * `AppleAuthenticationButton` returns `null` when the native view is
 * unavailable (warning in `__DEV__` only), so this cannot crash a platform
 * that lacks it. The login screen still gates on
 * `isAppleSignInAvailable()` before mounting it, because a silently absent
 * button would leave an orphaned divider and heading on the screen - the
 * component failing safe is not the same as the screen looking right.
 */

/**
 * WHITE, not black, and this is a legibility decision rather than a taste
 * one: the auth screens sit on `Palette.background` (`#0D0D0F`), and Apple's
 * BLACK button on a near-black surface reads as an empty rectangle with text
 * floating in it. `WHITE` is one of Apple's three approved styles, so the
 * choice stays inside the guidelines while remaining visible.
 *
 * `WHITE_OUTLINE` would also be legible, but its hairline border against this
 * background produces a weaker tap target than the solid fill next to a
 * bordered Google row.
 */
const BUTTON_STYLE = AppleAuthentication.AppleAuthenticationButtonStyle.WHITE;

/**
 * "Continue with Apple" rather than "Sign in with Apple".
 *
 * The endpoint behind it signs in OR signs up depending on server state the
 * client cannot see (`POST /auth/apple` answers 200 either way, deliberately,
 * so the status is not an account-existence oracle). "Continue" is the only
 * one of Apple's approved titles that is true in both cases, and it matches
 * the wording of the Google row beside it ("Lanjutkan dengan Google").
 */
const BUTTON_TYPE = AppleAuthentication.AppleAuthenticationButtonType.CONTINUE;

/** Matches `CONTROL_HEIGHT` in `auth-primitives.tsx`. Duplicated rather than
 * imported because that constant is private to that module, and exporting a
 * layout constant purely to satisfy Apple's button would invert which file
 * owns the screen's rhythm. */
const CONTROL_HEIGHT = 52;

type AppleSignInButtonProps = {
  readonly onPress: () => void;
  readonly testID?: string;
};

export function AppleSignInButton({ onPress, testID }: AppleSignInButtonProps) {
  return (
    <AppleAuthentication.AppleAuthenticationButton
      buttonStyle={BUTTON_STYLE}
      buttonType={BUTTON_TYPE}
      cornerRadius={Radius.xl}
      onPress={onPress}
      style={styles.button}
      testID={testID}
    />
  );
}

const styles = StyleSheet.create({
  // Height and width are REQUIRED - the native button renders at zero size
  // without them. Neither backgroundColor nor borderRadius appears here on
  // purpose; see the module comment.
  button: {
    width: '100%',
    height: CONTROL_HEIGHT,
  },
});
