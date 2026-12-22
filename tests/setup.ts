import { beforeEach, vi } from 'vitest';
import { resetLocalSetupCompletedForTests } from '../src/control/setupSession';
import { assumeWordsSavedForTests } from '../src/control/fundingGate';

beforeEach(() => {
  localStorage.clear();
  resetLocalSetupCompletedForTests();
  // Older tests reach receive screens past the recovery-words gate; funding-gate.test.tsx turns this off.
  assumeWordsSavedForTests(true);
  vi.stubEnv('VITE_CALL_SEAL', '');
});
