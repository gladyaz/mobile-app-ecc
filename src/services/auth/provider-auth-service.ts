import { request } from '@/services/api/client';
import { isValidAuthResponse } from '@/services/auth/auth-response-contract';
import { invalidOtpResponse, parseOtpChallenge } from '@/services/auth/otp-challenge';
import type {
  AuthIdentitySummary,
  AuthProviderId,
  AuthResponse,
  LinkableAuthProviderId,
  OtpChallenge,
} from '@/types/auth';

const JSON_HEADERS = { 'Content-Type': 'application/json' } as const;

/** Names this module in every boundary-validation failure it raises. */
const PARSE_SOURCE = 'provider-auth-service';

/**
 * The ONE place the app talks to the backend's provider-auth surface
 * (Google, WhatsApp OTP, identity listing and linking). Screens never call
 * `fetch` or `request` for these flows - they call `stores/auth.tsx` or this
 * module - so the whole surface reconciles inside this file plus the
 * endpoint table in docs/api-contract.md.
 *
 * CANONICAL CONTRACT, reconciled in Phase 10D against the backend's
 * `docs/auth-identity-api-contract.md` @ a695a9c, which is the single source
 * of truth for both sides. The provisional `/auth/providers/*` and
 * `/auth/methods` paths this module used to construct were never served by
 * any deployed backend and have been dropped outright - no aliases, because
 * two production paths for one action means two things to secure,
 * rate-limit and audit forever.
 *
 * Nothing here fabricates a success path when the network fails: each
 * function propagates `ApiError` exactly as `auth-service.ts` does, and
 * callers surface a real error state.
 *
 * Anti-enumeration rule (WhatsApp): `startWhatsAppOtp` must answer
 * identically for a phone number that has an account and one that does not.
 * This module therefore returns only fixed timing constants - never an
 * "account exists" flag - and callers must not branch their UI on anything
 * that could reconstruct one.
 *
 * SIGN-IN AND LINK ARE NOT INTERCHANGEABLE. `verifyWhatsAppOtp` and
 * `linkWhatsAppIdentity` consume the SAME OTP challenge for a number and
 * nothing binds a challenge to an intent, so calling the wrong one is a
 * silent behaviour swap rather than an error: verify REPLACES the current
 * session with the phone's own account, link ATTACHES the phone to the
 * account already signed in. Same for `loginWithGoogleIdToken` versus
 * `linkGoogleIdentity`. The `requiresAuth` flag below is the only visible
 * difference; keep the call sites separate.
 */

/**
 * Exchanges a Google ID token (obtained natively by
 * `services/auth/google-sign-in.ts`) for a normal Short Drama session.
 * `POST /auth/google`.
 *
 * The Google token is a one-shot credential: it is sent once, here, and is
 * never persisted. The `AuthResponse` returned is the app's own
 * access/refresh pair and remains the only session authority - see
 * `stores/auth.tsx`.
 *
 * Answers 200 whether it signed in or signed up; the status deliberately
 * does not vary by outcome, because a varying one would be an
 * account-existence oracle.
 *
 * Error codes: "INVALID_GOOGLE_TOKEN" (401) for any verification failure -
 * bad signature, wrong audience, expired, bad issuer - deliberately not
 * split; "AUTH_ACCOUNT_LINK_REQUIRED" (409) when the Google account's
 * verified email already belongs to an existing Short Drama account, which
 * is recoverable only by signing into that account and calling
 * `linkGoogleIdentity`; "GOOGLE_AUTH_DISABLED" (503) when the server has no
 * Google configuration.
 */
export async function loginWithGoogleIdToken(idToken: string): Promise<AuthResponse> {
  const payload = await request<unknown>('auth/google', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ idToken }),
  });

  return parseAuthResponse(payload, 'POST /auth/google');
}

/**
 * What `services/auth/apple-sign-in.ts` produced and this module forwards.
 * Declared here rather than imported from the adapter so the service layer
 * carries no dependency on a platform-resolved module.
 */
export type AppleCredential = {
  readonly identityToken: string;
  readonly rawNonce: string;
  /** First authorization only; absent on every sign-in after it. */
  readonly fullName?: string;
};

