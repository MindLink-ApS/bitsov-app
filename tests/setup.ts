import { beforeEach, vi } from 'vitest';
import { resetLocalSetupCompletedForTests } from '../src/control/setupSession';

beforeEach(() => {
  localStorage.clear();
  resetLocalSetupCompletedForTests();
  vi.stubEnv('VITE_CALL_SEAL', '');
});
