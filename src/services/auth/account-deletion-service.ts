import { request } from '@/services/api/client';

const JSON_HEADERS = { 'Content-Type': 'application/json' } as const;

/**
 * Account deletion, and the PROOF an account must produce to authorize it.
 *
 * ======================== WHAT CHANGED, AND WHY ========================
 *
 * This module used to expose exactly one function taking exactly one string:
 * the account's current password. That matched the backend of the day, and it
 * meant a Google-only or Apple-only account - which has no password at all -
 * could not delete itself from inside the app. `app/account-data.tsx` handled
 * that by hiding the form and pointing at the public web page, with copy
 * admitting the request merely gets "submitted" there.
 *
 * The backend has since grown a proper answer: `POST /users/me/deletion`
 * takes a `method` discriminator and verifies a proof APPROPRIATE TO THE
 * IDENTITY - a password for password accounts, a fresh Google ID token for
 * Google ones, a fresh nonce-bound Apple identity token for Apple ones, a
 * one-time WhatsApp code for phone ones. This module now speaks that
 * contract, which is what removes the dead end.
 *
 * ================== A VALID SESSION IS NEVER SUFFICIENT ==================
 *
 * Every branch below re-proves control of a real sign-in factor at deletion
 * time. The bearer token is necessary and never enough, and `confirmDeletion`
 * is an intent flag, not a credential. That is the property the password-only
 * design had for password accounts, now extended to the accounts that never
 * had one rather than relaxed for everybody - a "just send the access token"
 * shortcut would have been far easier to write and would have made an
 * irreversible action reachable from a stolen token alone.
 */

/**
 * The proof methods the backend implements, mirroring its
 * `DELETION_PROOF_METHODS` exactly.
 *
 * Declared as a runtime array as well as a type because
 * `fetchDeletionMethods` validates the server's response against it at the
 * boundary - an unrecognized method is one this client cannot render a
 * confirmation screen for, so it is dropped rather than shown as a button
 * that would do nothing.
 */
export const DELETION_PROOF_METHODS = ['password', 'google', 'whatsapp', 'apple'] as const;

export type DeletionProofMethod = (typeof DELETION_PROOF_METHODS)[number];

/**
 * One verified credential, discriminated by the method it proves.
 *
 * A UNION RATHER THAN AN OPTIONS BAG, deliberately: it makes "an Apple proof
 * without its raw nonce" unrepresentable, so the binding that keeps a
 * captured token from authorizing a deletion cannot be dropped by a caller
 * who simply forgot a field. The backend enforces the same pairing with
 * `@ValidateIf`; this makes the client agree by construction.
 */
export type DeletionProof =
  | { readonly method: 'password'; readonly currentPassword: string }
  | { readonly method: 'google'; readonly idToken: string }
  | {
      readonly method: 'apple';
      readonly identityToken: string;
      /** The preimage of the hash Apple signed into the token. See `apple-nonce.ts`. */
      readonly rawNonce: string;
    }
  | { readonly method: 'whatsapp'; readonly code: string };

/**
 * Which proofs THIS account can produce on THIS server right now.
 * `GET /users/me/deletion/methods`. Requires auth.
 *
 * ASK, DO NOT INFER. The screen used to derive "can this account delete
 * itself" from the presence of an `email` identity in `GET /auth/identities`,
 * which was a reasonable proxy for "has a password" and is now simply the
 * wrong question - it would still hide the form from an Apple-only account
 * that can now delete itself perfectly well. This endpoint answers the real
 * question directly, and it accounts for something no client-side inference
 * could: whether the SERVER currently has that provider enabled.
 *
 * AN EMPTY LIST IS A TRUTHFUL ANSWER, not an error. A Google-only account on
 * a server with Google auth switched off genuinely has no verifiable proof
 * available, and the screen must say so rather than offer a control that
 * cannot succeed. That is the one case where the web-page fallback is still
 * the honest route.
 *
 * Throws `ApiError` exactly as the rest of this module does; the caller
 * decides whether a failure to ASK should hide the feature (it should not -
 * see `app/account-data.tsx`, which falls back to offering the password form
 * rather than removing deletion from an account that may well have it).
 */
export async function fetchDeletionMethods(): Promise<readonly DeletionProofMethod[]> {
  const payload = await request<unknown>(
    'users/me/deletion/methods',
    { method: 'GET' },
    { requiresAuth: true }
  );

  return parseDeletionMethods(payload);
}

/**
 * Validates the methods payload at the boundary rather than casting it.
 *
 * Follows the same precedent as `provider-auth-service.ts`'s
 * `parseAuthIdentities`, and for a sharper reason: this list decides WHICH
 * destructive confirmation UI is rendered. A malformed payload that silently
 * became `[]` would tell a viewer their account cannot be deleted in-app,
 * which is exactly the false dead end this work removes.
 *
 * An UNKNOWN method is dropped, not rejected: a future backend that adds a
 * fifth proof must not break deletion for the four this client does
 * understand. An entirely malformed body throws, because a shape this wrong
 * means the contract is broken and a real error state is the honest report.
 */
