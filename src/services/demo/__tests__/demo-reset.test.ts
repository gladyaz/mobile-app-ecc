import AsyncStorage from '@react-native-async-storage/async-storage';

import { resetDemoPersistedState } from '@/services/demo/demo-reset';
import { getItem, setItem, STORAGE_KEYS } from '@/services/storage/local-storage';

describe('demo reset', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('removes the demo and guest identity data so a fresh login cannot restore it', async () => {
    await Promise.all([
      setItem(`${STORAGE_KEYS.videoInteractions}:demo-user-001`, 1, {
        interactions: { 'video-1': { isLiked: true, isSaved: true } },
      }),
      setItem(`${STORAGE_KEYS.videoInteractions}:guest`, 1, {
        interactions: { 'video-2': { isLiked: true, isSaved: false } },
      }),
      setItem(`${STORAGE_KEYS.seriesProgress}:demo-user-001`, 1, {
        progressBySeriesId: { series: { positionSeconds: 30 } },
      }),
      setItem(`${STORAGE_KEYS.seriesProgress}:guest`, 1, {
        progressBySeriesId: { series: { positionSeconds: 45 } },
      }),
    ]);

    await resetDemoPersistedState();

    await expect(getItem(`${STORAGE_KEYS.videoInteractions}:demo-user-001`, 1)).resolves.toBeUndefined();
    await expect(getItem(`${STORAGE_KEYS.videoInteractions}:guest`, 1)).resolves.toBeUndefined();
    await expect(getItem(`${STORAGE_KEYS.seriesProgress}:demo-user-001`, 1)).resolves.toBeUndefined();
    await expect(getItem(`${STORAGE_KEYS.seriesProgress}:guest`, 1)).resolves.toBeUndefined();
  });
});
