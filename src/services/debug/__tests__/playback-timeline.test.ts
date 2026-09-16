import {
  beginPlaybackTransition,
  resetPlaybackTimelineForTests,
  rpqa,
} from '@/services/debug/playback-timeline';

/**
 * The [RPQA] timeline log is captured off a PHYSICAL device pointed at the
 * production API and the production HLS gateway, and that capture is then read
 * and pasted into reports. So "it must never print a signed URL or a token" is
 * not a style rule here - it is the property that makes running this
 * instrumentation safe at all.
 *
 * These cases pin the GUARD rather than the discipline of any one call site,
 * which is the whole reason the guard tests shape and not key names: a future
 * call site can pass a secret under an innocent key and must still be caught.
 */
describe('rpqa timeline logger', () => {
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    resetPlaybackTimelineForTests();
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  function lastLine(): string {
    return String(logSpy.mock.calls.at(-1)?.[0] ?? '');
  }

  it('emits one greppable line stamped with the transition and a monotonic time', () => {
    rpqa('PLAYER_PLAY_INVOKED', { videoId: 'video-1', player: 'p2' });

    const line = lastLine();

    expect(line.startsWith('[RPQA] ')).toBe(true);
    expect(line).toContain('seq=0');
    expect(line).toContain('PLAYER_PLAY_INVOKED');
    expect(line).toContain('videoId=video-1');
    expect(line).toContain('player=p2');
    expect(line).toMatch(/ t=\d+\.\d /);
  });

  it('stamps every line with the transition opened by the ownership funnel', () => {
    beginPlaybackTransition();
    beginPlaybackTransition();
    rpqa('PLAYBACK_ACTIVE_COMMITTED', { active: 'video-3' });

    expect(lastLine()).toContain('seq=2');
  });

  it('REFUSES a signed playback URL, however innocent the key looks', () => {
    rpqa('PLAYBACK_SOURCE_ASSIGNED', {
      videoId: 'video-1',
      // Shaped exactly like a real gateway grant. Synthetic - no real host,
      // no real credential.
      source: 'https://media.example.com/v/master.m3u8?token=abc123&X-Amz-Signature=deadbeef',
    });

    const line = lastLine();

    expect(line).toContain('source=<redacted:url>');
    expect(line).not.toContain('master.m3u8');
    expect(line).not.toContain('abc123');
    expect(line).not.toContain('deadbeef');
  });

  it('REFUSES bare tokens, bearer headers and cookies that never look like a URL', () => {
    rpqa('AUTH_REQUEST_SUCCESS', {
      accessToken: 'eyJhbGciOiJIUzI1NiJ9.payload.sig',
      header: 'Bearer abc.def.ghi',
      jar: 'cookie: session=zzz',
    });

    const line = lastLine();

    // Caught on KEY-INDEPENDENT shape rules: the words token/bearer/cookie
    // appear in the VALUES, which is what the deny-list actually inspects.
    expect(line).toContain('accessToken=<redacted:secret>');
    expect(line).toContain('header=<redacted:secret>');
    expect(line).toContain('jar=<redacted:secret>');
    expect(line).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(line).not.toContain('abc.def.ghi');
  });

  it('REFUSES a bare query fragment and any oversized opaque blob', () => {
    rpqa('AUTH_REQUEST_FAILURE', {
      query: 'expires=1757800000&sig=zzz',
      blob: 'x'.repeat(121),
    });

    const line = lastLine();

    expect(line).toContain('query=<redacted:query>');
    expect(line).toContain('blob=<redacted:oversized>');
  });

  it('still prints the values the timeline is actually made of', () => {
    // The guard has to be tight without being useless: ids, states, booleans,
    // counts and millisecond durations must all survive it.
    rpqa('UI_PLAYBACK_STATE', {
      videoId: 'video-42',
      state: 'RECONNECTING',
      isActive: true,
      isPlaybackRecoveryExhausted: false,
      authRetryAttempt: 2,
      elapsedMs: 123.456,
      requirement: null,
      missing: undefined,
    });

    const line = lastLine();

    expect(line).toContain('videoId=video-42');
    expect(line).toContain('state=RECONNECTING');
    expect(line).toContain('isActive=true');
    expect(line).toContain('isPlaybackRecoveryExhausted=false');
    expect(line).toContain('authRetryAttempt=2');
    expect(line).toContain('elapsedMs=123.5');
    expect(line).toContain('requirement=null');
    expect(line).toContain('missing=undefined');
    expect(line).not.toContain('redacted');
  });
});
