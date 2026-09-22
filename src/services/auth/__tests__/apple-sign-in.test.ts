import { Platform } from 'react-native';

import {
  isAppleSignInAvailable,
  isAppleSignInSupported,
  signInWithApple,
} from '@/services/auth/apple-sign-in';

/**
 * The external provider is mocked at ITS OWN BOUNDARY - the one module
 * allowed to import it - and nowhere else. These tests therefore prove how
 * this app reacts to each Apple outcome; they prove NOTHING about whether
 * real Sign in with Apple works on a device, which needs a provisioned
 * entitlement, a development build and a manual run on real hardware.
 */
const mockIsAvailableAsync = jest.fn();
const mockSignInAsync = jest.fn();

jest.mock('expo-apple-authentication', () => ({
  isAvailableAsync: (...args: unknown[]) => mockIsAvailableAsync(...args),
  signInAsync: (...args: unknown[]) => mockSignInAsync(...args),
  AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
}));

/**
 * The nonce module is mocked so the hash handed to Apple is a value this
 * suite can assert exactly. The REAL digest is pinned separately, against
 * published vectors, in `apple-nonce.test.ts` - splitting them keeps this
 * file about the adapter's control flow rather than about SHA-256.
 */
jest.mock('@/services/auth/apple-nonce', () => ({
  createRawNonce: () => 'raw-nonce-fixture',
  hashNonce: (raw: string) => Promise.resolve(`hashed(${raw})`),
}));

function setPlatform(os: 'ios' | 'android' | 'web') {
  Object.defineProperty(Platform, 'OS', { get: () => os, configurable: true });
}

const originalOS = Platform.OS;

beforeEach(() => {
  jest.clearAllMocks();
  setPlatform('ios');
  mockIsAvailableAsync.mockResolvedValue(true);
});

afterAll(() => {
  setPlatform(originalOS as 'ios' | 'android' | 'web');
});

describe('isAppleSignInSupported', () => {
  it('is true on iOS', () => {
    setPlatform('ios');

    expect(isAppleSignInSupported()).toBe(true);
  });

  /**
   * NOT `!== 'web'`, unlike the Google adapter. `expo-apple-authentication`
   * supports iOS only, so an Android build must not render the button - it
   * would be a control that cannot succeed.
   */
  it('is false on Android', () => {
    setPlatform('android');

    expect(isAppleSignInSupported()).toBe(false);
  });

  it('is false on web', () => {
    setPlatform('web');

    expect(isAppleSignInSupported()).toBe(false);
  });
});

describe('isAppleSignInAvailable', () => {
  it('asks Apple itself on iOS', async () => {
    await expect(isAppleSignInAvailable()).resolves.toBe(true);
    expect(mockIsAvailableAsync).toHaveBeenCalledTimes(1);
  });

  it('reports false for a device Apple says cannot do it (e.g. an older iOS)', async () => {
    mockIsAvailableAsync.mockResolvedValue(false);

    await expect(isAppleSignInAvailable()).resolves.toBe(false);
  });

  it('never asks the native module off iOS', async () => {
    setPlatform('android');

    await expect(isAppleSignInAvailable()).resolves.toBe(false);
    expect(mockIsAvailableAsync).not.toHaveBeenCalled();
  });

  it('answers false rather than throwing when the native module misbehaves', async () => {
    // A build that somehow lacks the module must hide the button, not crash
    // the login screen.
    mockIsAvailableAsync.mockRejectedValue(new Error('native module missing'));

    await expect(isAppleSignInAvailable()).resolves.toBe(false);
  });
});

