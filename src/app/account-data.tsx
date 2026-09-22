import { router } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { ConfirmDialog } from '@/components/confirm-dialog';
import { getAccountDeletionUrl } from '@/constants/legal';
import { FontFamily, Palette, Radius } from '@/constants/theme';
import { ApiError } from '@/services/api/client';
import {
  deleteMyAccount,
  fetchDeletionMethods,
  type DeletionProof,
  type DeletionProofMethod,
} from '@/services/auth/account-deletion-service';
import { signInWithApple } from '@/services/auth/apple-sign-in';
import { signInWithGoogle } from '@/services/auth/google-sign-in';
import { exportMyData } from '@/services/export/export-service';
import { openExternalUrl } from '@/services/links/open-external-url';
import { clearPersistedProgressForIdentity } from '@/stores/series-progress';
import { useAuth } from '@/stores/auth';
import { clearPersistedInteractionsForIdentity } from '@/stores/video-interactions';
import type { UserExport } from '@/types/export';

/**
 * Phase 12, work unit 12C-M1: "Data & Privasi" screen - hosts the two
 * personal-data-lifecycle actions the backend now exposes (`GET
 * /users/me/export`, `POST /users/me/deletion`).
 *
 * DELIBERATELY a separate screen from `src/app/account-security.tsx`, not a
 * third section bolted onto it. `account-security.tsx`'s own scope note
 * already establishes the precedent that this codebase draws an explicit
 * line around what belongs on that screen (password + session management -
 * "how do I keep this account safe"). Export and deletion are a different
 * question entirely - "what happens to MY DATA" - and grouping them
 * together here (rather than splitting them across two more screens, or
 * bolting them onto the security screen) reflects that they share the same
 * underlying concern: both operate on the full scope of the user's stored
 * personal data, one to let them see it, the other to permanently remove
 * it. This mirrors the common real-world pattern of a single "Your
 * Information" / "Data & Privacy" surface that hosts both "download your
 * data" and "delete your account", separate from a security/password
 * settings surface.
 */

function describeExportError(error: unknown): string {
  if (error instanceof ApiError && error.status === 429) {
    return 'Terlalu banyak permintaan ekspor data. Coba lagi dalam beberapa menit.';
  }

  return 'Gagal mengekspor data. Periksa koneksi kamu dan coba lagi.';
}

/**
 * Maps each distinct backend failure mode for account deletion to its own
 * actionable message. A wrong password, a provider token that did not verify,
 * the RIGHT provider account but the wrong one, a privileged account and a
 * rate limit are five different situations for the viewer and must never
 * collapse into one generic "something went wrong".
 *
 * A 400 (malformed confirmation payload) can never occur from this screen -
 * `deleteMyAccount()` always sends the literal boolean `true` - so it falls
 * into the generic fallback along with any other unexpected failure.
 */
