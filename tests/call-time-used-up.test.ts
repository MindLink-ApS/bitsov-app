/**
 * A paid call that ends because its paid minutes were used up says so in plain
 * words (never "the connection was lost"), the live card warns in the last paid
 * minute, and the ended card adds signals and minutes into one "up to" total.
 * Display only: nothing here pays or stops anything.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallView } from '../src/control/call';
import { callEndLine, callTotalMsat, timeUsedUp } from '../src/control/callEnd';
import { endReason } from '../src/control/callReport';
import { createCallMinutes, lastPaidMinute, paidTimeUsedUp, TIME_UP_SLACK_MS, type MinutesDeps, type MinutesStop, type MinutesView } from '../src/control/callMinutes';
import type { CallReceipt, CallReservation, CallStatus } from '../src/control/types';

const PRICE = 10_000;
const hold = (over: Partial<CallReservation> = {}): CallReservation => ({
  reserved_msat: 101_000, spent_msat: 100_000, remaining_msat: 1_000, per_block_msat: PRICE, per_block_fee_msat: 0,
  max_call_minutes: 240, released_msat: 0, closed: false, ...over,
});
const minutes = (over: Partial<MinutesView> = {}): MinutesView => ({
  agreedBlockMsat: PRICE, reservationMaxMsat: 101_000, reservation: hold(), confirmed: true, confirming: false, holdError: null,
  paidUntilMs: 600_000, paidUntilBlocks: 10, blocks: 10, receiptsMsat: 100_000, paying: false, lostMinute: false, undeliveredMinute: false,
  undeliveredPendingId: null, stop: null, settled: false, final: false, ...over,
});
const ended = (over: Partial<CallView> = {}): CallView => ({
  phase: 'ended', state: 'ended', peer: 'a'.repeat(64), callId: null, media: 'audio', outgoing: true, liveAt: 1, muted: false, camera: false,
  paidMsat: 10_000, unknownCount: 0, unknownMsat: 0, pendingCount: 0, pendingMsat: 0, connection: null, reason: 'failed', error: 'The node media link closed.',
  offline: false, dropAt: null, recoveryUsed: false, recoveryUsedBefore: false, recoveryError: null, close: null, stuck: null,
  minutes: minutes(), timeUsedUp: 10, ...over,
} as CallView);

describe('the paid time used up', () => {
  it('the field case: 10 sats a minute, a 101 sat hold, ten minutes paid, the media closed at 10:00', () => {
    expect(lastPaidMinute(minutes())).toBe(true);
    expect(paidTimeUsedUp(minutes(), 600_000)).toBe(10);
    expect(callEndLine(ended(), 'POPS').text).toBe('Your call time is used up (10 min). Call again to keep talking.');
    expect(callEndLine(ended(), 'POPS').detail).toBe('The node media link closed.');
    expect(endReason(ended())).toBe('duration_cap');
  });

  it('the node call limit reached counts too, with room left in the hold', () => {
    const m = minutes({ blocks: 10, reservationMaxMsat: null, reservation: hold({ reserved_msat: 1_000_000, remaining_msat: 900_000, max_call_minutes: 10 }) });
    expect(lastPaidMinute(m)).toBe(true);
    expect(lastPaidMinute({ ...m, blocks: 9 })).toBe(false);
  });

  it('an end well before the paid time ran out is not the time used up', () => {
    expect(paidTimeUsedUp(minutes(), 600_000 - TIME_UP_SLACK_MS - 1)).toBeNull();
    expect(paidTimeUsedUp(minutes(), 600_000 - TIME_UP_SLACK_MS)).toBe(10);
    expect(callEndLine(ended({ timeUsedUp: null }), 'POPS').text).toBe('The connection to POPS was lost.');
  });

  it('no last minute: more fits the hold, nothing paid yet, or the hold is closed', () => {
    expect(lastPaidMinute(minutes({ reservationMaxMsat: null, reservation: hold({ reserved_msat: 200_000 }) }))).toBe(false);
    // The most the owner agreed to before Ring bounds the hold too.
    expect(lastPaidMinute(minutes({ reservation: hold({ reserved_msat: 200_000 }) }))).toBe(true);
    expect(lastPaidMinute(minutes({ blocks: 0 }))).toBe(false);
    expect(lastPaidMinute(minutes({ reservation: hold({ closed: true }) }))).toBe(false);
    expect(lastPaidMinute(minutes({ reservation: null }))).toBe(false);
  });

  it('a payment refusal, their box, a limit, a seal or a person hanging up keeps its own words', () => {
    const stop = (s: Partial<MinutesStop>): MinutesStop => ({ code: 'payment_failed', message: 'x', ...s });
    expect(timeUsedUp(ended({ minutes: minutes({ stop: stop({}) }) }))).toBe(false);
    expect(timeUsedUp(ended({ minutes: minutes({ stop: stop({ code: 'node_ended', theirBox: true }) }) }))).toBe(false);
    expect(timeUsedUp(ended({ minutes: minutes({ stop: stop({ code: 'hold_refused', limit: { code: 'grant_exhausted', message: 'm' } }) }) }))).toBe(false);
    expect(timeUsedUp(ended({ errorKey: 'caCallSealEnded' } as Partial<CallView>))).toBe(false);
    expect(timeUsedUp(ended({ reason: 'hangup' }))).toBe(false);
    expect(timeUsedUp(ended({ reason: 'hangup', minutes: minutes({ stop: stop({ code: 'node_ended' }) }) }))).toBe(true);
    expect(timeUsedUp(ended({ reason: 'unpaid' }))).toBe(true);
  });

  it('a person hanging up in the last seconds of the paid time: the report says hangup, as the card does', () => {
    // The engine records the paid time as used up at any end within the last 15 s...
    expect(paidTimeUsedUp(minutes(), 600_000 - TIME_UP_SLACK_MS + 1)).toBe(10);
    // ...but a hangup by a person is said as that, on the card and in the report alike.
    const hungUp = ended({ reason: 'hangup', error: null });
    expect(timeUsedUp(hungUp)).toBe(false);
    expect(callEndLine(hungUp, 'POPS').text).toBe('Hung up');
    expect(endReason(hungUp)).toBe('hangup');
    // The node ending it at the end of the paid time is the time used up in both.
    const nodeEnded = ended({ reason: 'hangup', minutes: minutes({ stop: { code: 'node_ended', message: 'x' } }) });
    expect(timeUsedUp(nodeEnded)).toBe(true);
    expect(endReason(nodeEnded)).toBe('duration_cap');
  });

  it('a hold refused on the last paid minute is the time used up only when the next minute went past the hold', () => {
    const early = 600_000 - TIME_UP_SLACK_MS - 60_000;
    const refused = (s: Partial<MinutesStop>) => minutes({ stop: { code: 'hold_refused', message: 'x', ...s } });
    // A hold above the consent, with paid time left: not the time used up.
    expect(paidTimeUsedUp(refused({}), early)).toBeNull();
    // The next minute would not fit the hold: its paid time is used up.
    expect(paidTimeUsedUp(refused({ pastHold: true }), early)).toBe(10);
    // The paid clock running out counts whatever stopped it.
    expect(paidTimeUsedUp(refused({}), 600_000)).toBe(10);
  });

  it('Danish', async () => {
    const { setLanguagePref } = await import('../src/i18n');
    try {
      setLanguagePref('da');
      expect(callEndLine(ended(), 'POPS').text).toBe('Din opkaldstid er brugt (10 min). Ring op igen for at fortsætte.');
    } finally { setLanguagePref('en'); }
  });
});

describe('the paid time used up, with a payment still open', () => {
  it('a signal or minute whose payment may still be open: not said as used up, in the card or the report', () => {
    for (const [what, over] of [
      ['a signal of unknown outcome', { unknownCount: 1, unknownMsat: 1_000 }],
      ['a signal still settling', { pendingCount: 1, pendingMsat: 1_000 }],
      ['a minute of unknown outcome', { minutes: minutes({ lostMinute: true }) }],
      ['a minute not yet delivered', { minutes: minutes({ undeliveredMinute: true, undeliveredPendingId: 'p1' }) }],
      ['a minute in flight', { minutes: minutes({ paying: true }) }],
    ] as [string, Partial<CallView>][]) {
      const v = ended(over);
      expect(timeUsedUp(v), what).toBe(false);
      expect(callEndLine(v, 'POPS').text, what).not.toMatch(/used up/);
      expect(endReason(v), what).not.toBe('duration_cap');
    }
    // Nothing open: the time used up, as before.
    expect(timeUsedUp(ended())).toBe(true);
  });
});

describe('one total on the ended card', () => {
  it('signals paid, signals still settling and the minutes, as one figure (the field case: 10 + 6 + 100)', () => {
    expect(callTotalMsat(ended({ pendingCount: 1, pendingMsat: 6_000 }))).toBe(116_000);
  });

  it('a node that no longer lists the call: the receipts this app holds', () => {
    expect(callTotalMsat(ended({ minutes: minutes({ reservation: null }) }))).toBe(110_000);
  });

  it('the higher of the node spent figure and the receipts', () => {
    expect(callTotalMsat(ended({ minutes: minutes({ receiptsMsat: 90_000 }) }))).toBe(110_000);
    expect(callTotalMsat(ended({ minutes: minutes({ reservation: hold({ spent_msat: 80_000 }) }) }))).toBe(110_000);
    expect(callTotalMsat(ended({ minutes: null }))).toBe(10_000);
  });
});

/**
 * A receipt moves the paid minutes on before the next status read moves the
 * paid-until time. A drop in between is not the time used up: the paid time
 * then covers the minute just paid, which the stale paid-until time does not.
 */
