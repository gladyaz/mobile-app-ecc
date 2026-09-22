import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';

import AccountDataScreen from '@/app/account-data';
import { ApiError } from '@/services/api/client';
import {
  deleteMyAccount,
  fetchDeletionMethods,
} from '@/services/auth/account-deletion-service';
import { signInWithApple } from '@/services/auth/apple-sign-in';
import { signInWithGoogle } from '@/services/auth/google-sign-in';
import { exportMyData } from '@/services/export/export-service';
import { openExternalUrl } from '@/services/links/open-external-url';
import { clearPersistedProgressForIdentity } from '@/stores/series-progress';
import { clearPersistedInteractionsForIdentity } from '@/stores/video-interactions';
import type { UserExport } from '@/types/export';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => false },
}));

const mockLogout = jest.fn();
const mockUseAuth = jest.fn();

jest.mock('@/stores/auth', () => ({
  useAuth: () => mockUseAuth(),
}));

jest.mock('@/services/auth/account-deletion-service');
jest.mock('@/services/auth/provider-auth-service');
jest.mock('@/services/auth/apple-sign-in');
jest.mock('@/services/auth/google-sign-in');
jest.mock('@/services/export/export-service');
jest.mock('@/services/links/open-external-url');
jest.mock('@/stores/video-interactions');
jest.mock('@/stores/series-progress');

const mockedDeleteMyAccount = deleteMyAccount as jest.MockedFunction<typeof deleteMyAccount>;
const mockedExportMyData = exportMyData as jest.MockedFunction<typeof exportMyData>;
const mockedFetchDeletionMethods = fetchDeletionMethods as jest.MockedFunction<
  typeof fetchDeletionMethods
>;
const mockedSignInWithApple = signInWithApple as jest.MockedFunction<typeof signInWithApple>;
const mockedSignInWithGoogle = signInWithGoogle as jest.MockedFunction<typeof signInWithGoogle>;

/**
 * A successful Apple credential, as `services/auth/apple-sign-in.ts` returns
 * one. The raw nonce travels WITH the token - see `apple-nonce.ts` for why
 * neither half is useful alone.
 */
const APPLE_CREDENTIAL = {
  status: 'success',
  identityToken: 'apple.identity.token',
  rawNonce: 'raw-nonce-abc',
} as const;
const mockedClearInteractions = clearPersistedInteractionsForIdentity as jest.MockedFunction<
  typeof clearPersistedInteractionsForIdentity
>;
const mockedClearProgress = clearPersistedProgressForIdentity as jest.MockedFunction<
  typeof clearPersistedProgressForIdentity
>;
const mockedOpenExternalUrl = openExternalUrl as jest.MockedFunction<typeof openExternalUrl>;

/** The published web deletion page a production build carries. */
const ACCOUNT_DELETION_URL = 'https://example.com/delete-account';

function buildExport(overrides?: Partial<UserExport>): UserExport {
  return {
    exportedAt: '2026-07-29T10:00:00.000Z',
    profile: {
      email: 'jane@example.com',
      displayName: 'Jane',
      memberSince: '2026-01-01T00:00:00.000Z',
    },
    interactions: [],
    watchProgress: [],
    entitlements: [],
    ...overrides,
  };
}

/** A promise whose resolution/rejection is controlled from the test body, so
 * loading states can be asserted before the async call settles. */
function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockUseAuth.mockReturnValue({
    isAuthenticated: true,
    isHydrated: true,
    user: { id: 'user_1', name: 'Jane', username: 'jane', email: 'jane@example.com' },
    logout: mockLogout,
  });
  mockedClearInteractions.mockResolvedValue(undefined);
  mockedClearProgress.mockResolvedValue(undefined);
  mockedDeleteMyAccount.mockResolvedValue(undefined);
  mockedOpenExternalUrl.mockResolvedValue(true);
  // Most cases here are about an ordinary email+password account. The cases
  // that pin provider reauthentication override this.
  mockedFetchDeletionMethods.mockResolvedValue(['password']);
  mockedSignInWithApple.mockResolvedValue(APPLE_CREDENTIAL);
  mockedSignInWithGoogle.mockResolvedValue({ status: 'success', idToken: 'google.id.token' });
});

