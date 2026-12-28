import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ControlCenter } from '../src/control/Shell';
import { createRoot, createSignal } from 'solid-js';
import { createPaymentRecords, endAttempt, payerState, payingNow, PAYING_LONGEST_MS, POLL_MS, resetPaymentRecords, startAttempt } from '../src/control/paymentRecords';
import { requestFinal } from '../src/control/RequestCards';
import { UNPAID_CODES } from '../src/control/paymentOutcome';
import { PAY_INVOICE_CAPABILITY } from '../src/control/payOnce';
import { OWNER_DEVICE_APPROVAL } from '../src/control/ownerApproval';
import { sampleBolt11, sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import type { Source } from '../src/control/source';
import { lastLine } from '../src/control/trackPreview';
import type { Message, PaymentRecord } from '../src/control/types';
import { setLanguagePref } from '../src/i18n';
import { resetContactsForTests, setPetname } from '../src/control/petnames';

// The request cards in a chat, both ways. "Paid" comes only from the box's own record
// of that payment hash: never from a message, and never lost to a restart or the hour.

const A = 'a'.repeat(64);
const HASH = 'ab'.repeat(32);
const HOUR = 3_600_000;
const NOW = new Date(2026, 11, 22, 14, 0, 0).getTime();
const PAID_AT = new Date(2026, 11, 22, 14, 2, 0).getTime();
/** The real one, kept before any test takes the clock. */
const realTimeout = globalThis.setTimeout;
let mount: HTMLElement;
let dispose: (() => void) | undefined;
const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
const text = (sel: string) => ($(sel)?.textContent ?? '').replace(/\u202f|\u00a0/g, ' ');

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  localStorage.clear();
  resetPaymentRecords();
  resetContactsForTests();
  setPetname(A, 'Robin');
  setLanguagePref('en');
});
afterEach(() => { dispose?.(); dispose = undefined; mount?.remove(); vi.useRealTimers(); setLanguagePref('system'); });

const request = (hash = HASH, purpose: string | null = 'dinner', at = NOW) => sampleBolt11(400_000, purpose, hash, at);
const message = (id: string, plaintext: string, out: boolean): Message =>
  ({ id, kind: 0, sender: out ? SAMPLE_OWN_ID : A, recipient: out ? A : SAMPLE_OWN_ID, timestamp: NOW - 1000, plaintext, payment_amount_msat: 1000 } as Message);
const row = (payment_hash: string, state: PaymentRecord['state'], direction: PaymentRecord['direction'], at_ms: number | null = null): PaymentRecord =>
  ({ payment_hash, state, direction, amount_msat: direction ? 400_000 : null, at_ms });

/** A box whose payment record is `book`; everything else is the sample. */
function box(messages: Message[], book: Map<string, PaymentRecord>, extra: Partial<Source> = {}) {
  const source = sampleSource({ firstLiveMs: 1e9 });
  source.messages = async (_room, _before) => messages as never;
  const reads = vi.fn(async (list: string[]) => list.map((b) => {
    const hash = Object.fromEntries([HASH, 'cd'.repeat(32)].map((h) => [h, h]));
    const found = Object.keys(hash).find((h) => [request(h), ...known.filter(([, x]) => x === h).map(([t]) => t)].includes(b)) ?? HASH;
    return book.get(found) ?? row(found, 'none', null);
  }));
  source.paymentRecords = reads;
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 }) as never;
  Object.assign(source, extra);
  return { source, reads };
}
let known: [string, string][] = [];

async function open(source: Source, localOwner = false) {
  dispose?.();
  mount?.remove();
  mount = document.createElement('div');
  document.body.append(mount);
  dispose = render(() => <ControlCenter source={source} localOwner={localOwner} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)).not.toBeNull());
  $<HTMLButtonElement>(`[data-track="peer:${A}"]`)!.click();
}