/**
 * Exchanges an Apple identity token (obtained natively by
 * `services/auth/apple-sign-in.ts`) for a normal Red Panda session.
 * `POST /auth/apple`.
 *
 * BOTH HALVES OF THE CREDENTIAL ARE SENT, and neither is optional. The token
 * is the signed assertion; the raw nonce is the preimage of a hash Apple
 * signed INTO that token, and the backend rejects the pair unless
 * SHA-256(rawNonce) equals the token's `nonce` claim. Sending the token alone
 * would be sending an assertion with nothing binding it to this attempt.
 * Neither value is persisted - both are one-shot, exactly like the Google ID
 * token.
 *
 * `fullName` is sent ONLY when Apple supplied it, which is the first
 * authorization and never again. It is a display string: the backend writes
 * it as the new account's name at creation and at no other moment, so
 * omitting it on a repeat sign-in cannot blank an existing name. There is
 * deliberately no `email` field - the backend reads the address out of the
 * verified token, and accepting a client-supplied one would let a caller
 * influence the account-collision check.
 *
 * Answers 200 whether it signed in or signed up; the status deliberately does
 * not vary by outcome, because a varying one would be an account-existence
 * oracle.
 *
 * Error codes: "INVALID_APPLE_TOKEN" (401) for any verification failure -
 * bad signature, wrong audience, expired, bad issuer, AND a missing or
 * mismatched nonce - deliberately not split;
 * "AUTH_ACCOUNT_LINK_REQUIRED" (409) when the Apple account's verified email
 * already belongs to an existing Red Panda account, recoverable only by
 * signing into that account and calling `linkAppleIdentity`;
 * "APPLE_AUTH_DISABLED" (503) when the server has no Apple configuration.
 */
export async function loginWithAppleIdentityToken(
  credential: AppleCredential
): Promise<AuthResponse> {
  return request<AuthResponse>('auth/apple', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(buildApplePayload(credential)),
  });
}

/**
 * The one place the Apple request body is assembled, so sign-in and link can
 * never drift into two shapes for one credential.
 *
 * `fullName` is omitted entirely rather than sent as `null`/`""` when Apple
 * gave none: the backend's DTO marks it `@IsOptional()`, and an explicitly
 * empty value would be a claim ("this person has no name") where an absent
 * key is the truth ("Apple said nothing this time").
 */
function buildApplePayload(credential: AppleCredential): Record<string, string> {
  return {
    identityToken: credential.identityToken,
    rawNonce: credential.rawNonce,
    ...(credential.fullName ? { fullName: credential.fullName } : {}),
  };
}

/**
 * Asks the backend to deliver a one-time code over WhatsApp to `phoneE164`
 * (already normalized by `services/auth/phone-number.ts`).
 * `POST /auth/whatsapp/otp/request`.
 *
 * Returns timing constants only - deliberately no challenge id (the phone
 * number is the handle; see `OtpChallenge`) and no "this number is
 * registered" signal.
 *
 * Error codes: "INVALID_PHONE_NUMBER" (400) - a shape check with no
 * database access; "OTP_RESEND_COOLDOWN" (429) for the per-number cooldown
 * or the rolling per-hour budget; a generic 429 with code "HTTP_ERROR" from
 * the per-IP route throttle (3 per 10 minutes), which is the limit an
 * ordinary user actually reaches, so callers check `error.status` before
 * `error.code`; "WHATSAPP_AUTH_DISABLED" (503) when WhatsApp is not
 * configured on the server.
 */
export async function startWhatsAppOtp(phoneE164: string): Promise<OtpChallenge> {
  const payload = await request<unknown>('auth/whatsapp/otp/request', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ phone: phoneE164 }),
  });

  // Validated, not cast - and validated by the SHARED parser in
  // `services/auth/otp-challenge.ts`, because the account-deletion OTP route
  // answers this identical shape and two copies of the check are two things
  // that can drift. See that module for why a malformed payload throws
  // instead of defaulting.
  return parseOtpChallenge(payload, PARSE_SOURCE);
}

/**
 * Validates a session response at the boundary instead of casting it.
 *
 * BOTH V1-REQUIRED LOGIN METHODS LAND HERE, and what they hand back is the
 * credential the app persists to Keystore-backed storage. An unchecked cast
 * meant a response that had lost `refreshToken` produced a session that
 * LOOKED signed in and then silently signed the viewer out at the first 401,
 * with no error on any surface - see `auth-response-contract.ts` for the
 * full failure walk-through.
 *
 * Raises the same `INVALID_RESPONSE` `ApiError` as `parseOtpChallenge` and
 * `parseAuthIdentities`, through the SAME shared `invalidOtpResponse`
 * constructor and under this module's `PARSE_SOURCE`, so every drift in this
 * module surfaces as one legible error the screens already know how to
 * render, rather than as arithmetic on `undefined` three layers away.
 *
 * The message names the ROUTE and nothing else. A session payload is made
 * almost entirely of credentials, so echoing any of it into a thrown message
 * - which reaches logs and crash reports - would leak the very tokens this
 * check exists to protect.
 */
function parseAuthResponse(payload: unknown, route: string): AuthResponse {
  if (!isValidAuthResponse(payload)) {
    throw invalidOtpResponse(
      PARSE_SOURCE,
      `${route} returned a session payload with an invalid shape.`
    );
  }

  return payload;
}

