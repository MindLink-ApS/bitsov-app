import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPaymentRecords, endAttempt, HELD_AT_MOST_MS, heldPayment, heldText, heldUntilMs, heldWhen, noteAttemptFrom, resetPaymentRecords, startAttempt, type PaymentRecords } from '../src/control/paymentRecords';
import { PAY_REFUSAL_REASONS } from '../src/control/payOnce';
import { provenUnpaid } from '../src/control/paymentOutcome';
import { hostText } from '../src/control/hostCopy';
import { RequestCard } from '../src/control/RequestCards';
import { heldRefusalText, paymentRefusalLine } from '../src/control/Shell';
import { setLanguagePref } from '../src/i18n';

// After a payment with an unknown result, the box pays no other request until it
// knows, or until it gives up on one its wallet never knew: the invoice's own
// expiry plus 2016 blocks of ten minutes, by the box's clock.

const BOX = 'b'.repeat(66);
const HASH = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);
const NOW = new Date(2026, 11, 22, 14, 0, 0).getTime();
const EXPIRES = NOW + 3_600_000;
const flat = (s: string) => s.replace(/\u202f|\u00a0/g, ' ');

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  localStorage.clear();
  resetPaymentRecords();
  setLanguagePref('en');
});
afterEach(() => { vi.useRealTimers(); setLanguagePref('system'); });

describe('when the box can stop waiting', () => {
  it('the node’s own figure: 2016 blocks of ten minutes, 14 days', () => {
    expect(HELD_AT_MOST_MS).toBe(2016 * 600 * 1000);
    expect(HELD_AT_MOST_MS).toBe(14 * 86_400_000);
  });

  it('from the invoice’s own expiry, past the box’s second, in this computer’s time', () => {
    expect(heldUntilMs(EXPIRES, 0)).toBe(EXPIRES + HELD_AT_MOST_MS + 1000);
    // The box runs five minutes ahead: it gets there five minutes sooner here.
    expect(heldUntilMs(EXPIRES, 300_000)).toBe(EXPIRES + HELD_AT_MOST_MS + 1000 - 300_000);
    expect(heldUntilMs(EXPIRES, -300_000)).toBe(EXPIRES + HELD_AT_MOST_MS + 1000 + 300_000);
  });

  it('no date without the box’s clock or the invoice’s expiry', () => {
    expect(heldUntilMs(EXPIRES, null)).toBeNull();
    expect(heldUntilMs(null, 0)).toBeNull();
    expect(heldUntilMs(Number.NaN, 0)).toBeNull();
  });
});

describe('the words', () => {
  it.each([
    ['en', 'Your Mac doesn’t know whether the payment of 400 sats went through. For safety you can’t pay other requests until your box knows, or until it stops waiting, at the earliest ', 'Messages and calls still work.'],
    ['da', 'Din Mac ved ikke, om betalingen på 400 sats gik igennem. Af sikkerhedsgrunde kan du ikke betale andre regninger, før din boks ved det, eller til den holder op med at vente, tidligst ', 'Beskeder og opkald virker stadig.'],
  ] as const)('a known date (%s)', (lang, start, end) => {
    setLanguagePref(lang);
    const s = flat(heldText(400_000, EXPIRES + HELD_AT_MOST_MS, false));
    expect(s.startsWith(start)).toBe(true);
    expect(s.endsWith(end)).toBe(true);
    expect(s).toMatch(/(january|januar)/i);
  });

  it.each([
    ['en', 'Your Mac doesn’t know whether the payment of 400 sats went through. For safety you can’t pay other requests until your box knows. Messages and calls still work.'],
    ['da', 'Din Mac ved ikke, om betalingen på 400 sats gik igennem. Af sikkerhedsgrunde kan du ikke betale andre regninger, før din boks ved det. Beskeder og opkald virker stadig.'],
  ] as const)('no date when it cannot be worked out (%s)', (lang, words) => {
    setLanguagePref(lang);
    expect(flat(heldText(400_000, null, false))).toBe(words);
  });

  it.each([
    ['en', 'An earlier payment isn’t resolved yet: your Mac doesn’t know whether it went through. For safety you can’t pay other requests until your box knows. Messages and calls still work.'],
    ['da', 'En tidligere betaling er ikke afklaret endnu: din Mac ved ikke, om den gik igennem. Af sikkerhedsgrunde kan du ikke betale andre regninger, før din boks ved det. Beskeder og opkald virker stadig.'],
  ] as const)('a box that names no time for it (unknown_from null): not resolved yet, no date (%s)', (lang, words) => {
    setLanguagePref(lang);
    // The box answered payment_unresolved with unknown_from and open_op_id null; nothing of it was made here.
    const text = flat(heldRefusalText(BOX, HASH, {}));
    expect(text).toBe(words);
    expect(text).not.toMatch(/\d/);
  });

  it.each([
    ['en', 'Your Mac doesn’t know whether the payment of 400 sats went through. For safety you can’t pay other requests until your box knows. Until then, messages and new calls from this Mac wait too. The app asks your box again by itself.'],
    ['da', 'Din Mac ved ikke, om betalingen på 400 sats gik igennem. Af sikkerhedsgrunde kan du ikke betale andre regninger, før din boks ved det. Imens venter også beskeder og nye opkald fra denne Mac. Appen spørger boksen igen af sig selv.'],
  ] as const)('this Mac’s own record still open: messages and new calls wait too, never “still work” (%s)', (lang, words) => {
    setLanguagePref(lang);
    const text = flat(heldText(400_000, null, true));
    expect(text).toBe(words);
    expect(text).not.toMatch(/still work|virker stadig/);
  });

  it('no amount known: an earlier payment', () => {
    expect(flat(heldText(null, null, false))).toBe('An earlier payment isn’t resolved yet: your Mac doesn’t know whether it went through. For safety you can’t pay other requests until your box knows. Messages and calls still work.');
  });
});

