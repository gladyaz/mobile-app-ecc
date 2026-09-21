import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';

import {
  getAccountDeletionUrl,
  getPrivacyPolicyUrl,
  getSupportUrl,
  getTermsUrl,
  hasAnyLegalUrl,
} from '@/constants/legal';
import { FontFamily, Gradients, Palette, Radius } from '@/constants/theme';
import {
  isAdPrivacyOptionsRequired,
  showAdPrivacyOptionsForm,
} from '@/services/ads/consent-gate';
import { isInternalScreenEnabled } from '@/services/debug/internal-screens';
import { isDemoMode } from '@/services/demo/demo-mode';
import { openExternalUrl } from '@/services/links/open-external-url';
import { resetAllPersistedState } from '@/services/storage/local-storage';
import { useAuth } from '@/stores/auth';
import { LANGUAGE_LABELS, LANGUAGES } from '@/services/i18n/translations';
import { useTranslation } from '@/stores/language';
import { useToast } from '@/stores/toast';
import { useVideoInteractions } from '@/stores/video-interactions';

/**
 * Links to the app's public support and legal pages.
 *
 * Rendered ONLY for the URLs a build actually has. Google Play requires a
 * privacy policy for an app that collects account data and serves ads, and a
 * web account-deletion page reachable without installing the app; App Store
 * Review additionally expects reachable support contact information. A row that
 * opens a 404 is worse than no row, so each one appears only when its page has
 * been published. See constants/legal.ts; publishing the pages is a
 * configuration step, not a code change.
 *
 * The browser-opening itself lives in `services/links/open-external-url.ts`,
 * because `app/account-data.tsx` now offers the account-deletion page too and
 * both surfaces must keep the same fallback behaviour.
 */
function LegalLinks() {
  const { t } = useTranslation();
  const { showToast } = useToast();

  // UMP's integration requirement is not only "show a form once". Where
  // `privacyOptionsRequirementStatus` is REQUIRED - the whole EEA and UK - the
  // app must ALSO expose a persistent control that reopens it, so somebody who
  // accepted personalised ads at first launch has a route back. Without one the
  // first-launch choice is permanent. Rendered only where Google says it is
  // required, so no other region grows a row that opens nothing.
  const showsAdPrivacyOptions = isAdPrivacyOptionsRequired();

  if (!hasAnyLegalUrl() && !showsAdPrivacyOptions) {
    return null;
  }

  // Support sits ABOVE the deletion request on purpose: it is the row that can
  // still help, and the one below it ends an account. Ordering the destructive
  // affordance last is the same reasoning the Data & Privacy screen applies to
  // its own danger zone.
  const rows = [
    { key: 'privacy', label: t('profile.privacyPolicy'), url: getPrivacyPolicyUrl() },
    { key: 'terms', label: t('profile.termsOfService'), url: getTermsUrl() },
    { key: 'support', label: t('profile.support'), url: getSupportUrl() },
    { key: 'deletion', label: t('profile.deleteAccountHelp'), url: getAccountDeletionUrl() },
  ].filter((row): row is { key: string; label: string; url: string } => Boolean(row.url));

  /**
   * Says so when a link cannot be opened.
   *
   * The fallback chain itself is `openExternalUrl`'s job; what stays here is
   * the only part that needs this component's context - the translated toast.
   * A `false` result must never be discarded: that would turn a
   * legally-required row into one that silently does nothing when tapped.
   */
  const openExternal = async (url: string) => {
    const wasOpened = await openExternalUrl(url);

    if (!wasOpened) {
      showToast(t('profile.linkUnavailable'));
    }
  };

  return (
    <View style={styles.legalSection} testID="profile-legal-section">
      <Text style={styles.legalSectionTitle}>{t('profile.legalSection')}</Text>
      {rows.map((row) => (
        <Pressable
          accessibilityRole="link"
          key={row.key}
          onPress={() => {
            void openExternal(row.url);
          }}
          style={({ pressed }) => [styles.legalRow, pressed && styles.buttonPressed]}
          testID={`profile-legal-${row.key}`}>
          <Text style={styles.legalRowText}>{row.label}</Text>
          <SymbolView
            name={{ ios: 'arrow.up.right', android: 'open_in_new', web: 'open_in_new' }}
            size={14}
            tintColor={Palette.textDisabled}
          />
        </Pressable>
      ))}
      {showsAdPrivacyOptions ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            void showAdPrivacyOptionsForm().then((wasShown) => {
              if (!wasShown) {
                showToast(t('profile.adPrivacyOptionsFailed'));
              }
            });
          }}
          style={({ pressed }) => [styles.legalRow, pressed && styles.buttonPressed]}
          testID="profile-ad-privacy-options">
          <Text style={styles.legalRowText}>{t('profile.adPrivacyOptions')}</Text>
          <SymbolView
            name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }}
            size={14}
            tintColor={Palette.textDisabled}
          />
        </Pressable>
      ) : null}
    </View>
  );
}

