import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleBolt11, sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { resetContactsForTests } from '../src/control/petnames';
import { resetPaymentRecords } from '../src/control/paymentRecords';
import { billOutcome, endPayment, logActivity, loggedActivity, openInvoices, resetActivityLog, statusWords, updateInvoice, type LoggedActivity } from '../src/control/wallet';
import type { Source } from '../src/control/source';
import type { InvoiceStatus, PaymentRecord } from '../src/control/types';
import { setLanguagePref } from '../src/i18n';

// What a payment's row on the phone's wallet says once its result is known, and what it says while it is not.

const HOUR = 3_600_000, HASH = 'ab'.repeat(32);
const FAILED = 'Previous action failed. Nothing was dispatched again.', SETTLED = 'Previous action settled. Nothing was dispatched again.';
let dispose: (() => void) | undefined;
let reads: ReturnType<typeof vi.fn>;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const settle = async () => { for (let i = 0; i < 200; i++) await Promise.resolve(); };
beforeEach(() => { localStorage.clear(); resetContactsForTests(); resetActivityLog(); resetPaymentRecords(); setLanguagePref('en'); });
afterEach(() => { dispose?.(); document.body.innerHTML = ''; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** The box: what its book says of each ledger id, what its own record says of each bill, and what a check answers. */
type Box = { open: number; lines: Record<string, 'open' | 'settled' | 'unknown'>; records: Record<string, Partial<PaymentRecord>>; check: () => string; pay: Source['pay']; asked: () => InvoiceStatus; down?: boolean; recordsDown?: boolean };
async function wallet(box: Partial<Box> = {}) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone'); vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  const b: Box = { open: 0, lines: {}, records: {}, check: () => 'No pending spend', pay: async () => { throw { code: 'invalid', message: 'x' }; }, asked: () => ({ state: 'unknown', amount_msat: null }), ...box };
  const source = sampleSource({ firstLiveMs: 1e9 });
  const base = await source.wallet(), budget = source.budgetStatus, overview = source.nodeOverview;
  source.nodeOverview = async () => ({ ...await overview(), network: 'signet', node_id: SAMPLE_OWN_ID, money_ready: true });
  source.wallet = async () => ({ ...base, lightning_spendable_sats: 12_345 });
  source.budgetStatus = async () => ({ ...await budget(), ceiling_msat: 5_000_000, spent_msat: 0, unsettled_msat: b.open, rows: [], node_grant: null, ...(b.open ? { open_record: 'cd'.repeat(16) } : {}) });
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 });
  source.messages = async () => [];
  source.invoiceAmount = async (bolt11) => ({ bolt11, amount_msat: 500_000, payee: '02' + 'ab'.repeat(32), description: null, expires_at_ms: Date.now() + HOUR, network: 'signet', payment_hash: HASH });
  source.pay = (...a) => b.pay(...a);
  source.paymentOutcome = async (id) => { if (b.down) throw { code: 'node_unreachable', message: 'x' }; return { status: b.lines[id] ?? 'unknown' }; };
  source.paymentRecords = async (list) => { if (b.recordsDown) throw { code: 'node_unreachable', message: 'x' }; return list.map((): PaymentRecord => ({ payment_hash: HASH, direction: null, state: 'none', amount_msat: null, at_ms: null, box_now_ms: Date.now(), ...b.records[HASH] })); };
  source.spendReconcile = async () => b.check();
  source.invoiceStatus = vi.fn(async () => b.asked());
  reads = source.invoiceStatus as never;
  dispose = render(() => <ControlCenter source={source} active ready live phone remote localApproval spendScoped error={null} ownId={SAMPLE_OWN_ID} firstRun={null} onReconnect={async () => {}} />, document.body);
  await settle();
  $('[data-phone-tab="wallet"]')!.click(); await settle();
  return b;
}
const payBill = async (bill: string) => {
  $('[data-wallet-go="send"]')!.click(); await settle();
  const field = $<HTMLTextAreaElement>('[data-send-to]')!; field.value = bill; field.dispatchEvent(new Event('input', { bubbles: true })); await settle();
  field.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await settle();
  $('[data-wallet-confirm]')!.click(); await settle();
  $('[data-ios-back="wallet"]')!.click(); await settle();
};
const row = (id: string) => $(`[data-wallet-recent] [data-activity-id="${id}"]`)?.textContent?.replace(/\s/g, ' ') ?? null;
const paid = (id: string, more: Partial<LoggedActivity> = {}): LoggedActivity => ({ id, at: Date.now() - 60_000, kind: 'payment', direction: 'out', msat: 500_000, who: null, label: 'Paid an invoice', status: 'pending', ...more });
const check = async () => { $('[data-wallet-not-done] [data-spend-reconcile]')!.click(); await settle(); };