describe('which payment holds the others', () => {
  it('the one attempt here without an answer, with its amount and expiry', () => {
    expect(heldPayment(BOX)).toBeNull();
    startAttempt(BOX, HASH, 'one', { msat: 400_000, expiresAtMs: EXPIRES });
    expect(heldPayment(BOX)).toEqual({ hash: HASH, msat: 400_000, expiresAtMs: EXPIRES });
    // Not the request just refused.
    expect(heldPayment(BOX, HASH)).toBeNull();
  });

  it('cleared early: its own answer, or the box’s final word, frees it before the date', () => {
    startAttempt(BOX, HASH, 'one', { msat: 400_000, expiresAtMs: EXPIRES });
    endAttempt(BOX, HASH, 'one', 'not_paid');
    expect(heldPayment(BOX)).toBeNull();
    startAttempt(BOX, HASH, 'two', { msat: 400_000, expiresAtMs: EXPIRES });
    endAttempt(BOX, HASH, 'two', 'unknown');
    expect(heldPayment(BOX)).toBeNull();
  });

  it('two open here: the app cannot tell which, so it names none', () => {
    startAttempt(BOX, HASH, 'one', { msat: 400_000, expiresAtMs: EXPIRES });
    startAttempt(BOX, OTHER, 'two', { msat: 500_000, expiresAtMs: EXPIRES });
    expect(heldPayment(BOX)).toBeNull();
  });

  it('the refused card says it, with the held one’s amount; no date without the box’s clock', () => {
    startAttempt(BOX, HASH, 'one', { msat: 400_000, expiresAtMs: EXPIRES });
    expect(flat(heldRefusalText(BOX, OTHER, {}))).toBe('Your Mac doesn’t know whether the payment of 400 sats went through. For safety you can’t pay other requests until your box knows. Messages and calls still work.');
    expect(flat(heldRefusalText(BOX, HASH, {}))).toContain('An earlier payment isn’t resolved yet');
  });
});