function parseDeletionMethods(payload: unknown): readonly DeletionProofMethod[] {
  if (typeof payload !== 'object' || payload === null) {
    throw invalidResponse('Deletion methods payload is not an object.');
  }

  const { methods } = payload as Record<string, unknown>;

  if (!Array.isArray(methods)) {
    throw invalidResponse('Deletion methods payload has no methods array.');
  }

  return methods.filter((method): method is DeletionProofMethod =>
    (DELETION_PROOF_METHODS as readonly unknown[]).includes(method)
  );
}

function invalidResponse(detail: string): Error {
  return new Error(`[account-deletion-service] ${detail}`);
}

/**
 * Permanently deletes the current user's account. IMMEDIATE and IRREVERSIBLE
 * - no grace period, no cancellation endpoint. On success, every session for
 * this account (including this device's own) is revoked and the account row
 * itself is gone.
 *
 * `confirmDeletion` is ALWAYS sent as the literal boolean `true` - this
 * function has no parameter for it, by design: the backend's
 * `AccountDeletionDto` requires the exact boolean `true` (`@IsBoolean()` +
 * `@Equals(true)` - not merely a truthy value, and not the string `"true"`),
 * so there is no legitimate reason for this client to send anything else. The
 * human-facing confirmation gate belongs entirely in the calling screen (an
 * explicit, unmissable "this is permanent and cannot be undone" dialog shown
 * BEFORE this function is ever called) - this function itself is simply the
 * point past which the request is unconditionally sent.
 *
 * `method` IS ALWAYS SENT EXPLICITLY, even for `password`, where the backend
 * would default to it. Relying on that default would make the request's
 * meaning depend on a server-side constant, and the one thing this body must
 * be unambiguous about is which credential it is offering.
 *
 * Throws `ApiError` with:
 * - "INVALID_CREDENTIALS" (401) - wrong `currentPassword` on an account that
 *   still exists. The same generic code `login()`/`changePassword()` use.
 * - "INVALID_GOOGLE_TOKEN" / "INVALID_APPLE_TOKEN" (401) - the provider token
 *   failed verification. For Apple this includes a missing or mismatched
 *   nonce, deliberately not split out (see the backend's error-code doc).
 * - "INVALID_OTP" (401) - wrong/expired/used WhatsApp deletion code.
 * - "ACCOUNT_DELETION_PROOF_MISMATCH" (401) - the credential verified, but it
 *   belongs to a DIFFERENT account than the one being deleted. Distinct from
 *   the codes above on purpose: nothing is wrong with the credential, it is
 *   simply the wrong one, and the viewer needs to hear that.
 * - "ACCOUNT_DELETION_METHOD_UNAVAILABLE" (409) - this account cannot produce
 *   the requested proof at all. This is what a passwordless account used to
 *   receive as a misleading "wrong password"; it should be unreachable from
 *   this client now that the screen asks `fetchDeletionMethods` first, and it
 *   is handled anyway because a stale screen is always possible.
 * - "INVALID_ACCESS_TOKEN" (401) - the user no longer exists, including a
 *   repeated call on an already-deleted account (no "already deleted" oracle).
 * - "ACCOUNT_DELETION_FORBIDDEN" (403) - this account's role is not a plain
 *   "user"; self-service deletion is deliberately unavailable for those.
 * - status 429 (generic "HTTP_ERROR" code - the throttler emits no
 *   endpoint-specific code, so `error.status` is the only reliable signal)
 *   once the dedicated 5-calls-per-15-minutes limit is exceeded.
 */
export async function deleteMyAccount(proof: DeletionProof): Promise<void> {
  await request<{ success: true }>(
    'users/me/deletion',
    {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ ...proof, confirmDeletion: true }),
    },
    { requiresAuth: true }
  );
}

/**
 * Asks the backend to send a deletion code to the number ALREADY LINKED to
 * this account. `POST /users/me/deletion/whatsapp/otp`. Requires auth.
 *
 * THE NUMBER IS NEVER SENT. It is read server-side from this account's own
 * linked identity, which is what binds the resulting challenge to this
 * account - no body field can redirect the message. That is also why this
 * authenticated route is not a new SMS-bombing lever.
 *
 * The code it delivers lives in its own challenge namespace and CANNOT be
 * redeemed at `POST /auth/whatsapp/otp/verify` to obtain a session.
 *
 * Error codes: "ACCOUNT_DELETION_METHOD_UNAVAILABLE" (409) when this account
 * has no linked number; "OTP_RESEND_COOLDOWN" (429);
 * "WHATSAPP_PROVIDER_UNAVAILABLE" (503).
 */
export async function requestWhatsAppDeletionCode(): Promise<void> {
  await request<unknown>(
    'users/me/deletion/whatsapp/otp',
    { method: 'POST' },
    { requiresAuth: true }
  );
}
