import { afterEach, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import type { Artifact, PaymentReceipt } from '../src/control/types';
import { loggedActivity, openPaymentCards, resetActivityLog, settleCard } from '../src/control/wallet';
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
  // A 1,250-sat payment needs an app all-in limit that holds it, or the check before its review says so (as the host would).
  const book = source.budgetStatus.bind(source);
  source.budgetStatus = async () => ({ ...(await book()), ceiling_msat: 2_000_000 });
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
// Opening the wallet runs the same outcome check as Press Check now; then back to the chat.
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

// The app's book learns an open payment's outcome only when it is checked (Reconcile), never by
// itself. So the card makes no claim that anything is checking: it carries the check instead.
const reconcileSettles = (source: ReturnType<typeof sampleSource>) => {
  let reconciled = false;
  source.spendReconcile = vi.fn(async () => { reconciled = true; return 'Previous action settled. Nothing was dispatched again.'; });
  source.paymentOutcome = vi.fn(async () => ({ status: reconciled ? 'settled' as const : 'open' as const }));
};
const cardCheck = () => find<HTMLButtonElement>('[data-artifact="payment"] [data-spend-reconcile]');

it('an open card shows the still mark, says not known, carries the check, and never says sent or paid', async () => {
  await open(() => 'open');
  const card = find('[data-pay-unknown]')!;
  expect(card.textContent).toContain('◷');
  expect(card.textContent).toContain(UNKNOWN);
  expect(card.textContent).not.toMatch(/checking/i);
  expect(cardCheck()?.textContent).toContain('Check now');
  expect(find('[data-artifact="payment"]')!.textContent).not.toMatch(/You sent|Paid/);
  expect(find('[data-pay-settled]')).toBeNull();
});

it('while the book still says open, the card stays not known and nothing is paid again', async () => {
  const source = await open(() => 'open');
  source.spendReconcile = vi.fn(async () => 'Nothing settled yet.');
  cardCheck()!.click();
  await vi.waitFor(() => expect(source.spendReconcile).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect(vi.mocked(source.paymentOutcome)).toHaveBeenCalledWith('h1'));
  await new Promise((r) => setTimeout(r, 0));
  expect(find('[data-pay-unknown]')).not.toBeNull();
  expect(find('[data-pay-settled]')).toBeNull();
  expect(row()!.status).toBe('pending');
  expect(source.keysend).toHaveBeenCalledTimes(1);
});

it('the card’s check settles the book, then the card and the Activity row both say paid', async () => {
  const source = await open(() => 'open');
  reconcileSettles(source);
  cardCheck()!.click();
  await vi.waitFor(() => expect(find('[data-pay-settled]')?.textContent).toContain(PAID));
  expect(find('[data-pay-unknown]')).toBeNull();
  expect(find('[data-artifact="payment"]')!.getAttribute('data-status')).toBe('settled');
  expect(row()!.status).toBe('settled');
  expect(source.keysend).toHaveBeenCalledTimes(1);
});

it('the outcome check only reads: the payment outcome in the book, and the box’s own record of a bill', () => {
  const shell = readFileSync(join(__dirname, '../src/control/Shell.tsx'), 'utf8');
  // From the check itself to the end of what follows a press on Check now.
  const start = shell.indexOf('const checkPaymentOutcomes = async');
  const last = shell.indexOf('const followCheck = async', start);
  expect(start).toBeGreaterThan(0);
  expect(last).toBeGreaterThan(start);
  const body = shell.slice(start, shell.indexOf('\n  };\n', last));
  expect([...new Set(body.match(/source\.[a-zA-Z]+/g))].sort()).toEqual(['source.paymentOutcome', 'source.paymentRecords']);
});

it('an answer that arrives after the box changed moves neither the card nor the row', async () => {
  const other = sampleSource({ firstLiveMs: 1e9 });
  other.paymentOutcome = vi.fn(async () => ({ status: 'open' as const }));
  const [box, setBox] = createSignal<ReturnType<typeof sampleSource> | undefined>(undefined);
  let answer: ((v: { status: 'settled' }) => void) | undefined;
  const source = await open(() => 'open', (own) => box() ?? own);
  source.paymentOutcome = vi.fn(() => new Promise<{ status: 'settled' }>((r) => { answer = r; }));
  cardCheck()!.click();
  await vi.waitFor(() => expect(answer).toBeDefined());
  setBox(other);
  answer!({ status: 'settled' });
  await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0));
  expect(find('[data-pay-settled]')).toBeNull();
  expect(row()!.status).toBe('pending');
});