describe('AccountDataScreen - auth guard', () => {
  it('redirects to /login and renders nothing when not authenticated', async () => {
    mockUseAuth.mockReturnValue({
      isAuthenticated: false,
      isHydrated: true,
      user: null,
      logout: mockLogout,
    });

    const { toJSON } = await render(<AccountDataScreen />);

    expect(router.replace).toHaveBeenCalledWith('/login');
    expect(toJSON()).toBeNull();
  });
});

describe('AccountDataScreen - export my data', () => {
  it('disables the export button while the request is in flight (no double-submit)', async () => {
    const deferred = createDeferred<UserExport>();
    mockedExportMyData.mockReturnValueOnce(deferred.promise);

    const { getByTestId } = await render(<AccountDataScreen />);

    await fireEvent.press(getByTestId('export-data-button'));
    await waitFor(() => expect(mockedExportMyData).toHaveBeenCalledTimes(1));

    await fireEvent.press(getByTestId('export-data-button'));
    expect(mockedExportMyData).toHaveBeenCalledTimes(1);

    await act(async () => {
      deferred.resolve(buildExport());
      await deferred.promise;
    });
    // First heavy render in this file, so it pays the whole RN/Expo module-graph
    // transform cost. With a COLD Jest cache that measured ~761 ms on an M1
    // (233 ms warm); a slower CI runner plus this test's extra in-flight
    // deferred-promise cycle pushes it past Jest's 5000 ms default, which is
    // exactly how it failed on GitHub Actions at `813af73`. The timeout buys the
    // wall-clock cold-start needs; the double-submit assertion is unchanged.
  }, 15000);

  it('renders the exported payload on success', async () => {
    mockedExportMyData.mockResolvedValueOnce(buildExport());

    const { getByTestId, getByText } = await render(<AccountDataScreen />);

    await fireEvent.press(getByTestId('export-data-button'));

    await waitFor(() => expect(getByTestId('export-data-result')).toBeTruthy());
    expect(getByText(/jane@example\.com/)).toBeTruthy();
  });

  it('shows a distinct rate-limit message and a retry affordance on a 429', async () => {
    mockedExportMyData.mockRejectedValueOnce(
      new ApiError(429, 'HTTP_ERROR', 'ThrottlerException: Too Many Requests')
    );

    const { getByTestId, getByText } = await render(<AccountDataScreen />);

    await fireEvent.press(getByTestId('export-data-button'));

    await waitFor(() =>
      expect(
        getByText('Terlalu banyak permintaan ekspor data. Coba lagi dalam beberapa menit.')
      ).toBeTruthy()
    );

    mockedExportMyData.mockResolvedValueOnce(buildExport());
    await fireEvent.press(getByText('Coba Lagi'));

    await waitFor(() => expect(getByTestId('export-data-result')).toBeTruthy());
  });

  it('shows a generic error with a retry affordance for a non-429 failure', async () => {
    mockedExportMyData.mockRejectedValueOnce(new ApiError(0, 'NETWORK_ERROR', 'offline'));

    const { getByTestId, getByText } = await render(<AccountDataScreen />);

    await fireEvent.press(getByTestId('export-data-button'));

    await waitFor(() =>
      expect(getByText('Gagal mengekspor data. Periksa koneksi kamu dan coba lagi.')).toBeTruthy()
    );
  });

  it('renders a realistically large payload (far taller than one screen) inside a vertically scrollable container, not clipped behind a horizontal-only scroller', async () => {
    // A handful of single-entry arrays (the rest of this suite's fixtures)
    // would never expose the clipping defect - this fixture is deliberately
    // large enough that the pretty-printed JSON is far taller than any phone
    // screen, matching a routine (not edge-case) amount of interactions,
    // watch progress, and entitlement history.
    const manyInteractions = Array.from({ length: 60 }, (_, i) => ({
      videoId: `video_${i}`,
      videoTitle: `Episode ${i}`,
      isLiked: i % 2 === 0,
      isSaved: i % 3 === 0,
      updatedAt: '2026-07-01T00:00:00.000Z',
    }));
    const manyWatchProgress = Array.from({ length: 60 }, (_, i) => ({
      seriesId: `series_${i}`,
      videoId: `video_${i}`,
      videoTitle: `Episode ${i}`,
      episodeNumber: i,
      positionSeconds: i * 10,
      durationSeconds: 120,
      updatedAt: '2026-07-02T00:00:00.000Z',
    }));
    const manyEntitlements = Array.from({ length: 30 }, (_, i) => ({
      tier: 'premium',
      source: 'dev_grant',
      grantedAt: '2026-01-05T00:00:00.000Z',
      expiresAt: null,
      revokedAt: null,
    }));

    mockedExportMyData.mockResolvedValueOnce(
      buildExport({
        interactions: manyInteractions,
        watchProgress: manyWatchProgress,
        entitlements: manyEntitlements,
      })
    );

    const { getByTestId, getByText } = await render(<AccountDataScreen />);

    await fireEvent.press(getByTestId('export-data-button'));
    await waitFor(() => expect(getByTestId('export-data-result')).toBeTruthy());

    // The tail of a realistically large payload must actually be present in
    // the render tree (not truncated) ...
    expect(getByText(/video_59/)).toBeTruthy();

    // ... AND reachable: the scroll container wrapping the JSON must be a
    // VERTICAL scroller. A `horizontal` ScrollView has no vertical-scroll
    // affordance at all, so content past the visible fold would be
    // unreachable no matter how much of it is technically rendered - this
    // is the exact defect that shipped (every prior fixture was small enough
    // to never expose it).
    const scrollContainer = getByTestId('export-data-result-scroll');
    expect(scrollContainer.props.horizontal).not.toBe(true);
  });
});

