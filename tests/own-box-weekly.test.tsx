import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID, SAMPLE_PRESETS } from '../src/control/sample';
import { OWNER_DEVICE_APPROVAL, OWNER_DEVICE_FIRST_CONTACT_SELF, OWNER_DEVICE_LOCAL_SELF, OWNER_DEVICE_WEEKLY_BUDGET, OWNER_DEVICE_WEEKLY_BUDGET_SELF, WEEKLY_BUDGET_TERMS } from '../src/control/ownerApproval';
import type { BudgetView } from '../src/control/types';

// A Mac that runs its own box, just set up: nothing lets the app pay yet. The
// weekly budget is offered once on its own card, which states all it approves
// (with #961 no sheet repeats it). "Not now" puts it away; it stays under Budget;
// and the first Send says so in one line with the card, instead of an envelope or
// a failed send.

let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => { dispose?.(); mount?.remove(); localStorage.clear(); });
const $ = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s);
const text = (s: string) => $(s)?.textContent?.trim() ?? '';
const budget = (): BudgetView => ({
  paused: false, waiting_for_owner: false, preset: 'careful',
  autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null },
  ceiling_msat: 500000, spent_msat: 0, unsettled_msat: 0, rows: [],
  presets: SAMPLE_PRESETS, window_ms: 600_000, max_daily_msat: 100000000, node_grant: null,
});
const weekly = { op_id: 'op-wk', node: 'fp', client_id: 'this-mac', client_pubkey: 'ab'.repeat(32), epoch: 2, grant_op: null,
  request: { kind: 'weekly_budget', terms: { ...WEEKLY_BUDGET_TERMS } }, nonce: '11'.repeat(16), expires_at: Math.floor(Date.now() / 1000) + 300,
  approval_message: 'bitsov-owner-approval-v1\nkind:weekly_budget\nself_approval:true', status: 'pending', owner_action: null, self_approval: true };
const CAPS = [OWNER_DEVICE_APPROVAL, OWNER_DEVICE_LOCAL_SELF, OWNER_DEVICE_FIRST_CONTACT_SELF, OWNER_DEVICE_WEEKLY_BUDGET, OWNER_DEVICE_WEEKLY_BUDGET_SELF];

function setup(caps = CAPS) {
  const source = sampleSource({ firstLiveMs: 1e9 });
  source.budgetStatus = async () => budget();
  source.spendStatus = async () => ({ state: 'locked', basis: null, open_until_ms: null, pending: null, window_ms: 600_000 }) as never;
  const overview = source.nodeOverview.bind(source);
  source.nodeOverview = async () => ({ ...await overview(), capabilities: caps });
  source.deviceKeys = async () => ({ device_approvals: 'enabled', owner_device_count: 1, owner_device_root: true, owner_key_cooldown_until: null, local_owner_device: true,
    device_keys: [{ key_id: 'k1', fingerprint: 'AB', name: null, registered_at: 1 }] }) as never;
  source.deviceKeyStatus = async () => ({ state: 'registered', fingerprint: 'AB' }) as never;
  source.approvalRequest = vi.fn(async () => weekly as never);
  source.weeklySelfApprove = vi.fn(async () => ({ ...weekly, status: 'consumed' }) as never);
  source.weeklyOpen = vi.fn(async () => ({ state: 'pending', basis: null, open_until_ms: null, pending: null, window_ms: 600_000 }) as never);
  source.relationApprove = vi.fn(async () => { throw new Error('no contact envelope'); }) as never;
  source.send = vi.fn(async () => { throw new Error('nothing is sent'); }) as never;
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  return source;
}

it('after setup the weekly budget is offered once, its card stating all it approves; one press approves it', async () => {
  const source = setup();
  await vi.waitFor(() => expect($('[data-weekly-home]')).not.toBeNull());
  expect(text('[data-weekly-home] [data-weekly-total]')).toContain('17');
  expect(text('[data-weekly-home] [data-weekly-total]')).toContain('7 days');
  $<HTMLButtonElement>('[data-weekly-home] [data-weekly-ask]')!.click();
  await vi.waitFor(() => expect(source.weeklyOpen).toHaveBeenCalledTimes(1));
  expect(source.approvalRequest).toHaveBeenCalledWith({ kind: 'weekly_budget', terms: { ...WEEKLY_BUDGET_TERMS } });
  expect(source.weeklySelfApprove).toHaveBeenCalledTimes(1);
});

it('"Not now" puts it away; it stays under Budget; the first Send explains it in one line and sends nothing', async () => {
  const source = setup();
  await vi.waitFor(() => expect($('[data-weekly-later]')).not.toBeNull());
  $<HTMLButtonElement>('[data-weekly-later]')!.click();
  await vi.waitFor(() => expect($('[data-weekly-home]')).toBeNull());
  $<HTMLButtonElement>('[data-tab="budget"]')!.click();
  await vi.waitFor(() => expect($('[data-weekly-in-budget] [data-weekly-ask]')).not.toBeNull());
  // The first Send to someone.
  await vi.waitFor(() => expect(mount.querySelector('[data-composer] textarea')).not.toBeNull());
  const input = $<HTMLTextAreaElement>('[data-composer] textarea')!;
  input.value = 'hello'; input.dispatchEvent(new Event('input', { bubbles: true }));
  await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
  $<HTMLButtonElement>('[data-send]')!.click();
  await vi.waitFor(() => expect(text('[data-composer-note]')).toContain('weekly budget'));
  expect($('[data-weekly-composer] [data-weekly-ask]')).not.toBeNull();
  expect(input.value).toBe('hello');
  expect(source.send).not.toHaveBeenCalled();
  expect(source.relationApprove).not.toHaveBeenCalled();
});

it('without the local self capability (a box before #820) nothing of this shows', async () => {
  setup(CAPS.filter((c) => c !== OWNER_DEVICE_LOCAL_SELF));
  await vi.waitFor(() => expect(mount.querySelector('[data-composer] textarea')).not.toBeNull());
  await new Promise((r) => setTimeout(r, 300));
  expect($('[data-weekly-home]')).toBeNull();
  $<HTMLButtonElement>('[data-tab="budget"]')!.click();
  await new Promise((r) => setTimeout(r, 100));
  expect($('[data-weekly-in-budget]')).toBeNull();
});

it('a first call with no weekly budget shows its card in the call approval, not a console request', async () => {
  const source = setup();
  source.spendRequest = vi.fn(async () => { throw new Error('no console request'); }) as never;
  await vi.waitFor(() => expect($('[data-call="audio"]')).not.toBeNull());
  $<HTMLButtonElement>('[data-call="audio"]')!.click();
  await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
  $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
  await vi.waitFor(() => expect($('[data-call-weekly] [data-weekly-ask]')).not.toBeNull());
  expect(text('[data-call-weekly-line]')).toContain('Nothing was paid');
  expect(source.spendRequest).not.toHaveBeenCalled();
});
