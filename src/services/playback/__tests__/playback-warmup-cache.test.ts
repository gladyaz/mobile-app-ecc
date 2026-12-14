import {
  consumeWarmedPlaybackAuthorization,
  resetPlaybackWarmupCacheForTests,
  warmPlaybackAuthorization,
} from '@/services/playback/playback-warmup-cache';
import { getPlaybackAuthorization } from '@/services/videos/video-service';
import type { Mp4PlaybackAuthorization } from '@/types/playback';

jest.mock('@/services/videos/video-service', () => ({
  getPlaybackAuthorization: jest.fn(),
}));

const mockedGetPlaybackAuthorization = getPlaybackAuthorization as jest.MockedFunction<
  typeof getPlaybackAuthorization
>;

function buildAuthorization(overrides: Partial<Mp4PlaybackAuthorization> = {}): Mp4PlaybackAuthorization {
  return {
    kind: 'mp4',
    playbackUrl: 'https://cdn.example.com/signed/video-1.mp4?token=SECRET',
    requiresAuthHeader: false,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    ...overrides,
  };
}

beforeEach(() => {
  resetPlaybackWarmupCacheForTests();
  mockedGetPlaybackAuthorization.mockReset();
});

describe('warmPlaybackAuthorization', () => {
  it('fetches and caches the authorization for the given video id', async () => {
    const authorization = buildAuthorization();

    mockedGetPlaybackAuthorization.mockResolvedValueOnce(authorization);

    const didSucceed = await warmPlaybackAuthorization('video-1');

    expect(didSucceed).toBe(true);
    expect(mockedGetPlaybackAuthorization).toHaveBeenCalledWith('video-1');
    expect(consumeWarmedPlaybackAuthorization('video-1')).toEqual(authorization);
  });

  it('never throws when the fetch fails, and clears any stale entry', async () => {
    mockedGetPlaybackAuthorization.mockResolvedValueOnce(buildAuthorization());
    await warmPlaybackAuthorization('video-1');

    mockedGetPlaybackAuthorization.mockRejectedValueOnce(new Error('network error'));

    await expect(warmPlaybackAuthorization('video-2')).resolves.toBe(false);
    expect(consumeWarmedPlaybackAuthorization('video-1')).toBeNull();
    expect(consumeWarmedPlaybackAuthorization('video-2')).toBeNull();
  });
});

describe('consumeWarmedPlaybackAuthorization', () => {
  it('returns null when nothing has been warmed', () => {
    expect(consumeWarmedPlaybackAuthorization('video-1')).toBeNull();
  });

  it('returns null for a video id that does not match the warmed entry, without disturbing the real target', async () => {
    const authorization = buildAuthorization();

    mockedGetPlaybackAuthorization.mockResolvedValueOnce(authorization);
    await warmPlaybackAuthorization('video-1');

    expect(consumeWarmedPlaybackAuthorization('video-2')).toBeNull();
    // The mismatched read must NOT have consumed the entry meant for its
    // real target (e.g. a FlatList neighbor's own activation asking first).
    expect(consumeWarmedPlaybackAuthorization('video-1')).toEqual(authorization);
  });

  it('consumes the entry so a second read for the same id misses', async () => {
    mockedGetPlaybackAuthorization.mockResolvedValueOnce(buildAuthorization());
    await warmPlaybackAuthorization('video-1');

    expect(consumeWarmedPlaybackAuthorization('video-1')).not.toBeNull();
    expect(consumeWarmedPlaybackAuthorization('video-1')).toBeNull();
  });

  it('returns null for an entry whose grant has already expired', async () => {
    mockedGetPlaybackAuthorization.mockResolvedValueOnce(
      buildAuthorization({ expiresAt: new Date(Date.now() - 1000).toISOString() })
    );
    await warmPlaybackAuthorization('video-1');

    expect(consumeWarmedPlaybackAuthorization('video-1')).toBeNull();
  });
});