/**
 * Verifies a WhatsApp OTP and returns a normal Short Drama session.
 * `POST /auth/whatsapp/otp/verify`, body `{ phone, code }` - the number is
 * the challenge handle.
 *
 * SIGN-IN, NOT LINKING. This authenticates AS the phone's own account and
 * replaces whatever session is current. To attach a number to the account
 * already signed in, call `linkWhatsAppIdentity` instead.
 *
 * Error codes: "INVALID_OTP" (401) - one code covering wrong, expired,
 * attempts-exhausted, already-used and no-challenge alike. That is
 * deliberate and must not be worked around: splitting it would tell an
 * attacker whether their guessing is making progress, and distinguishing
 * "wrong code" from "no challenge for this number" would turn this endpoint
 * into a phone-number enumeration oracle. Also "INVALID_PHONE_NUMBER"
 * (400), a generic 429 ("HTTP_ERROR") from the per-IP verify throttle
 * (5/min), and "WHATSAPP_AUTH_DISABLED" (503).
 */
export async function verifyWhatsAppOtp(phoneE164: string, code: string): Promise<AuthResponse> {
  const payload = await request<unknown>('auth/whatsapp/otp/verify', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ phone: phoneE164, code }),
  });

  return parseAuthResponse(payload, 'POST /auth/whatsapp/otp/verify');
}

/**
 * Lists the identities attached to the signed-in account, for the Account
 * Security screen's "Metode Login" card. `GET /auth/identities`. Requires
 * auth.
 */
export async function listAuthIdentities(): Promise<readonly AuthIdentitySummary[]> {
  const payload = await request<unknown>(
    'auth/identities',
    { method: 'GET' },
    { requiresAuth: true }
  );

  return parseAuthIdentities(payload);
}

/**
 * Validates the identity list at the boundary, for the same reason
 * `parseOtpChallenge` does: two of these fields drive whether a destructive
 * control is offered. A missing `canBeUnlinked` would arrive as `undefined`
 * and read as "not unlinkable", which is the safe direction but hides the
 * mismatch; a missing `provider` would render a row for nothing at all.
 *
 * `provider` is checked as a non-empty STRING, not against the known union:
 * an unfamiliar provider is a row this client cannot render, and
 * `features/auth/linked-methods.ts` already drops it from both the rendering
 * and the unlink-guard count. Rejecting the whole payload here would take out
 * the identities the client CAN render along with it.
 *
 * (This comment used to name `apple` as the hypothetical future provider.
 * It now exists, and is a known member of the union - which is the outcome
 * this leniency was designed to make survivable: clients that predate it
 * degrade to hiding the row rather than failing the whole screen.)
 */
function parseAuthIdentities(payload: unknown): readonly AuthIdentitySummary[] {
  if (!Array.isArray(payload)) {
    throw invalidOtpResponse(PARSE_SOURCE, 'Auth identity list payload is not an array.');
  }

  return payload.map((entry) => {
    if (typeof entry !== 'object' || entry === null) {
      throw invalidOtpResponse(PARSE_SOURCE, 'Auth identity entry is not an object.');
    }

    const { provider, identifier, usable, canBeUnlinked, createdAt, verifiedAt } = entry as Record<
      string,
      unknown
    >;

    if (
      typeof provider !== 'string' ||
      provider.length === 0 ||
      (identifier !== null && typeof identifier !== 'string') ||
      typeof usable !== 'boolean' ||
      typeof canBeUnlinked !== 'boolean' ||
      typeof createdAt !== 'string' ||
      (verifiedAt !== null && typeof verifiedAt !== 'string')
    ) {
      throw invalidOtpResponse(PARSE_SOURCE, 'Auth identity entry has an invalid shape.');
    }

    return {
      provider: provider as AuthProviderId,
      identifier,
      usable,
      canBeUnlinked,
      createdAt,
      verifiedAt,
    };
  });
}

/**
 * Attaches a Google identity to the ALREADY SIGNED-IN account.
 * `POST /auth/identities/google/link`. Requires auth.
 *
 * This is the recovery path for "AUTH_ACCOUNT_LINK_REQUIRED" on
 * `loginWithGoogleIdToken`: matching email addresses never merge accounts,
 * so proving control of the Short Drama account (the bearer token) and of
 * the Google account (the ID token) in one request is the only supported
 * way to join them.
 *
 * Returns the account's full, updated identity list.
 *
 * Error codes: "INVALID_GOOGLE_TOKEN" (401); "AUTH_IDENTITY_ALREADY_LINKED"
 * (409) when that Google account already belongs to a DIFFERENT Short Drama
 * account - never transferred, and the one refusal here a person can
 * actually act on; "AUTH_PROVIDER_ALREADY_LINKED" (409) when this account
 * already has a different Google identity; "GOOGLE_AUTH_DISABLED" (503).
 * Re-linking the identity this account already owns is an idempotent
 * success, not a 409.
 */