describe('the request the owner made', () => {
  it('turns to Paid by itself, with the box\'s time, and stays so after a restart and after it expired', async () => {
    const book = new Map([[HASH, row(HASH, 'open', 'received')]]);
    const sent = [message('m1', request(), true)];
    const { source, reads } = box(sent, book);
    await open(source);
    await vi.waitFor(() => expect($('[data-own-request-open]')).not.toBeNull());
    expect(text('[data-own-request]')).toBe('Your payment request to Robin400 satsTest moneyFor: dinnerThe request cannot be withdrawn. It expires at 15:00.');
    expect(mount.textContent).not.toContain('lnbcrt');
    // Only the box's record moves it.
    book.set(HASH, row(HASH, 'settled', 'received', PAID_AT));
    await vi.advanceTimersByTimeAsync(POLL_MS + 100);
    await vi.waitFor(() => expect(text('[data-own-request-paid]')).toBe('Paid at 14:02. You received 400 sats.'));
    // Settled is final: not asked about again.
    const asked = reads.mock.calls.length;
    await vi.advanceTimersByTimeAsync(6 * POLL_MS);
    expect(reads).toHaveBeenCalledTimes(asked);
    // A new start two hours later, with a box that no longer answers.
    vi.setSystemTime(NOW + 2 * HOUR);
    const later = box(sent, new Map(), { paymentRecords: async () => { throw new Error('down'); } });
    await open(later.source);
    await vi.waitFor(() => expect(text('[data-own-request-paid]')).toBe('Paid at 14:02. You received 400 sats.'));
  });

  it.each([
    ['da', 'Anmodningen kan ikke trækkes tilbage. Den udløber kl. 15.00.', /^Anmodningen kan ikke trækkes tilbage\. Den udløber .+ kl\. 00\.30\.$/],
    ['en', 'The request cannot be withdrawn. It expires at 15:00.', /^The request cannot be withdrawn\. It expires .+ at 00:30\.$/],
  ] as const)('says that it cannot be withdrawn, and when it ends by the request itself (%s)', async (lang, today, other) => {
    setLanguagePref(lang);
    const { source } = box([message('m1', request(), true)], new Map([[HASH, row(HASH, 'open', 'received')]]));
    await open(source);
    await vi.waitFor(() => expect(text('[data-own-request-open]')).toBe(today));
    expect(mount.querySelectorAll('[data-own-request] button')).toHaveLength(0);
    // Past midnight the day is said too.
    expect(requestFinal(new Date(2026, 11, 23, 0, 30).getTime(), NOW)).toMatch(other);
  });

  it('was paid while the app was closed: the first read says so, even after it expired', async () => {
    vi.setSystemTime(NOW + 24 * HOUR + HOUR);
    const { source, reads } = box([message('m1', request(), true)], new Map([[HASH, row(HASH, 'settled', 'received', PAID_AT)]]));
    await open(source);
    await vi.waitFor(() => expect(text('[data-own-request-paid]')).toMatch(/^Paid Tue, Dec 22 at 14:02\. You received 400 sats\.$/));
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it('is asked about every ten seconds only while it can be paid, and never while the window is hidden', async () => {
    const { source, reads } = box([message('m1', request(), true)], new Map([[HASH, row(HASH, 'open', 'received')]]));
    await open(source);
    await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(3 * POLL_MS + 50);
    expect(reads).toHaveBeenCalledTimes(4);
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await vi.advanceTimersByTimeAsync(5 * POLL_MS);
    expect(reads).toHaveBeenCalledTimes(4);
    hidden.mockRestore();
    vi.setSystemTime(NOW + HOUR + 120_000);
    await vi.advanceTimersByTimeAsync(3 * POLL_MS);
    expect(reads.mock.calls.length).toBeLessThanOrEqual(5);
    await vi.waitFor(() => expect(text('[data-own-request] [data-request-expired]')).toBe('This request has expired.'));
  });

  it('says nothing about "paid" on the word of a contact, or for a payment that went the other way', async () => {
    const { source } = box([message('m1', request(), true), message('m2', 'Paid! 400 sats sent.', false)], new Map([[HASH, row(HASH, 'settled', 'sent', PAID_AT)]]));
    await open(source);
    await vi.waitFor(() => expect($('[data-own-request]')).not.toBeNull());
    await vi.advanceTimersByTimeAsync(POLL_MS + 100);
    expect($('[data-own-request-paid]')).toBeNull();
  });

  it('Send in chat sends it in one press at the message price, and one card stands for it', async () => {
    const { source } = box([], new Map());
    const send = vi.fn(async (recipient: string, isRoom: boolean) => ({ message_id: 'sent-1', recipient, is_room: isRoom, delivered: true, amount_msat: 2000, max_routing_fee_msat: 0, total_msat: 2000, sent_at_ms: Date.now() }));
    source.send = send as never;
    const budget = source.budgetStatus;
    source.budgetStatus = async () => ({ ...await budget(), autopay: { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, ceiling_msat: 500_000 }, rows: [{ target: A, room: false, limit_msat: 100_000, spent_msat: 0 }] }) as never;
    source.priceQuote = async () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 1, peer_stale: false, max_routing_fee_msat: 0 }) as never;
    await open(source);
    await vi.waitFor(() => expect($('[data-composer-mode="request"]') ?? $('[data-composer-plus]')).not.toBeNull());
    if (!$('[data-composer-mode="request"]')) $<HTMLButtonElement>('[data-composer-plus]')!.click();
    $<HTMLButtonElement>('[data-composer-mode="request"]')!.click();
    const type = (sel: string, value: string) => { const el = $<HTMLInputElement>(sel)!; el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); };
    type('[data-request-amount]', '400');
    type('[data-request-note]', 'dinner');
    $<HTMLButtonElement>('[data-send]')!.click();
    await vi.waitFor(() => expect($('[data-send-in-chat]')).not.toBeNull());
    expect(text('[data-send-in-chat]')).toBe('Send in chat · 2 sats');
    $<HTMLButtonElement>('[data-send-in-chat]')!.click();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect((send.mock.calls[0] as unknown[])[3]).toBe(2000);
    await vi.waitFor(() => expect($('[data-message] [data-own-request]')).not.toBeNull());
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-own-request]')).toHaveLength(1));
    expect(text('[data-message] [data-own-request]')).toContain('Your payment request to Robin400 sats');
    expect(mount.textContent).not.toContain('lnbcrt');
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('the request someone sent the owner', () => {
  const received = () => [message('r1', request(), false)];

  it('stays Paid after a restart and after it expired, from the box\'s record', async () => {
    vi.setSystemTime(NOW + 2 * HOUR);
    const { source } = box(received(), new Map([[HASH, row(HASH, 'settled', 'sent', PAID_AT)]]));
    await open(source);
    await vi.waitFor(() => expect(text('[data-request-paid]')).toBe('Paid at 14:02.'));
    expect($('[data-request-pay]')).toBeNull();
    expect(text('[data-message="r1"]')).not.toMatch(/expired|lnbcrt/);
  });

  it('says it is not settled, with a check and no Pay, while the box has it in flight', async () => {
    const { source } = box(received(), new Map([[HASH, row(HASH, 'open', 'sent')]]));
    await open(source);
    await vi.waitFor(() => expect(text('[data-request-unresolved]')).toBe('This payment is not settled yet. Do not pay again.'));
    expect($('[data-request-pay]')).toBeNull();
    expect($('[data-request-card] [data-spend-reconcile]')).not.toBeNull();
  });

  // The box writes its record just after a payment leaves: stopped in between, it has none of one it did send.
  it.each([['da', 'Boksen kan ikke se, om betalingen gik igennem. Spørg Robin, før du betaler igen.'], ['en', 'Your box cannot see if the payment went through. Ask Robin before you pay again.']] as const)(
    'an attempt saved, the box restarted, its list silent (%s): no Pay, not after a check, not after hours, not after it expired', async (lang, line) => {
      setLanguagePref(lang);
      startAttempt(SAMPLE_OWN_ID, HASH);
      const spendReconcile = vi.fn(async () => 'No pending spend.');
      const { source, reads } = box(received(), new Map(), { spendReconcile });
      await open(source);
      await vi.waitFor(() => expect($('[data-request-unresolved]')).not.toBeNull());
      expect($('[data-request-pay]')).toBeNull();
      // The app has nothing pending, and the box has no such payment: silence, not proof.
      vi.setSystemTime(NOW + 30 * 60_000);
      $<HTMLButtonElement>('[data-request-card] [data-spend-reconcile]')!.click();
      await vi.waitFor(() => expect(spendReconcile).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(POLL_MS + 100);
      expect(reads.mock.calls.length).toBeGreaterThan(1);
      expect($('[data-request-unresolved]')).not.toBeNull();
      expect($('[data-request-pay]')).toBeNull();
      // Expired, and in a new start: still not "expired, ask for a new one", which would invite a second payment.
      vi.setSystemTime(NOW + 26 * HOUR);
      await open(box(received(), new Map(), { spendReconcile }).source);
      await vi.waitFor(() => expect(text('[data-request-untold]')).toBe(line));
      expect($('[data-request-expired]')).toBeNull();
      expect($('[data-request-pay]')).toBeNull();
      expect($('[data-request-card] [data-spend-reconcile]')).not.toBeNull();
    });

  it.each(['payment_already_made', 'payment_invoice_used', 'payment_unresolved', 'payment_records_unreadable'])('is not offered for payment again after the box refuses it as %s, also after a restart', async (reason) => {
    const pay = vi.fn(async () => { throw { code: 'pay_refused', reason, message: 'Nothing was sent now.' }; });
    const { source } = box(received(), new Map(), { pay: pay as never });
    await open(source);
    await vi.waitFor(() => expect($('[data-request-pay]')).not.toBeNull());
    $<HTMLButtonElement>('[data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-pay-confirm]')).not.toBeNull());
    $<HTMLButtonElement>('[data-pay-confirm]')!.click();
    await vi.waitFor(() => expect($('[data-request-unresolved]')).not.toBeNull());
    expect(mount.textContent).toContain('Nothing was sent now.');
    expect(pay).toHaveBeenCalledTimes(1);
    expect($('[data-request-pay]')).toBeNull();
    await open(source);
    await vi.waitFor(() => expect($('[data-request-unresolved]')).not.toBeNull());
    expect($('[data-request-pay]')).toBeNull();
  });

  it('an unknown result keeps Pay away, also after a restart', async () => {
    const pay = vi.fn(async () => { throw { code: 'spend_unknown', message: 'Outcome unknown; another spend is blocked until reconciled. The node did not return a complete response.' }; });
    const { source } = box(received(), new Map(), { pay: pay as never });
    await open(source);
    await vi.waitFor(() => expect($('[data-request-pay]')).not.toBeNull());
    $<HTMLButtonElement>('[data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-pay-confirm]')).not.toBeNull());
    $<HTMLButtonElement>('[data-pay-confirm]')!.click();
    await vi.waitFor(() => expect($('[data-request-unresolved]')).not.toBeNull());
    await open(box(received(), new Map()).source);
    await vi.waitFor(() => expect($('[data-request-unresolved]')).not.toBeNull());
    expect($('[data-request-pay]')).toBeNull();
    expect(pay).toHaveBeenCalledTimes(1);
  });

  it('paid from another window: pressing Pay asks the box first, and no review opens', async () => {
    const book = new Map<string, PaymentRecord>();
    const { source } = box(received(), book);
    const pay = vi.spyOn(source, 'pay');
    await open(source);
    await vi.waitFor(() => expect($('[data-request-pay]')).not.toBeNull());
    book.set(HASH, row(HASH, 'settled', 'sent', PAID_AT));
    $<HTMLButtonElement>('[data-request-pay]')!.click();
    await vi.waitFor(() => expect(text('[data-request-paid]')).toBe('Paid at 14:02.'));
    expect($('[data-pay-review]')).toBeNull();
    expect(pay).not.toHaveBeenCalled();
  });

  // The review is open here when another window's payment leaves: this one is refused, and proves only that.
  it.each(['grant_refused', 'spend_locked', 'budget_exhausted', 'not_dispatched'])('another window\'s payment in flight outlives a refusal here: %s', async (code) => {
    const book = new Map<string, PaymentRecord>();
    const pay = vi.fn(async () => { throw { code, message: 'Refused. Nothing was sent.' }; });
    const { source } = box(received(), book, { pay: pay as never });
    await open(source);
    await vi.waitFor(() => expect($('[data-request-pay]')).not.toBeNull());
    $<HTMLButtonElement>('[data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-pay-confirm]')).not.toBeNull());
    startAttempt(SAMPLE_OWN_ID, HASH, 'the-other-window');
    $<HTMLButtonElement>('[data-pay-confirm]')!.click();
    await vi.waitFor(() => expect(pay).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(POLL_MS + 100);
    expect($('[data-request-unresolved]')).not.toBeNull();
    expect($('[data-request-pay]')).toBeNull();
    // The box's record decides it.
    book.set(HASH, row(HASH, 'settled', 'sent', PAID_AT));
    await vi.advanceTimersByTimeAsync(POLL_MS + 100);
    await vi.waitFor(() => expect(text('[data-request-paid]')).toBe('Paid at 14:02.'));
  });

  it('a refusal with no other attempt leaves Pay as it was', async () => {
    const pay = vi.fn(async () => { throw { code: 'grant_refused', message: 'Refused. Nothing was sent.' }; });
    await open(box(received(), new Map(), { pay: pay as never }).source);
    await vi.waitFor(() => expect($('[data-request-pay]')).not.toBeNull());
    $<HTMLButtonElement>('[data-request-pay]')!.click();
    await vi.waitFor(() => expect($('[data-pay-confirm]')).not.toBeNull());
    $<HTMLButtonElement>('[data-pay-confirm]')!.click();
    await vi.waitFor(() => expect(pay).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect($('[data-request-pay]')).not.toBeNull());
  });

  it('expired and unpaid says so in plain words, in Danish too, with no Pay and no invoice text', async () => {
    setLanguagePref('da');
    vi.setSystemTime(NOW + 2 * HOUR);
    const { source, reads } = box(received(), new Map());
    await open(source);
    await vi.waitFor(() => expect(text('[data-request-expired]')).toBe('Anmodningen er udløbet. Bed Robin om en ny.'));
    expect($('[data-request-pay]')).toBeNull();
    expect(mount.textContent).not.toContain('lnbcrt');
    // Expired unpaid is not asked about again, not even by the next start.
    await open(box(received(), new Map(), { paymentRecords: reads }).source);
    await vi.waitFor(() => expect($('[data-request-card]')).not.toBeNull());
    await vi.advanceTimersByTimeAsync(2 * POLL_MS);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(text('[data-request-expired]')).toBe('Anmodningen er udløbet. Bed Robin om en ny.');
  });

  it('a box that does not answer never reads as unpaid: ask again, no Pay', async () => {
    const answers: PaymentRecord[][] = [];
    const { source } = box(received(), new Map(), { paymentRecords: (async () => answers.shift() ?? Promise.reject('down')) as never });
    await open(source);
    await vi.waitFor(() => expect(text('[data-request-unread]')).toBe('Your box did not say if this is paid.'));
    expect($('[data-request-pay]')).toBeNull();
    answers.push([row(HASH, 'none', null)]);
    $<HTMLButtonElement>('[data-request-ask]')!.click();
    await vi.waitFor(() => expect($('[data-request-pay]')).not.toBeNull());
  });

  it('an answer for another hash is no answer', async () => {
    const { source } = box(received(), new Map(), { paymentRecords: async () => [row('ee'.repeat(32), 'settled', 'sent', PAID_AT)] });
    await open(source);
    await vi.waitFor(() => expect($('[data-request-unread]')).not.toBeNull());
    expect($('[data-request-paid]')).toBeNull();
  });
});