it('a payment that came back pending and then failed for good: the check’s answer ends its row as not paid', async () => {
  const box: Partial<Box> = { lines: {} };
  box.pay = async (_bolt11, msat) => { box.open = 505_000; box.lines!.L1 = 'open'; return { method: 'invoice', amount_msat: msat, status: 'pending', paid_at_ms: Date.now(), pending_id: 'L1' }; };
  // The host proves it failed, closes its line at nothing and lets go of its record.
  box.check = () => { box.open = 0; box.lines!.L1 = 'unknown'; return FAILED; };
  const b = await wallet(box);
  Object.assign(b, box);
  await payBill('lnbc5u1bill');
  expect($('[data-not-done="p:L1"]')!.textContent).toContain('Do not pay it again.');
  await check();
  expect($('[data-not-done="p:L1"]'), 'no card says maybe paid about a bill proven unpaid').toBeNull();
  expect(document.body.textContent).not.toContain('Do not pay it again.');
  expect(row('p:L1')).toMatch(/did not go through.*Nothing was paid/);
  expect(loggedActivity().find((a) => a.id === 'p:L1')!.status).toBe('failed');
  expect($<HTMLButtonElement>('[data-wallet-go="send"]')!.disabled, 'the bill can be paid again').toBe(false);
});

it('only the row the check itself ended is moved: not one whose line stays open, and not one that was closed before', async () => {
  logActivity([paid('p:STILL', { pendingId: 'STILL' }), paid('p:OLD', { pendingId: 'OLD' })], SAMPLE_OWN_ID);
  const box: Partial<Box> = { open: 505_000, lines: { STILL: 'open', OLD: 'unknown' } };
  box.check = () => FAILED;
  Object.assign(await wallet(box), box);
  await check();
  expect(loggedActivity().map((a) => [a.id, a.status]).sort()).toEqual([['p:OLD', 'pending'], ['p:STILL', 'pending']]);
});

it('a check that says settled never ends a row as not paid', async () => {
  logActivity([paid('p:L2', { pendingId: 'L2' })], SAMPLE_OWN_ID);
  const box: Partial<Box> = { open: 505_000, lines: { L2: 'open' } };
  box.check = () => { box.open = 0; box.lines!.L2 = 'unknown'; return SETTLED; };
  Object.assign(await wallet(box), box);
  await check();
  expect(loggedActivity()[0].status).toBe('pending');
});

it('a row without a ledger id follows the box’s own record of its bill: paid at any time, not paid only with the check’s own answer', async () => {
  const bill = sampleBolt11(500_000, null, HASH, Date.now() - 60_000);
  logActivity([paid('p:invoice:1:500000', { bolt11: bill })], SAMPLE_OWN_ID);
  // An older failure of the same bill says nothing about this payment.
  const box: Partial<Box> = { open: 505_000, records: { [HASH]: { direction: 'sent', state: 'failed', at_ms: Date.now() - HOUR } } };
  box.check = () => FAILED;
  const b = await wallet(box);
  Object.assign(b, box);
  await check();
  expect(loggedActivity()[0].status, 'a failure from before this payment left').toBe('pending');
  b.records[HASH] = { direction: 'sent', state: 'failed', at_ms: Date.now() };
  await check();
  expect(loggedActivity()[0].status).toBe('failed');
});