function describeDeleteAccountError(error: unknown, wasMethodLookupUnknown = false): string {
  if (error instanceof ApiError && error.code === 'INVALID_CREDENTIALS') {
    // The backend returns this code both for a genuinely wrong password AND
    // for an account that has no password at all. Normally the screen has
    // already ruled the second case out by asking
    // `GET /users/me/deletion/methods`, so naming the password is correct.
    // When that lookup FAILED, the form was shown on an assumption and the
    // same code no longer distinguishes the two - so the copy must not assert
    // which one happened.
    return wasMethodLookupUnknown
      ? 'Penghapusan akun gagal. Kalau kamu masuk lewat Google atau Apple, akun ini tidak ' +
          'punya password - tutup halaman ini lalu buka lagi supaya aplikasi bisa menawarkan ' +
          'cara yang benar. Kalau kamu punya password, pastikan password yang kamu masukkan benar.'
      : 'Password saat ini salah.';
  }

  if (
    error instanceof ApiError &&
    (error.code === 'INVALID_APPLE_TOKEN' || error.code === 'INVALID_GOOGLE_TOKEN')
  ) {
    // The credential itself did not verify. One generic message per provider
    // is all the backend permits - it deliberately does not say whether the
    // token was expired, wrongly signed, or missing its nonce binding.
    return error.code === 'INVALID_APPLE_TOKEN'
      ? 'Apple tidak bisa memverifikasi akun itu. Coba lagi.'
      : 'Google tidak bisa memverifikasi akun itu. Coba lagi.';
  }

  if (error instanceof ApiError && error.code === 'ACCOUNT_DELETION_PROOF_MISMATCH') {
    // Nothing is wrong with the credential - it is simply the wrong one. This
    // is the message a viewer with two Apple/Google accounts needs, and it is
    // exactly why the backend keeps this code distinct from the two above.
    return 'Akun yang kamu pakai untuk konfirmasi bukan akun yang terhubung ke Red Panda ini. ' +
      'Masuk dengan akun yang benar, lalu coba lagi.';
  }

  if (error instanceof ApiError && error.code === 'ACCOUNT_DELETION_METHOD_UNAVAILABLE') {
    // Should be unreachable now that the screen asks which methods are
    // available first - but a screen left open while a provider is switched
    // off server-side is always possible.
    return 'Cara konfirmasi itu sudah tidak bisa dipakai untuk akun ini. Tutup halaman ini lalu ' +
      'buka lagi untuk melihat pilihan yang tersedia.';
  }

  if (error instanceof ApiError && error.code === 'ACCOUNT_DELETION_FORBIDDEN') {
    return 'Akun ini tidak bisa dihapus sendiri. Jenis akun ini memerlukan proses penghapusan khusus.';
  }

  if (error instanceof ApiError && error.status === 429) {
    return 'Terlalu banyak percobaan. Untuk keamanan akunmu, coba lagi dalam 15 menit.';
  }

  return 'Gagal menghapus akun. Periksa koneksi kamu dan coba lagi.';
}

/**
 * The proof methods this SCREEN can actually collect, in the order it
 * prefers them.
 *
 * WHATSAPP IS DELIBERATELY ABSENT. The backend implements a WhatsApp
 * deletion proof and `account-deletion-service.ts` exposes the call, but
 * this build does not OFFER WhatsApp as a login method at all
 * (`provider-availability.ts`: the deployed server answers every WhatsApp
 * route with 503), so an account whose only proof is WhatsApp cannot exist
 * here in practice, and building a code-entry flow for it would be UI for a
 * method nobody can reach. If such an account somehow appears, it falls
 * through to the web page below - which is honest - rather than to a form
 * that cannot work.
 *
 * ORDER IS A PREFERENCE, NOT A RANKING OF STRENGTH. Password comes first
 * because it needs no sheet, no network round-trip to a provider, and no
 * context switch out of the app; Apple before Google only because on the
 * platform where both exist, Apple is the one-tap option.
 */
const SUPPORTED_DELETION_METHODS = ['password', 'apple', 'google'] as const;

/**
 * The subset of `DeletionProofMethod` this screen renders a form for.
 * Narrower than the service's union on purpose - see the table above.
 */
type DeletionMethod = (typeof SUPPORTED_DELETION_METHODS)[number];

/**
 * What each method is called in the one language this screen speaks.
 *
 * Hardcoded Indonesian, matching the rest of this file rather than the
 * `t()`-based screens - account-data.tsx has never been wired to
 * `stores/language`, and introducing i18n for three words here would leave
 * the surrounding paragraphs inconsistent with them.
 */
const DELETION_METHOD_LABELS: Readonly<Record<DeletionMethod, string>> = {
  password: 'Password',
  apple: 'Apple',
  google: 'Google',
};

/**
 * The outcome of trying to collect a deletion proof: either a credential
 * ready to send, or a reason it could not be obtained.
 *
 * A RETURNED RESULT RATHER THAN A setState CALL, and that is what lets this
 * live outside the component: the function performs no React work at all, so
 * it is an ordinary async function that can be reasoned about (and, if it ever
 * needs to be, tested) without rendering anything. The earlier version was a
 * `useCallback` that called `setDeleteError` itself, which the React Compiler
 * correctly refused to memoize.
 */
type DeletionProofOutcome =
  | { readonly status: 'ready'; readonly proof: DeletionProof }
  | { readonly status: 'aborted'; readonly message: string };

