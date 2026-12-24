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

it('a box on this Mac (not a remote app) with the real capability list gets the weekly card', async () => {
  // The card's condition reads the owner keys on an own box too (keysReadable), not only
  // in a remote app (approvalsCapable). A merge that keeps the remote-only condition fails here.
  setup();
  await vi.waitFor(() => expect($('[data-weekly-home] [data-weekly-ask]')).not.toBeNull());
  expect(text('[data-weekly-home] [data-weekly-terms-line]')).not.toBe('');
});

it('after setup the weekly budget is offered once, its card stating all it approves; one press approves it', async () => {
  const source = setup();
  await vi.waitFor(() => expect($('[data-weekly-home]')).not.toBeNull());
  // One terms line names the day, the week in all and the days; no second week line.
  expect(text('[data-weekly-home] [data-weekly-terms-line]')).toContain('17');
  expect(text('[data-weekly-home] [data-weekly-terms-line]')).toContain('7 days');
  expect($('[data-weekly-home] [data-weekly-total]')).toBeNull();
  $<HTMLButtonElement>('[data-weekly-home] [data-weekly-ask]')!.click();
  await vi.waitFor(() => expect(source.weeklyOpen).toHaveBeenCalledTimes(1));
  expect(source.approvalRequest).toHaveBeenCalledWith({ kind: 'weekly_budget', terms: { ...WEEKLY_BUDGET_TERMS } });
  expect(source.weeklySelfApprove).toHaveBeenCalledTimes(1);
});