describe('the unknown card', () => {
  const inv = { bolt11: 'lnbc', payment_hash: HASH, amount_msat: 400_000, expires_at_ms: EXPIRES, description: 'dinner', payee: 'p' } as never;
  const records = (o: { tried: boolean; offset: number | null }): PaymentRecords => ({
    settled: () => null, tried: () => o.tried, unknown: () => false, record: () => undefined, refresh: async () => {},
    boxNow: (now) => now + (o.offset ?? 0), boxOffset: () => o.offset,
  });
  function card(r: PaymentRecords, holdsOthers: boolean) {
    const mount = document.createElement('div');
    const dispose = render(() => <RequestCard inv={inv} name="Robin" now={NOW} blocked={false} records={r} payee={<span />} holdsOthers={holdsOthers} onPay={() => {}} />, mount);
    return { held: () => mount.querySelector('[data-request-held]')?.textContent ?? null, dispose };
  }

  it('says it under the card with the date when the box’s clock is known', () => {
    const c = card(records({ tried: true, offset: 0 }), true);
    expect(flat(c.held()!)).toContain('the payment of 400 sats');
    expect(flat(c.held()!)).toContain('until it stops waiting, at the earliest');
    c.dispose();
  });

  it('without the box’s clock: no date', () => {
    const c = card(records({ tried: true, offset: null }), true);
    expect(flat(c.held()!)).not.toContain('stops waiting');
    c.dispose();
  });

  it('only where the box holds others back for it, and not once it is answered', () => {
    let c = card(records({ tried: true, offset: 0 }), false);
    expect(c.held()).toBeNull();
    c.dispose();
    c = card(records({ tried: false, offset: 0 }), true);
    expect(c.held()).toBeNull();
    c.dispose();
  });
});

describe('how much may have left', () => {
  const inv = { bolt11: 'lnbc', payment_hash: HASH, amount_msat: 400_000, expires_at_ms: EXPIRES, description: 'dinner', payee: 'p' } as never;
  /** The card on the saved attempts themselves, as after a new start. */
  function card(o: { expired?: boolean; record?: 'none' | 'open' } = {}) {
    let read!: PaymentRecords;
    const mount = document.createElement('div');
    const now = o.expired ? EXPIRES + 1000 : NOW;
    vi.setSystemTime(now);
    const dispose = render(() => {
      read = createPaymentRecords({ box: () => BOX, live: () => true, requests: () => [{ bolt11: 'lnbc', hash: HASH, own: false, expiresAtMs: EXPIRES }],
        read: async () => [{ payment_hash: HASH, direction: o.record === 'open' ? 'sent' : null, state: o.record ?? 'none', amount_msat: null, at_ms: null }] });
      return <RequestCard inv={inv} name="Robin" now={now} blocked={false} records={read} payee={<span />} holdsOthers onPay={() => {}} />;
    }, mount);
    const text = (sel: string) => flat(mount.querySelector(sel)?.textContent ?? '');
    return { text, dispose, ready: () => vi.waitFor(() => expect(read.record(HASH)).toBeDefined()) };
  }

  it.each([
    ['en', 'Your box can’t tell whether the payment went through. Ask the recipient before you pay again.', 'Up to 405 sats may have left your box, the fee included. Your box has stopped waiting for the result.'],
    ['da', 'Boksen kan ikke se, om betalingen gik igennem. Spørg modtageren, før du betaler igen.', 'Op til 405 sats kan være gået ud af din boks, gebyret medregnet. Din boks er holdt op med at vente på resultatet.'],
  ] as const)('the box\'s final “unknown” says the most that may have left, and that the box stopped, never a date (%s)', async (lang, line, most) => {
    setLanguagePref(lang);
    startAttempt(BOX, HASH, 'one', { msat: 400_000, expiresAtMs: EXPIRES, mostMsat: 405_000 });
    noteAttemptFrom(BOX, HASH, 'one', EXPIRES + HELD_AT_MOST_MS);
    endAttempt(BOX, HASH, 'one', 'unknown');
    const c = card({ expired: true });
    await c.ready();
    expect(c.text('[data-request-unknown]')).toBe(line);
    expect(c.text('[data-request-most]')).toBe(most);
    expect(c.text('[data-request-held]')).toBe('');
    c.dispose();
  });

  it.each([['on its way', false, 'open'], ['expired, no word', true, 'none']] as const)('while the box still looks (%s): the most, and from when it may stop, as the box says it', async (_name, expired, record) => {
    startAttempt(BOX, HASH, 'one', { msat: 400_000, expiresAtMs: EXPIRES, mostMsat: 405_000 });
    noteAttemptFrom(BOX, HASH, 'one', EXPIRES + HELD_AT_MOST_MS);
    const c = card({ expired, record });
    await c.ready();
    expect(c.text('[data-request-most]')).toBe('Up to 405 sats may have left your box, the fee included.');
    expect(c.text('[data-request-held]')).toMatch(/until it stops waiting, at the earliest .*January/);
    c.dispose();
  });

  it('a box that names no time gets no date, and an attempt from before the figure was kept no amount', async () => {
    startAttempt(BOX, HASH, 'one', { msat: 400_000, expiresAtMs: EXPIRES });
    let c = card();
    await c.ready();
    expect(c.text('[data-request-most]')).toBe('');
    expect(c.text('[data-request-held]')).not.toContain('at the earliest');
    c.dispose();
    endAttempt(BOX, HASH, 'one', 'unknown');
    c = card();
    await c.ready();
    expect(c.text('[data-request-most]')).toBe('Your box has stopped waiting for the result.');
    c.dispose();
  });
});