/**
 * Obtains the credential for `method`.
 *
 * THE PROVIDER SHEET RUNS AFTER THE CONFIRMATION DIALOG, NOT BEFORE - see the
 * call site in `handleConfirmDelete`. The viewer must meet the
 * irreversibility warning before being asked to authenticate, not after:
 * being sent through Apple's or Google's sheet and only then told "this
 * permanently deletes everything" would be asking for consent in the wrong
 * order. It also means a cancelled sheet aborts a deletion the viewer had
 * already confirmed, which is the safe direction.
 */
async function collectDeletionProof(
  method: DeletionMethod | null,
  currentPassword: string
): Promise<DeletionProofOutcome> {
  if (method === 'password') {
    return { status: 'ready', proof: { method: 'password', currentPassword } };
  }

  if (method === 'apple') {
    const result = await signInWithApple();

    if (result.status !== 'success') {
      return {
        status: 'aborted',
        message:
          result.status === 'cancelled'
            ? 'Penghapusan dibatalkan.'
            : 'Apple tidak bisa memverifikasi akun itu. Coba lagi.',
      };
    }

    return {
      status: 'ready',
      proof: {
        method: 'apple',
        identityToken: result.identityToken,
        rawNonce: result.rawNonce,
      },
    };
  }

  if (method === 'google') {
    const result = await signInWithGoogle();

    if (result.status !== 'success') {
      return {
        status: 'aborted',
        message:
          result.status === 'cancelled'
            ? 'Penghapusan dibatalkan.'
            : 'Google tidak bisa memverifikasi akun itu. Coba lagi.',
      };
    }

    return { status: 'ready', proof: { method: 'google', idToken: result.idToken } };
  }

  // Defensive: the submit button is not rendered when there is no active
  // method, so this is unreachable from the UI.
  return {
    status: 'aborted',
    message: 'Akun ini tidak punya cara yang bisa diverifikasi untuk menghapus akun.',
  };
}