it('"Not now" puts it away; it stays under Budget; the first Send shows the one weekly card (one heading, amounts, one button) and sends nothing', async () => {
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
  await vi.waitFor(() => expect($('[data-weekly-composer] [data-weekly-ask]')).not.toBeNull());
  // One approval at a time: the weekly one. No contact approval and no second Touch ID button.
  expect($('[data-touch-approval]')).toBeNull();
  // (The Budget tab opened above keeps the same card; in the chat there is one.)
  expect([...mount.querySelectorAll('[data-weekly-ask]')].filter((b) => !b.closest('[data-weekly-in-budget]')).length).toBe(1);
  expect($<HTMLButtonElement>('[data-send]')!.textContent).not.toContain('Touch ID');
  const card = $('[data-weekly-composer]')!;
  expect(card.querySelectorAll('strong').length).toBe(1);
  expect(text('[data-weekly-composer] [data-weekly-terms-line]')).toContain('17');
  // The rest waits under Details.
  expect(card.querySelector('details [data-weekly-hint]')).not.toBeNull();
  expect(card.querySelector('details [data-weekly-exact]')).not.toBeNull();
  expect(text('[data-composer-note]')).toBe('');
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

it('on a call through the box the Ring card says that Ring asks for the weekly budget first, and it does', async () => {
  vi.stubEnv('VITE_CALL_MEDIA', 'node');
  try {
    const source = setup();
    const quote = source.callQuote.bind(source);
    source.callQuote = async (peer) => ({ ...await quote(peer), block_msat: 15_000, block_max_routing_fee_msat: 5_000, reservation_max_msat: 300_000, minutes_payable: true }) as never;
    source.callSignal = vi.fn(async () => { throw { code: 'spend_locked', message: 'x' }; }) as never;
    await vi.waitFor(() => expect($('[data-call="audio"]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect(text('[data-call-ready]')).toBe('Ring first asks you to approve your weekly budget. Then press Ring again.'));
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-weekly] [data-weekly-ask]')).not.toBeNull());
  } finally { vi.unstubAllEnvs(); }
});

it('the weekly button promises Touch ID only when the host says a sheet will come', async () => {
  for (const prompts of [true, false]) {
    const source = setup();
    source.approvalPrompts = vi.fn(async () => prompts);
    await vi.waitFor(() => expect($('[data-weekly-home] [data-weekly-ask]')).not.toBeNull());
    await vi.waitFor(() => expect($('[data-weekly-home] [data-weekly-ask]')!.getAttribute('data-weekly-prompts')).toBe(prompts ? 'yes' : 'no'));
    const label = text('[data-weekly-home] [data-weekly-ask]');
    if (prompts) expect(label).toContain('Touch ID'); else expect(label).toBe('Approve the weekly budget');
    dispose?.(); mount?.remove();
  }
});

it('after the one approval on the composer card, the card goes and the field says the next press is Send', async () => {
  const source = setup();
  let granted = false;
  source.budgetStatus = async () => ({ ...budget(), node_grant: granted
    ? { expires_at_ms: Date.now() + 600_000, budget_msat: 17_500_000, remaining_msat: 17_500_000, per_call_max_msat: 700_000, message_per_payment_max_msat: 6_000 } as never
    : null });
  source.weeklyOpen = vi.fn(async () => { granted = true; return { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 }; }) as never;
  await vi.waitFor(() => expect($('[data-weekly-later]')).not.toBeNull());
  $<HTMLButtonElement>('[data-weekly-later]')!.click();
  await vi.waitFor(() => expect(mount.querySelector('[data-composer] textarea')).not.toBeNull());
  const input = $<HTMLTextAreaElement>('[data-composer] textarea')!;
  input.value = 'hello'; input.dispatchEvent(new Event('input', { bubbles: true }));
  await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
  $<HTMLButtonElement>('[data-send]')!.click();
  await vi.waitFor(() => expect($('[data-weekly-composer] [data-weekly-ask]')).not.toBeNull());
  $<HTMLButtonElement>('[data-weekly-composer] [data-weekly-ask]')!.click();
  await vi.waitFor(() => expect(source.weeklyOpen).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect($('[data-weekly-composer]')).toBeNull(), { timeout: 4000 });
  await vi.waitFor(() => expect(text('[data-composer-note]')).toBe('The weekly budget is approved. Press Send to send your message.'));
  // Good news, in the calm text colour: red is for what went wrong.
  expect($('[data-composer-note]')!.classList.contains('err-note')).toBe(false);
  expect($('[data-composer-note]')!.classList.contains('calm-note')).toBe(true);
  expect(input.value).toBe('hello');
  expect(source.send).not.toHaveBeenCalled();
});

it('after the weekly budget is approved, Send sends: no contact Touch ID for someone with no envelope yet (one approval)', async () => {
  const source = setup();
  let granted = false;
  source.budgetStatus = async () => ({ ...budget(), node_grant: granted
    ? { expires_at_ms: Date.now() + 600_000, budget_msat: 17_500_000, remaining_msat: 17_500_000, per_call_max_msat: 700_000, message_per_payment_max_msat: 6_000, envelopes: {} } as never
    : null });
  source.spendStatus = async () => (granted
    ? { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 }
    : { state: 'locked', basis: null, open_until_ms: null, pending: null, window_ms: 600_000 }) as never;
  source.weeklyOpen = vi.fn(async () => { granted = true; return { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 }; }) as never;
  source.send = vi.fn(async (recipient: string) => ({ message_id: 'sent-weekly', recipient, is_room: false, delivered: true, amount_msat: 6_000, sent_at_ms: Date.now() })) as never;
  const touch = vi.fn(async () => { throw new Error('no contact Touch ID after the weekly budget'); });
  source.relationApprove = touch as never;
  await vi.waitFor(() => expect($('[data-weekly-later]')).not.toBeNull());
  $<HTMLButtonElement>('[data-weekly-later]')!.click();
  await vi.waitFor(() => expect(mount.querySelector('[data-composer] textarea')).not.toBeNull());
  const input = $<HTMLTextAreaElement>('[data-composer] textarea')!;
  input.value = 'hello'; input.dispatchEvent(new Event('input', { bubbles: true }));
  await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
  $<HTMLButtonElement>('[data-send]')!.click();
  await vi.waitFor(() => expect($('[data-weekly-composer] [data-weekly-ask]')).not.toBeNull());
  $<HTMLButtonElement>('[data-weekly-composer] [data-weekly-ask]')!.click();
  await vi.waitFor(() => expect(text('[data-composer-note]')).toBe('The weekly budget is approved. Press Send to send your message.'), { timeout: 4000 });
  // The send button names no Touch ID, and its press sends.
  await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
  expect($<HTMLButtonElement>('[data-send]')!.textContent).not.toContain('Touch ID');
  $<HTMLButtonElement>('[data-send]')!.click();
  await vi.waitFor(() => expect(source.send).toHaveBeenCalledTimes(1));
  expect(touch).not.toHaveBeenCalled();
});

// "Later" belongs to the week it was pressed in: never to every week after it.
const laterKey = () => `bitsov.weeklyLater.${SAMPLE_OWN_ID.toLowerCase()}`;

it.each<[string, () => string, boolean]>([
  ['pressed an hour ago', () => JSON.stringify({ at: Date.now() - 3_600_000 }), false],
  ['pressed eight days ago', () => JSON.stringify({ at: Date.now() - 8 * 86_400_000 }), true],
  ['an older app\'s mark, with no week', () => '1', true],
  ['a mark that is not ours', () => JSON.stringify({ at: 'soon' }), true],
])('"Later" %s: the home card is offered again only after its week', async (_, stored, shown) => {
  localStorage.setItem(laterKey(), stored());
  setup();
  await vi.waitFor(() => expect($('[data-tab="budget"]')).not.toBeNull());
  if (shown) await vi.waitFor(() => expect($('[data-weekly-home]')).not.toBeNull());
  else {
    await new Promise((r) => setTimeout(r, 300));
    expect($('[data-weekly-home]')).toBeNull();
  }
});

it('"Later" ends with the next approved week: when that week ends, the card is offered again', async () => {
  const source = setup();
  let grant: { expires_at_ms: number } | null = null;
  source.budgetStatus = async () => ({ ...budget(), node_grant: grant
    ? { expires_at_ms: grant.expires_at_ms, budget_msat: 17_500_000, remaining_msat: 17_500_000, per_call_max_msat: 700_000, message_per_payment_max_msat: 6_000 } as never
    : null });
  await vi.waitFor(() => expect($('[data-weekly-later]')).not.toBeNull());
  $<HTMLButtonElement>('[data-weekly-later]')!.click();
  await vi.waitFor(() => expect($('[data-weekly-home]')).toBeNull());
  expect(JSON.parse(localStorage.getItem(laterKey())!).at).toBeGreaterThan(0);
  // The week is approved (through the composer, say): the box reports a live grant.
  grant = { expires_at_ms: Date.now() + 2_000 };
  $<HTMLButtonElement>('[data-tab="budget"]')!.click();
  await vi.waitFor(() => expect(localStorage.getItem(laterKey())).toBeNull(), { timeout: 8000 });
  // That week ends: its card comes back on the home view.
  grant = null;
  $<HTMLButtonElement>('[data-tab="budget"]')!.click();
  await vi.waitFor(() => expect($('[data-weekly-home]')).not.toBeNull(), { timeout: 8000 });
});

it('"Later" pressed under a spent grant: that same grant, still running, never brings the card back', async () => {
  const until = Date.now() + 86_400_000;
  const source = setup();
  source.budgetStatus = async () => ({ ...budget(), node_grant: { expires_at_ms: until, budget_msat: 17_500_000, remaining_msat: 0, per_call_max_msat: 700_000, message_per_payment_max_msat: 6_000 } as never });
  $<HTMLButtonElement>('[data-tab="budget"]')?.click();
  await vi.waitFor(() => expect($('[data-weekly-later]')).not.toBeNull(), { timeout: 8000 });
  $<HTMLButtonElement>('[data-weekly-later]')!.click();
  await vi.waitFor(() => expect($('[data-weekly-home]')).toBeNull());
  expect(JSON.parse(localStorage.getItem(laterKey())!).grant).toBe(until);
  // Reads of the same spent grant come and go: the mark stays, and so does the card's absence.
  $<HTMLButtonElement>('[data-tab="budget"]')!.click();
  await new Promise((r) => setTimeout(r, 2500));
  expect(localStorage.getItem(laterKey())).not.toBeNull();
  expect($('[data-weekly-home]')).toBeNull();
});
