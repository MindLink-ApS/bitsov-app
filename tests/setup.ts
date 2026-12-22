import { beforeEach, vi } from 'vitest';
import { resetLocalSetupCompletedForTests } from '../src/control/setupSession';
import { assumeWordsSavedForTests, resetSponsorAsks } from '../src/control/fundingGate';

beforeEach(() => {
  localStorage.clear();
  resetLocalSetupCompletedForTests();
  // Older tests reach receive screens past the recovery-words gate; funding-gate.test.tsx turns this off.
  assumeWordsSavedForTests(true);
  // Room held by an earlier test's requests is not carried into the next.
  resetSponsorAsks();
  vi.stubEnv('VITE_CALL_SEAL', '');
});
