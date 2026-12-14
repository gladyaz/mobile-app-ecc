import * as Crypto from 'expo-crypto';

/**
 * The nonce half of Sign in with Apple, kept in its own module because it is
 * the one piece of this flow that is pure, testable, and easy to get subtly
 * wrong in a way nothing would notice until a token was rejected in
 * production.
 *
 * ========================= THE PROTOCOL, IN ORDER =========================
 *
 *   1. generate a cryptographically random RAW nonce            (here)
 *   2. hash it: SHA-256, lowercase hex                          (here)
 *   3. give the HASH to Apple as `signInAsync({ nonce })`       (adapter)
 *   4. Apple copies that hash verbatim into the token's `nonce` claim
 *   5. send the RAW nonce to the backend beside the token       (store)
 *   6. the backend hashes the raw nonce and compares            (server)
 *
 * THE HASH IS WHAT CROSSES APPLE; THE RAW VALUE NEVER DOES. That asymmetry is
 * the entire security property: an attacker who captures the identity token
 * holds a value committed to a preimage they do not have, so the token cannot
 * be replayed against a different sign-in attempt - or, more importantly
 * here, against an irreversible account deletion.
 *
 * ===================== THE FAILURE MODE TO WATCH FOR =====================
 *
 * DOUBLE HASHING. `expo-apple-authentication` passes the `nonce` option
 * straight through to the native request and hashes NOTHING itself
 * (`ios/AppleAuthenticationRequest.swift`: `request.nonce = options.nonce`),
 * which is exactly why step 3 must send the hash and step 5 must send the raw
 * value. Sending the raw nonce to Apple, or the hash to the backend, produces
 * the same symptom - every sign-in rejected with a generic
 * `INVALID_APPLE_TOKEN` - and neither is visible from the client side.
 * `__tests__/apple-nonce.test.ts` pins the digest against known vectors so a
 * change to either end fails loudly here rather than silently in the field.
 */

/**
 * Bytes of randomness in a raw nonce.
 *
 * 32 bytes (256 bits) is the size of the digest it is hashed to, so the nonce
 * contributes at least as much entropy as the hash can carry - going higher
 * would be arithmetic with no security meaning, and going lower would make
 * the preimage the weak half. Apple sets no length requirement of its own.
 */
const NONCE_BYTE_LENGTH = 32;

/**
 * A fresh raw nonce for exactly ONE sign-in attempt.
 *
 * Hex-encoded rather than base64: the value is carried in a JSON body and
 * compared as a string on the server, so an encoding with no `+`, `/` or `=`
 * removes a whole class of "it worked until something URL-encoded it" bug for
 * no cost. `MAX_APPLE_RAW_NONCE_LENGTH` on the server bounds it at 256
 * characters; this produces 64.
 *
 * `getRandomBytes` is expo-crypto's CSPRNG. `Math.random()` would be
 * catastrophic here and is deliberately not used - unlike
 * `services/rewards/idempotency-key.ts`, which documents why ITS
 * non-cryptographic randomness is fine, this value is a security token whose
 * unpredictability is the whole point.
 *
 * NEVER REUSE ONE. A nonce is spent by the sign-in it accompanies; calling
 * this once and caching the result would reintroduce exactly the replay this
 * module exists to prevent.
 */
export function createRawNonce(): string {
  const bytes = Crypto.getRandomBytes(NONCE_BYTE_LENGTH);

  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * SHA-256 of `rawNonce`, lowercase hex - the value handed to Apple.
 *
 * Must agree byte for byte with the server's `hashAppleNonce`
 * (`apple-id-token.util.ts`), which computes
 * `createHash('sha256').update(rawNonce, 'utf8').digest('hex')`. Those two
 * functions are a contract; the test suite on each side asserts the same
 * vector so a drift cannot ship silently.
 */
export async function hashNonce(rawNonce: string): Promise<string> {
  return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, rawNonce, {
    encoding: Crypto.CryptoEncoding.HEX,
  });
}