it('the box’s own record of a bill says paid: the row is paid, with what the box says it cost', async () => {
  const bill = sampleBolt11(500_000, null, HASH, Date.now() - 60_000);
  logActivity([paid('p:invoice:1:500000', { bolt11: bill })], SAMPLE_OWN_ID);
  await wallet({ records: { [HASH]: { direction: 'sent', state: 'settled', amount_msat: 500_000, at_ms: Date.now(), fee_paid_msat: 2000 } } });
  expect(loggedActivity()[0]).toMatchObject({ status: 'settled', msat: 500_000 });
  expect(row('p:invoice:1:500000')).toMatch(/−500 sats/);
});

it('what the box’s record says of another payment, or of money that came in, moves nothing', async () => {
  const bill = sampleBolt11(500_000, null, HASH, Date.now() - 60_000);
  logActivity([paid('p:invoice:1:500000', { bolt11: bill })], SAMPLE_OWN_ID);
  const b = await wallet({ records: { [HASH]: { direction: 'received', state: 'settled', amount_msat: 500_000, at_ms: Date.now() } } });
  expect(loggedActivity()[0].status).toBe('pending');
  b.records[HASH] = { payment_hash: 'ef'.repeat(32), direction: 'sent', state: 'settled', amount_msat: 500_000, at_ms: Date.now() };
  $('[data-phone-tab="chats"]')!.click(); await settle(); $('[data-phone-tab="wallet"]')!.click(); await settle();
  expect(loggedActivity()[0].status).toBe('pending');
});

it('a failure in the box’s record proves nothing without the check’s answer, the box’s clock, a time, or a payment that was sent', () => {
  const at = 1_800_000_000_000, a = paid('p:x', { at });
  const failed = (more: Partial<PaymentRecord> = {}): PaymentRecord => ({ payment_hash: HASH, direction: 'sent', state: 'failed', amount_msat: 500_000, at_ms: at + 5000, ...more });
  const sure = { checkFailed: true, boxOffset: 0 };
  expect(billOutcome(a, failed(), sure)).toBe('failed');
  expect(billOutcome(a, failed(), { ...sure, checkFailed: false })).toBeNull();
  expect(billOutcome(a, failed(), { ...sure, boxOffset: null })).toBeNull();
  expect(billOutcome(a, failed({ at_ms: null }), sure)).toBeNull();
  expect(billOutcome(a, failed({ direction: 'received' }), sure)).toBeNull();
  expect(billOutcome(a, failed({ at_ms: at - 1000 }), sure), 'dated before it left').toBeNull();
  // The box's clock runs an hour ahead: a failure it dates half an hour after this device's time is from before.
  expect(billOutcome(a, failed({ at_ms: at + 1_800_000 }), { ...sure, boxOffset: HOUR })).toBeNull();
  for (const state of ['open', 'none', 'unread', 'hidden'] as const) expect(billOutcome(a, failed({ state }), sure), state).toBeNull();
  expect(billOutcome(a, undefined, sure)).toBeNull();
});

it('a row that ended stays as it ended, and does not keep its bill', () => {
  logActivity([paid('p:x', { bolt11: 'lnbc1bill' })], SAMPLE_OWN_ID);
  endPayment('p:x', 'failed');
  expect(loggedActivity()[0]).toMatchObject({ status: 'failed' });
  expect(loggedActivity()[0].bolt11).toBeUndefined();
  endPayment('p:x', 'settled', 1);
  expect(loggedActivity()[0]).toMatchObject({ status: 'failed', msat: 500_000 });
});