describe('AccountDataScreen - delete my account', () => {
  it('requires a current password before the confirmation dialog appears', async () => {
    const { getByTestId, getByText, queryByText } = await render(<AccountDataScreen />);

    await fireEvent.press(getByTestId('delete-account-submit'));

    expect(getByText('Password saat ini wajib diisi')).toBeTruthy();
    expect(queryByText('Hapus Akun Secara Permanen?')).toBeNull();
    expect(mockedDeleteMyAccount).not.toHaveBeenCalled();
  });

  it('shows an unmissable irreversible-confirmation dialog and does NOT call the API until confirmed', async () => {
    const { getByTestId, getByText, getAllByText } = await render(<AccountDataScreen />);

    await fireEvent.changeText(getByTestId('delete-account-password-input'), 'my-password');
    await fireEvent.press(getByTestId('delete-account-submit'));

    expect(getByText('Hapus Akun Secara Permanen?')).toBeTruthy();
    expect(getAllByText(/PERMANEN/).length).toBeGreaterThan(0);
    expect(getAllByText(/TIDAK BISA DIBATALKAN/).length).toBeGreaterThan(0);
    expect(mockedDeleteMyAccount).not.toHaveBeenCalled();
  });

  it('cancelling the confirmation genuinely blocks the action - no API call, no cleanup, no logout', async () => {
    const { getByTestId, getByText, queryByText } = await render(<AccountDataScreen />);

    await fireEvent.changeText(getByTestId('delete-account-password-input'), 'my-password');
    await fireEvent.press(getByTestId('delete-account-submit'));
    await fireEvent.press(getByText('Batal'));

    expect(queryByText('Hapus Akun Secara Permanen?')).toBeNull();
    expect(mockedDeleteMyAccount).not.toHaveBeenCalled();
    expect(mockedClearInteractions).not.toHaveBeenCalled();
    expect(mockedClearProgress).not.toHaveBeenCalled();
    expect(mockLogout).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalledWith('/login');
  });

  it('on confirmed success: calls the API, purges BOTH identity-scoped stores for the deleted user, then performs a full local sign-out and routes to /login', async () => {
    const { getByTestId } = await render(<AccountDataScreen />);

    await fireEvent.changeText(getByTestId('delete-account-password-input'), 'correct-password');
    await fireEvent.press(getByTestId('delete-account-submit'));
    await fireEvent.press(getByTestId('confirm-dialog-confirm'));

    await waitFor(() => expect(mockedDeleteMyAccount).toHaveBeenCalledWith({
      method: 'password',
      currentPassword: 'correct-password',
    }));
    await waitFor(() => expect(mockedClearInteractions).toHaveBeenCalledWith('user_1'));
    await waitFor(() => expect(mockedClearProgress).toHaveBeenCalledWith('user_1'));
    await waitFor(() => expect(mockLogout).toHaveBeenCalledTimes(1));
    expect(router.replace).toHaveBeenCalledWith('/login');
  });

  it('purges cleanup with the identity captured BEFORE logout, not a live post-logout read (regression guard for a future refactor that re-reads mutable state)', async () => {
    // Stand-in for the exact failure mode under guard: a store whose `user`
    // is cleared on logout, the way a ref/live-state read (rather than a
    // value captured once before any cleanup/logout runs) would observe it.
    // If `handleConfirmDelete` were ever refactored to derive the cleanup
    // identity from a fresh read taken after `await logout()` instead of the
    // pre-deletion binding, this mock arrangement makes that read observe
    // `null` - so the cleanup calls below would receive the wrong identity
    // (or none at all) instead of the deleted user's real id.
    mockLogout.mockImplementation(async () => {
      mockUseAuth.mockReturnValue({
        isAuthenticated: false,
        isHydrated: true,
        user: null,
        logout: mockLogout,
      });
    });

    const { getByTestId } = await render(<AccountDataScreen />);

    await fireEvent.changeText(getByTestId('delete-account-password-input'), 'correct-password');
    await fireEvent.press(getByTestId('delete-account-submit'));
    await fireEvent.press(getByTestId('confirm-dialog-confirm'));

    await waitFor(() => expect(mockedDeleteMyAccount).toHaveBeenCalledWith({
      method: 'password',
      currentPassword: 'correct-password',
    }));
    await waitFor(() => expect(mockLogout).toHaveBeenCalledTimes(1));
    // Must be the PRE-deletion id ('user_1'), never `undefined`/`null` and
    // never anything read after `logout()` cleared the mocked store above.
    expect(mockedClearInteractions).toHaveBeenCalledWith('user_1');
    expect(mockedClearProgress).toHaveBeenCalledWith('user_1');
  });

  it('disables the confirm button while the request is in flight (no double-submit)', async () => {
    const deferred = createDeferred<void>();
    mockedDeleteMyAccount.mockReturnValueOnce(deferred.promise);

    const { getByTestId } = await render(<AccountDataScreen />);

    await fireEvent.changeText(getByTestId('delete-account-password-input'), 'correct-password');
    await fireEvent.press(getByTestId('delete-account-submit'));
    await fireEvent.press(getByTestId('confirm-dialog-confirm'));

    await waitFor(() => expect(mockedDeleteMyAccount).toHaveBeenCalledTimes(1));

    await fireEvent.press(getByTestId('confirm-dialog-confirm'));
    expect(mockedDeleteMyAccount).toHaveBeenCalledTimes(1);

    await act(async () => {
      deferred.resolve(undefined);
      await deferred.promise;
    });
  });

  it('a wrong current password (401) surfaces a distinct message, does NOT clean up or sign out, and the user stays logged in', async () => {
    mockedDeleteMyAccount.mockRejectedValueOnce(
      new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid credentials.')
    );

    const { getByTestId, getByText } = await render(<AccountDataScreen />);

    await fireEvent.changeText(getByTestId('delete-account-password-input'), 'wrong-password');
    await fireEvent.press(getByTestId('delete-account-submit'));
    await fireEvent.press(getByTestId('confirm-dialog-confirm'));

    await waitFor(() => expect(getByText(/Password saat ini salah\./)).toBeTruthy());
    expect(mockedClearInteractions).not.toHaveBeenCalled();
    expect(mockedClearProgress).not.toHaveBeenCalled();
    expect(mockLogout).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalledWith('/login');

    // Retry affordance: the dialog stays open and pressing confirm again re-attempts.
    mockedDeleteMyAccount.mockResolvedValueOnce(undefined);
    await fireEvent.press(getByTestId('confirm-dialog-confirm'));

    await waitFor(() => expect(mockedDeleteMyAccount).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mockLogout).toHaveBeenCalledTimes(1));
  });

  it('a privileged account (403 ACCOUNT_DELETION_FORBIDDEN) surfaces a distinct message, not the generic or wrong-password one', async () => {
    mockedDeleteMyAccount.mockRejectedValueOnce(
      new ApiError(
        403,
        'ACCOUNT_DELETION_FORBIDDEN',
        'Self-service account deletion is not available for this account type'
      )
    );

    const { getByTestId, getByText, queryByText } = await render(<AccountDataScreen />);

    await fireEvent.changeText(getByTestId('delete-account-password-input'), 'correct-password');
    await fireEvent.press(getByTestId('delete-account-submit'));
    await fireEvent.press(getByTestId('confirm-dialog-confirm'));

    await waitFor(() =>
      expect(
        getByText(/Akun ini tidak bisa dihapus sendiri\. Jenis akun ini memerlukan proses penghapusan khusus\./)
      ).toBeTruthy()
    );
    expect(queryByText(/Password saat ini salah/)).toBeNull();
    expect(mockLogout).not.toHaveBeenCalled();
  });

  it('a rate limit (429) surfaces a distinct message naming the 15-minute window, not the generic or wrong-password one', async () => {
    mockedDeleteMyAccount.mockRejectedValueOnce(
      new ApiError(429, 'HTTP_ERROR', 'ThrottlerException: Too Many Requests')
    );

    const { getByTestId, getByText, queryByText } = await render(<AccountDataScreen />);

    await fireEvent.changeText(getByTestId('delete-account-password-input'), 'correct-password');
    await fireEvent.press(getByTestId('delete-account-submit'));
    await fireEvent.press(getByTestId('confirm-dialog-confirm'));

    await waitFor(() =>
      expect(
        getByText(/Terlalu banyak percobaan\. Untuk keamanan akunmu, coba lagi dalam 15 menit\./)
      ).toBeTruthy()
    );
    expect(queryByText(/Password saat ini salah/)).toBeNull();
    expect(mockLogout).not.toHaveBeenCalled();
  });
});

