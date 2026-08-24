import type { AuthResponse, AuthTokens, OtpChallenge } from '@/types/auth';

/**
 * Inert placeholder tokens. These are not credentials and never leave the
 * device: a demo build has no backend to present them to. They exist only
 * because the rest of the app treats "there is an access token" as "the
 * user is signed in" - most visibly the playback gate in
 * `drama-feed-item.tsx`, which refuses to build a video source without
 * one.
 */
const DEMO_ACCESS_TOKEN = 'demo-mode-local-access-token';
const DEMO_REFRESH_TOKEN = 'demo-mode-local-refresh-token';

/**
 * Stable across logins on purpose. `video-interactions.tsx` scopes its
 * AsyncStorage keys by user id, so a fixed id means a demo viewer's likes
 * and saves survive signing out and back in - which is what someone
 * trying the app expects, and what a random id would silently break.
 */
export const DEMO_USER_ID = 'demo-user-001';
export const DEMO_USER_NAME = 'ECC Demo User';
export const DEMO_USER_EMAIL = 'demo@ecc.app';

/** Shared with the WhatsApp screen. This is an internal-demo-only code, not
 * a credential and never reaches a WhatsApp provider or backend. */
export const DEMO_WHATSAPP_OTP = '123456';

/** Briefly keeps the existing provider-button submitting feedback visible. */
const DEMO_AUTH_DELAY_MS = 650;

const DEMO_TOKENS: AuthTokens = {
  accessToken: DEMO_ACCESS_TOKEN,
  refreshToken: DEMO_REFRESH_TOKEN,
};

/**
 * Builds a local-only auth response for demo mode, mirroring the shape
 * `/auth/login` returns so everything downstream (`deriveAuthUser`, the
 * token store, AsyncStorage persistence) runs its normal path with no
 * special-casing.
 *
 * The same deterministic account is used for every demo entry point. That
 * keeps likes, saved items, rewards and progress under one stable local
 * identity rather than creating a confusing new demo identity for each
 * provider button. These inert app-shaped tokens are never a Google token
 * and must never be sent to a backend.
 */
export function buildDemoAuthResponse(): AuthResponse {
  return {
    ...DEMO_TOKENS,
    user: {
      id: DEMO_USER_ID,
      email: DEMO_USER_EMAIL,
      displayName: DEMO_USER_NAME,
    },
  };
}

/** Delays a local provider success just long enough to preserve button feedback. */
export function waitForDemoAuthFeedback(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, DEMO_AUTH_DELAY_MS);
  });
}

/** Fixed, local-only challenge shape so the unchanged WhatsApp flow can render. */
export function buildDemoOtpChallenge(): OtpChallenge {
  return { expiresInSeconds: 300, resendAvailableInSeconds: 30 };
}

export function isDemoOtp(code: string): boolean {
  return code === DEMO_WHATSAPP_OTP;
}

/** Recognises sessions created by old and current demo builds during hydration. */
export function isDemoAuthTokens(tokens: AuthTokens | null | undefined): boolean {
  return (
    tokens?.accessToken === DEMO_ACCESS_TOKEN && tokens.refreshToken === DEMO_REFRESH_TOKEN
  );
}