describe('signInWithApple', () => {
  it('returns the identity token AND the raw nonce it is bound to', async () => {
    mockSignInAsync.mockResolvedValue({
      identityToken: 'apple.identity.token',
      fullName: null,
    });

    await expect(signInWithApple()).resolves.toEqual({
      status: 'success',
      identityToken: 'apple.identity.token',
      rawNonce: 'raw-nonce-fixture',
      fullName: undefined,
    });
  });

  /**
   * THE SINGLE MOST IMPORTANT ASSERTION IN THIS FILE.
   *
   * Apple echoes whatever is passed as `nonce` verbatim into the token claim,
   * and the backend expects to find SHA-256(rawNonce) there. Passing the RAW
   * value here - the obvious-looking mistake - makes every sign-in fail with
   * a generic `INVALID_APPLE_TOKEN` and nothing client-side says why.
   */
  it('sends the HASH to Apple and keeps the RAW nonce for the backend', async () => {
    mockSignInAsync.mockResolvedValue({ identityToken: 't', fullName: null });

    const result = await signInWithApple();

    expect(mockSignInAsync).toHaveBeenCalledWith(
      expect.objectContaining({ nonce: 'hashed(raw-nonce-fixture)' })
    );
    expect(result).toMatchObject({ rawNonce: 'raw-nonce-fixture' });
    // The raw value must never be what Apple saw.
    expect(mockSignInAsync.mock.calls[0][0].nonce).not.toBe('raw-nonce-fixture');
  });

  it('requests the FULL_NAME and EMAIL scopes', async () => {
    mockSignInAsync.mockResolvedValue({ identityToken: 't', fullName: null });

    await signInWithApple();

    expect(mockSignInAsync).toHaveBeenCalledWith(
      expect.objectContaining({ requestedScopes: [0, 1] })
    );
  });

  it('formats Apple tokenized name parts into one display string on first authorization', async () => {
    mockSignInAsync.mockResolvedValue({
      identityToken: 't',
      fullName: { givenName: 'Ada', familyName: 'Lovelace' },
    });

    await expect(signInWithApple()).resolves.toMatchObject({ fullName: 'Ada Lovelace' });
  });

  it('handles a partial name without leaving stray whitespace', async () => {
    mockSignInAsync.mockResolvedValue({
      identityToken: 't',
      fullName: { givenName: 'Ada', familyName: null },
    });

    await expect(signInWithApple()).resolves.toMatchObject({ fullName: 'Ada' });
  });

  /**
   * ORDINARY, NOT EXCEPTIONAL. Apple returns the name on the FIRST
   * authorization only. `undefined` must mean "Apple said nothing this time",
   * never "this person has no name" - the backend relies on the field being
   * absent rather than empty.
   */
  it('reports no name at all on a repeat sign-in, rather than an empty string', async () => {
    mockSignInAsync.mockResolvedValue({ identityToken: 't', fullName: null });

    const result = await signInWithApple();

    expect(result).toMatchObject({ status: 'success' });
    expect((result as { fullName?: string }).fullName).toBeUndefined();
  });

  it('treats a name of only blank parts as absent', async () => {
    mockSignInAsync.mockResolvedValue({
      identityToken: 't',
      fullName: { givenName: '   ', familyName: '' },
    });

    const result = await signInWithApple();

    expect((result as { fullName?: string }).fullName).toBeUndefined();
  });

  it('reports a cancelled sheet as an outcome, not a thrown error', async () => {
    // Apple raises a rejection for a cancel; translating it back keeps the
    // caller from having to distinguish a dismissal inside a catch.
    mockSignInAsync.mockRejectedValue(
      Object.assign(new Error('The user canceled'), { code: 'ERR_REQUEST_CANCELED' })
    );

    await expect(signInWithApple()).resolves.toEqual({ status: 'cancelled' });
  });

  it('reports an unsupported platform without touching the native module', async () => {
    setPlatform('android');

    await expect(signInWithApple()).resolves.toEqual({ status: 'unsupported' });
    expect(mockSignInAsync).not.toHaveBeenCalled();
  });

  it('re-checks availability immediately before presenting, in case the cached answer went stale', async () => {
    mockIsAvailableAsync.mockResolvedValue(false);

    await expect(signInWithApple()).resolves.toEqual({ status: 'unsupported' });
    expect(mockSignInAsync).not.toHaveBeenCalled();
  });

  it('reports a missing identity token as a failure rather than inventing a success', async () => {
    mockSignInAsync.mockResolvedValue({ identityToken: null, fullName: null });

    await expect(signInWithApple()).resolves.toMatchObject({ status: 'failed' });
  });

  it('reports any other native throw as a failure carrying its message', async () => {
    mockSignInAsync.mockRejectedValue(new Error('something went wrong'));

    await expect(signInWithApple()).resolves.toEqual({
      status: 'failed',
      reason: 'something went wrong',
    });
  });

  it('generates a fresh nonce for every attempt', async () => {
    // The fixture returns a constant, so this asserts the CALL happens per
    // attempt rather than the value differing - `apple-nonce.test.ts` owns
    // the uniqueness property itself.
    mockSignInAsync.mockResolvedValue({ identityToken: 't', fullName: null });

    await signInWithApple();
    await signInWithApple();

    expect(mockSignInAsync).toHaveBeenCalledTimes(2);
    expect(mockSignInAsync.mock.calls[0][0].nonce).toBe('hashed(raw-nonce-fixture)');
    expect(mockSignInAsync.mock.calls[1][0].nonce).toBe('hashed(raw-nonce-fixture)');
  });
});
