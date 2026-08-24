import { clearPersistedProgressForIdentity } from '@/stores/series-progress';
import { clearPersistedInteractionsForIdentity } from '@/stores/video-interactions';

import { DEMO_USER_ID } from '@/services/demo/demo-auth';
import { resetAllPersistedState } from '@/services/storage/local-storage';

// The stores intentionally scope these two data sets by identity. Clearing
// their base keys alone would leave a demo-user slot ready to be restored at
// the next local sign-in; the guest slot must go too, otherwise the normal
// one-time guest adoption rule would repopulate the freshly reset demo user.
const GUEST_IDENTITY_KEY = 'guest';

/** Returns an internal demo device to its fresh, signed-out starting state. */
export async function resetDemoPersistedState(): Promise<void> {
  await Promise.all([
    resetAllPersistedState(),
    clearPersistedInteractionsForIdentity(DEMO_USER_ID),
    clearPersistedInteractionsForIdentity(GUEST_IDENTITY_KEY),
    clearPersistedProgressForIdentity(DEMO_USER_ID),
    clearPersistedProgressForIdentity(GUEST_IDENTITY_KEY),
  ]);
}