export default function AccountDataScreen() {
  const { isAuthenticated, isHydrated, logout, user } = useAuth();

  useEffect(() => {
    if (isHydrated && !isAuthenticated) {
      router.replace('/login');
    }
  }, [isHydrated, isAuthenticated]);

  // ---- Export my data ----
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportResult, setExportResult] = useState<UserExport | null>(null);

  const handleExport = useCallback(async () => {
    setIsExporting(true);
    setExportError(null);

    try {
      const result = await exportMyData();
      setExportResult(result);
    } catch (error) {
      setExportError(describeExportError(error));
    } finally {
      setIsExporting(false);
    }
  }, []);

  // ---- Delete my account ----
  /**
   * WHICH PROOFS THIS ACCOUNT CAN PRODUCE, asked of the server rather than
   * guessed from the identity list.
   *
   * ===================== WHAT THIS REPLACES, AND WHY =====================
   *
   * This screen used to ask `GET /auth/identities`, look for an `email`
   * identity, and treat its presence as "has a password". That was a
   * reasonable proxy when `POST /users/me/deletion` accepted only a password,
   * and it fixed a real defect: before it, a Google-only account got a
   * password field and the backend's refusal rendered as "Password saat ini
   * salah." to somebody who had never set one.
   *
   * But the proxy answered the wrong question. The backend now verifies a
   * proof APPROPRIATE TO THE IDENTITY - a fresh Google ID token, a fresh
   * nonce-bound Apple identity token, a WhatsApp deletion code - so a
   * passwordless account is no longer undeletable, and inferring "no password
   * therefore no in-app deletion" would keep sending those accounts to the web
   * page for no reason.
   *
   * `GET /users/me/deletion/methods` answers the real question, and answers
   * something no client-side inference could: whether the SERVER currently has
   * that provider enabled. A Google-only account on a Google-disabled server
   * genuinely has no usable proof, and only the server knows that.
   *
   * `null` means "not asked yet". Nothing is rendered on a guess in either
   * direction - showing a form too eagerly reproduces the old lie, hiding it
   * too eagerly takes deletion away from an account that has it.
   */
  const [availableMethods, setAvailableMethods] = useState<
    readonly DeletionProofMethod[] | null
  >(null);
  const [isLoadingMethods, setIsLoadingMethods] = useState(true);
  /**
   * Set when the methods lookup never succeeded, so what is rendered below is
   * a fail-SAFE assumption rather than a known answer.
   *
   * It matters because the assumption can be wrong in the direction this
   * screen exists to stop being wrong: a passwordless account whose lookup
   * failed still gets the password form, submits, and the backend answers
   * `ACCOUNT_DELETION_METHOD_UNAVAILABLE`. Knowing the answer was a guess lets
   * that case say what actually happened instead of blaming a password.
   */
  const [didMethodLookupFail, setDidMethodLookupFail] = useState(false);

  useEffect(() => {
    let isActive = true;

    void (async () => {
      try {
        const methods = await fetchDeletionMethods();

        if (isActive) {
          setAvailableMethods(methods);
        }
      } catch {
        // Fail SAFE, not closed: a failed lookup must not remove a viewer's
        // ability to delete their own account. Assuming `password` keeps the
        // pre-existing behaviour for the overwhelmingly common case, the
        // server still refuses correctly if this account has none, and
        // `didMethodLookupFail` makes that refusal legible.
        if (isActive) {
          setAvailableMethods(['password']);
          setDidMethodLookupFail(true);
        }
      } finally {
        if (isActive) {
          setIsLoadingMethods(false);
        }
      }
    })();

    return () => {
      isActive = false;
    };
  }, []);

  /**
   * The published web deletion page, and the failure state of trying to open
   * it.
   *
   * THE PASSWORDLESS BRANCH USED TO BE PROSE AND NOTHING ELSE. It told a viewer
   * to "hubungi dukungan lewat alamat email di halaman Kebijakan Privasi" - go
   * find an email address, somewhere, on a legal document - which is two hops
   * away from the thing they asked for and not an action at all. App Store
   * Review guideline 5.1.1(v) requires an app that supports account creation to
   * let deletion be STARTED from inside the app, and a sentence is not a start.
   *
   * So the branch now carries a real control. What it deliberately does NOT do
   * is pretend: the copy says the request is completed on the web page, because
   * that is what happens. `POST /users/me/deletion` requires the current
   * password and this account has none; docs/api-contract.md records that the
   * honest in-app fix "needs a verified-provider reauthentication flow, which
   * does not exist". Until it does, the truthful action is a request, and the
   * button says so.
   *
   * `undefined` when the build has no deletion URL. That cannot be invented
   * here - a button opening a 404 is worse than prose - so the branch falls
   * back to explaining. `npm run release:preflight:ios` blocks a production
   * build in that state precisely so it never reaches a viewer.
   */
  const accountDeletionUrl = getAccountDeletionUrl();
  const [deletionPageError, setDeletionPageError] = useState<string | null>(null);

  const handleOpenDeletionPage = useCallback(async () => {
    if (!accountDeletionUrl) {
      return;
    }

    setDeletionPageError(null);

    const wasOpened = await openExternalUrl(accountDeletionUrl);

    if (!wasOpened) {
      // Never silent: a control that does nothing when tapped is the exact
      // dead end this branch was rewritten to remove.
      setDeletionPageError('Tautan tidak bisa dibuka di perangkat ini.');
    }
  }, [accountDeletionUrl]);

  /**
   * The methods this screen can offer, in its own preference order.
   *
   * MEMOIZED, and not merely as an optimization: `handleRequestDelete` and
   * `handleConfirmDelete` both close over `activeMethod`, which is derived
   * from this array. A fresh array every render gives those callbacks an
   * unstable dependency, and the React Compiler then refuses to preserve
   * their memoization at all (`react-hooks/preserve-manual-memoization`).
   */
  const orderedMethods = useMemo(
    () =>
      SUPPORTED_DELETION_METHODS.filter((method) =>
        (availableMethods ?? []).includes(method)
      ),
    [availableMethods]
  );

  const [deletePassword, setDeletePassword] = useState('');
  const [isDeleteSubmitted, setIsDeleteSubmitted] = useState(false);
  const [isDeleteConfirmVisible, setIsDeleteConfirmVisible] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  /**
   * Which method the viewer has chosen, or `null` to mean "whichever this
   * account prefers". Resolved rather than defaulted into state, so a lookup
   * that resolves after first render cannot leave a stale selection behind.
   */
  const [chosenMethod, setChosenMethod] = useState<DeletionMethod | null>(null);

  const activeMethod: DeletionMethod | null = useMemo(
    () =>
      chosenMethod && orderedMethods.includes(chosenMethod)
        ? chosenMethod
        : (orderedMethods[0] ?? null),
    [chosenMethod, orderedMethods]
  );

  const deletePasswordError =
    isDeleteSubmitted && activeMethod === 'password' && !deletePassword
      ? 'Password saat ini wajib diisi'
      : null;

  const handleRequestDelete = useCallback(() => {
    setIsDeleteSubmitted(true);

    // Only the password method has something to validate before the warning.
    // A provider proof is collected AFTER the viewer confirms - see
    // `handleConfirmDelete` for why that ordering matters.
    if (activeMethod === 'password' && !deletePassword) {
      return;
    }

    setDeleteError(null);
    setIsDeleteConfirmVisible(true);
  }, [activeMethod, deletePassword]);


  const handleConfirmDelete = useCallback(async () => {
    setIsDeleting(true);
    setDeleteError(null);

    // Captured BEFORE any cleanup/logout touches `user` - this is the
    // identity whose locally-cached per-user data must be purged on
    // success. See `clearPersistedInteractionsForIdentity`/
    // `clearPersistedProgressForIdentity`'s doc comments for why this is
    // necessary in addition to (not instead of) `logout()`.
    const deletedUserId = user?.id;

    try {
      const outcome = await collectDeletionProof(activeMethod, deletePassword);

      if (outcome.status === 'aborted') {
        // The dialog closes so the viewer can read the reason and decide
        // again, rather than sitting behind a modal that now says nothing
        // useful.
        setDeleteError(outcome.message);
        setIsDeleteConfirmVisible(false);

        return;
      }

      await deleteMyAccount(outcome.proof);

      // Deletion succeeded: the account no longer exists, so every token
      // this device holds for it is now dead, AND any locally-cached
      // per-user data for it must not linger either (there is no future
      // login as this account to ever reclaim it). Order: purge the
      // deleted identity's cached data FIRST (while its id is still in
      // hand), THEN run the same full local sign-out
      // `account-security.tsx`'s logout-all flow already established
      // (`useAuth().logout()` + redirect to `/login`) - reusing that exact
      // path rather than inventing a second one.
      if (deletedUserId) {
        await Promise.all([
          clearPersistedInteractionsForIdentity(deletedUserId),
          clearPersistedProgressForIdentity(deletedUserId),
        ]);
      }

      setIsDeleteConfirmVisible(false);
      setDeletePassword('');
      setIsDeleteSubmitted(false);
      await logout();
      router.replace('/login');
    } catch (error) {
      setDeleteError(describeDeleteAccountError(error, didMethodLookupFail));
    } finally {
      setIsDeleting(false);
    }
  }, [activeMethod, deletePassword, didMethodLookupFail, logout, user]);

  if (!isHydrated || !isAuthenticated) {
    return null;
  }

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Pressable
          accessibilityLabel="Kembali"
          accessibilityRole="button"
          onPress={() => {
            if (router.canGoBack()) {
              router.back();
              return;
            }

            router.replace('/profile');
          }}
          style={({ pressed }) => [styles.backButton, pressed && styles.buttonPressed]}>
          <SymbolView
            name={{ ios: 'chevron.left', android: 'chevron_left', web: 'chevron_left' }}
            size={18}
            tintColor={Palette.text}
          />
        </Pressable>
        <Text style={styles.title}>Data & Privasi</Text>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {/* Export my data */}
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Ekspor Data Saya</Text>
          <Text style={styles.sectionCaption}>
            Lihat salinan data akunmu: profil, video yang disukai/disimpan, progres tontonan, dan
            riwayat akses premium.
          </Text>

          <Pressable
            accessibilityRole="button"
            disabled={isExporting}
            onPress={() => {
              void handleExport();
            }}
            style={({ pressed }) => [
              styles.primaryButton,
              (pressed || isExporting) && styles.buttonPressed,
            ]}
            testID="export-data-button">
            {isExporting ? (
              <ActivityIndicator color={Palette.text} size="small" />
            ) : (
              <Text style={styles.primaryButtonText}>Ekspor Data Saya</Text>
            )}
          </Pressable>

          {exportError ? (
            <View style={styles.errorBanner}>
              <Text style={styles.errorBannerText}>{exportError}</Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  void handleExport();
                }}
                style={({ pressed }) => [styles.retryButton, pressed && styles.buttonPressed]}>
                <Text style={styles.retryButtonText}>Coba Lagi</Text>
              </Pressable>
            </View>
          ) : null}

          {exportResult ? (
            <View style={styles.exportResultBox} testID="export-data-result">
              <Text style={styles.sectionCaption}>
                Tekan lama teks di bawah untuk menyalinnya secara manual. Data ini hanya
                ditampilkan di perangkatmu - tidak disimpan atau dibagikan ke mana pun oleh
                aplikasi ini.
              </Text>
              <ScrollView style={styles.exportResultScroll} testID="export-data-result-scroll">
                <Text selectable style={styles.exportResultText}>
                  {JSON.stringify(exportResult, null, 2)}
                </Text>
              </ScrollView>
            </View>
          ) : null}
        </View>

        {/* Danger zone: delete account */}
        <View style={[styles.card, styles.dangerCard]}>
          <Text style={styles.sectionTitle}>Hapus Akun</Text>
          <Text style={styles.sectionCaption}>
            Tindakan ini bersifat PERMANEN dan TIDAK BISA DIBATALKAN. Seluruh datamu - video yang
            disukai, disimpan, progres tontonan, dan akses premium - akan langsung dihapus dan
            tidak dapat dipulihkan.
          </Text>

          {isLoadingMethods ? (
            <Text style={styles.sectionCaption} testID="delete-account-loading">
              Memeriksa cara konfirmasi untuk akunmu...
            </Text>
          ) : activeMethod ? (
            <>
              {/* Shown only when the account genuinely has a choice. A single
                  method needs no picker - one disabled-looking chip would be
                  furniture, and this screen is already the most alarming one
                  in the app. */}
              {orderedMethods.length > 1 ? (
                <View style={styles.methodPicker} testID="delete-account-method-picker">
                  <Text style={styles.label}>Konfirmasi dengan</Text>
                  <View style={styles.methodChips}>
                    {orderedMethods.map((method) => (
                      <Pressable
                        accessibilityLabel={`Konfirmasi dengan ${DELETION_METHOD_LABELS[method]}`}
                        accessibilityRole="button"
                        accessibilityState={{ selected: method === activeMethod }}
                        disabled={isDeleting}
                        key={method}
                        onPress={() => {
                          setChosenMethod(method);
                          setDeleteError(null);
                          setIsDeleteSubmitted(false);
                        }}
                        style={({ pressed }) => [
                          styles.methodChip,
                          method === activeMethod && styles.methodChipActive,
                          pressed && styles.buttonPressed,
                        ]}
                        testID={`delete-account-method-${method}`}>
                        <Text
                          style={[
                            styles.methodChipText,
                            method === activeMethod && styles.methodChipTextActive,
                          ]}>
                          {DELETION_METHOD_LABELS[method]}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : null}

              {activeMethod === 'password' ? (
                <View style={styles.field}>
                  <Text style={styles.label}>Password Saat Ini</Text>
                  <TextInput
                    editable={!isDeleting}
                    onChangeText={setDeletePassword}
                    placeholder="••••••••"
                    placeholderTextColor={Palette.textMuted}
                    secureTextEntry
                    style={[styles.input, deletePasswordError && styles.inputError]}
                    testID="delete-account-password-input"
                    value={deletePassword}
                  />
                  {deletePasswordError ? (
                    <Text style={styles.errorText}>{deletePasswordError}</Text>
                  ) : null}
                </View>
              ) : (
                /* A provider account has no password to type, so the input is
                   replaced by a sentence saying what pressing the button will
                   actually do. Naming the step up front is what keeps the
                   provider sheet from feeling like an unexplained
                   interruption mid-deletion. */
                <Text style={styles.sectionCaption} testID="delete-account-provider-hint">
                  Akun ini masuk lewat {DELETION_METHOD_LABELS[activeMethod]}. Setelah kamu
                  mengonfirmasi, kami akan meminta kamu masuk sekali lagi dengan{' '}
                  {DELETION_METHOD_LABELS[activeMethod]} untuk memastikan ini benar-benar kamu.
                </Text>
              )}

              <Pressable
                accessibilityRole="button"
                disabled={isDeleting}
                onPress={handleRequestDelete}
                style={({ pressed }) => [styles.dangerButton, pressed && styles.buttonPressed]}
                testID="delete-account-submit">
                <Text style={styles.dangerButtonText}>Hapus Akun Saya</Text>
              </Pressable>
            </>
          ) : (
            /* No proof this client can collect - either the server offered
               none at all (e.g. a provider switched off server-side), or the
               only one it offered is WhatsApp, which this build does not
               present. Saying so and pointing at the route that CAN succeed
               beats a form that takes an input and then refuses it. */
            <View style={styles.deletionFallback} testID="delete-account-unavailable">
              <Text style={styles.sectionCaption}>
                Untuk saat ini aplikasi belum bisa memverifikasi cara masukmu, jadi penghapusan
                tidak bisa diselesaikan langsung di sini. Ajukan lewat halaman penghapusan akun -
                akunmu dihapus setelah permintaan itu diproses.
              </Text>

              {accountDeletionUrl ? (
                <Pressable
                  accessibilityRole="link"
                  onPress={() => {
                    void handleOpenDeletionPage();
                  }}
                  style={({ pressed }) => [
                    styles.dangerButton,
                    styles.dangerLinkButton,
                    pressed && styles.buttonPressed,
                  ]}
                  testID="delete-account-open-web-form">
                  <Text style={styles.dangerButtonText}>Ajukan Penghapusan Akun</Text>
                  <SymbolView
                    name={{ ios: 'arrow.up.right', android: 'open_in_new', web: 'open_in_new' }}
                    size={14}
                    tintColor={Palette.error}
                  />
                </Pressable>
              ) : (
                /* No published page to point at. Explaining beats a button
                   that opens nothing; the iOS preflight blocks a production
                   build that reaches this state. */
                <Text style={styles.sectionCaption}>
                  Halaman penghapusan akun belum tersedia di versi ini. Hubungi dukungan lewat
                  halaman Kebijakan Privasi untuk meminta penghapusan akun.
                </Text>
              )}

              {deletionPageError ? (
                <Text style={styles.errorText} testID="delete-account-open-web-form-error">
                  {deletionPageError}
                </Text>
              ) : null}
            </View>
          )}
        </View>
      </ScrollView>

      <ConfirmDialog
        cancelLabel="Batal"
        confirmLabel="Ya, Hapus Akun Saya Selamanya"
        isConfirming={isDeleting}
        isDestructive
        message={
          deleteError
            ? `${deleteError} Tekan tombol di bawah untuk mencoba lagi.`
            : 'Tindakan ini PERMANEN dan TIDAK BISA DIBATALKAN. Akun beserta seluruh datamu akan dihapus sekarang juga.'
        }
        onCancel={() => {
          setIsDeleteConfirmVisible(false);
          setDeleteError(null);
        }}
        onConfirm={() => {
          void handleConfirmDelete();
        }}
        title="Hapus Akun Secara Permanen?"
        visible={isDeleteConfirmVisible}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Palette.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 60,
    paddingBottom: 10,
  },
  backButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.pill,
    borderWidth: 1,
    borderColor: Palette.border,
    backgroundColor: Palette.surface,
  },
  title: {
    fontSize: 18,
    fontFamily: FontFamily.extraBold,
    color: Palette.text,
  },
  content: {
    paddingHorizontal: 16,
    paddingBottom: 40,
    gap: 16,
  },
  card: {
    padding: 16,
    gap: 14,
    borderWidth: 1,
    borderColor: Palette.border,
    borderRadius: Radius.xl,
    backgroundColor: Palette.surface,
  },
  dangerCard: {
    borderColor: 'rgba(239, 68, 68, 0.35)',
  },
  sectionTitle: {
    fontSize: 15,
    fontFamily: FontFamily.extraBold,
    color: Palette.text,
  },
  sectionCaption: {
    marginTop: -6,
    fontSize: 11.5,
    lineHeight: 17,
    fontFamily: FontFamily.regular,
    color: Palette.textMuted,
  },
  field: {
    gap: 7,
  },
  label: {
    fontSize: 12,
    fontFamily: FontFamily.bold,
    letterSpacing: 0.3,
    color: Palette.textSecondary,
  },
  input: {
    height: 48,
    paddingHorizontal: 14,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Palette.border,
    backgroundColor: Palette.background,
    fontSize: 14,
    fontFamily: FontFamily.regular,
    color: Palette.text,
  },
  inputError: {
    borderColor: Palette.error,
  },
  errorText: {
    fontSize: 11.5,
    fontFamily: FontFamily.semiBold,
    color: Palette.error,
  },
  primaryButton: {
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.lg,
    backgroundColor: Palette.primary,
  },
  primaryButtonText: {
    fontSize: 14,
    fontFamily: FontFamily.extraBold,
    color: Palette.text,
  },
  errorBanner: {
    padding: 12,
    gap: 10,
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.35)',
    borderRadius: Radius.md,
    backgroundColor: 'rgba(239, 68, 68, 0.09)',
  },
  errorBannerText: {
    fontSize: 12,
    lineHeight: 17,
    fontFamily: FontFamily.regular,
    color: '#F87171',
  },
  retryButton: {
    alignSelf: 'flex-start',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: Radius.md,
    backgroundColor: Palette.error,
  },
  retryButtonText: {
    fontSize: 12.5,
    fontFamily: FontFamily.bold,
    color: Palette.text,
  },
  exportResultBox: {
    gap: 8,
  },
  exportResultScroll: {
    // VERTICAL scroll (no `horizontal`) - a `horizontal` ScrollView has no
    // vertical-scroll affordance at all, so any payload taller than this cap
    // (a routine amount of interactions/progress/entitlements, not an edge
    // case) was clipped with no way to reach or select the rest. The cap is
    // raised from the original 260 now that scrolling actually works, since
    // this box already sits inside the screen's own outer vertical
    // ScrollView (`styles.content`) - growing it doesn't shrink the danger
    // zone card below, it's just one more screen's worth of scroll.
    maxHeight: 360,
    borderWidth: 1,
    borderColor: Palette.border,
    borderRadius: Radius.md,
    backgroundColor: Palette.background,
  },
  exportResultText: {
    padding: 12,
    fontSize: 11.5,
    lineHeight: 16,
    fontFamily: FontFamily.regular,
    color: Palette.textSecondary,
  },
  dangerButton: {
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Palette.error,
  },
  dangerButtonText: {
    fontSize: 13.5,
    fontFamily: FontFamily.bold,
    color: Palette.error,
  },
  /**
   * The passwordless branch is its own block, so the card's own `gap` no
   * longer separates the explanation from the action - this restores it.
   */
  /**
   * The "confirm with" picker, shown only when an account has more than one
   * verifiable method. Sits above the input it changes, so the label and the
   * field below always read as one instruction.
   */
  methodPicker: {
    gap: 8,
  },
  methodChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  methodChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: Radius.xl,
    borderWidth: 1,
    borderColor: Palette.border,
    backgroundColor: Palette.surface,
  },
  // Selection is carried by BOTH the border and the text colour, never by
  // colour alone - the same rule the rest of the app follows for state.
  methodChipActive: {
    borderColor: Palette.primary,
    backgroundColor: Palette.surfaceMuted,
  },
  methodChipText: {
    fontFamily: FontFamily.medium,
    fontSize: 13,
    color: Palette.textSecondary,
  },
  methodChipTextActive: {
    color: Palette.text,
  },
  deletionFallback: {
    gap: 12,
  },
  /**
   * `dangerButton` centres a single label. This adds the row layout the
   * leaves-the-app arrow needs, without changing the in-app delete button
   * that has no icon.
   */
  dangerLinkButton: {
    flexDirection: 'row',
    gap: 8,
  },
  buttonPressed: {
    opacity: 0.75,
  },
});
