import { ApiError, request } from '@/services/api/client';
import {
  deleteMyAccount,
  fetchDeletionMethods,
  requestWhatsAppDeletionCode,
} from '@/services/auth/account-deletion-service';

jest.mock('@/services/api/client', () => {
  const actual = jest.requireActual('@/services/api/client');

  return {
    ...actual,
    request: jest.fn(),
  };
});

const mockedRequest = request as jest.MockedFunction<typeof request>;

const PASSWORD_PROOF = { method: 'password', currentPassword: 'current-password' } as const;

beforeEach(() => {
  mockedRequest.mockReset();
});

describe('deleteMyAccount', () => {
  it('sends the current password and the LITERAL boolean true for confirmDeletion', async () => {
    mockedRequest.mockResolvedValueOnce({ success: true });

    await deleteMyAccount(PASSWORD_PROOF);

    expect(mockedRequest).toHaveBeenCalledWith(
      'users/me/deletion',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          method: 'password',
          currentPassword: 'current-password',
          confirmDeletion: true,
        }),
      }),
      { requiresAuth: true }
    );
  });

  /**
   * The backend defaults a missing `method` to `password`, so omitting it
   * would still work today. Asserting it is sent is what stops a future
   * refactor from making this request's meaning depend on a server-side
   * constant.
   */
  it('sends method explicitly even for password, rather than relying on the server default', async () => {
    mockedRequest.mockResolvedValueOnce({ success: true });

    await deleteMyAccount(PASSWORD_PROOF);

    const body = JSON.parse(
      (mockedRequest.mock.calls[0][1] as { body: string }).body
    ) as Record<string, unknown>;

    expect(body.method).toBe('password');
  });

  it('sends an Apple proof as identityToken + rawNonce, never as an idToken', async () => {
    mockedRequest.mockResolvedValueOnce({ success: true });

    await deleteMyAccount({
      method: 'apple',
      identityToken: 'apple.identity.token',
      rawNonce: 'raw-nonce-abc',
    });

    const body = JSON.parse(
      (mockedRequest.mock.calls[0][1] as { body: string }).body
    ) as Record<string, unknown>;

    expect(body).toEqual({
      method: 'apple',
      identityToken: 'apple.identity.token',
      rawNonce: 'raw-nonce-abc',
      confirmDeletion: true,
    });
    // The Google field name must not leak into an Apple proof: the backend
    // validates them separately and a token in the wrong field would be
    // silently ignored rather than rejected.
    expect(body).not.toHaveProperty('idToken');
  });

  /**
   * THE BINDING IS THE POINT. An Apple proof without its raw nonce would be a
   * token with nothing tying it to this request, which is exactly the replay
   * an irreversible action must not accept. The union type makes that
   * unrepresentable; this asserts the wire format keeps the pair together.
   */
  it('never sends an Apple identity token without its raw nonce', async () => {
    mockedRequest.mockResolvedValueOnce({ success: true });

    await deleteMyAccount({
      method: 'apple',
      identityToken: 'apple.identity.token',
      rawNonce: 'raw-nonce-abc',
    });

    const body = JSON.parse(
      (mockedRequest.mock.calls[0][1] as { body: string }).body
    ) as Record<string, unknown>;

    expect(body.rawNonce).toBe('raw-nonce-abc');
    expect(typeof body.rawNonce).toBe('string');
  });

  it('sends a Google proof as an idToken', async () => {
    mockedRequest.mockResolvedValueOnce({ success: true });

    await deleteMyAccount({ method: 'google', idToken: 'google.id.token' });

    const body = JSON.parse(
      (mockedRequest.mock.calls[0][1] as { body: string }).body
    ) as Record<string, unknown>;

    expect(body).toEqual({
      method: 'google',
      idToken: 'google.id.token',
      confirmDeletion: true,
    });
  });

  it('sends a WhatsApp proof as a code, with no phone number', async () => {
    mockedRequest.mockResolvedValueOnce({ success: true });

    await deleteMyAccount({ method: 'whatsapp', code: '123456' });

    const body = JSON.parse(
      (mockedRequest.mock.calls[0][1] as { body: string }).body
    ) as Record<string, unknown>;

    expect(body).toEqual({ method: 'whatsapp', code: '123456', confirmDeletion: true });
    // The number is read server-side from the account's own linked identity.
    // Sending one would be a way to point a deletion at a number the caller
    // merely happens to control.
    expect(body).not.toHaveProperty('phone');
  });

  it('resolves with undefined on success', async () => {
    mockedRequest.mockResolvedValueOnce({ success: true });

    await expect(deleteMyAccount(PASSWORD_PROOF)).resolves.toBeUndefined();
  });

  it('throws ApiError with INVALID_CREDENTIALS (401) for a wrong current password', async () => {
    mockedRequest.mockRejectedValueOnce(
      new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid credentials.')
    );

    await expect(deleteMyAccount(PASSWORD_PROOF)).rejects.toMatchObject({
      status: 401,
      code: 'INVALID_CREDENTIALS',
    });
  });

  it('throws ApiError with INVALID_APPLE_TOKEN (401) when the Apple proof fails verification', async () => {
    mockedRequest.mockRejectedValueOnce(
      new ApiError(401, 'INVALID_APPLE_TOKEN', 'Invalid Apple credential')
    );

    await expect(
      deleteMyAccount({ method: 'apple', identityToken: 'bad', rawNonce: 'n' })
    ).rejects.toMatchObject({ status: 401, code: 'INVALID_APPLE_TOKEN' });
  });

  /**
   * Distinct from INVALID_APPLE_TOKEN on purpose: nothing is wrong with the
   * credential, it simply belongs to a different account. A viewer with two
   * Apple accounts needs to hear that, and collapsing it into "invalid" would
   * send them to retry the same wrong account forever.
   */
  it('throws ACCOUNT_DELETION_PROOF_MISMATCH (401) when the proof is for another account', async () => {
    mockedRequest.mockRejectedValueOnce(
      new ApiError(
        401,
        'ACCOUNT_DELETION_PROOF_MISMATCH',
        'That Apple account is not the one linked to this account.'
      )
    );

    await expect(
      deleteMyAccount({ method: 'apple', identityToken: 'other', rawNonce: 'n' })
    ).rejects.toMatchObject({ code: 'ACCOUNT_DELETION_PROOF_MISMATCH' });
  });

  it('throws ACCOUNT_DELETION_METHOD_UNAVAILABLE (409) for a proof this account cannot produce', async () => {
    mockedRequest.mockRejectedValueOnce(
      new ApiError(409, 'ACCOUNT_DELETION_METHOD_UNAVAILABLE', 'Cannot confirm with "apple".')
    );

    await expect(
      deleteMyAccount({ method: 'apple', identityToken: 't', rawNonce: 'n' })
    ).rejects.toMatchObject({ status: 409, code: 'ACCOUNT_DELETION_METHOD_UNAVAILABLE' });
  });

  it('throws ApiError with ACCOUNT_DELETION_FORBIDDEN (403) for a privileged (non-"user") account', async () => {
    mockedRequest.mockRejectedValueOnce(
      new ApiError(
        403,
        'ACCOUNT_DELETION_FORBIDDEN',
        'Self-service account deletion is not available for this account type'
      )
    );

    await expect(deleteMyAccount(PASSWORD_PROOF)).rejects.toMatchObject({
      status: 403,
      code: 'ACCOUNT_DELETION_FORBIDDEN',
    });
  });

  it('throws ApiError with status 429 (generic HTTP_ERROR code) once rate-limited', async () => {
    mockedRequest.mockRejectedValueOnce(
      new ApiError(429, 'HTTP_ERROR', 'ThrottlerException: Too Many Requests')
    );

    await expect(deleteMyAccount(PASSWORD_PROOF)).rejects.toMatchObject({
      status: 429,
    });
  });
});

