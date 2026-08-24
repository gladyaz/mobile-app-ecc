import { ApiError } from '@/services/api/client';
import { getItem, removeItem, setItem, STORAGE_KEYS } from '@/services/storage/local-storage';
import type {
  CheckInResponseDto,
  DailyCheckInDto,
  RedeemResponseDto,
  RewardLedgerEntryDto,
  RewardLedgerPageDto,
  RewardRedemptionOfferDto,
  RewardTaskDto,
  RewardWalletDto,
  RewardsSnapshotDto,
} from '@/services/rewards/rewards-dto';
import type { EntitlementStatus } from '@/types/entitlement';

/**
 * Local ledger simulation for the explicitly internal, offline APK.
 *
 * It intentionally returns the exact reward DTOs the production service
 * returns. The existing mapper, Rewards Center, transaction history and
 * entitlement refresh therefore exercise their normal code paths, while all
 * mutable state stays inside AsyncStorage on this one device. No production
 * build reaches this module; `rewards-service.ts` selects it only when the
 * explicit demo flag is true.
 */

const DEMO_REWARDS_STORAGE_VERSION = 1;
const DEMO_SEED_BALANCE = 1_000;
const DAILY_REWARDS = [50, 50, 75, 75, 100, 100, 150] as const;

type DemoOffer = {
  readonly id: string;
  readonly costPoints: number;
  readonly grantsDays: number;
};

const DEMO_OFFERS: readonly DemoOffer[] = [
  { id: 'demo-vip-1-day', costPoints: 100, grantsDays: 1 },
  { id: 'demo-vip-3-days', costPoints: 250, grantsDays: 3 },
  { id: 'demo-vip-7-days', costPoints: 500, grantsDays: 7 },
];

type DemoRedemptionReceipt = RedeemResponseDto;

type DemoRewardsState = {
  readonly balancePoints: number;
  readonly lifetimeEarnedPoints: number;
  readonly version: number;
  readonly lastCheckInPeriodKey: string | null;
  readonly currentStreakDays: number;
  readonly longestStreakDays: number;
  readonly totalCheckInDays: number;
  readonly ledger: readonly RewardLedgerEntryDto[];
  readonly redemptionsByKey: Readonly<Record<string, DemoRedemptionReceipt>>;
  readonly premiumExpiresAt: string | null;
};

export type DemoRewardsLedgerOptions = {
  readonly limit?: number;
  readonly cursor?: string | null;
};

function nowIso(): string {
  return new Date().toISOString();
}

/** UTC is deliberate: this internal local simulation has no authoritative server clock. */
function currentPeriodKey(): string {
  return nowIso().slice(0, 10);
}

function createSeedState(): DemoRewardsState {
  const createdAt = nowIso();

  return {
    balancePoints: DEMO_SEED_BALANCE,
    lifetimeEarnedPoints: DEMO_SEED_BALANCE,
    version: 1,
    lastCheckInPeriodKey: null,
    currentStreakDays: 0,
    longestStreakDays: 0,
    totalCheckInDays: 0,
    premiumExpiresAt: null,
    redemptionsByKey: {},
    ledger: [
      {
        id: 'demo-ledger-welcome',
        deltaPoints: DEMO_SEED_BALANCE,
        reason: 'ADJUSTMENT',
        sourceType: 'DEMO_WELCOME_CREDIT',
        sourceId: 'demo-welcome-credit',
        balanceAfter: DEMO_SEED_BALANCE,
        createdAt,
        metadata: { demo: true },
      },
    ],
  };
}

async function readState(): Promise<DemoRewardsState> {
  const stored = await getItem<DemoRewardsState>(
    STORAGE_KEYS.demoRewards,
    DEMO_REWARDS_STORAGE_VERSION
  );

  if (stored) {
    return stored;
  }

  const seed = createSeedState();
  await writeState(seed);

  return seed;
}

function writeState(state: DemoRewardsState): Promise<void> {
  return setItem(STORAGE_KEYS.demoRewards, DEMO_REWARDS_STORAGE_VERSION, state);
}

function toWallet(state: DemoRewardsState): RewardWalletDto {
  const lastEntry = state.ledger[0];

  return {
    balancePoints: state.balancePoints,
    lifetimeEarnedPoints: state.lifetimeEarnedPoints,
    // This must stay honest: the data belongs to this APK, not the backend ledger.
    isServerAuthoritative: false,
    updatedAt: lastEntry?.createdAt ?? null,
    version: state.version,
  };
}