it('the answer to Check now stays in sight when it is final, also when no row is left to tell it', async () => {
  // A bill whose reply was lost: the host holds its record, and the check proves it paid.
  const box: Partial<Box> = {};
  box.pay = async () => { box.open = 505_000; throw { code: 'payment_unknown', message: 'x' }; };
  box.check = () => { box.open = 0; return SETTLED; };
  Object.assign(await wallet(box), box);
  await payBill('lnbc5u1bill');
  expect($('[data-wallet-not-done]')!.textContent).toContain('Maybe paid');
  await check();
  expect(document.body.textContent).not.toContain('Maybe paid');
  expect($('[data-wallet-page] [data-reconciliation]')?.textContent).toBe(SETTLED);
  expect($('[data-wallet-page] [data-spend-reconcile]'), 'nothing is left to check').toBeNull();
});

it('a payment that is not final while the box holds nothing open: result not known with a check beside it, never do not pay again', async () => {
  logActivity([paid('p:OLD', { pendingId: 'OLD' })], SAMPLE_OWN_ID);
  const b = await wallet({ down: true });
  const card = () => $('[data-not-done="p:OLD"]');
  expect(card()!.textContent).toContain('Bill for 500 sats');
  expect(card()!.textContent).toContain('Result not known');
  expect($('[data-wallet-not-done]')!.textContent).not.toMatch(/Do not pay it again|Maybe paid/);
  const ask = $<HTMLButtonElement>('[data-wallet-not-done] [data-not-done-check]')!;
  expect(ask.textContent).toBe('Check now');
  ask.click(); await settle();
  expect($('[data-not-done-said]')!.textContent, 'it did not answer').toBe('Your box has no answer yet.');
  b.down = false; b.lines.OLD = 'open';
  $<HTMLButtonElement>('[data-wallet-not-done] [data-not-done-check]')!.click(); await settle();
  expect($('[data-not-done-said]')!.textContent, 'it answered: not done').toBe('Your box has no result for it yet.');
  expect(card()).not.toBeNull();
  b.lines.OLD = 'settled';
  $<HTMLButtonElement>('[data-wallet-not-done] [data-not-done-check]')!.click(); await settle();
  expect(card()).toBeNull();
  expect(row('p:OLD')).toMatch(/Paid.*−500 sats/);
});

it('while the box still holds something open, the card says maybe paid and the check stands beside it', async () => {
  logActivity([paid('p:NOW', { pendingId: 'NOW' })], SAMPLE_OWN_ID);
  await wallet({ open: 505_000, lines: { NOW: 'open' } });
  expect($('[data-not-done="p:NOW"]')!.textContent).toMatch(/Maybe paid.*Do not pay it again\./);
  expect($('[data-wallet-not-done] [data-spend-reconcile]')).not.toBeNull();
  expect($('[data-not-done-check]')).toBeNull();
});

it('a bill paid by a later try is not counted twice: the earlier row is not made paid by the same record', async () => {
  const bill = sampleBolt11(500_000, null, HASH, Date.now() - 60_000);
  logActivity([paid('p:first', { bolt11: bill, hash: HASH }), paid('p:second', { status: 'settled', hash: HASH, at: Date.now() - 1000 })], SAMPLE_OWN_ID);
  await wallet({ records: { [HASH]: { direction: 'sent', state: 'settled', amount_msat: 500_000, at_ms: Date.now() } } });
  // The earlier row is that same payment: in no list and no sum.
  expect(loggedActivity().map((a) => [a.id, a.status, !!a.twin]).sort()).toEqual([['p:first', 'settled', true], ['p:second', 'settled', false]]);
  expect(document.querySelectorAll('[data-wallet-recent] li')).toHaveLength(1);
});

