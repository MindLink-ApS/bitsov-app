/**
 * A paid call that ends because its paid minutes were used up says so in plain
 * words (never "the connection was lost"), the live card warns in the last paid
 * minute, and the ended card adds signals and minutes into one "up to" total.
 * Display only: nothing here pays or stops anything.
 */
import { describe, expect, it } from 'vitest';
import type { CallView } from '../src/control/call';
import { callEndLine, callTotalMsat, timeUsedUp } from '../src/control/callEnd';
import { endReason } from '../src/control/callReport';
import { lastPaidMinute, paidTimeUsedUp, TIME_UP_SLACK_MS, type MinutesStop, type MinutesView } from '../src/control/callMinutes';
import type { CallReservation } from '../src/control/types';

const PRICE = 10_000;
const hold = (over: Partial<CallReservation> = {}): CallReservation => ({
  reserved_msat: 101_000, spent_msat: 100_000, remaining_msat: 1_000, per_block_msat: PRICE, per_block_fee_msat: 0,
  max_call_minutes: 240, released_msat: 0, closed: false, ...over,
});
const minutes = (over: Partial<MinutesView> = {}): MinutesView => ({
  agreedBlockMsat: PRICE, reservationMaxMsat: 101_000, reservation: hold(), confirmed: true, confirming: false, holdError: null,
  paidUntilMs: 600_000, blocks: 10, receiptsMsat: 100_000, paying: false, lostMinute: false, undeliveredMinute: false,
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