describe('fetchDeletionMethods', () => {
  it('asks the authenticated methods endpoint', async () => {
    mockedRequest.mockResolvedValueOnce({ methods: ['password'] });

    await fetchDeletionMethods();

    expect(mockedRequest).toHaveBeenCalledWith(
      'users/me/deletion/methods',
      { method: 'GET' },
      { requiresAuth: true }
    );
  });

  it('returns every method the server offered', async () => {
    mockedRequest.mockResolvedValueOnce({ methods: ['password', 'apple', 'google'] });

    await expect(fetchDeletionMethods()).resolves.toEqual(['password', 'apple', 'google']);
  });

  /**
   * An empty list is a truthful, reachable answer - an Apple-only account on
   * a server with Apple auth switched off genuinely has no usable proof. It
   * must come back as `[]` rather than as an error, because the screen's
   * honest response is the web-page fallback, not a crash.
   */
  it('returns an empty list rather than throwing when the account has no usable proof', async () => {
    mockedRequest.mockResolvedValueOnce({ methods: [] });

    await expect(fetchDeletionMethods()).resolves.toEqual([]);
  });

  /**
   * Forward compatibility: a backend that adds a fifth proof must not break
   * deletion for the four this client understands.
   */
  it('drops a method this client does not understand, keeping the ones it does', async () => {
    mockedRequest.mockResolvedValueOnce({ methods: ['password', 'passkey', 'apple'] });

    await expect(fetchDeletionMethods()).resolves.toEqual(['password', 'apple']);
  });

  it('throws on a payload that is not an object', async () => {
    mockedRequest.mockResolvedValueOnce('nope');

    await expect(fetchDeletionMethods()).rejects.toThrow('[account-deletion-service]');
  });

  it('throws on a payload with no methods array', async () => {
    mockedRequest.mockResolvedValueOnce({ methods: 'password' });

    await expect(fetchDeletionMethods()).rejects.toThrow('[account-deletion-service]');
  });
});

describe('requestWhatsAppDeletionCode', () => {
  it('posts to the deletion OTP route without a phone number in the body', async () => {
    mockedRequest.mockResolvedValueOnce({ success: true });

    await requestWhatsAppDeletionCode();

    expect(mockedRequest).toHaveBeenCalledWith(
      'users/me/deletion/whatsapp/otp',
      { method: 'POST' },
      { requiresAuth: true }
    );
  });
});
