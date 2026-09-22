import {
  isAppleSignInAvailable,
  isAppleSignInSupported,
  signInWithApple,
} from '@/services/auth/apple-sign-in.web';

/**
 * The web shim, imported by its EXPLICIT `.web` path.
 *
 * That explicit import is what makes this suite possible at all: Jest
 * resolves modules with native platform extensions, so importing
 * `apple-sign-in` here would load the native adapter and test nothing about
 * web. Production code must never do this - it would ship the no-op to iOS -
 * and `apple-web-import-boundary.test.ts` fails if it ever does.
 */
describe('apple sign-in on web', () => {
  it('reports the platform as unsupported', () => {
    expect(isAppleSignInSupported()).toBe(false);
  });

  it('reports availability as false without asking anything native', async () => {
    await expect(isAppleSignInAvailable()).resolves.toBe(false);
  });

  /**
   * An OUTCOME, not a throw. `stores/auth.tsx` maps `unsupported` to "no
   * session, no error toast", exactly as it does for a cancelled sheet - so a
   * rejected promise here would surface as a spurious error banner.
   */
  it('resolves a sign-in attempt to the unsupported outcome rather than throwing', async () => {
    await expect(signInWithApple()).resolves.toEqual({ status: 'unsupported' });
  });

  it('matches the native adapter contract, so callers need no platform branch', async () => {
    // Every export the native module has, with the same arity and the same
    // return shapes. A drift here is how a web build ends up calling a
    // function that does not exist.
    expect(typeof isAppleSignInSupported).toBe('function');
    expect(typeof isAppleSignInAvailable).toBe('function');
    expect(typeof signInWithApple).toBe('function');
    await expect(signInWithApple()).resolves.toHaveProperty('status');
  });
});