it('a bill whose reply was lost is listed once the box’s own record says it left, and as paid when the box says so', async () => {
  const bill = sampleBolt11(500_000, null, HASH, Date.now() - 60_000);
  const box: Partial<Box> = { records: {} };
  box.pay = async () => { box.open = 505_000; throw { code: 'spend_unknown', message: 'Outcome unknown; another spend is blocked until reconciled. The node did not return a complete response.' }; };
  box.check = () => { box.open = 0; box.records![HASH] = { direction: 'sent', state: 'settled', amount_msat: 500_000, at_ms: Date.now(), fee_paid_msat: 2000 }; return SETTLED; };
  const b = await wallet(box);
  Object.assign(b, box);
  await payBill(bill);
  // Nothing proves yet that it left: no row, and no sum.
  expect(document.querySelectorAll('[data-wallet-recent] li')).toHaveLength(0);
  expect($('[data-not-done="some"]')!.textContent).toContain('Maybe paid');
  await check();
  const rows = [...document.querySelectorAll<HTMLElement>('[data-wallet-recent] li')];
  expect(rows).toHaveLength(1);
  expect(rows[0].textContent!.replace(/\s/g, ' ')).toMatch(/Paid.*−500 sats/);
  $('[data-wallet-all]')!.click(); await settle();
  expect($('[data-activity-out]')!.dataset.activityOut).toBe('500000');
});

it('while that bill is on its way at the box, its card names the sum', async () => {
  const bill = sampleBolt11(500_000, null, HASH, Date.now() - 60_000);
  const box: Partial<Box> = { records: {} };
  box.pay = async () => { box.open = 505_000; box.records![HASH] = { direction: 'sent', state: 'open', amount_msat: 500_000 }; throw { code: 'spend_unknown', message: 'Outcome unknown; another spend is blocked until reconciled. The node did not return a complete response.' }; };
  Object.assign(await wallet(box), box);
  await payBill(bill);
  expect($('[data-not-done="some"]')).toBeNull();
  expect($('[data-wallet-not-done] [data-not-done]')!.textContent).toMatch(/Bill for 500 sats.*Maybe paid.*Do not pay it again\./);
});

it('a press that the box has no record of leaves no row at all, however often it is asked', async () => {
  const bill = sampleBolt11(500_000, null, HASH, Date.now() - 60_000);
  const box: Partial<Box> = { records: { [HASH]: { direction: 'sent', state: 'failed', at_ms: Date.now() - HOUR } } };
  box.pay = async () => { box.open = 505_000; throw { code: 'spend_unknown', message: 'Outcome unknown; another spend is blocked until reconciled. Check the pending result before starting another action.' }; };
  box.check = () => { box.open = 0; return 'No pending spend'; };
  Object.assign(await wallet(box), box);
  await payBill(bill);
  await check();
  $('[data-phone-tab="chats"]')!.click(); await settle(); $('[data-phone-tab="wallet"]')!.click(); await settle();
  expect(document.querySelectorAll('[data-wallet-recent] li, [data-wallet-not-done] [data-not-done]')).toHaveLength(0);
  expect($('[data-wallet-all]')).toBeNull();
});

const asked = (id: string, left: number): LoggedActivity => ({ id, at: Date.now() - 3 * HOUR, kind: 'invoice', direction: 'in', msat: 2_000_000, who: null, label: 'Invoice', status: 'waiting', bolt11: id, expiresAt: Date.now() + left });

it('a request paid while the wallet was closed is read when it opens, however old: received, and in the sum', async () => {
  logActivity([asked('late', -2 * HOUR)], SAMPLE_OWN_ID);
  await wallet({ asked: () => ({ state: 'paid', amount_msat: 2_000_000 }) });
  expect(row('late')).toMatch(/Received.*\+2,000 sats/);
  expect(document.body.textContent).not.toMatch(/Expired/);
  $('[data-wallet-all]')!.click(); await settle();
  expect($('[data-activity-in]')!.dataset.activityIn).toBe('2000000');
});