describe('what the box says itself (unknown_from, open_op_id)', () => {
  const OP = '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0';
  const FROM = EXPIRES + HELD_AT_MOST_MS;

  it('the box’s own time is preferred, moved to this computer’s clock when the box’s is known', () => {
    expect(heldWhen(FROM + 5000, EXPIRES, 300_000)).toBe(FROM + 5000 - 300_000);
    // The box's time stands without its clock: it is the box's own word.
    expect(heldWhen(FROM + 5000, EXPIRES, null)).toBe(FROM + 5000);
    // Without it, the app's own figure, and only with the box's clock.
    expect(heldWhen(null, EXPIRES, 0)).toBe(heldUntilMs(EXPIRES, 0));
    expect(heldWhen(null, EXPIRES, null)).toBeNull();
    expect(heldWhen(null, null, 0)).toBeNull();
  });

  it('known date: the refusal names this app’s own open payment, from the box’s time', () => {
    startAttempt(BOX, HASH, 'one', { msat: 400_000, expiresAtMs: EXPIRES });
    const s = flat(heldRefusalText(BOX, OTHER, { operation_id: OP, opens_at_ms: FROM }));
    expect(s).toContain('the payment of 400 sats');
    expect(s).toContain('at the earliest');
  });

  it('another device’s open payment: no amount from this app’s attempts, the box’s date still', () => {
    startAttempt(BOX, HASH, 'one', { msat: 400_000, expiresAtMs: EXPIRES });
    const s = flat(heldRefusalText(BOX, OTHER, { opens_at_ms: FROM }));
    expect(s).toContain('An earlier payment isn’t resolved yet');
    expect(s).toContain('at the earliest');
  });

  it('unknown date: a box that names no time and no clock known', () => {
    startAttempt(BOX, HASH, 'one', { msat: 400_000, expiresAtMs: EXPIRES });
    expect(flat(heldRefusalText(BOX, OTHER, {}))).not.toContain('earliest');
  });

  it('an in-flight answer’s time is kept on the attempt and used by the card; cleared early with it', () => {
    startAttempt(BOX, HASH, 'one', { msat: 400_000, expiresAtMs: EXPIRES });
    noteAttemptFrom(BOX, HASH, 'one', FROM + 7000);
    expect(heldPayment(BOX)).toEqual({ hash: HASH, msat: 400_000, expiresAtMs: EXPIRES, fromBoxMs: FROM + 7000 });
    // Survives a reload.
    expect(JSON.parse(localStorage.getItem('bitsov.payment-records.v1')!)[BOX].tried[HASH].one.from).toBe(FROM + 7000);
    endAttempt(BOX, HASH, 'one', 'not_paid');
    expect(heldPayment(BOX)).toBeNull();
    // An attempt that is gone takes no time.
    noteAttemptFrom(BOX, HASH, 'one', FROM);
    expect(heldPayment(BOX)).toBeNull();
  });
});

