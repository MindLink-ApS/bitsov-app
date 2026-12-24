import { beforeEach, vi } from 'vitest';
import { resetLocalSetupCompletedForTests } from '../src/control/setupSession';
import { resetTestMoneyForTests } from '../src/control/testMoney';
import { assumeWordsSavedForTests } from '../src/control/fundingGate';

beforeEach(() => {
  localStorage.clear();
  // Which money the last test's box had, and which boxes saw the test-money sentence, is not carried over.
  resetTestMoneyForTests();
  resetLocalSetupCompletedForTests();
  // Older tests reach receive screens past the recovery-words gate; funding-gate.test.tsx turns this off.
  assumeWordsSavedForTests(true);
  vi.stubEnv('VITE_CALL_SEAL', '');
});
