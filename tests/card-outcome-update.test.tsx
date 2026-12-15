import { afterEach, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ControlCenter, PAYMENT_RECHECK_MS } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import type { Artifact, PaymentReceipt } from '../src/control/types';
import { logActivity, loggedActivity, openPaymentCards, resetActivityLog, settleCard } from '../src/control/wallet';
import { setLanguagePref } from '../src/i18n';

// The chat card and the Activity row are one payment: the same outcome check moves both,
// forward to settled only, never back. An open or unknown outcome changes neither.

let dispose: (() => void) | undefined;
let mount: HTMLDivElement;
afterEach(() => { dispose?.(); mount?.remove(); vi.restoreAllMocks(); setLanguagePref('system'); resetActivityLog(); });
const find = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s);
const type = (s: string, v: string) => { const i = find<HTMLInputElement>(s)!; i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); };
const PAID = 'Paid to the Lightning ID you entered.';
const UNKNOWN = 'We don’t know yet if this payment went through.';

async function open(outcome: () => 'settled' | 'open' | 'unknown', box?: (own: ReturnType<typeof sampleSource>) => ReturnType<typeof sampleSource>) {
  const source = sampleSource({ firstLiveMs: 1e9 });
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, pending: null, window_ms: 600000 });
  source.keysend = vi.fn(async (_d: string, msat: number): Promise<PaymentReceipt> =>
    ({ method: 'keysend', status: 'pending', amount_msat: msat, max_routing_fee_msat: 10_000, paid_at_ms: Date.now(), pending_id: 'h1' }));
  source.paymentOutcome = vi.fn(async () => ({ status: outcome() }));
  source.spendReconcile = vi.fn(async () => 'Previous action settled. Nothing was dispatched again.');
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={box ? box(source) : source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await vi.waitFor(() => expect(find('[data-composer]')).not.toBeNull());
  find<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
  [...mount.querySelectorAll<HTMLButtonElement>('[data-composer-panel="pay"] [role="tab"]')][1].click();
  type('[data-pay-amount]', '1250'); type('[data-pay-pubkey]', '02' + '5a'.repeat(32));
  await vi.waitFor(() => expect(find<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
  find('[data-composer]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(find('[data-pay-confirm]')).not.toBeNull());
  find<HTMLButtonElement>('[data-pay-confirm]')!.click();
  await vi.waitFor(() => expect(find('[data-pay-unknown]')).not.toBeNull());
  return source;
}
const row = () => loggedActivity().find((a) => a.pendingId === 'h1');
// Opening the wallet runs the same outcome check as Check pending result; then back to the chat.
const check = async (source: ReturnType<typeof sampleSource>, calls: number) => {
  await vi.waitFor(() => expect(find<HTMLButtonElement>('[data-profile]')?.disabled).toBe(false));
  find<HTMLButtonElement>('[data-profile]')!.click();
  await vi.waitFor(() => expect(find('[data-open-wallet]')).not.toBeNull());
  find<HTMLButtonElement>('[data-open-wallet]')!.click();
  await vi.waitFor(() => expect(vi.mocked(source.paymentOutcome).mock.calls.length).toBeGreaterThanOrEqual(calls));
  await new Promise((r) => setTimeout(r, 0));
  find('[data-wallet-page]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await vi.waitFor(() => expect(find('[data-wallet-page]')).toBeNull());
};

it('once the check says settled, the chat card and the Activity row both say paid', async () => {
  const source = await open(() => 'settled');
  expect(row()?.status).toBe('pending');
  await check(source, 1);
  await vi.waitFor(() => expect(find('[data-pay-settled]')?.textContent).toContain(PAID));
  expect(find('[data-pay-unknown]')).toBeNull();
  expect(find('[data-artifact="payment"]')!.getAttribute('data-status')).toBe('settled');
  expect(row()!.status).toBe('settled');
  expect(vi.mocked(source.paymentOutcome).mock.calls[0]).toEqual(['h1']);
});

it('a card whose Activity row is gone (the log is kept apart and can be cleared) is still checked and settled', async () => {
  const source = await open(() => 'settled');
  resetActivityLog();
  expect(row()).toBeUndefined();
  await check(source, 1);
  await vi.waitFor(() => expect(find('[data-pay-settled]')?.textContent).toContain(PAID));
  expect(vi.mocked(source.paymentOutcome).mock.calls[0]).toEqual(['h1']);
});

it.each(['open', 'unknown'] as const)('an outcome of %s changes neither the card nor the row', async (answer) => {
  const source = await open(() => answer);
  await check(source, 1);
  expect(find('[data-pay-unknown]')!.textContent).toContain(UNKNOWN);
  expect(find('[data-pay-settled]')).toBeNull();
  expect(row()!.status).toBe('pending');
});

const card = (status: PaymentReceipt['status'], pending_id: string | null = 'h1'): Artifact =>
  ({ id: 'c', at: 0, type: 'payment', receipt: { method: 'keysend', status, amount_msat: 1, max_routing_fee_msat: 0, paid_at_ms: 0, ...(pending_id ? { pending_id } : {}) } } as Artifact);

it('settleCard: forward to settled only, only for its own ledger id, never back from final', () => {
  expect((settleCard(card('pending'), 'h1', 'settled') as { receipt: PaymentReceipt }).receipt.status).toBe('settled');
  expect((settleCard(card('inflight'), 'h1', 'settled') as { receipt: PaymentReceipt }).receipt.status).toBe('settled');
  for (const outcome of ['open', 'unknown', 'failed', 'paid']) expect(settleCard(card('pending'), 'h1', outcome), outcome).toBeNull();
  expect(settleCard(card('pending'), 'h2', 'settled')).toBeNull();
  expect(settleCard(card('pending', null), 'h1', 'settled')).toBeNull();
  expect(settleCard(card('failed'), 'h1', 'settled')).toBeNull();
  expect(settleCard(card('settled'), 'h1', 'settled')).toBeNull();
  expect(openPaymentCards([card('pending'), card('settled', 'h2'), card('failed', 'h3'), card('pending', null)])).toEqual(['h1']);
});

// The re-check the card's words promise ("BitSov is checking with your box"): an interval that
// reads the box's book only while some payment is open. Taken from setInterval and run by hand.
const recheckTimer = (spy: { mock: { calls: unknown[][] } }) => {
  const call = spy.mock.calls.find((c: unknown[]) => c[1] === PAYMENT_RECHECK_MS);
  expect(call).toBeDefined();
  return call![0] as () => void;
};

it('an open card shows the still mark, says not known, and never says sent or paid', async () => {
  await open(() => 'open');
  const card = find('[data-pay-unknown]')!;
  expect(card.textContent).toContain('◷');
  expect(card.textContent).toContain(UNKNOWN);
  expect(find('[data-artifact="payment"]')!.textContent).not.toMatch(/You sent|Paid/);
  expect(find('[data-pay-settled]')).toBeNull();
});

it('without a tap, the re-check moves the card and the Activity row together', async () => {
  const spy = vi.spyOn(globalThis, 'setInterval');
  const source = await open(() => 'settled');
  expect(row()?.status).toBe('pending');
  expect(find('[data-artifact="payment"]')!.getAttribute('data-status')).not.toBe('settled');
  recheckTimer(spy)();
  await vi.waitFor(() => expect(find('[data-pay-settled]')?.textContent).toContain(PAID));
  expect(find('[data-pay-unknown]')).toBeNull();
  // One pass, one answer: the card and the row agree.
  expect(find('[data-artifact="payment"]')!.getAttribute('data-status')).toBe('settled');
  expect(row()!.status).toBe('settled');
  expect(vi.mocked(source.paymentOutcome)).toHaveBeenCalledWith('h1');
});

it('the re-check reads nothing while no payment is open', async () => {
  const spy = vi.spyOn(globalThis, 'setInterval');
  const source = sampleSource({ firstLiveMs: 1e9 });
  source.paymentOutcome = vi.fn(async () => ({ status: 'settled' as const }));
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await vi.waitFor(() => expect(find('[data-composer]')).not.toBeNull());
  recheckTimer(spy)();
  await new Promise((r) => setTimeout(r, 0));
  expect(source.paymentOutcome).not.toHaveBeenCalled();
});

const tick = async (spy: { mock: { calls: unknown[][] } }) => { recheckTimer(spy)(); await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0)); };

it('the re-check only reads: no second payment, no reconcile, nothing sent', async () => {
  const spy = vi.spyOn(globalThis, 'setInterval');
  const source = await open(() => 'open');
  const before = { keysend: vi.mocked(source.keysend).mock.calls.length, reconcile: vi.mocked(source.spendReconcile).mock.calls.length };
  for (let i = 0; i < 3; i++) await tick(spy);
  expect(vi.mocked(source.paymentOutcome).mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(vi.mocked(source.keysend).mock.calls.length).toBe(before.keysend);
  expect(vi.mocked(source.spendReconcile).mock.calls.length).toBe(before.reconcile);
  expect(find('[data-pay-unknown]')).not.toBeNull();
});

it('the outcome check asks the box one thing only: the payment outcome', () => {
  const shell = readFileSync(join(__dirname, '../src/control/Shell.tsx'), 'utf8');
  const start = shell.indexOf('const checkPaymentOutcomes = async');
  const body = shell.slice(start, shell.indexOf('\n  };\n', start));
  expect(start).toBeGreaterThan(0);
  expect(body.match(/source\.[a-zA-Z]+/g)).toEqual(['source.paymentOutcome']);
});

it('once the result is final, the re-check stops asking', async () => {
  const spy = vi.spyOn(globalThis, 'setInterval');
  const source = await open(() => 'settled');
  await tick(spy);
  await vi.waitFor(() => expect(find('[data-pay-settled]')).not.toBeNull());
  const asked = vi.mocked(source.paymentOutcome).mock.calls.length;
  for (let i = 0; i < 3; i++) await tick(spy);
  expect(vi.mocked(source.paymentOutcome).mock.calls.length).toBe(asked);
});

it('when the box changes, the re-check stops asking about the old box’s payment', async () => {
  const spy = vi.spyOn(globalThis, 'setInterval');
  const other = sampleSource({ firstLiveMs: 1e9 });
  other.paymentOutcome = vi.fn(async () => ({ status: 'settled' as const }));
  const [box, setBox] = createSignal<ReturnType<typeof sampleSource> | undefined>(undefined);
  const source = await open(() => 'open', (own) => box() ?? own);
  await tick(spy);
  const asked = vi.mocked(source.paymentOutcome).mock.calls.length;
  expect(asked).toBeGreaterThanOrEqual(1);
  setBox(other);
  for (let i = 0; i < 3; i++) await tick(spy);
  expect(vi.mocked(source.paymentOutcome).mock.calls.length).toBe(asked);
  expect(other.paymentOutcome).not.toHaveBeenCalled();
  expect(find('[data-pay-unknown]')).not.toBeNull();
});

it('the re-check asks only about payments made here, not older open rows from before', async () => {
  const spy = vi.spyOn(globalThis, 'setInterval');
  logActivity([{ id: 'older', at: 1, kind: 'payment', direction: 'out', msat: 5000, who: null, label: 'older', status: 'pending', pendingId: 'older-box' }]);
  const source = await open(() => 'open');
  for (let i = 0; i < 2; i++) await tick(spy);
  const asked = vi.mocked(source.paymentOutcome).mock.calls.map((c) => c[0]);
  expect(asked).toContain('h1');
  expect(asked).not.toContain('older-box');
});

it('an answer that arrives after the box changed moves neither the card nor the row', async () => {
  const spy = vi.spyOn(globalThis, 'setInterval');
  const other = sampleSource({ firstLiveMs: 1e9 });
  other.paymentOutcome = vi.fn(async () => ({ status: 'open' as const }));
  const [box, setBox] = createSignal<ReturnType<typeof sampleSource> | undefined>(undefined);
  let answer: ((v: { status: 'settled' }) => void) | undefined;
  const source = await open(() => 'open', (own) => box() ?? own);
  source.paymentOutcome = vi.fn(() => new Promise<{ status: 'settled' }>((r) => { answer = r; }));
  recheckTimer(spy)();
  await vi.waitFor(() => expect(answer).toBeDefined());
  setBox(other);
  answer!({ status: 'settled' });
  await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0));
  expect(find('[data-pay-unknown]')).not.toBeNull();
  expect(find('[data-pay-settled]')).toBeNull();
  expect(row()!.status).toBe('pending');
});

