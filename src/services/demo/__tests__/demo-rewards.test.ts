import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  claimDemoDailyCheckIn,
  fetchDemoRewardsLedger,
  fetchDemoRewardsSnapshot,
  getDemoEntitlement,
  redeemDemoReward,
  resetDemoRewards,
} from '@/services/demo/demo-rewards';

describe('offline demo rewards', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('seeds a locally persisted balance and ledger without a backend', async () => {
    const snapshot = await fetchDemoRewardsSnapshot();
    const ledger = await fetchDemoRewardsLedger();

    expect(snapshot.wallet.balancePoints).toBe(1_000);
    expect(snapshot.wallet.isServerAuthoritative).toBe(false);
    expect(ledger.entries).toEqual([
      expect.objectContaining({
        reason: 'ADJUSTMENT',
        deltaPoints: 1_000,
        balanceAfter: 1_000,
      }),
    ]);
  });

  it('allows one daily check-in and makes a repeated claim an idempotent no-op', async () => {
    const first = await claimDemoDailyCheckIn();
    const replay = await claimDemoDailyCheckIn();

    expect(first).toMatchObject({ awardedPoints: 50, alreadyCheckedIn: false });
    expect(replay).toMatchObject({ awardedPoints: 0, alreadyCheckedIn: true });
    expect(replay.wallet.balancePoints).toBe(1_050);
  });

  it('redeems premium locally once per idempotency key and exposes the entitlement', async () => {
    const first = await redeemDemoReward({
      offerId: 'demo-vip-1-day',
      idempotencyKey: 'demo-redemption-1',
    });
    const replay = await redeemDemoReward({
      offerId: 'demo-vip-1-day',
      idempotencyKey: 'demo-redemption-1',
    });
    const entitlement = await getDemoEntitlement();

    expect(first).toMatchObject({
      offerId: 'demo-vip-1-day',
      costPoints: 100,
      grantsDays: 1,
      replayed: false,
      status: 'FULFILLED',
    });
    expect(replay).toMatchObject({
      redemptionId: first.redemptionId,
      replayed: true,
      wallet: first.wallet,
    });
    expect(entitlement).toMatchObject({ isPremium: true, expiresAt: expect.any(String) });
  });

  it('resets the demo-only wallet and entitlement to their seeded state', async () => {
    await redeemDemoReward({ offerId: 'demo-vip-1-day', idempotencyKey: 'demo-redemption-1' });
    await resetDemoRewards();

    const [snapshot, entitlement, ledger] = await Promise.all([
      fetchDemoRewardsSnapshot(),
      getDemoEntitlement(),
      fetchDemoRewardsLedger(),
    ]);

    expect(snapshot.wallet.balancePoints).toBe(1_000);
    expect(entitlement).toEqual({ isPremium: false, expiresAt: null });
    expect(ledger.entries).toHaveLength(1);
  });
});