describe('an invoice the wallet tried before (payment_invoice_used)', () => {
  it('is a refusal before Touch ID: unpaid for this press, with its own words in Danish', () => {
    expect(PAY_REFUSAL_REASONS).toContain('payment_invoice_used');
    expect(provenUnpaid('pay_refused')).toBe(true);
    setLanguagePref('da');
    expect(hostText('This request was tried before and may already be paid. Ask the recipient if the money arrived. If not, ask for a new one. Nothing was sent now.')).toBe('Denne regning er forsøgt betalt før og kan være betalt. Spørg modtageren, om pengene kom frem. Hvis ikke, så bed om en ny. Intet blev sendt nu.');
  });

  it('is never told as "Nothing was paid": an earlier try may have arrived', () => {
    const used = { code: 'pay_refused' as const, reason: 'payment_invoice_used', message: 'This request was tried before and may already be paid.' };
    expect(paymentRefusalLine(used)).toBe(used.message);
    expect(paymentRefusalLine({ ...used, reason: 'payment_limit_daily', message: 'Over the limit.' })).not.toBe('Over the limit.');
  });

  it('says that a request is being paid already, in Danish', () => {
    setLanguagePref('da');
    expect(hostText('This request is being paid already. Wait for the result. Nothing was paid again.')).toBe('Denne regning er allerede ved at blive betalt. Vent på resultatet. Intet blev betalt igen.');
  });

  it('says a request may already be paid when the box cannot read its earlier payments', () => {
    expect(PAY_REFUSAL_REASONS).toContain('payment_records_unreadable');
    setLanguagePref('da');
    expect(hostText("Your box can't read its record of earlier payments, so this request may already be paid. Don't pay it anywhere else. Ask the recipient if it arrived, and get help with your box. Nothing was sent now.")).toBe('Din boks kan ikke læse sin liste over tidligere betalinger, så denne regning kan allerede være betalt. Betal den ikke et andet sted. Spørg modtageren, om den kom frem, og få hjælp til din boks. Intet blev sendt nu.');
    expect(hostText("Not sent. Your box can't read its record of earlier payments, so it pays for no message now. Nothing was paid this time. Try again later. If it stays like this, get help with your box.")).toBe('Ikke sendt. Din boks kan ikke læse sin liste over tidligere betalinger, så den betaler ikke for beskeder nu. Denne gang blev intet betalt. Prøv igen senere. Bliver det ved, så få hjælp til din boks.');
    // It may be paid from before: no line may put "Nothing was paid" in front of it.
    const unreadable = { code: 'pay_refused' as const, reason: 'payment_records_unreadable', message: "Your box can't read its record of earlier payments, so this request may already be paid." };
    expect(paymentRefusalLine(unreadable)).toBe(unreadable.message);
  });

  it('never ends or clears an older open attempt at the same request', () => {
    startAttempt(BOX, HASH, 'old', { msat: 400_000, expiresAtMs: EXPIRES });
    const press = startAttempt(BOX, HASH, undefined, { msat: 400_000, expiresAtMs: EXPIRES });
    endAttempt(BOX, HASH, press, 'not_paid');
    expect(heldPayment(BOX)).toEqual({ hash: HASH, msat: 400_000, expiresAtMs: EXPIRES });
    expect(JSON.parse(localStorage.getItem('bitsov.payment-records.v1')!)[BOX].tried[HASH].old).toBeDefined();
  });
});

describe('the host’s refusal reaches the page whole (asActionError)', () => {
  const OP_ID = 'op-' + '1'.repeat(16);
  const FROM_MS = NOW + 7_200_000;

  it('payment_unresolved keeps its reason, the box’s time and the open operation', async () => {
    const { asActionError } = await import('../src/control/state');
    const e = asActionError({ code: 'pay_refused', message: 'An earlier payment has no final result yet. Wait for it, then pay. Nothing was paid.', reason: 'payment_unresolved', opens_at_ms: FROM_MS, operation_id: OP_ID });
    expect([e.reason, e.opens_at_ms, e.operation_id]).toEqual(['payment_unresolved', FROM_MS, OP_ID]);
  });

  it('every refusal reason of the box passes, as its own plain name; nothing else does', async () => {
    const { asActionError } = await import('../src/control/state');
    for (const reason of PAY_REFUSAL_REASONS) expect(asActionError({ code: 'pay_refused', message: 'x', reason }).reason, reason).toBe(reason);
    expect(asActionError({ code: 'pay_refused', message: 'x', reason: 'made_up' }).reason).toBeUndefined();
    // Another code with the same reason keeps nothing of it.
    expect(asActionError({ code: 'node', message: 'x', reason: 'payment_unresolved', opens_at_ms: FROM_MS }).reason).toBeUndefined();
    expect(asActionError({ code: 'node', message: 'x', reason: 'payment_unresolved', opens_at_ms: FROM_MS }).opens_at_ms).toBeUndefined();
  });
});