function nextDailyReward(state: DemoRewardsState): number {
  return DAILY_REWARDS[state.currentStreakDays % DAILY_REWARDS.length] ?? DAILY_REWARDS[0];
}

function isTodayClaimed(state: DemoRewardsState): boolean {
  return state.lastCheckInPeriodKey === currentPeriodKey();
}

function toDailyCheckIn(state: DemoRewardsState): DailyCheckInDto {
  const claimed = isTodayClaimed(state);
  const nextReward = nextDailyReward(state);

  return {
    currentStreakDays: state.currentStreakDays,
    longestStreakDays: state.longestStreakDays,
    totalCheckInDays: state.totalCheckInDays,
    todayRewardPoints: nextReward,
    isTodayClaimed: claimed,
    days: DAILY_REWARDS.map((rewardPoints, index) => ({
      day: index + 1,
      rewardPoints,
      state: claimed && index === 0 ? 'CLAIMED' : !claimed && index === 0 ? 'TODAY' : 'UPCOMING',
      isBonus: index === DAILY_REWARDS.length - 1,
    })),
    isClaimSupported: true,
    periodKey: currentPeriodKey(),
    timezone: 'UTC',
    resetsAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  };
}

function toTasks(): RewardTaskDto[] {
  return [
    {
      id: 'demo-social-follow',
      type: 'SOCIAL_FOLLOW',
      socialPlatform: 'INSTAGRAM',
      rewardPoints: 25,
      status: 'AVAILABLE',
      isClaimSupported: false,
      unsupportedReason: 'NO_VERIFIABLE_SIGNAL',
    },
    {
      id: 'demo-watch-time',
      type: 'WATCH_TIME',
      rewardPoints: 50,
      status: 'LOCKED',
      isClaimSupported: false,
      unsupportedReason: 'NO_VERIFIABLE_SIGNAL',
    },
  ];
}

function toRedemptions(state: DemoRewardsState): RewardRedemptionOfferDto[] {
  return DEMO_OFFERS.map((offer) => ({
    ...offer,
    availability: state.balancePoints >= offer.costPoints ? 'AVAILABLE' : 'INSUFFICIENT_POINTS',
    isRedeemSupported: true,
  }));
}

function toSnapshot(state: DemoRewardsState): RewardsSnapshotDto {
  return {
    wallet: toWallet(state),
    dailyCheckIn: toDailyCheckIn(state),
    watchTime: null,
    tasks: toTasks(),
    redemptions: toRedemptions(state),
  };
}

function parseCursor(cursor: string | null | undefined): number {
  if (!cursor) {
    return 0;
  }

  const offset = Number.parseInt(cursor, 10);

  return Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
}

function calculateStreak(previousPeriodKey: string | null, currentStreakDays: number): number {
  if (!previousPeriodKey) {
    return 1;
  }

  const previous = new Date(`${previousPeriodKey}T00:00:00.000Z`);
  const expectedPrevious = new Date(`${currentPeriodKey()}T00:00:00.000Z`);
  expectedPrevious.setUTCDate(expectedPrevious.getUTCDate() - 1);

  return previous.getTime() === expectedPrevious.getTime() ? currentStreakDays + 1 : 1;
}

function failedRewardAction(code: string, message: string): ApiError {
  return new ApiError(409, code, message);
}

export async function fetchDemoRewardsSnapshot(): Promise<RewardsSnapshotDto> {
  return toSnapshot(await readState());
}

export async function fetchDemoRewardsLedger(
  options: DemoRewardsLedgerOptions = {}
): Promise<RewardLedgerPageDto> {
  const state = await readState();
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
  const offset = parseCursor(options.cursor);
  const entries = state.ledger.slice(offset, offset + limit);
  const nextOffset = offset + entries.length;

  return {
    entries,
    nextCursor: nextOffset < state.ledger.length ? String(nextOffset) : null,
  };
}