describe('AccountDataScreen - no dev-only controls reachable', () => {
  it('never renders a dev-only control, regardless of __DEV__', async () => {
    const originalDev = (globalThis as { __DEV__?: boolean }).__DEV__;

    (globalThis as { __DEV__?: boolean }).__DEV__ = true;
    const devRender = await render(<AccountDataScreen />);
    expect(devRender.queryByText(/devToken/i)).toBeNull();
    expect(devRender.queryByText(/dev token/i)).toBeNull();
    expect(devRender.queryByText(/reset local data/i)).toBeNull();
    await devRender.unmount();

    (globalThis as { __DEV__?: boolean }).__DEV__ = false;
    const prodRender = await render(<AccountDataScreen />);
    expect(prodRender.queryByText(/devToken/i)).toBeNull();
    expect(prodRender.queryByText(/dev token/i)).toBeNull();
    expect(prodRender.queryByText(/reset local data/i)).toBeNull();
    await prodRender.unmount();

    (globalThis as { __DEV__?: boolean }).__DEV__ = originalDev;
  });
});

describe('AccountDataScreen - deletion is only offered where it can succeed', () => {
  it('offers the password-gated deletion to an account that has a password', async () => {
    mockedFetchDeletionMethods.mockResolvedValue(['password']);

    const { getByTestId, queryByTestId } = await render(<AccountDataScreen />);

    await waitFor(() => expect(getByTestId('delete-account-password-input')).toBeTruthy());
    expect(getByTestId('delete-account-submit')).toBeTruthy();
    expect(queryByTestId('delete-account-unavailable')).toBeNull();
  });

  it('does not offer a password form to a passwordless account', async () => {
    // `POST /users/me/deletion` with `method: "password"` fails closed for an
    // account that has none, and the screen used to render that refusal as
    // "Password saat ini salah." - telling a viewer they mistyped a password
    // they never had. The form must not appear at all.
    mockedFetchDeletionMethods.mockResolvedValue(['apple']);

    const { getByTestId, queryByTestId } = await render(<AccountDataScreen />);

    await waitFor(() => expect(getByTestId('delete-account-submit')).toBeTruthy());
    expect(queryByTestId('delete-account-password-input')).toBeNull();
  });

  it('offers an in-app deletion to an Apple-only account instead of a web dead end', async () => {
    // THE WHOLE POINT OF THE PROVIDER REAUTH WORK. This account has no
    // password, and before the backend grew per-identity deletion proofs it
    // was sent to the public web page with copy admitting the request merely
    // gets "submitted". It can now delete itself in-app.
    mockedFetchDeletionMethods.mockResolvedValue(['apple']);

    const { getByTestId, queryByTestId } = await render(<AccountDataScreen />);

    await waitFor(() => expect(getByTestId('delete-account-provider-hint')).toBeTruthy());
    expect(getByTestId('delete-account-submit')).toBeTruthy();
    expect(queryByTestId('delete-account-unavailable')).toBeNull();
  });

  it('offers an in-app deletion to a Google-only account too', async () => {
    mockedFetchDeletionMethods.mockResolvedValue(['google']);

    const { getByTestId, queryByTestId } = await render(<AccountDataScreen />);

    await waitFor(() => expect(getByTestId('delete-account-submit')).toBeTruthy());
    expect(queryByTestId('delete-account-unavailable')).toBeNull();
  });

  it('lets a multi-provider account pick which method to confirm with', async () => {
    mockedFetchDeletionMethods.mockResolvedValue(['password', 'apple']);

    const { getByTestId } = await render(<AccountDataScreen />);

    await waitFor(() => expect(getByTestId('delete-account-method-picker')).toBeTruthy());
    expect(getByTestId('delete-account-method-password')).toBeTruthy();
    expect(getByTestId('delete-account-method-apple')).toBeTruthy();
  });

  it('shows no picker when the account has exactly one method', async () => {
    // One disabled-looking chip would be furniture on the most alarming
    // screen in the app.
    mockedFetchDeletionMethods.mockResolvedValue(['apple']);

    const { getByTestId, queryByTestId } = await render(<AccountDataScreen />);

    await waitFor(() => expect(getByTestId('delete-account-submit')).toBeTruthy());
    expect(queryByTestId('delete-account-method-picker')).toBeNull();
  });
});

