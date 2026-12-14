/**
 * [RPQA] - the physical-device playback TIMELINE log.
 *
 * Why this exists, and why it is separate from `playback-invariant.ts`: that
 * module answers "is the single-player rule being violated right now", which
 * is a STATE question and is already answered correctly on device (its own
 * note records 852 transitions with a peak of exactly one playing player).
 * The bugs left are TIMING bugs - the handoff is correct but late, the
 * incoming item is black but eventually fine, a tap works but feels dead.
 * None of those are visible in a state assertion; they only show up as
 * intervals between events, which is what this records.
 *
 * Contract:
 * - A no-op outside `__DEV__`. Release builds carry no bookkeeping at all.
 * - One line per event, `[RPQA]` first, `key=value` pairs after, so a run can
 *   be parsed straight out of `adb logcat -s ReactNativeJS:V` without a JSON
 *   reader and without multi-line stitching.
 * - A MONOTONIC clock, so the numbers survive a wall-clock adjustment.
 * - NEVER logs a URL, query string, token, cookie or credential. That is not
 *   left to the discipline of each call site: `formatValue` below refuses any
 *   value that looks like one and logs `<redacted:reason>` instead. A call
 *   site cannot opt out of it.
 */

/**
 * One transition = one swipe's worth of events. Every line carries it, so
 * events from the outgoing item, the incoming item, the feed callbacks and
 * the authorization layer can be correlated into a single ordered story even
 * though they originate in four different components.
 *
 * Starts at 0 = "before any transition" (cold start / first item).
 */
let transitionSequence = 0;

/**
 * `performance.now()` where the runtime provides it (Hermes does), falling
 * back to `Date.now()`. Resolved once: re-reading `globalThis.performance` on
 * every line would be measurable overhead inside the very code path being
 * timed.
 */
const readMonotonicMs: () => number = (() => {
  const candidate = (globalThis as { readonly performance?: { readonly now?: () => number } })
    .performance;
  const now = candidate?.now;

  if (typeof now === 'function') {
    return () => now.call(candidate);
  }

  return () => Date.now();
})();

/**
 * A JWT, which is what an access token actually looks like on the wire:
 * base64url header starting `eyJ`, then a `.`. Worth its own rule because a
 * raw token contains none of the other tells below - no scheme, no query, and
 * it is far too short to trip the length guard. This gap was found by
 * `__tests__/playback-timeline.test.ts`, not by reading the code.
 */
const JWT_SHAPE = /^eyJ[A-Za-z0-9_-]{4,}\./;

/**
 * Key names that make the VALUE a secret regardless of what it looks like.
 * Only ever consulted for string values (numbers and booleans never reach the
 * guard), so a boolean field like `hasUsableAuth` is unaffected.
 */
const SECRET_KEY_PARTS = [
  'token',
  'secret',
  'credential',
  'password',
  'cookie',
  'signature',
  'auth',
  'url',
  'uri',
] as const;

/**
 * The redaction guard. Deliberately a DENY-list on SHAPE first, not an
 * allow-list of field names: a future call site that passes a signed manifest
 * URL under an innocent-looking key must still be caught. The key check is an
 * ADDITIONAL net for the reverse case - an innocent-LOOKING value under a
 * plainly sensitive key. Ordered cheapest-test-first.
 */
function redactionReason(key: string, value: string): string | null {
  const lowered = value.toLowerCase();

  if (lowered.includes('://')) {
    return 'url';
  }
  if (value.includes('?') || value.includes('&')) {
    return 'query';
  }
  if (
    lowered.includes('token') ||
    lowered.includes('bearer') ||
    lowered.includes('signature') ||
    lowered.includes('x-amz') ||
    lowered.includes('cookie')
  ) {
    return 'secret';
  }
  if (JWT_SHAPE.test(value)) {
    return 'secret';
  }

  const loweredKey = key.toLowerCase();

  if (SECRET_KEY_PARTS.some((part) => loweredKey.includes(part))) {
    return 'secret';
  }

  // A long opaque blob is a credential until proven otherwise. Every real
  // value logged here is an id, status, boolean or number - all far shorter.
  if (value.length > 120) {
    return 'oversized';
  }

  return null;
}

function formatValue(key: string, value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (value === undefined) {
    return 'undefined';
  }
  if (typeof value === 'number') {
    // Sub-millisecond precision is noise for a human reading a swipe
    // timeline, and it makes the columns ragged.
    return Number.isInteger(value) ? String(value) : value.toFixed(1);
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }

  const asText = String(value);
  const reason = redactionReason(key, asText);

  return reason === null ? asText : `<redacted:${reason}>`;
}

export type RpqaFields = Readonly<Record<string, unknown>>;

/**
 * Emit one timeline line. `event` is an UPPER_SNAKE name from the QA brief, so
 * a capture can be grepped per event class.
 */
export function rpqa(event: string, fields: RpqaFields = {}): void {
  if (!__DEV__) {
    return;
  }

  const parts = ['[RPQA]', `seq=${transitionSequence}`, `t=${readMonotonicMs().toFixed(1)}`, event];

  for (const [key, value] of Object.entries(fields)) {
    parts.push(`${key}=${formatValue(key, value)}`);
  }

  console.log(parts.join(' '));
}

/**
 * Opens a new transition window. Called from the ONE place that decides
 * playback ownership, so the sequence number cannot drift between the feed's
 * view of a swipe and the items' view of it.
 */
export function beginPlaybackTransition(): number {
  if (!__DEV__) {
    return 0;
  }

  transitionSequence += 1;

  return transitionSequence;
}

export function currentPlaybackTransition(): number {
  return transitionSequence;
}

/**
 * Test-only reset, matching the idiom the sibling debug module already uses
 * (`resetPlaybackInvariantForTests`). A module-level counter would otherwise
 * leak between Jest cases in the same file.
 */
export function resetPlaybackTimelineForTests(): void {
  transitionSequence = 0;
}