export async function claimDemoDailyCheckIn(): Promise<CheckInResponseDto> {
  const state = await readState();

  if (isTodayClaimed(state)) {
    return {
      awardedPoints: 0,
      alreadyCheckedIn: true,
      ledgerEntryId: null,
      wallet: toWallet(state),
      dailyCheckIn: toDailyCheckIn(state),
    };
  }

  const awardedPoints = nextDailyReward(state);
  const nextBalance = state.balancePoints + awardedPoints;
  const nextStreak = calculateStreak(state.lastCheckInPeriodKey, state.currentStreakDays);
  const ledgerEntry: RewardLedgerEntryDto = {
    id: `demo-ledger-check-in-${state.version + 1}`,
    deltaPoints: awardedPoints,
    reason: 'DAILY_CHECK_IN',
    sourceType: 'DEMO_DAILY_CHECK_IN',
    sourceId: currentPeriodKey(),
    balanceAfter: nextBalance,
    createdAt: nowIso(),
    metadata: { demo: true, periodKey: currentPeriodKey() },
  };
  const nextState: DemoRewardsState = {
    ...state,
    balancePoints: nextBalance,
    lifetimeEarnedPoints: state.lifetimeEarnedPoints + awardedPoints,
    version: state.version + 1,
    lastCheckInPeriodKey: currentPeriodKey(),
    currentStreakDays: nextStreak,
    longestStreakDays: Math.max(state.longestStreakDays, nextStreak),
    totalCheckInDays: state.totalCheckInDays + 1,
    ledger: [ledgerEntry, ...state.ledger],
  };
  await writeState(nextState);

  return {
    awardedPoints,
    alreadyCheckedIn: false,
    ledgerEntryId: ledgerEntry.id,
    wallet: toWallet(nextState),
    dailyCheckIn: toDailyCheckIn(nextState),
  };
}

export async function redeemDemoReward(input: {
  readonly offerId: string;
  readonly idempotencyKey: string;
}): Promise<RedeemResponseDto> {
  const state = await readState();
  const replay = state.redemptionsByKey[input.idempotencyKey];

  if (replay) {
    if (replay.offerId !== input.offerId) {
      throw failedRewardAction(
        'REWARD_IDEMPOTENCY_KEY_REUSED',
        'A demo redemption key cannot be used for a different offer.'
      );
    }

    return { ...replay, replayed: true };
  }

  const offer = DEMO_OFFERS.find((candidate) => candidate.id === input.offerId);

  if (!offer) {
    throw failedRewardAction('REWARD_OFFER_NOT_FOUND', 'The requested demo offer does not exist.');
  }

  if (state.balancePoints < offer.costPoints) {
    throw failedRewardAction(
      'INSUFFICIENT_REWARD_POINTS',
      'The demo wallet has insufficient points for this offer.'
    );
  }

  const currentExpiry = state.premiumExpiresAt ? new Date(state.premiumExpiresAt).getTime() : 0;
  const premiumStartsAt = Math.max(Date.now(), Number.isFinite(currentExpiry) ? currentExpiry : 0);
  const entitlementExpiresAt = new Date(
    premiumStartsAt + offer.grantsDays * 24 * 60 * 60 * 1000
  ).toISOString();
  const nextBalance = state.balancePoints - offer.costPoints;
  const redemptionId = `demo-redemption-${state.version + 1}`;
  const ledgerEntry: RewardLedgerEntryDto = {
    id: `demo-ledger-redemption-${state.version + 1}`,
    deltaPoints: -offer.costPoints,
    reason: 'VIP_REDEMPTION',
    sourceType: 'DEMO_VIP_REDEMPTION',
    sourceId: redemptionId,
    balanceAfter: nextBalance,
    createdAt: nowIso(),
    metadata: { demo: true, offerId: offer.id, grantsDays: offer.grantsDays },
  };
  const nextWallet: RewardWalletDto = {
    balancePoints: nextBalance,
    lifetimeEarnedPoints: state.lifetimeEarnedPoints,
    isServerAuthoritative: false,
    updatedAt: ledgerEntry.createdAt,
    version: state.version + 1,
  };
  const receipt: DemoRedemptionReceipt = {
    redemptionId,
    offerId: offer.id,
    costPoints: offer.costPoints,
    grantsDays: offer.grantsDays,
    status: 'FULFILLED',
    replayed: false,
    wallet: nextWallet,
    entitlementExpiresAt,
  };
  const nextState: DemoRewardsState = {
    ...state,
    balancePoints: nextBalance,
    version: state.version + 1,
    premiumExpiresAt: entitlementExpiresAt,
    ledger: [ledgerEntry, ...state.ledger],
    redemptionsByKey: { ...state.redemptionsByKey, [input.idempotencyKey]: receipt },
  };
  await writeState(nextState);

  return receipt;
}

export async function getDemoEntitlement(): Promise<EntitlementStatus> {
  const state = await readState();
  const expiresAt = state.premiumExpiresAt;
  const isPremium = Boolean(expiresAt && new Date(expiresAt).getTime() > Date.now());

  return { isPremium, expiresAt: isPremium ? expiresAt : null };
}

/** Used only by the clearly labelled internal-demo reset control. */
export async function resetDemoRewards(): Promise<void> {
  await removeItem(STORAGE_KEYS.demoRewards);
}