describe('AccountDataScreen - provider reauthentication for deletion', () => {
  it('collects a FRESH Apple credential and sends it as the deletion proof', async () => {
    mockedFetchDeletionMethods.mockResolvedValue(['apple']);

    const { getByTestId } = await render(<AccountDataScreen />);

    await waitFor(() => expect(getByTestId('delete-account-submit')).toBeTruthy());

    await fireEvent.press(getByTestId('delete-account-submit'));
    await fireEvent.press(getByTestId('confirm-dialog-confirm'));

    await waitFor(() =>
      expect(mockedDeleteMyAccount).toHaveBeenCalledWith({
        method: 'apple',
        identityToken: 'apple.identity.token',
        rawNonce: 'raw-nonce-abc',
      })
    );
    // A valid session is never sufficient: the sheet must actually have run.
    expect(mockedSignInWithApple).toHaveBeenCalledTimes(1);
  });

  it('asks for the Apple credential only AFTER the irreversibility warning is confirmed', async () => {
    // Consent before authentication. Sending somebody through Apple's sheet
    // and only then telling them this permanently deletes everything would be
    // asking in the wrong order.
    mockedFetchDeletionMethods.mockResolvedValue(['apple']);

    const { getByTestId } = await render(<AccountDataScreen />);

    await waitFor(() => expect(getByTestId('delete-account-submit')).toBeTruthy());

    await fireEvent.press(getByTestId('delete-account-submit'));

    expect(mockedSignInWithApple).not.toHaveBeenCalled();

    await fireEvent.press(getByTestId('confirm-dialog-confirm'));

    await waitFor(() => expect(mockedSignInWithApple).toHaveBeenCalledTimes(1));
  });

  it('aborts the deletion when the Apple sheet is cancelled, even after confirmation', async () => {
    // The safe direction: a cancelled sheet stops a deletion the viewer had
    // already confirmed, rather than proceeding without a proof.
    mockedFetchDeletionMethods.mockResolvedValue(['apple']);
    mockedSignInWithApple.mockResolvedValue({ status: 'cancelled' });

    const { getByTestId } = await render(<AccountDataScreen />);

    await waitFor(() => expect(getByTestId('delete-account-submit')).toBeTruthy());

    await fireEvent.press(getByTestId('delete-account-submit'));
    await fireEvent.press(getByTestId('confirm-dialog-confirm'));

    expect(mockedDeleteMyAccount).not.toHaveBeenCalled();
    expect(mockLogout).not.toHaveBeenCalled();
  });

  it('collects a Google credential for a Google-only account', async () => {
    mockedFetchDeletionMethods.mockResolvedValue(['google']);

    const { getByTestId } = await render(<AccountDataScreen />);

    await waitFor(() => expect(getByTestId('delete-account-submit')).toBeTruthy());

    await fireEvent.press(getByTestId('delete-account-submit'));
    await fireEvent.press(getByTestId('confirm-dialog-confirm'));

    await waitFor(() =>
      expect(mockedDeleteMyAccount).toHaveBeenCalledWith({
        method: 'google',
        idToken: 'google.id.token',
      })
    );
  });

  it('never asks a provider sheet for a password account', async () => {
    mockedFetchDeletionMethods.mockResolvedValue(['password']);

    const { getByTestId } = await render(<AccountDataScreen />);

    await waitFor(() => expect(getByTestId('delete-account-password-input')).toBeTruthy());

    await fireEvent.changeText(
      getByTestId('delete-account-password-input'),
      'correct-password'
    );
    await fireEvent.press(getByTestId('delete-account-submit'));
    await fireEvent.press(getByTestId('confirm-dialog-confirm'));

    await waitFor(() => expect(mockedDeleteMyAccount).toHaveBeenCalled());
    expect(mockedSignInWithApple).not.toHaveBeenCalled();
    expect(mockedSignInWithGoogle).not.toHaveBeenCalled();
  });
});