describe('attempts and reads', () => {
  const hashOf = (n: number) => n.toString(16).padStart(64, '0');
  /** The record module alone, as one window. */
  function window_(requests: { hash: string; own?: boolean }[], read: (hash: string) => PaymentRecord) {
    const [checked, setChecked] = createSignal<object | null>(null);
    const reads: string[][] = [];
    const made = createRoot((end) => ({ end, records: createPaymentRecords({
      box: () => SAMPLE_OWN_ID,
      requests: () => requests.map(({ hash, own }) => ({ bolt11: hash, hash, own: own === true, expiresAtMs: NOW + HOUR })),
      read: async (list) => { reads.push(list); return list.map(read); },
      live: () => true, checked,
    }) }));
    dispose = made.end;
    return { records: made.records, reads, check: async () => { setChecked({}); await vi.advanceTimersByTimeAsync(10); } };
  }

  // Each press counts: two presses on one request keep the calm line until the second answer;
  // an answer that never comes ends it after the host's own limit, with room.
  it('two presses on one request: the line stays until both answers, and a hung one ends by itself', async () => {
    // The limit is checked to the millisecond, so the clock moves only when told to.
    vi.useFakeTimers({ now: NOW });
    const { records } = window_([{ hash: HASH }], (h) => row(h, 'none', null));
    const first = payingNow(SAMPLE_OWN_ID, HASH);
    const second = payingNow(SAMPLE_OWN_ID, HASH);
    expect(records.paying!(HASH)).toBe(true);
    first();
    first();
    expect(records.paying!(HASH)).toBe(true);
    second();
    expect(records.paying!(HASH)).toBe(false);
    payingNow(SAMPLE_OWN_ID, HASH);
    expect(records.paying!(HASH)).toBe(true);
    await vi.advanceTimersByTimeAsync(PAYING_LONGEST_MS - 1);
    // A busy machine: real time passes here, and moves nothing.
    await new Promise((r) => { realTimeout(r, 80); });
    expect(records.paying!(HASH)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(records.paying!(HASH)).toBe(false);
  });

  it('no unpaid answer of a second attempt takes the first one away', () => {
    expect(UNPAID_CODES.length).toBeGreaterThan(40);
    const { records } = window_([{ hash: HASH }], (h) => row(h, 'none', null));
    startAttempt(SAMPLE_OWN_ID, HASH, 'first');
    for (const code of UNPAID_CODES) {
      endAttempt(SAMPLE_OWN_ID, HASH, startAttempt(SAMPLE_OWN_ID, HASH), 'not_paid');
      expect(records.tried(HASH), code).toBe(true);
    }
    // An answer for an attempt this request never had changes nothing.
    endAttempt(SAMPLE_OWN_ID, HASH, 'someone-else', 'not_paid');
    expect(records.tried(HASH)).toBe(true);
    endAttempt(SAMPLE_OWN_ID, HASH, 'first', 'not_paid');
    expect(records.tried(HASH)).toBe(false);
  });

  it('a settled answer keeps the mark until the box\'s record says paid: another window never sees neither', async () => {
    let state: PaymentRecord = row(HASH, 'none', null);
    const { records } = window_([{ hash: HASH }], () => state);
    endAttempt(SAMPLE_OWN_ID, HASH, startAttempt(SAMPLE_OWN_ID, HASH), 'open');
    await records.refresh();
    expect(records.tried(HASH)).toBe(true);
    state = row(HASH, 'settled', 'sent', PAID_AT);
    await records.refresh(HASH);
    expect([records.tried(HASH), records.settled(HASH)?.at]).toEqual([false, PAID_AT]);
  });

  const T = NOW - 60_000;
  const none = (h: string) => row(h, 'none', null);
  const failedAt = (at: number | null) => (h: string) => row(h, 'failed', 'sent', at);
  it.each<[string, ((h: string) => PaymentRecord) | null, (h: string) => PaymentRecord, boolean]>([
    ['nothing before, a failure since', none, failedAt(NOW + 1000), false],
    ['nothing before, a failure older than the attempt', none, failedAt(T), true],
    ['nothing before, a failure in the attempt\'s own second, which the box dates in whole seconds', none, failedAt(NOW), false],
    ['an older failure in the attempt\'s own second, still the same one', failedAt(NOW), failedAt(NOW), true],
    ['nothing before, a failure without a time', none, failedAt(null), true],
    ['an older failure, a newer one since', failedAt(T), failedAt(NOW + 1000), false],
    ['the same older failure', failedAt(T), failedAt(T), true],
    ['an older failure, one without a time', failedAt(T), failedAt(null), true],
    ['not known before', null, failedAt(NOW + 1000), true],
    ['nothing before, nothing since', none, none, true],
    ['nothing before, no answer since', none, (h) => row(h, 'unread', null), true],
    ['nothing before, payments may not be read', none, (h) => row(h, 'hidden', null), true],
    ['nothing before, a failed request of one\'s own', none, (h) => row(h, 'failed', 'received', NOW + 1000), true],
  ])('an attempt with %s', async (_name, before, since, kept) => {
    vi.setSystemTime(NOW + 400);
    let answer = before ?? ((h: string) => row(h, 'unread', null));
    const { records, check } = window_([{ hash: HASH }], (h) => answer(h));
    await records.refresh();
    startAttempt(SAMPLE_OWN_ID, HASH);
    answer = since;
    await records.refresh();
    await check();
    expect(records.tried(HASH)).toBe(kept);
  });

  // The box's clock, not this computer's, says whether a failure came after the attempt began.
  const MIN = 60_000;
  it.each<[string, number, number, boolean]>([
    ['five minutes behind the box: a failure older than the attempt (box time) never ends it', -5 * MIN, NOW + 2 * MIN, true],
    ['five minutes behind the box: a failure after the attempt ends it', -5 * MIN, NOW + 6 * MIN, false],
    ['five minutes ahead of the box: a failure older than the attempt (box time) never ends it', 5 * MIN, NOW - 7 * MIN, true],
    ['five minutes ahead of the box: its own failure ends it', 5 * MIN, NOW - 4 * MIN, false],
  ])('this computer %s', async (_name, computerAhead, failedAtBox, kept) => {
    const boxNow = () => Date.now() - computerAhead;
    let answer = (h: string): PaymentRecord => ({ ...row(h, 'none', null), box_now_ms: boxNow() });
    const { records, check } = window_([{ hash: HASH }], (h) => answer(h));
    // The last read before the attempt, ten minutes earlier: nothing at the box.
    vi.setSystemTime(NOW - 10 * MIN);
    await records.refresh();
    vi.setSystemTime(NOW);
    startAttempt(SAMPLE_OWN_ID, HASH);
    answer = (h) => ({ ...row(h, 'failed', 'sent', failedAtBox), box_now_ms: boxNow() });
    await records.refresh();
    await check();
    expect(records.tried(HASH)).toBe(kept);
  });

  // The box dates its records in whole seconds, by its own clock: a failure in the
  // attempt's own box second ends it; the same older one in that second never does.
  it.each<[string, number, boolean, boolean]>([
    ['five minutes behind the box, a failure in the attempt\'s own box second', -5 * MIN, false, false],
    ['five minutes behind the box, the same older failure in that second', -5 * MIN, true, true],
    ['five minutes ahead of the box, a failure in the attempt\'s own box second', 5 * MIN, false, false],
    ['five minutes ahead of the box, the same older failure in that second', 5 * MIN, true, true],
  ])('this computer %s', async (_name, computerAhead, failedBefore, kept) => {
    vi.setSystemTime(NOW + 400);
    const boxNow = () => Date.now() - computerAhead;
    const second = NOW - computerAhead;
    const failed = (h: string): PaymentRecord => ({ ...row(h, 'failed', 'sent', second), box_now_ms: boxNow() });
    let answer = failedBefore ? failed : (h: string): PaymentRecord => ({ ...row(h, 'none', null), box_now_ms: boxNow() });
    const { records, check } = window_([{ hash: HASH }], (h) => answer(h));
    await records.refresh();
    startAttempt(SAMPLE_OWN_ID, HASH);
    answer = failed;
    await records.refresh();
    await check();
    expect(records.tried(HASH)).toBe(kept);
  });

  it('the attempt keeps the box\'s start across a restart', async () => {
    const answer = (h: string): PaymentRecord => ({ ...row(h, 'none', null), box_now_ms: Date.now() + 5 * MIN });
    const { records } = window_([{ hash: HASH }], answer);
    await records.refresh();
    startAttempt(SAMPLE_OWN_ID, HASH, 'kept');
    const saved = JSON.parse(localStorage.getItem('bitsov.payment-records.v1') ?? '{}');
    const attempt = Object.values(saved as Record<string, { tried: Record<string, Record<string, { at: number; boxAt?: number }>> }>)[0].tried[HASH].kept;
    expect(attempt.boxAt! - attempt.at).toBe(5 * MIN);
  });

  it('two windows, the first fails, the second is in flight: that failure is not the second one\'s', async () => {
    let answer: (h: string) => PaymentRecord = none;
    const { records, check } = window_([{ hash: HASH }], (h) => answer(h));
    await records.refresh();
    const first = startAttempt(SAMPLE_OWN_ID, HASH);
    startAttempt(SAMPLE_OWN_ID, HASH, 'second');
    // Written after both began: newer than the second attempt, and still the first one's.
    answer = failedAt(NOW + 1000);
    await records.refresh();
    expect(records.tried(HASH)).toBe(true);
    endAttempt(SAMPLE_OWN_ID, HASH, first, 'not_paid');
    await records.refresh();
    await check();
    expect(records.tried(HASH)).toBe(true);
    // Its own answer, or "paid" at the box, ends it.
    endAttempt(SAMPLE_OWN_ID, HASH, 'second', 'not_paid');
    expect(records.tried(HASH)).toBe(false);
  });

  it('an attempt right after a failure that was not read yet is not ended by that failure', async () => {
    let answer: (h: string) => PaymentRecord = none;
    const { records } = window_([{ hash: HASH }], (h) => answer(h));
    await records.refresh();
    endAttempt(SAMPLE_OWN_ID, HASH, startAttempt(SAMPLE_OWN_ID, HASH), 'not_paid');
    // Also where the box's clock is ahead of this device's.
    answer = failedAt(NOW + 5000);
    startAttempt(SAMPLE_OWN_ID, HASH);
    await records.refresh();
    expect(records.tried(HASH)).toBe(true);
  });

  it('a new attempt opens a request that was closed unpaid', async () => {
    vi.setSystemTime(NOW + 2 * HOUR);
    const { records, reads } = window_([{ hash: HASH }], (h) => row(h, 'none', null));
    await records.refresh();
    const before = reads.length;
    await records.refresh();
    expect(reads).toHaveLength(before);
    startAttempt(SAMPLE_OWN_ID, HASH);
    await records.refresh();
    expect(reads.length).toBeGreaterThan(before);
  });

  it('answers every card in a chat with more requests than one read takes, newest first', async () => {
    const all = Array.from({ length: 120 }, (_, i) => ({ hash: hashOf(i) }));
    const { records, reads } = window_(all, (h) => row(h, 'none', null));
    await records.refresh();
    expect(all.every(({ hash }) => records.record(hash)?.state === 'none')).toBe(true);
    expect(reads.slice(0, 3).map((r) => r.length)).toEqual([50, 50, 20]);
    expect(reads[0][0]).toBe(hashOf(119));
    // Pay asks for that one only.
    const before = reads.length;
    await records.refresh(hashOf(3));
    expect(reads.slice(before)).toEqual([[hashOf(3)]]);
  });

  // The device keeps the newest 300 settled ones: an older one is settled all the same.
  it.each([[true, 'received', '[data-own-request-paid]', 'Paid at 08:00. You received 400 sats.'], [false, 'sent', '[data-request-paid]', 'Paid at 08:00.']] as const)(
    'an old request the box says is settled is paid, however many newer ones are kept (own: %s)', async (own, direction, line, words) => {
      const early = new Date(2026, 11, 22, 8, 0, 0).getTime();
      const { records } = window_(Array.from({ length: 300 }, (_, i) => ({ hash: hashOf(i) })), (h) => row(h, 'settled', 'received', NOW));
      await records.refresh();
      expect(records.settled(hashOf(0))).not.toBeNull();
      dispose!();
      const { source, reads } = box([message('old', request(HASH, 'dinner', NOW - 6 * HOUR), own)], new Map([[HASH, row(HASH, 'settled', direction, early)]]));
      await open(source);
      await vi.waitFor(() => expect(text(line)).toBe(words));
      expect($('[data-request-expired]')).toBeNull();
      // Settled is settled: not asked for again while this chat is open.
      const asked = reads.mock.calls.length;
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(3 * POLL_MS);
      expect(reads).toHaveBeenCalledTimes(asked);
    });

  it('the repeated read asks only for what can change by itself', async () => {
    const { reads } = window_([...Array.from({ length: 60 }, (_, i) => ({ hash: hashOf(i) })), { hash: HASH, own: true }], (h) => row(h, 'none', null));
    await vi.advanceTimersByTimeAsync(100);
    const before = reads.length;
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(reads.slice(before)).toEqual([[HASH]]);
  });
});

describe('what a card may say', () => {
  const none = row(HASH, 'none', null);
  it.each([
    ['settled at the box', { settled: { direction: 'sent' as const, msat: 1, at: 1 } }, 'settled'],
    ['received, not sent', { settled: { direction: 'received' as const, msat: 1, at: 1 }, record: none }, 'payable'],
    ['not read yet', {}, 'checking'],
    ['not read yet and expired', { expired: true }, 'checking'],
    ['no payment', { record: none }, 'payable'],
    ['no payment, expired', { record: none, expired: true }, 'expired'],
    ['in flight, expired', { record: row(HASH, 'open', 'sent'), expired: true }, 'unresolved'],
    ['failed for good', { record: row(HASH, 'failed', 'sent') }, 'payable'],
    ['an earlier one failed, a later try has no answer', { record: row(HASH, 'failed', 'sent'), tried: true }, 'unresolved'],
    ['tried, box has none', { record: none, tried: true }, 'unresolved'],
    ['this session is waiting', { record: none, session: 'pending' }, 'unresolved'],
    ['this session failed', { record: none, session: 'failed' }, 'payable'],
    ['box silent', { record: row(HASH, 'unread', null) }, 'unread'],
    ['this session may not read payments', { record: row(HASH, 'hidden', null) }, 'payable'],
    ['tried, box silent, expired', { record: none, tried: true, expired: true }, 'untold'],
    ['tried, in flight, expired', { record: row(HASH, 'open', 'sent'), tried: true, expired: true }, 'unresolved'],
    ['tried, no answer, expired', { record: row(HASH, 'unread', null), tried: true, expired: true }, 'unresolved'],
    ['tried where payments cannot be read', { record: row(HASH, 'hidden', null), tried: true }, 'unresolved'],
  ])('%s', (_name, given, state) => {
    expect(payerState({ settled: null, record: undefined, tried: false, session: undefined, expired: false, ...given })).toBe(state);
  });
  // A box that pays by one approval takes each request once (409 `payment_invoice_used`), also after
  // a payment that failed for good: its wallet's own record says which ones those are.
  it.each([
    ['failed for good', { record: row(HASH, 'failed', 'sent') }, 'used'],
    ['failed for good, this session too', { record: row(HASH, 'failed', 'sent'), session: 'failed' }, 'used'],
    ['failed, and expired', { record: row(HASH, 'failed', 'sent'), expired: true }, 'expired'],
    ['never at the wallet, though this session failed', { record: none, session: 'failed' }, 'payable'],
    ['a failure of an own request', { record: row(HASH, 'failed', 'received') }, 'payable'],
    ['an earlier one failed, a later try has no answer', { record: row(HASH, 'failed', 'sent'), tried: true }, 'unresolved'],
    ['no payment', { record: none }, 'payable'],
    ['this session may not read payments', { record: row(HASH, 'hidden', null) }, 'payable'],
  ])('on a box that takes each request once: %s', (_name, given, state) => {
    expect(payerState({ settled: null, tried: false, session: undefined, expired: false, onceOnly: true, ...given })).toBe(state);
  });

  it.each([
    ['en', 'The payment did not go through, and nothing was paid. Ask Robin for a new request.'],
    ['da', 'Betalingen gik ikke igennem, og intet blev betalt. Bed Robin om en ny anmodning.'],
  ] as const)('a failed payment on this Mac\'s own box asks for a new request, with no Pay (%s)', async (lang, words) => {
    setLanguagePref(lang);
    const caps = { nodeOverview: async () => ({ ...(await sampleSource({ firstLiveMs: 1e9 }).nodeOverview()), capabilities: [OWNER_DEVICE_APPROVAL, PAY_INVOICE_CAPABILITY] }) };
    const failed = () => new Map([[HASH, row(HASH, 'failed', 'sent', NOW - HOUR)]]);
    const request = () => [message('m1', sampleBolt11(400_000, 'dinner', HASH, NOW), false)];
    await open(box(request(), failed(), caps).source, true);
    await vi.waitFor(() => expect(text('[data-request-used]')).toBe(words));
    expect($('[data-request-pay]')).toBeNull();
    // Another box, or a phone: Pay as before.
    await open(box(request(), failed(), caps).source);
    await vi.waitFor(() => expect($('[data-request-pay]')).not.toBeNull());
    expect($('[data-request-used]')).toBeNull();
  });

  // What a payment really cost, as the box's wallet has it: kept with "paid" on this device, so a
  // new start says it too. The figure is the box's or it is not said: never the allowance.
  it.each([
    ['en', 1000, 'Paid at 14:02. 400 sats. Network fee: 1 sat.'],
    ['en', 1003, 'Paid at 14:02. 400 sats. Network fee: about 2 sats.'],
    ['en', 0, 'Paid at 14:02. 400 sats. Network fee: 0 sats.'],
    ['da', 1003, 'Betalt kl. 14.02. 400 sats. Netværksgebyr: ca. 2 sats.'],
    ['en', undefined, 'Paid at 14:02.'],
  ] as const)('a paid card says the amount and the fee really paid, when the box gives it (%s, %s)', async (lang, fee, words) => {
    setLanguagePref(lang);
    const sent = [message('m1', request(), false)];
    const paid = { ...row(HASH, 'settled', 'sent', PAID_AT), ...(fee === undefined ? {} : { fee_paid_msat: fee }) };
    await open(box(sent, new Map([[HASH, paid]])).source);
    await vi.waitFor(() => expect(text('[data-request-paid]')).toBe(words));
    await open(box(sent, new Map(), { paymentRecords: async () => { throw new Error('down'); } }).source);
    await vi.waitFor(() => expect(text('[data-request-paid]')).toBe(words));
  });

  it('the chat list names a request, never its text or amount', () => {
    expect(lastLine([message('m', request(), true)])!.text).toBe('Payment request');
  });
});