describe('a drop while the status read after the last paid minute is stalled', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_790_000_000_000); });
  afterEach(() => { vi.useRealTimers(); });

  const MINUTES = 3;
  const ID = '0123456789abcdef0123456789abcdef';
  function call(stallAfter: number) {
    const answeredAt = Date.now();
    const n = { seq: 0, paidUntil: null as number | null, spent: 0 };
    const reservation = (): CallReservation => ({
      reserved_msat: MINUTES * PRICE, spent_msat: n.spent, remaining_msat: MINUTES * PRICE - n.spent, per_block_msat: PRICE,
      per_block_fee_msat: 0, max_call_minutes: MINUTES, released_msat: 0, closed: false,
    });
    const status = (): CallStatus => ({
      id: ID, state: 'live', direction: 'outgoing', paid_until_ms: n.paidUntil, next_block_seq: n.seq,
      next_block_due_ms: n.seq >= MINUTES ? null : n.paidUntil === null ? answeredAt : n.paidUntil - 20_000, reservation: reservation(),
    });
    const ok = <T,>(value: T) => ({ ok: true as const, value });
    // Once `stallAfter` minutes are paid, the node's status never answers.
    const read = () => (n.seq >= stallAfter ? new Promise<never>(() => {}) : Promise.resolve(ok(status())));
    const deps: MinutesDeps = {
      status: vi.fn(read),
      hold: vi.fn(read),
      pay: vi.fn(async (_peer: string, _call: string, seq: number) => {
        n.seq = seq + 1;
        n.paidUntil = (n.paidUntil ?? answeredAt) + 60_000;
        n.spent += PRICE;
        return ok<CallReceipt>({ message_id: `blk${seq}`, kind: 404, amount_msat: PRICE, total_msat: PRICE, max_routing_fee_msat: 0, delivered: true, accepted: true, sent_at_ms: 0 });
      }),
    };
    const minutes = createCallMinutes({
      peer: 'a'.repeat(64), callId: ID, agreedBlockMsat: PRICE, reservationMaxMsat: MINUTES * PRICE, pays: true, renewMinutes: null, deps,
      now: () => Date.now(), onChange: () => {}, onStop: () => {},
    });
    return { minutes, n, answeredAt, deps };
  }

  it('the last minute paid, its status read stalled: a drop before that minute ends is not the time used up', async () => {
    const c = call(MINUTES);
    await c.minutes.refresh();
    await c.minutes.confirm();
    c.minutes.start();
    await vi.advanceTimersByTimeAsync(1);
    while (c.n.seq < MINUTES) await vi.advanceTimersByTimeAsync(1_000);
    const view = c.minutes.view();
    expect(view.blocks).toBe(MINUTES);
    // The paid-until time is still the one from before the last minute was paid.
    expect(view.paidUntilMs).toBe(c.answeredAt + (MINUTES - 1) * 60_000);
    expect(view.paidUntilBlocks).toBe(MINUTES - 1);
    // A drop within the slack of that stale time: the paid time runs to the end of minute 3.
    const drop = c.answeredAt + (MINUTES - 1) * 60_000 - TIME_UP_SLACK_MS;
    expect(paidTimeUsedUp(view, drop)).toBeNull();
    // Once a status read covers the minute paid last, the same rule holds at its end.
    const read = { ...view, paidUntilMs: c.n.paidUntil, paidUntilBlocks: MINUTES };
    expect(paidTimeUsedUp(read, drop)).toBeNull();
    expect(paidTimeUsedUp(read, c.n.paidUntil! - TIME_UP_SLACK_MS)).toBe(MINUTES);
    c.minutes.dispose();
  });

  it('the status read after the last minute answered: the end of the paid time is the time used up', async () => {
    const c = call(MINUTES + 1);
    await c.minutes.refresh();
    await c.minutes.confirm();
    c.minutes.start();
    await vi.advanceTimersByTimeAsync(1);
    while (c.minutes.view().paidUntilBlocks < MINUTES) await vi.advanceTimersByTimeAsync(1_000);
    const view = c.minutes.view();
    expect(view.blocks).toBe(MINUTES);
    expect(view.paidUntilMs).toBe(c.answeredAt + MINUTES * 60_000);
    expect(paidTimeUsedUp(view, c.answeredAt + MINUTES * 60_000 - TIME_UP_SLACK_MS)).toBe(MINUTES);
    c.minutes.dispose();
  });
});