// Development-only escape hatch to clear persisted auth/likes/saved/watch
// progress. Storage is cleared immediately; in-memory state for the
// current session still needs a manual app reload to pick that up, since
// there's no cross-platform way to force-remount every provider from here.
function DevResetButton() {
  if (!__DEV__) {
    return null;
  }

  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => {
        void resetAllPersistedState().then(() => {
          Alert.alert('Local data cleared', 'Reload the app to see the reset state.');
        });
      }}
      style={({ pressed }) => [styles.devResetButton, pressed && styles.buttonPressed]}>
      <Text style={styles.devResetButtonText}>Reset Local Data (Dev)</Text>
    </Pressable>
  );
}

/**
 * Rendered in both the signed-in and the guest branch. Language is a device
 * preference, not an account setting - leaving it behind the signed-in state
 * would make it unreachable for exactly the person most likely to need it.
 */
function LanguagePicker() {
  const { t, language, setLanguage } = useTranslation();

  return (
    <View style={styles.languageSection}>
      <Text style={styles.languageLabel}>{t('profile.language')}</Text>
      <View style={styles.languageRow}>
        {LANGUAGES.map((code) => {
          const isSelected = code === language;

          return (
            <Pressable
              key={code}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected }}
              onPress={() => setLanguage(code)}
              style={({ pressed }) => [
                styles.languageChip,
                isSelected && styles.languageChipSelected,
                pressed && styles.buttonPressed,
              ]}>
              <Text
                style={[styles.languageChipText, isSelected && styles.languageChipTextSelected]}>
                {LANGUAGE_LABELS[code]}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export default function ProfileScreen() {
  const { t } = useTranslation();
  const { isAuthenticated, logout, user } = useAuth();
  const { savedVideoIds, likedVideoIds } = useVideoInteractions();
  const { showToast } = useToast();

  if (isAuthenticated && user) {
    // Never `user.id`: a cuid is a database key, and rendering one where a
    // name goes looks like a name the account actually has. A neutral
    // label is the honest fallback when there is no displayName and no
    // email local part to derive one from.
    const displayName = user.name ?? t('profile.accountFallbackName');

    return (
      <View style={styles.container}>
        <Text style={styles.title}>{t('profile.title')}</Text>

        <View style={styles.identityRow}>
          <LinearGradient
            colors={Gradients.primary}
            end={{ x: 1, y: 1 }}
            start={{ x: 0, y: 0 }}
            style={styles.avatar}>
            <Text style={styles.avatarText}>{displayName.charAt(0)}</Text>
          </LinearGradient>
          <View style={styles.identityText}>
            <Text style={styles.name} testID="profile-name">
              {displayName}
            </Text>
            {user.username ? (
              <Text style={styles.username} testID="profile-username">
                @{user.username}
              </Text>
            ) : null}
            {/* An account can genuinely have no email address - a
                WhatsApp-only one always does, and so does a Google account
                whose token did not assert `email_verified`. The row is
                OMITTED rather than filled in: an empty line reads as a
                loading bug, and inventing an address (a synthetic
                `…@whatsapp.local`, or the user id) would be claiming an
                identity the account does not have. What it says instead is
                the truth, and Account Security shows the masked identifier
                the backend does consider safe to display. */}
            <Text style={styles.email} testID="profile-email">
              {user.email ?? t('profile.noEmail')}
            </Text>
          </View>
        </View>

        <View style={styles.statsRow}>
          <View style={styles.statsBox}>
            <Text style={[styles.statsValue, styles.statsValuePrimary]}>
              {savedVideoIds.length}
            </Text>
            <Text style={styles.statsLabel}>{t('profile.savedCount')}</Text>
          </View>
          <View style={styles.statsBox}>
            <Text style={styles.statsValue}>{likedVideoIds.length}</Text>
            <Text style={styles.statsLabel}>{t('profile.likedCount')}</Text>
          </View>
        </View>

        <LanguagePicker />

        {/* Every destination below needs the backend: password change and
            session management, data export and account deletion, and the
            internal processing queue. A demo build has none of it, so these
            entries are hidden rather than left to fail when someone taps
            them. */}
        {!isDemoMode() && (
          <>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                router.push('/account-security');
              }}
              style={({ pressed }) => [styles.processingButton, pressed && styles.buttonPressed]}>
              <SymbolView
                name={{ ios: 'lock.shield', android: 'security', web: 'security' }}
                size={20}
                tintColor={Palette.textSecondary}
              />
              <Text style={styles.processingButtonText}>{t('profile.accountSecurity')}</Text>
              <SymbolView
                name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }}
                size={16}
                tintColor={Palette.textDisabled}
              />
            </Pressable>

            <Pressable
              accessibilityRole="button"
              onPress={() => {
                router.push('/account-data');
              }}
              style={({ pressed }) => [styles.processingButton, pressed && styles.buttonPressed]}>
              <SymbolView
                name={{
                  ios: 'square.and.arrow.up',
                  android: 'file_download',
                  web: 'file_download',
                }}
                size={20}
                tintColor={Palette.textSecondary}
              />
              <Text style={styles.processingButtonText}>{t('profile.dataPrivacy')}</Text>
              <SymbolView
                name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }}
                size={16}
                tintColor={Palette.textDisabled}
              />
            </Pressable>

            {/* INTERNAL, and fabricated: /processing renders bundled fixture
                rows including backend storage paths. `isInternalScreenEnabled`
                keeps it out of every release artifact, not just demo ones -
                see services/debug/internal-screens.ts. The screen itself
                refuses too, so a `mobileappecc://processing` deep link cannot
                reach past this. */}
            {isInternalScreenEnabled() && (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  router.push('../processing');
                }}
                style={({ pressed }) => [
                  styles.processingButton,
                  pressed && styles.buttonPressed,
                ]}>
                <SymbolView
                  name={{ ios: 'clock', android: 'schedule', web: 'schedule' }}
                  size={20}
                  tintColor={Palette.textSecondary}
                />
                <Text style={styles.processingButtonText}>{t('profile.processingHistory')}</Text>
                <Text style={styles.internalBadge}>INTERNAL</Text>
                <SymbolView
                  name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }}
                  size={16}
                  tintColor={Palette.textDisabled}
                />
              </Pressable>
            )}
          </>
        )}

        <Pressable
          accessibilityRole="button"
          onPress={() => {
            logout();
            showToast(t('profile.loggedOut'));
          }}
          style={({ pressed }) => [styles.logoutButton, pressed && styles.buttonPressed]}>
          <Text style={styles.logoutButtonText}>{t('profile.logout')}</Text>
        </Pressable>

        <LegalLinks />

        <DevResetButton />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <Text style={styles.title}>{t('profile.title')}</Text>
      <View style={styles.guestState}>
        <View style={styles.guestAvatar}>
          <SymbolView
            name={{ ios: 'person', android: 'person_outline', web: 'person_outline' }}
            size={36}
            tintColor={Palette.textMuted}
          />
        </View>
        <Text style={styles.guestTitle}>{t('profile.guest')}</Text>
        <Text style={styles.description}>{t('profile.guestBlurb')}</Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            router.push('/login');
          }}
          style={({ pressed }) => [styles.loginButton, pressed && styles.buttonPressed]}>
          <LinearGradient
            colors={Gradients.primary}
            end={{ x: 1, y: 1 }}
            start={{ x: 0, y: 0 }}
            style={styles.loginButtonGradient}>
            <Text style={styles.loginButtonText}>{t('profile.login')}</Text>
          </LinearGradient>
        </Pressable>

        <LanguagePicker />

        <LegalLinks />

        <DevResetButton />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: 16,
    paddingTop: 70,
    backgroundColor: Palette.background,
  },
  title: {
    fontSize: 26,
    fontFamily: FontFamily.extraBold,
    color: Palette.text,
  },
  guestState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingBottom: 96,
  },
  guestAvatar: {
    width: 96,
    height: 96,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.pill,
    backgroundColor: Palette.surface,
    borderWidth: 1.5,
    borderColor: Palette.textDisabled,
    borderStyle: 'dashed',
  },
  guestTitle: {
    marginTop: 6,
    fontSize: 19,
    fontFamily: FontFamily.extraBold,
    color: Palette.text,
  },
  description: {
    fontSize: 13,
    lineHeight: 20,
    fontFamily: FontFamily.regular,
    color: Palette.textSecondary,
    textAlign: 'center',
    maxWidth: 260,
  },
  loginButton: {
    marginTop: 10,
    width: '100%',
    maxWidth: 280,
    borderRadius: Radius.lg,
    overflow: 'hidden',
  },
  loginButtonGradient: {
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loginButtonText: {
    fontSize: 15,
    fontFamily: FontFamily.extraBold,
    color: Palette.text,
  },
  identityRow: {
    marginTop: 24,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  avatar: {
    width: 68,
    height: 68,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.pill,
  },
  avatarText: {
    fontSize: 26,
    fontFamily: FontFamily.extraBold,
    color: Palette.text,
  },
  identityText: {
    flex: 1,
    minWidth: 0,
  },
  name: {
    fontSize: 19,
    fontFamily: FontFamily.extraBold,
    color: Palette.text,
  },
  username: {
    marginTop: 2,
    fontSize: 12.5,
    fontFamily: FontFamily.semiBold,
    color: Palette.primaryHover,
  },
  email: {
    marginTop: 2,
    fontSize: 12,
    fontFamily: FontFamily.regular,
    color: Palette.textMuted,
  },
  statsRow: {
    marginTop: 16,
    flexDirection: 'row',
    gap: 12,
  },
  statsBox: {
    flex: 1,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderWidth: 1,
    borderColor: Palette.border,
    borderRadius: Radius.xl,
    backgroundColor: Palette.surface,
  },
  statsValue: {
    fontSize: 22,
    fontFamily: FontFamily.extraBold,
    color: Palette.text,
  },
  statsValuePrimary: {
    color: Palette.primary,
  },
  statsLabel: {
    marginTop: 2,
    fontSize: 11.5,
    fontFamily: FontFamily.semiBold,
    color: Palette.textSecondary,
  },
  languageSection: {
    gap: 10,
    marginBottom: 8,
  },
  languageLabel: {
    fontSize: 13,
    fontFamily: FontFamily.bold,
    color: Palette.textSecondary,
  },
  languageRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  languageChip: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: Radius.pill,
    borderWidth: 1,
    borderColor: Palette.border,
  },
  languageChipSelected: {
    borderColor: Palette.primary,
    backgroundColor: 'rgba(255, 122, 26, 0.14)',
  },
  languageChipText: {
    fontSize: 13,
    fontFamily: FontFamily.bold,
    color: Palette.textSecondary,
  },
  languageChipTextSelected: {
    color: Palette.primary,
  },
  legalSection: {
    marginTop: 24,
    gap: 4,
  },
  legalSectionTitle: {
    fontFamily: FontFamily.semiBold,
    fontSize: 12,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: Palette.textMuted,
    marginBottom: 4,
  },
  legalRow: {
    // 44pt is the minimum comfortable touch target; these rows are the app's
    // only route to its legal pages and to the ad-consent control.
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  legalRowText: {
    fontFamily: FontFamily.regular,
    fontSize: 14,
    color: Palette.textSecondary,
  },
  processingButton: {
    marginTop: 16,
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: Palette.border,
    borderRadius: Radius.xl,
    backgroundColor: Palette.surface,
  },
  processingButtonText: {
    flex: 1,
    fontSize: 14,
    fontFamily: FontFamily.bold,
    color: Palette.text,
  },
  internalBadge: {
    fontSize: 9,
    letterSpacing: 1,
    fontFamily: FontFamily.bold,
    color: Palette.primaryHover,
    borderWidth: 1,
    borderColor: 'rgba(255, 122, 26, 0.4)',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 3,
    overflow: 'hidden',
  },
  logoutButton: {
    marginTop: 16,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Palette.textDisabled,
  },
  logoutButtonText: {
    fontSize: 14.5,
    fontFamily: FontFamily.bold,
    color: Palette.error,
  },
  devResetButton: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    marginTop: 12,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: Radius.md,
    backgroundColor: '#fef3c7',
  },
  devResetButtonText: {
    fontSize: 13,
    fontFamily: FontFamily.bold,
    color: '#92400e',
  },
  buttonPressed: {
    opacity: 0.75,
  },
});
