import { createRawNonce, hashNonce } from '@/services/auth/apple-nonce';

/**
 * `expo-crypto` is mocked with NODE'S REAL CRYPTO rather than with canned
 * values, and that choice is the point of this suite.
 *
 * A stub returning `'hashed'` would prove only that the code calls a function.
 * What actually has to hold is that this module's digest equals the one the
 * backend computes in `apple-id-token.util.ts`
 * (`createHash('sha256').update(rawNonce, 'utf8').digest('hex')`) - because if
 * those two disagree, every Apple sign-in fails with a generic
 * `INVALID_APPLE_TOKEN` and nothing on either side says why. Running the real
 * algorithm here lets the vectors below be checked against that exact
 * expression.
 */
/**
 * The slice of Node's `crypto` this mock uses, declared locally rather than
 * pulled in from `@types/node`. Same reason
 * `google-web-import-boundary.test.ts` declares its own `fs`/`path` shapes:
 * this is an Expo app, and adding those ambient types would redefine
 * `setTimeout` and friends repo-wide.
 */
type NodeCryptoSlice = {
  randomBytes: (size: number) => { [index: number]: number; length: number };
  createHash: (algorithm: string) => {
    update: (data: string, encoding: string) => { digest: (format: string) => string };
  };
};

jest.mock('expo-crypto', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeCrypto = require('crypto') as NodeCryptoSlice;

  return {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    CryptoEncoding: { HEX: 'hex', BASE64: 'base64' },
    getRandomBytes: (byteCount: number) =>
      Uint8Array.from(nodeCrypto.randomBytes(byteCount) as ArrayLike<number>),
    digestStringAsync: (algorithm: string, data: string, options: { encoding: string }) => {
      if (algorithm !== 'SHA-256' || options.encoding !== 'hex') {
        throw new Error(`unexpected digest request: ${algorithm}/${options.encoding}`);
      }

      return Promise.resolve(
        nodeCrypto.createHash('sha256').update(data, 'utf8').digest('hex')
      );
    },
  };
});

describe('createRawNonce', () => {
  it('produces 64 lowercase hex characters (32 bytes)', () => {
    const nonce = createRawNonce();

    expect(nonce).toMatch(/^[0-9a-f]{64}$/);
  });

  /**
   * NEVER REUSE ONE. A nonce is spent by the sign-in it accompanies; a cached
   * or repeated value would reintroduce exactly the replay the binding exists
   * to prevent.
   */
  it('returns a different value on every call', () => {
    const nonces = new Set(Array.from({ length: 50 }, () => createRawNonce()));

    expect(nonces.size).toBe(50);
  });

  it('stays inside the length the backend accepts', () => {
    // `MAX_APPLE_RAW_NONCE_LENGTH` is 256 on the server; 64 leaves ample room
    // and this asserts the two cannot drift into a silent 400.
    expect(createRawNonce().length).toBeLessThanOrEqual(256);
  });
});

describe('hashNonce', () => {
  /**
   * Known-answer tests against published SHA-256 vectors. These are the
   * assertions that actually pin the client/server contract: the backend's
   * `hashAppleNonce` must produce the identical strings, and its own suite
   * asserts the same pairs.
   */
  it.each([
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    [
      'The quick brown fox jumps over the lazy dog',
      'd7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592',
    ],
  ])('hashes %p to its published SHA-256 digest', async (input, expected) => {
    await expect(hashNonce(input)).resolves.toBe(expected);
  });

  it('returns lowercase hex, which is what the token claim is compared against', async () => {
    const digest = await hashNonce(createRawNonce());

    expect(digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is deterministic for one input', async () => {
    const nonce = createRawNonce();

    await expect(hashNonce(nonce)).resolves.toBe(await hashNonce(nonce));
  });

  /**
   * THE DOUBLE-HASH TRAP. Apple echoes whatever the client passed as `nonce`
   * verbatim, so hashing twice on the client (or once more on the server)
   * produces a value that can never match. This asserts the two are genuinely
   * different strings, so a test that accidentally compared a raw nonce to
   * its own digest could not pass.
   */
  it('produces a digest that differs from the raw input', async () => {
    const nonce = createRawNonce();

    await expect(hashNonce(nonce)).resolves.not.toBe(nonce);
  });
});