describe('the end reason and the time used up agree', () => {
  // Every minute of the node's call limit paid, the node ended it.
  const capped = (over: Partial<MinutesView> = {}) => minutes({ blocks: 10, reservation: hold({ max_call_minutes: 10 }), stop: { code: 'node_ended', message: 'x' }, ...over });

  it('every minute of the call limit paid, but the card does not say the time is used up: the report does not either', () => {
    for (const [what, over] of [
      ['no time used up seen by the engine', { minutes: capped(), timeUsedUp: null }],
      ['a person hanging up', { reason: 'hangup', minutes: capped({ stop: null }) }],
      ['a signal still settling', { minutes: capped(), pendingCount: 1, pendingMsat: 1_000 }],
      ['a signal of unknown outcome', { minutes: capped(), unknownCount: 1, unknownMsat: 1_000 }],
      ['a minute in flight', { minutes: capped({ paying: true }) }],
      ['a minute of unknown outcome', { minutes: capped({ lostMinute: true }) }],
      ['their box stopped it', { minutes: capped({ stop: { code: 'node_ended', message: 'x', theirBox: true } }) }],
      ['a seal that could not stay', { minutes: capped(), errorKey: 'caCallSealEnded' }],
    ] as [string, Partial<CallView>][]) {
      const v = ended(over);
      expect(timeUsedUp(v), what).toBe(false);
      expect(callEndLine(v, 'POPS').text, what).not.toMatch(/used up/);
      expect(endReason(v), what).not.toBe('duration_cap');
    }
  });

  it('the reason falls back to the stop or the hangup, never to the cap', () => {
    expect(endReason(ended({ minutes: capped(), timeUsedUp: null }))).toBe('node_ended');
    expect(endReason(ended({ reason: 'hangup', minutes: capped({ stop: null }) }))).toBe('hangup');
    expect(endReason(ended({ minutes: capped(), pendingCount: 1, pendingMsat: 1_000 }))).toBe('node_ended');
  });

  it('duration_cap exactly when the time is used up', () => {
    const views: CallView[] = [
      ended(), ended({ minutes: capped() }), ended({ timeUsedUp: null }), ended({ minutes: capped(), timeUsedUp: null }),
      ended({ reason: 'hangup' }), ended({ reason: 'hangup', minutes: capped() }), ended({ reason: 'unpaid' }),
      ended({ minutes: capped({ paying: true }) }), ended({ minutes: capped(), pendingCount: 1 }),
      ended({ minutes: minutes({ stop: { code: 'payment_failed', message: 'x' } }) }),
    ];
    for (const v of views) expect(endReason(v) === 'duration_cap').toBe(timeUsedUp(v));
    expect(endReason(ended({ minutes: capped() }))).toBe('duration_cap');
  });
});