it('a request is called expired only after the box said, after its time ran out, that it was not paid', async () => {
  const now = Date.now();
  logActivity([asked('late', -2 * HOUR)], SAMPLE_OWN_ID);
  const a = () => loggedActivity()[0];
  expect(openInvoices(loggedActivity(), now).map((x) => x.id), 'still to be read').toEqual(['late']);
  expect(statusWords(a(), now), 'not read since it ran out').toBe('Unknown');
  updateInvoice('late', { state: 'unknown', amount_msat: null }, now);
  expect(statusWords(a(), now)).toBe('Unknown');
  updateInvoice('late', { state: 'waiting', amount_msat: null }, now);
  expect(statusWords(a(), now)).toBe('Expired');
  expect(openInvoices(loggedActivity(), now), 'not asked about again').toEqual([]);
});

it('one that ran out and that the box cannot place is asked about once per opening of the wallet, not every few seconds', async () => {
  vi.useFakeTimers();
  logActivity([asked('late', -2 * HOUR)], SAMPLE_OWN_ID);
  await wallet();
  expect(reads).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(13_000); await settle();
  expect(reads).toHaveBeenCalledTimes(1);
  expect(row('late')).toMatch(/Unknown/);
});

const STILL_OUT = 'Outcome unknown; another spend is blocked until reconciled. Check the pending result before starting another action.';

it('a press the host refused before anything left is not told as a payment, and once the bill settles one row tells it', async () => {
  const bill = sampleBolt11(500_000, null, HASH, Date.now() - 60_000);
  const box: Partial<Box> = { lines: {}, records: {} };
  box.pay = async (_bolt11, msat) => { box.open = 505_000; box.lines!.L1 = 'open'; box.records![HASH] = { direction: 'sent', state: 'open', amount_msat: 500_000 }; return { method: 'invoice', amount_msat: msat, status: 'pending', paid_at_ms: Date.now(), pending_id: 'L1' }; };
  Object.assign(await wallet(box), box);
  await payBill(bill);
  // The app is ended and opened again while the box still has it out: the page holds nothing now.
  dispose!(); document.body.innerHTML = '';
  box.pay = async () => { throw { code: 'spend_unknown', message: STILL_OUT }; };
  Object.assign(await wallet(box), box);
  await payBill(bill);
  expect(document.querySelectorAll('[data-wallet-not-done] [data-not-done]:not([data-not-done="some"])'), 'one payment, one card').toHaveLength(1);
  expect(loggedActivity().filter((a) => a.id.startsWith('p:lost:')), 'the refused press is no try').toEqual([]);
  // It settles at the box.
  box.lines!.L1 = 'settled'; box.open = 0; box.records![HASH] = { direction: 'sent', state: 'settled', amount_msat: 500_000, at_ms: Date.now() };
  $('[data-phone-tab="chats"]')!.click(); await settle(); $('[data-phone-tab="wallet"]')!.click(); await settle();
  expect($('[data-wallet-not-done] [data-not-done]')).toBeNull();
  expect(loggedActivity().filter((a) => a.kind === 'payment').map((a) => [a.id, a.status])).toEqual([['p:L1', 'settled']]);
});

it('when one bill settles, every row of it is that one payment: the oldest is paid, and a try that turned out to be it goes, in whatever order they are read', async () => {
  const bill = sampleBolt11(500_000, null, HASH, Date.now() - 120_000);
  logActivity([paid('p:invoice:1:500000', { bolt11: bill, hash: HASH, at: Date.now() - 60_000 }), paid('p:lost:2:abab', { bolt11: bill, hash: HASH, at: Date.now() - 1000, status: 'unknown' })], SAMPLE_OWN_ID);
  await wallet({ records: { [HASH]: { direction: 'sent', state: 'settled', amount_msat: 500_000, at_ms: Date.now() } } });
  expect(loggedActivity().map((a) => [a.id, a.status])).toEqual([['p:invoice:1:500000', 'settled']]);
  expect($('[data-wallet-not-done] [data-not-done]')).toBeNull();
});