export async function linkGoogleIdentity(
  idToken: string
): Promise<readonly AuthIdentitySummary[]> {
  const payload = await request<unknown>(
    'auth/identities/google/link',
    { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ idToken }) },
    { requiresAuth: true }
  );

  return parseAuthIdentities(payload);
}

/**
 * Attaches an Apple identity to the ALREADY SIGNED-IN account.
 * `POST /auth/identities/apple/link`. Requires auth.
 *
 * The recovery path for "AUTH_ACCOUNT_LINK_REQUIRED" on
 * `loginWithAppleIdentityToken`: matching email addresses never merge
 * accounts, so proving control of the Red Panda account (the bearer token)
 * and of the Apple account (a freshly nonce-bound identity token) in one
 * request is the only supported way to join them.
 *
 * WORTH KNOWING FOR APPLE SPECIFICALLY: that 409 is RARER than it is for
 * Google, because an Apple Private Relay address
 * (`something@privaterelay.appleid.com`) is unique per person per app team
 * and therefore collides with nothing. A collision happens only when the
 * person chose to share their real address AND that address already has an
 * account. So a viewer reaching this path has genuinely got two accounts, and
 * linking is genuinely what they want - it is not the app failing to
 * recognise them.
 *
 * Returns the account's full, updated identity list.
 *
 * Error codes: "INVALID_APPLE_TOKEN" (401);
 * "AUTH_IDENTITY_ALREADY_LINKED" (409) when that Apple account already
 * belongs to a DIFFERENT Red Panda account - never transferred;
 * "AUTH_PROVIDER_ALREADY_LINKED" (409) when this account already has a
 * different Apple identity; "APPLE_AUTH_DISABLED" (503). Re-linking the
 * identity this account already owns is an idempotent success, not a 409.
 */
export async function linkAppleIdentity(
  credential: AppleCredential
): Promise<readonly AuthIdentitySummary[]> {
  const payload = await request<unknown>(
    'auth/identities/apple/link',
    {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(buildApplePayload(credential)),
    },
    { requiresAuth: true }
  );

  return parseAuthIdentities(payload);
}

/**
 * Attaches a WhatsApp identity to the ALREADY SIGNED-IN account.
 * `POST /auth/identities/whatsapp/link`. Requires auth.
 *
 * NOT `verifyWhatsAppOtp`. Both consume the same challenge for a number, so
 * calling verify here would silently sign the viewer OUT of the account
 * they are trying to extend and INTO the phone's own account. Start the
 * challenge with `startWhatsAppOtp` exactly as the login flow does, then
 * finish it here.
 *
 * Returns the account's full, updated identity list.
 *
 * Error codes: "INVALID_OTP" (401, single generic code - see
 * `verifyWhatsAppOtp`); "INVALID_PHONE_NUMBER" (400);
 * "AUTH_IDENTITY_ALREADY_LINKED" (409) when that number already belongs to
 * a different account; "AUTH_PROVIDER_ALREADY_LINKED" (409) when this
 * account already has a different number; "WHATSAPP_AUTH_DISABLED" (503).
 */
export async function linkWhatsAppIdentity(
  phoneE164: string,
  code: string
): Promise<readonly AuthIdentitySummary[]> {
  const payload = await request<unknown>(
    'auth/identities/whatsapp/link',
    { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ phone: phoneE164, code }) },
    { requiresAuth: true }
  );

  return parseAuthIdentities(payload);
}

/**
 * Detaches one identity from the signed-in account.
 * `DELETE /auth/identities/:provider`. Requires auth.
 *
 * Answers 200 with the caller's full, updated identity list rather than 204
 * - after removing a sign-in method the very next thing the UI must know is
 * what remains and what is still removable, and a 204 would force a second
 * request and leave a window where every `canBeUnlinked` flag is stale.
 * Callers must REPLACE their list with the returned one, not mutate a copy.
 *
 * `provider` is narrowed to the linkable set because the backend rejects
 * `email` with a 400: an email identity's lifecycle belongs to register /
 * change-password / password-reset / account-deletion.
 *
 * The client also hides this action for an identity the server marked
 * `canBeUnlinked: false` (`features/auth/linked-methods.ts`), which keeps a
 * viewer from locking themselves out through the UI. That is a usability
 * guard, NOT the security boundary: the backend enforces the same invariant
 * and answers "AUTH_LAST_IDENTITY" (409) if a stale UI ever asks it to
 * remove the final usable one. "AUTH_IDENTITY_NOT_FOUND" (404) when the
 * caller has no identity for that provider.
 */
export async function unlinkAuthIdentity(
  provider: LinkableAuthProviderId
): Promise<readonly AuthIdentitySummary[]> {
  const payload = await request<unknown>(
    `auth/identities/${provider}`,
    { method: 'DELETE' },
    { requiresAuth: true }
  );

  return parseAuthIdentities(payload);
}