describe('AccountDataScreen - passwordless deletion fallback', () => {
  // App Store Review guideline 5.1.1(v) requires deletion to be STARTABLE
  // inside the app. This branch used to be prose telling the viewer to find an
  // email address on the privacy policy page, which is not a start.
  const savedDeletionUrl = process.env.EXPO_PUBLIC_ACCOUNT_DELETION_URL;

  beforeEach(() => {
    // An account the SERVER says has no verifiable proof - e.g. a Google-only
    // account on a server with Google auth switched off, or one whose only
    // method is WhatsApp (which this build does not present). This is now the
    // ONLY route to the web page; a Google or Apple account reaches the
    // in-app flow instead.
    mockedFetchDeletionMethods.mockResolvedValue([]);
    process.env.EXPO_PUBLIC_ACCOUNT_DELETION_URL = ACCOUNT_DELETION_URL;
  });

  afterEach(() => {
    if (savedDeletionUrl === undefined) {
      delete process.env.EXPO_PUBLIC_ACCOUNT_DELETION_URL;
    } else {
      process.env.EXPO_PUBLIC_ACCOUNT_DELETION_URL = savedDeletionUrl;
    }
  });

  it('offers a tappable action, not only an explanation', async () => {
    const { getByTestId } = await render(<AccountDataScreen />);

    await waitFor(() => expect(getByTestId('delete-account-open-web-form')).toBeTruthy());
  });

  it('opens the published deletion page when that action is pressed', async () => {
    const { getByTestId } = await render(<AccountDataScreen />);

    await waitFor(() => expect(getByTestId('delete-account-open-web-form')).toBeTruthy());

    await act(async () => {
      fireEvent.press(getByTestId('delete-account-open-web-form'));
    });

    expect(mockedOpenExternalUrl).toHaveBeenCalledWith(ACCOUNT_DELETION_URL);
  });

  it('never calls the in-app deletion endpoint from this branch', async () => {
    // The backend would answer INVALID_CREDENTIALS for an account with no
    // password, and the screen would render that as a wrong-password message to
    // somebody who never set one. The fallback must not reach it at all.
    const { getByTestId } = await render(<AccountDataScreen />);

    await waitFor(() => expect(getByTestId('delete-account-open-web-form')).toBeTruthy());

    await act(async () => {
      fireEvent.press(getByTestId('delete-account-open-web-form'));
    });

    expect(mockedDeleteMyAccount).not.toHaveBeenCalled();
  });

  it('reports a failure to open rather than appearing to have worked', async () => {
    // A control that does nothing when tapped is the exact dead end this branch
    // was rewritten to remove.
    mockedOpenExternalUrl.mockResolvedValue(false);

    const { getByTestId } = await render(<AccountDataScreen />);

    await waitFor(() => expect(getByTestId('delete-account-open-web-form')).toBeTruthy());

    await act(async () => {
      fireEvent.press(getByTestId('delete-account-open-web-form'));
    });

    await waitFor(() =>
      expect(getByTestId('delete-account-open-web-form-error')).toBeTruthy()
    );
  });

  it('explains instead of rendering a button when the build has no deletion page', async () => {
    // A button that opens a 404 is worse than prose. The iOS preflight blocks a
    // production build in this state, so it is a development-only shape.
    delete process.env.EXPO_PUBLIC_ACCOUNT_DELETION_URL;

    const { getByTestId, queryByTestId } = await render(<AccountDataScreen />);

    await waitFor(() => expect(getByTestId('delete-account-unavailable')).toBeTruthy());
    expect(queryByTestId('delete-account-open-web-form')).toBeNull();
  });

  it('rejects a non-https deletion URL rather than opening it', async () => {
    // `constants/legal.ts` accepts only absolute https. An http page would be a
    // cleartext hop for an account-deletion request.
    process.env.EXPO_PUBLIC_ACCOUNT_DELETION_URL = 'http://example.com/delete-account';

    const { getByTestId, queryByTestId } = await render(<AccountDataScreen />);

    await waitFor(() => expect(getByTestId('delete-account-unavailable')).toBeTruthy());
    expect(queryByTestId('delete-account-open-web-form')).toBeNull();
  });

  it('keeps deletion available when the methods lookup itself fails', async () => {
    // Fail SAFE, not closed. A transient failure must not take away a
    // viewer's ability to delete their own account; the server still refuses
    // correctly if there really is no password.
    mockedFetchDeletionMethods.mockRejectedValue(new Error('network error'));

    const { getByTestId } = await render(<AccountDataScreen />);

    await waitFor(() => expect(getByTestId('delete-account-password-input')).toBeTruthy());
  });

  it('shows neither branch until the lookup settles, so nothing is rendered on a guess', async () => {
    const deferred = createDeferred<Awaited<ReturnType<typeof fetchDeletionMethods>>>();

    mockedFetchDeletionMethods.mockReturnValue(deferred.promise);

    const { getByTestId, queryByTestId } = await render(<AccountDataScreen />);

    expect(getByTestId('delete-account-loading')).toBeTruthy();
    expect(queryByTestId('delete-account-password-input')).toBeNull();
    expect(queryByTestId('delete-account-unavailable')).toBeNull();

    await act(async () => {
      deferred.resolve(['password']);
    });

    await waitFor(() => expect(getByTestId('delete-account-password-input')).toBeTruthy());
  });
});
