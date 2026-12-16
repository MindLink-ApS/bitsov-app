import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import type { BudgetView, OpView } from '../src/control/types';

const PEER = 'a'.repeat(64);
let dispose: (() => void) | undefined;
let mount: HTMLDivElement;
afterEach(() => { dispose?.(); mount?.remove(); vi.restoreAllMocks(); });
const find = <T extends HTMLElement = HTMLElement>(selector: string) => mount.querySelector<T>(selector);
const cardCheck = () => find<HTMLButtonElement>('[data-artifact="failed"] [data-spend-reconcile]');
const type = (text: string) => {
  const area = find<HTMLTextAreaElement>('[data-composer] textarea')!;
  area.value = text;
  area.dispatchEvent(new Event('input', { bubbles: true }));
};
const operation = (state: OpView['state']): OpView => ({
  op_id: `op-${state}`, kind: 'message', peer: PEER, call_id: null, state,
  cap_msat: 6000, paid_msat: null, message_id: null,
});

async function open(options: { free?: boolean; stale?: boolean; phone?: boolean; restored?: OpView[] } = {}) {
  const source = sampleSource({ firstLiveMs: 1e9 });
  const budgetRead = source.budgetStatus;
  let stale = false;
  source.budgetStatus = vi.fn(async (): Promise<BudgetView> => {
    if (stale) throw { code: 'node', message: 'Budget read unavailable.' };
    const budget = await budgetRead();
    return { ...budget, autopay: { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, ceiling_msat: 500000 } };
  });
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, pending: null, window_ms: 600000 });
  source.priceQuote = async () => ({ kind: 0, own_msat: 1000, peer_msat: options.free ? 0 : 1000, peer_age_secs: 1, peer_stale: false, max_routing_fee_msat: options.free ? 0 : 5000 });
  source.send = vi.fn(async () => {
    stale = !!options.stale;
    throw { code: 'payment_unknown', message: 'Payment result unknown.', operation_id: 'op-unknown' };
  });
  source.spendReconcile = vi.fn(() => new Promise<string>(() => {}));
  source.opList = async () => ({ operations: options.restored ?? [], skipped: 0, has_more: false });
  mount = document.createElement('div');
  document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={source} phone={options.phone} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await vi.waitFor(() => expect(find(`[data-track="peer:${PEER}"]`)).not.toBeNull());
  find<HTMLButtonElement>(`[data-track="peer:${PEER}"]`)!.click();
  await vi.waitFor(() => expect(find('[data-composer]')).not.toBeNull());
  return source;
}

async function loseSend() {
  type('Keep these words.');
  await vi.waitFor(() => expect(find<HTMLButtonElement>('[data-send]')?.disabled).toBe(false));
  find<HTMLButtonElement>('[data-send]')!.click();
  await vi.waitFor(() => expect(find('[data-failed-check]')).not.toBeNull());
}

it.each([
  { label: 'desktop, free send', free: true },
  { label: 'desktop, stale budget', stale: true },
  { label: 'phone, free send', phone: true, free: true },
  { label: 'phone, stale budget', phone: true, stale: true },
])('$label: the unknown card carries one check independent of the composer', async options => {
  const source = await open(options);
  await loseSend();
  if (options.free) find<HTMLButtonElement>('[data-composer-mode="request"]')!.click();
  if (options.stale) {
    type('Next message.');
    await vi.waitFor(() => expect(find('[data-composer] [data-budget-stale]')).not.toBeNull());
  }
  expect(find('[data-composer] [data-spend-reconcile]')).toBeNull();
  expect(find('[data-failed-text]')?.textContent).toBe('Keep these words.');
  expect(cardCheck()?.textContent).toBe('Check pending result');
  expect(source.spendReconcile).not.toHaveBeenCalled();
  cardCheck()!.click();
  cardCheck()!.click();
  await vi.waitFor(() => expect(source.spendReconcile).toHaveBeenCalledExactlyOnceWith());
  expect(cardCheck()!.disabled).toBe(true);
  expect(source.send).toHaveBeenCalledTimes(1);
});

