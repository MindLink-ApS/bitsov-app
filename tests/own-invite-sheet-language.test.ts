import { afterEach, expect, it, vi } from 'vitest';
import { hostSource } from '../src/control/source';
import { setLanguagePref } from '../src/i18n';
import vectors from './fixtures/person-code.json';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
afterEach(() => { vi.resetAllMocks(); setLanguagePref('system'); });

it('tells the host only which fixed wording the Touch ID sheet uses', async () => {
  const asked = { kind: 'invite_accept', terms: { token: 'tok' } } as const;
  for (const lang of ['da', 'en'] as const) {
    setLanguagePref(lang);
    invoke.mockResolvedValueOnce({ kind: 'invite_cancel', invite_id: 'inv-1' });
    await hostSource.inviteOwnApprove('op1', 'bytes', asked);
    expect(invoke).toHaveBeenLastCalledWith('invite_own_approve', { op_id: 'op1', approval_message: 'bytes', asked, lang });
  }
});

it('keeps the shared person-code vectors readable for both sides', () => {
  expect(vectors.cases.length).toBeGreaterThanOrEqual(10);
  for (const c of vectors.cases) {
    expect(typeof c.id).toBe('string');
    expect(c.code === null || /^[2-9A-HJ-NP-Z]{4} [2-9A-HJ-NP-Z]{4} [2-9A-HJ-NP-Z]{4}$/.test(c.code)).toBe(true);
  }
});
