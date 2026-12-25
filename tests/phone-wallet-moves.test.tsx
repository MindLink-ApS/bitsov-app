import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { StoredChats } from '../src/control/PhoneChats';
import { sampleSource, SAMPLE_OWN_ID, SAMPLE_PEERS } from '../src/control/sample';
import { rememberCost, reloadCostsForTests } from '../src/control/messageCosts';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { gatherActivity, logActivity, resetActivityLog, type Activity } from '../src/control/wallet';
import { forgetSeen, lastSeen, rememberSeen } from '../src/control/walletSeen';
import type { Source } from '../src/control/source';
import { setLanguagePref } from '../src/i18n';

const A = 'a'.repeat(64), B = 'b'.repeat(64), OTHER = '7'.repeat(64);
const noon = new Date(2026, 11, 24, 12).getTime(), HOUR = 3_600_000;
const item = (id: string, more: Partial<Activity> = {}): Activity => ({ id: `m:${id}`, at: noon, kind: 'message', direction: 'out', msat: 2000, who: A, label: 'x', ...more });
const none = () => null;

describe('gathering', () => {
  it('adds up one person’s one day one way, and nothing else', () => {
    const rows = gatherActivity([item('1'), item('2', { at: noon + HOUR }), item('3', { direction: 'in', msat: 1000 }), item('4', { who: B }), item('5', { at: noon - 24 * HOUR }), item('6', { kind: 'call', msat: 500 })], none);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({ who: A, what: 'messages', direction: 'out', count: 2, msat: 4000, at: noon + HOUR });
    expect(rows[4]).toMatchObject({ who: A, count: 1, msat: 2000 });
  });

  it('says plus fee until every fee in the sum is known, and never for what came in', () => {
    const cost = (id: string) => (id === '1' ? 2500 : id === '2' ? 3000 : null);
    expect(gatherActivity([item('1'), item('2')], cost)[0]).toMatchObject({ msat: 5500, plusFee: false });
    expect(gatherActivity([item('1'), item('3')], cost)[0]).toMatchObject({ msat: 4500, plusFee: true });
    expect(gatherActivity([item('9', { direction: 'in' })], cost)[0]).toMatchObject({ plusFee: false });
    expect(gatherActivity([item('1', { kind: 'call' })], cost)[0]).toMatchObject({ what: 'calls', plusFee: true });
  });

  it('never puts a payment that failed or is not known in a sum', () => {
    const pay = (id: string, status: string) => item(id, { kind: 'payment', status, msat: 9000 });
    const rows = gatherActivity([item('1'), pay('p', 'failed'), pay('q', 'pending'), pay('r', 'settled')], none);
    expect(rows.filter((r) => r.what === 'one')).toHaveLength(3);
    expect(rows.find((r) => r.what === 'messages')).toMatchObject({ count: 1, msat: 2000 });
  });

  it('gives no number and no sum for a day that was read only in part', () => {
    const rows = gatherActivity([item('1', { at: noon + 24 * HOUR }), item('2')], none, (who) => (who === A ? noon - HOUR : null));
    expect(rows[0]).toMatchObject({ count: 1, msat: 2000 });
    expect(rows[1]).toMatchObject({ count: null, msat: null });
  });
});

const PEER = SAMPLE_PEERS[0].node_id;
let dispose: (() => void) | undefined;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const settle = async () => { for (let i = 0; i < 160; i++) await Promise.resolve(); };
beforeEach(() => { localStorage.clear(); reloadCostsForTests(); resetContactsForTests(); resetActivityLog(); setLanguagePref('en'); });
afterEach(() => { dispose?.(); document.body.innerHTML = ''; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function phone() {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone'); vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
}
async function wallet(edit = (_: Source) => {}, box: () => string = () => SAMPLE_OWN_ID) {
  phone();
  const source = sampleSource({ firstLiveMs: 1e9 });
  const base = await source.wallet(), budget = source.budgetStatus, overview = source.nodeOverview;
  source.nodeOverview = async () => ({ ...await overview(), network: 'signet', node_id: box(), money_ready: true });
  source.wallet = async () => ({ ...base, lightning_spendable_sats: 12_345 });
  source.budgetStatus = async () => ({ ...await budget(), ceiling_msat: 5_000_000, spent_msat: 0, unsettled_msat: 0, rows: [], node_grant: null });
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 });
  source.messages = async () => [];
  edit(source);
  dispose = render(() => <ControlCenter source={source} active ready live phone remote localApproval spendScoped error={null} ownId={box()} firstRun={null} onReconnect={async () => {}} />, document.body);
  await settle();
  $('[data-phone-tab="wallet"]')!.click(); await settle();
  return source;
}
const row = (n = 0) => document.querySelectorAll('[data-wallet-recent] li')[n]?.textContent?.replace(/\s/g, ' ');