it('keeps new sends held until the card check receives the host answer', async () => {
  const source = await open({ free: true });
  let answer!: (result: string) => void;
  source.spendReconcile = vi.fn(() => new Promise<string>(resolve => { answer = resolve; }));
  await loseSend();
  type('Next message.');
  find('[data-composer]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  expect(source.send).toHaveBeenCalledTimes(1);
  cardCheck()!.click();
  await vi.waitFor(() => expect(source.spendReconcile).toHaveBeenCalledExactlyOnceWith());
  find('[data-composer]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  expect(source.send).toHaveBeenCalledTimes(1);
  answer('Previous action settled. Nothing was dispatched again.');
  await vi.waitFor(() => expect(find('[data-artifact="failed"] [data-reconciliation]')?.textContent).toBe('Previous action settled. Nothing was dispatched again.'));
  expect(source.send).toHaveBeenCalledTimes(1);
  find<HTMLButtonElement>('[data-send]')!.click();
  await vi.waitFor(() => expect(source.send).toHaveBeenCalledTimes(2));
  expect(source.spendReconcile).toHaveBeenCalledTimes(1);
});

it.each(['spend_unknown', 'not_dispatched', 'undelivered_pending'])('a card check answered %s keeps the hold and the words', async code => {
  const source = await open({ free: true });
  source.spendReconcile = vi.fn(async () => { throw { code, message: 'The result still needs checking.', pending_id: 'pending-1' }; });
  await loseSend();
  cardCheck()!.click();
  await vi.waitFor(() => expect(find('[data-artifact="failed"] [data-reconciliation]')?.textContent).toBe('The result still needs checking.'));
  type('Next message.');
  find('[data-composer]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  expect(cardCheck()!.disabled).toBe(false);
  expect(find('[data-failed-text]')?.textContent).toBe('Keep these words.');
  expect(source.send).toHaveBeenCalledTimes(1);
  expect(source.spendReconcile).toHaveBeenCalledExactlyOnceWith();
});

it.each(['dispatching', 'unknown', 'paid', 'paid_undelivered'] as const)('a restored %s card carries the check its text names', async state => {
  const source = await open({ free: true, restored: [operation(state)] });
  const card = find('[data-artifact="restored"]')!;
  expect(card.textContent).toContain('Check pending result');
  const check = card.querySelector<HTMLButtonElement>('[data-spend-reconcile]');
  expect(check).not.toBeNull();
  check!.click();
  await vi.waitFor(() => expect(source.spendReconcile).toHaveBeenCalledExactlyOnceWith());
  expect(source.send).not.toHaveBeenCalled();
});

it.each(['paid', 'paid_undelivered'] as const)('a failed card linked to a %s operation still carries the check its text names', async state => {
  const source = await open({ free: true });
  await loseSend();
  source.opList = async () => ({ operations: [{ ...operation(state), op_id: 'op-unknown' }], skipped: 0, has_more: false });
  source.spendReconcile = vi.fn(async () => { throw { code: 'spend_unknown', message: 'Result still unknown.' }; });
  cardCheck()!.click();
  await vi.waitFor(() => expect(find(`[data-failed-op="${state}"]`)).not.toBeNull());
  expect(find('[data-failed-check]')).toBeNull();
  expect(cardCheck()).not.toBeNull();
  cardCheck()!.click();
  await vi.waitFor(() => expect(source.spendReconcile).toHaveBeenCalledTimes(2));
  expect(source.send).toHaveBeenCalledTimes(1);
});

it.each(['paid', 'settled'] as const)('keeps the host answer when a failed card becomes %s', async state => {
  const source = await open({ free: true });
  await loseSend();
  source.opList = async () => ({ operations: [{ ...operation(state), op_id: 'op-unknown' }], skipped: 0, has_more: false });
  source.spendReconcile = vi.fn(async () => 'Previous action settled.');
  cardCheck()!.click();
  await vi.waitFor(() => expect(find(`[data-failed-op="${state}"]`)).not.toBeNull());
  expect(find('[data-artifact="failed"] [data-reconciliation]')?.textContent).toBe('Previous action settled.');
  expect(!!cardCheck()).toBe(state === 'paid');
  expect(source.spendReconcile).toHaveBeenCalledExactlyOnceWith();
  expect(source.send).toHaveBeenCalledTimes(1);
});

it.each([
  ['message', 'card'], ['message', 'composer'],
  ['file', 'card'], ['file', 'composer'],
] as const)('a delayed %s check from the %s cannot release a newer unknown dispatch', async (kind, late) => {
  const source = await open();
  await loseSend();
  const answers: Array<(answer: string) => void> = [];
  source.spendReconcile = vi.fn(() => new Promise<string>(resolve => answers.push(resolve)));
  source.fileSend = vi.fn(async () => { throw { code: 'payment_unknown', message: 'New file result unknown.', operation_id: 'op-new-file' }; });
  vi.mocked(source.send).mockImplementation(async () => { throw { code: 'payment_unknown', message: 'New message result unknown.', operation_id: 'op-new-message' }; });
  const checks = {
    card: cardCheck()!,
    composer: find<HTMLButtonElement>('[data-composer] [data-spend-reconcile]')!,
  };
  expect(checks.card).not.toBeNull();
  expect(checks.composer).not.toBeNull();
  // Two independent controls each start one check of the old payment.
  checks[late].click();
  checks[late === 'card' ? 'composer' : 'card'].click();
  await vi.waitFor(() => expect(source.spendReconcile).toHaveBeenCalledTimes(2));
  answers[1]('The first payment settled.');
  await vi.waitFor(() => expect(find('[data-reconciliation]')?.textContent).toBe('The first payment settled.'));
  if (kind === 'message') {
    type('A new message.');
    find<HTMLButtonElement>('[data-send]')!.click();
    await vi.waitFor(() => expect(source.send).toHaveBeenCalledTimes(2));
  } else {
    find<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    const input = find<HTMLInputElement>('[data-file-input]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['hello'], 'brief.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(find<HTMLButtonElement>('[data-send]')?.disabled).toBe(false));
    find<HTMLButtonElement>('[data-send]')!.click();
    await vi.waitFor(() => expect(source.fileSend).toHaveBeenCalledTimes(1));
  }
  await vi.waitFor(() => expect(mount.querySelectorAll('[data-artifact="failed"]')).toHaveLength(2));
  answers[0]('An older check also says settled.');
  await new Promise(resolve => setTimeout(resolve, 0));
  if (kind === 'file') find<HTMLButtonElement>('[data-composer-close]')!.click();
  type('Must stay held.');
  find('[data-composer]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  // Drain this queued submission: this asserts the app dispatch boundary, not a duplicate host payment.
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(source.send).toHaveBeenCalledTimes(kind === 'message' ? 2 : 1);
  expect(source.fileSend).toHaveBeenCalledTimes(kind === 'file' ? 1 : 0);
  expect(source.spendReconcile).toHaveBeenCalledTimes(2);
});

it('a failed local file read keeps a deferred check valid without dispatch', async () => {
  const source = await open();
  await loseSend();
  const answers: Array<(answer: string) => void> = [];
  source.spendReconcile = vi.fn(() => new Promise<string>(resolve => answers.push(resolve)));
  source.fileSend = vi.fn();
  cardCheck()!.click();
  find<HTMLButtonElement>('[data-composer] [data-spend-reconcile]')!.click();
  await vi.waitFor(() => expect(source.spendReconcile).toHaveBeenCalledTimes(2));
  answers[1]('The first payment settled.');
  await vi.waitFor(() => expect(find('[data-reconciliation]')?.textContent).toBe('The first payment settled.'));
  find<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
  const input = find<HTMLInputElement>('[data-file-input]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['hello'], 'brief.txt', { type: 'text/plain' })] });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(() => { throw new Error('Local read failed.'); });
  await vi.waitFor(() => expect(find<HTMLButtonElement>('[data-send]')?.disabled).toBe(false));
  find<HTMLButtonElement>('[data-send]')!.click();
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect(find<HTMLButtonElement>('[data-send]')?.disabled).toBe(false));
  expect(source.fileSend).not.toHaveBeenCalled();
  answers[0]('The older check is still valid.');
  await vi.waitFor(() => expect(find('[data-artifact="failed"] [data-reconciliation]')?.textContent).toBe('The older check is still valid.'));
  expect(source.send).toHaveBeenCalledTimes(1);
  expect(source.fileSend).not.toHaveBeenCalled();
  expect(source.spendReconcile).toHaveBeenCalledTimes(2);
});