it('a try at a bill the box paid long before this press is not a second payment', async () => {
  const bill = sampleBolt11(500_000, null, HASH, Date.now() - 3 * HOUR);
  // Paid before rows kept their bill: no hash on it.
  logActivity([paid('p:invoice:9:500000', { status: 'settled', at: Date.now() - 2 * HOUR })], SAMPLE_OWN_ID);
  const box: Partial<Box> = { records: { [HASH]: { direction: 'sent', state: 'settled', amount_msat: 500_000, at_ms: Date.now() - 2 * HOUR } } };
  box.pay = async () => { throw { code: 'node_error', message: 'x' }; };
  Object.assign(await wallet(box), box);
  await payBill(bill);
  $('[data-phone-tab="chats"]')!.click(); await settle(); $('[data-phone-tab="wallet"]')!.click(); await settle();
  expect(loggedActivity().filter((a) => a.status === 'settled'), 'paid once').toHaveLength(1);
  expect(loggedActivity().filter((a) => a.id.startsWith('p:lost:'))).toEqual([]);
});

it('a row whose line the book no longer holds and that kept no bill leaves "not finished" for the list: its box cannot tell, and the press says so', async () => {
  logActivity([paid('p:OLD', { pendingId: 'OLD', at: Date.now() - 2 * HOUR }), paid('p:direct', { label: 'Paid a node directly', at: Date.now() - 3 * HOUR })], SAMPLE_OWN_ID);
  const b = await wallet({ down: true });
  expect($('[data-not-done="p:direct"]'), 'nothing can ever be asked about it').toBeNull();
  expect(row('p:direct')).toMatch(/Result not known/);
  b.down = false;
  $<HTMLButtonElement>('[data-not-done="p:OLD"] ~ * [data-not-done-check], [data-wallet-not-done] [data-not-done-check]')!.click(); await settle();
  expect($('[data-not-done="p:OLD"]')).toBeNull();
  expect($('[data-not-done-said]')!.textContent).toBe('Your box cannot tell how this one ended.');
  expect(row('p:OLD')).toMatch(/Result not known/);
  expect(document.body.textContent).not.toMatch(/Do not pay it again|no answer yet/);
});

it('"maybe paid" goes on the payment that is open, not on an old row whose own line is not open', async () => {
  const other = 'cd'.repeat(32);
  logActivity([paid('p:invoice:1:500000', { bolt11: sampleBolt11(500_000, null, other, Date.now() - HOUR), hash: other, at: Date.now() - HOUR })], SAMPLE_OWN_ID);
  const box: Partial<Box> = { records: {} };
  box.pay = async () => { box.open = 505_000; throw { code: 'spend_unknown', message: 'Outcome unknown; another spend is blocked until reconciled. The node did not return a complete response.' }; };
  Object.assign(await wallet(box), box);
  await payBill(sampleBolt11(500_000, null, HASH, Date.now() - 60_000));
  expect($('[data-not-done="p:invoice:1:500000"]')!.textContent).toContain('Result not known');
  expect($('[data-not-done="p:invoice:1:500000"]')!.textContent).not.toContain('Maybe paid');
  expect($('[data-not-done="some"]')!.textContent).toMatch(/A payment.*Maybe paid.*Do not pay it again\./);
});

it('a check that found the held payment failed still ends its row when the box’s record is read later', async () => {
  const bill = sampleBolt11(500_000, null, HASH, Date.now() - 60_000);
  logActivity([paid('p:invoice:1:500000', { bolt11: bill })], SAMPLE_OWN_ID);
  const box: Partial<Box> = { open: 505_000, records: {}, recordsDown: true };
  box.check = () => { box.open = 0; box.records![HASH] = { direction: 'sent', state: 'failed', at_ms: Date.now() }; return FAILED; };
  const b = await wallet(box);
  Object.assign(b, box);
  await check();
  expect(loggedActivity()[0].status, 'the records could not be read').toBe('pending');
  b.recordsDown = false;
  $<HTMLButtonElement>('[data-wallet-not-done] [data-not-done-check]')!.click(); await settle();
  expect(loggedActivity()[0].status).toBe('failed');
});