it('one line per person and day: how many, the sum, and plus fee while a fee is not known', async () => {
  const now = Date.now(), message = (id: string, own: boolean) => ({ id, kind: 0, sender: own ? SAMPLE_OWN_ID : PEER, recipient: own ? PEER : SAMPLE_OWN_ID, timestamp: now, plaintext: 'x', payment_amount_msat: 1000 });
  for (const id of ['a', 'b']) rememberCost(SAMPLE_OWN_ID, id, { amount_msat: 1000, fee_paid_msat: 1000 });
  await wallet((s) => { s.messages = async (id) => (id.toLowerCase() === PEER ? [message('a', true), message('b', true)] : []); });
  setPetname(PEER, 'Maja'); await settle();
  expect(row()).toMatch(/^MAMaja2 messages sent−4 sats\d\d:\d\d$/);
  dispose!(); document.body.innerHTML = '';
  await wallet((s) => { s.messages = async (id) => (id.toLowerCase() === PEER ? [message('a', true), message('c', true)] : []); });
  setPetname(PEER, 'Maja'); await settle();
  expect(row()).toMatch(/^MAMaja2 messages sent−3 satsplus fee · \d\d:\d\d$/);
});

it('a payment made at another box is not this box’s history', async () => {
  const paid = (id: string) => ({ id, at: Date.now(), kind: 'payment' as const, direction: 'out' as const, msat: 9000, who: null, label: 'Paid an invoice', status: 'settled' });
  logActivity([paid('here')], SAMPLE_OWN_ID); logActivity([paid('there')], OTHER); logActivity([paid('old')]);
  await wallet();
  const ids = [...document.querySelectorAll<HTMLElement>('[data-wallet-recent] li')].map((l) => l.dataset.activityId).sort();
  expect(ids).toEqual(['here']);
  // One that never said its box stands last on the whole list, under its own heading, and in no sum.
  $('[data-wallet-all]')!.click(); await settle();
  expect([...document.querySelectorAll<HTMLElement>('[data-activity-list] [data-activity-id]')].map((l) => l.dataset.activityId)).toEqual(['here']);
  expect($('[data-activity-out]')!.dataset.activityOut).toBe('9000');
  const earlier = $('[data-activity-earlier]')!;
  expect(earlier.querySelector('h3')!.textContent).toBe('Earlier, box not known');
  expect([...earlier.querySelectorAll<HTMLElement>('[data-activity-id]')].map((l) => l.dataset.activityId)).toEqual(['old']);
  expect($('[data-activity-list]')!.compareDocumentPosition(earlier) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('while a payment is not known: the figure from before it, how much of it may be gone, and nothing more can be sent', async () => {
  let open = false;
  await wallet((s) => {
    const budget = s.budgetStatus;
    s.budgetStatus = async () => ({ ...await budget(), ...(open ? { unsettled_msat: 505_000, open_record: 'ab'.repeat(16) } : {}) });
    s.invoiceAmount = async (bolt11) => ({ bolt11, amount_msat: 500_000, payee: '02' + 'ab'.repeat(32), description: null, expires_at_ms: Date.now() + HOUR, network: 'signet', payment_hash: 'ab'.repeat(32) });
    s.pay = async () => { open = true; throw { code: 'payment_unknown', message: 'x' }; };
  });
  $('[data-wallet-go="send"]')!.click(); await settle();
  const field = $<HTMLTextAreaElement>('[data-send-to]')!; field.value = 'lnbc5u1bill'; field.dispatchEvent(new Event('input', { bubbles: true })); await settle();
  field.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await settle();
  $('[data-wallet-confirm]')!.click(); await settle();
  $('[data-ios-back="wallet"]')!.click(); await settle();
  expect($('[data-wallet-spend-now]')).toBeNull();
  expect($('[data-wallet-spend-before]')?.textContent?.replace(/\s/g, ' ')).toBe('12,345satsUp to 505 sats of it may be gone');
  const card = $('[data-not-done]')!.textContent!;
  expect(card).toContain('Maybe paid'); expect(card).toContain('Do not pay it again.');
  expect($<HTMLButtonElement>('[data-wallet-go="send"]')!.disabled).toBe(true);
  expect($<HTMLButtonElement>('[data-wallet-go="receive"]')!.disabled).toBe(false);
  expect(document.querySelector('[data-wallet-not-done] button')).not.toBeNull();
});

it('a request still open stands under Not finished yet, not among what moved; an old one stands nowhere as open', async () => {
  const ask = (id: string, left: number) => ({ id, at: Date.now(), kind: 'invoice' as const, direction: 'in' as const, msat: 2_000_000, who: null, label: 'Invoice', status: 'waiting', bolt11: id, expiresAt: Date.now() + left });
  logActivity([ask('open', HOUR), ask('late', -HOUR)], SAMPLE_OWN_ID);
  await wallet((s) => { s.invoiceStatus = async () => ({ state: 'waiting', amount_msat: null }) as never; });
  expect($('[data-not-done="open"]')!.textContent).toMatch(/^You asked for 2,000 satsNot paid · the code works until \d\d:\d\d$/);
  expect($('[data-not-done="late"]')).toBeNull();
  expect($('[data-wallet-recent] [data-activity-id="open"]')).toBeNull();
  expect($('[data-wallet-recent] [data-activity-id="late"]')!.textContent).toMatch(/expired/i);
});

describe('the last figure, kept for the day the box is away', () => {
  it('is kept per box, sats and time only, and not while a payment is open', async () => {
    await wallet();
    expect(lastSeen(SAMPLE_OWN_ID)?.sats).toBe(12_345);
    expect(lastSeen(OTHER)).toBeNull();
    // Two entries: the figure with its time, and which box it was read from last (for a start where the box has not said who it is).
    const keys = Object.keys(localStorage).filter((k) => k.includes('wallet-seen')).sort();
    expect(keys).toEqual(['bitsov.wallet-seen.last.v1', `bitsov.wallet-seen.v1.${SAMPLE_OWN_ID.toLowerCase()}`]);
    expect(localStorage.getItem(keys[0])).toBe(SAMPLE_OWN_ID.toLowerCase());
    expect(JSON.parse(localStorage.getItem(keys[1])!)).toEqual([12_345, expect.any(Number)]);
  });

  it('is kept only after the box has said, after that very read, that no payment is open', async () => {
    vi.useFakeTimers();
    // The app starts with an unfinished payment: the figure already lacks its money, and the budget has not been read.
    let answer: (msat: number) => void = () => {}, fail = false; const reads: number[] = [];
    await wallet((s) => {
      const budget = s.budgetStatus;
      s.budgetStatus = async () => { reads.push(1); if (fail) throw { code: 'node', message: 'down' }; const open = await new Promise<number>((r) => { answer = r; }); return { ...await budget(), unsettled_msat: open }; };
    });
    expect(reads.length).toBeGreaterThan(0);
    expect(lastSeen(SAMPLE_OWN_ID), 'not read is not nothing open').toBeNull();
    answer(505_000); await settle();
    expect(lastSeen(SAMPLE_OWN_ID), 'a payment is open').toBeNull();
    fail = true; await vi.advanceTimersByTimeAsync(25_000); await settle();
    expect(lastSeen(SAMPLE_OWN_ID), 'a read that failed says nothing').toBeNull();
    fail = false; await vi.advanceTimersByTimeAsync(4_000); answer(0); await settle();
    await vi.advanceTimersByTimeAsync(25_000); answer(0); await settle(); await vi.advanceTimersByTimeAsync(4_000); answer(0); await settle();
    expect(lastSeen(SAMPLE_OWN_ID)?.sats).toBe(12_345);
  });

  it('a start with the box away shows it with its time and nothing to send; without one the tab asks as before', async () => {
    vi.useFakeTimers(); phone();
    rememberSeen(SAMPLE_OWN_ID, { sats: 12_345, at: Date.now() - HOUR });
    const [box, setBox] = createSignal<string | null>(SAMPLE_OWN_ID);
    dispose = render(() => <StoredChats box={box()} onRetry={() => {}} onChangeBox={() => {}} />, document.body);
    $('[data-phone-tab="wallet"]')!.click(); await settle();
    const page = $('[data-phone-stored-wallet]')!;
    expect(page.querySelector('[data-wallet-spend-stored]')!.textContent).toMatch(/^12,345satsLast seen /);
    expect(page.textContent).not.toMatch(/now/);
    expect([...page.querySelectorAll<HTMLButtonElement>('[data-wallet-go]')].every((b) => b.disabled)).toBe(true);
    setBox(OTHER); await settle();
    expect(document.body.textContent).not.toContain('12,345');
    expect($('[data-phone-chats]')).not.toBeNull();
    $('[data-phone-tab="wallet"]')!.click(); await settle();
    expect($('[data-phone-stored-wallet]')).toBeNull();
    expect($('[data-sheet]')).not.toBeNull();
  });

  it('goes with the box, and a damaged one is no figure', () => {
    rememberSeen(SAMPLE_OWN_ID, { sats: 5, at: 1 }); rememberSeen(OTHER, { sats: 6, at: 1 });
    forgetSeen(SAMPLE_OWN_ID.toUpperCase());
    expect([lastSeen(SAMPLE_OWN_ID), lastSeen(OTHER)?.sats]).toEqual([null, 6]);
    rememberSeen(SAMPLE_OWN_ID, { sats: 5, at: 1 });
    forgetSeen();
    expect([lastSeen(SAMPLE_OWN_ID), lastSeen(OTHER)]).toEqual([null, null]);
    for (const bad of ['{', '5', '[1]', '[-1,2]', '["5",2]', '[1.5,2]']) { localStorage.setItem(`bitsov.wallet-seen.v1.${OTHER}`, bad); expect(lastSeen(OTHER), bad).toBeNull(); }
  });
});

it('the press that gives up for good does not look like the check beside it', () => {
  const css = readFileSync('src/styles.css', 'utf8');
  const rule = /\.phone-not-done-check button\[data-stop-retrying\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  expect(rule).toMatch(/background:\s*none/); expect(rule).toMatch(/color:\s*var\(--err\)/);
});
