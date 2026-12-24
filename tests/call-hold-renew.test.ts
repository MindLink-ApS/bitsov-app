/**
 * `call_hold_renew_v1`: when the owner agreed before Ring that the call goes on
 * past its first hold, the host renews the node's hold near its end and the
 * minutes keep being paid past what was first held. Without that consent the
 * first hold is still the end: a minute past it is never paid.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCallMinutes, renewalMinutes, type MinutesDeps, type MinutesStop } from '../src/control/callMinutes';
import type { ActionError, CallReceipt, CallReservation, CallStatus } from '../src/control/types';

const A = 'a'.repeat(64);
const ID = '0123456789abcdef0123456789abcdef';
const BLOCK = 10_000;
const FEE = 5_000;
const FIRST = 2;

type Outcome<T> = { ok: true; value: T } | { ok: false; error: ActionError };
const ok = <T,>(value: T): Outcome<T> => ({ ok: true, value });

/** A node holding `FIRST` minutes that the host renews two at a time while paying (`renew`). */
function node(now: () => number, renew: boolean) {
  const n = {
    answeredAt: now(), seq: 0, paidUntil: null as number | null,
    hold: {
      reserved_msat: FIRST * (BLOCK + FEE), spent_msat: 0, remaining_msat: FIRST * (BLOCK + FEE),
      per_block_msat: BLOCK, per_block_fee_msat: FEE, max_call_minutes: FIRST, released_msat: 0, closed: false,
    } as CallReservation,
    status: (): CallStatus => ({
      id: ID, state: 'live', direction: 'outgoing', paid_until_ms: n.paidUntil, next_block_seq: n.seq,
      next_block_due_ms: n.seq >= n.hold.max_call_minutes ? null : n.paidUntil === null ? n.answeredAt : n.paidUntil - 20_000,
      reservation: { ...n.hold },
    }),
    pay: (seq: number): CallReceipt => {
      // The host renews the hold before paying a minute with at most two unpaid.
      if (renew && n.hold.max_call_minutes - seq <= 2) {
        n.hold.max_call_minutes += 2;
        n.hold.reserved_msat += 2 * (BLOCK + FEE);
        n.hold.remaining_msat += 2 * (BLOCK + FEE);
      }
      n.seq = seq + 1;
      n.paidUntil = (n.paidUntil ?? n.answeredAt) + 60_000;
      n.hold.spent_msat += BLOCK + FEE;
      n.hold.remaining_msat -= BLOCK + FEE;
      return { message_id: `blk${seq}`, kind: 404, amount_msat: BLOCK, total_msat: BLOCK + FEE, max_routing_fee_msat: FEE, delivered: true, accepted: true, sent_at_ms: 0 };
    },
  };
  return n;
}

/** `renewMinutes`: the renewal the owner agreed before Ring (none: null). `mostMsat`: the most held agreed. */
function session(n: ReturnType<typeof node>, renewMinutes: number | null, mostMsat: number) {
  const stops: MinutesStop[] = [];
  const deps: MinutesDeps = {
    status: vi.fn(async () => ok(n.status())),
    hold: vi.fn(async () => ok(n.status())),
    pay: vi.fn(async (_peer: string, _call: string, seq: number) => ok(n.pay(seq))),
  };
  const minutes = createCallMinutes({
    peer: A, callId: ID, agreedBlockMsat: BLOCK, reservationMaxMsat: mostMsat, pays: true, renewMinutes, deps,
    now: () => Date.now(), onChange: () => {}, onStop: (s) => stops.push(s),
  });
  return { minutes, deps, stops };
}

describe('a call that goes on past its first hold', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_790_000_000_000); });
  afterEach(() => { vi.useRealTimers(); });

  it('keeps paying each minute once past the first hold while the host renews it', async () => {
    const n = node(() => Date.now(), true);
    // The most held agreed before Ring is the 4-hour ceiling, not the first hold.
    const s = session(n, 2, 240 * (BLOCK + FEE));
    await s.minutes.refresh();
    await s.minutes.confirm();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(1);
    for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(60_000);
    expect(s.stops).toEqual([]);
    expect(s.deps.pay).toHaveBeenCalledTimes(6);
    expect((s.deps.pay as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[2])).toEqual([0, 1, 2, 3, 4, 5]);
    expect(s.minutes.view().renews).toBe(true);
    expect(n.hold.spent_msat).toBe(6 * (BLOCK + FEE));
  });

  it('without the owner’s renewal consent, a hold grown past the first one pays no minute', async () => {
    const n = node(() => Date.now(), true);
    const s = session(n, null, FIRST * (BLOCK + FEE));
    await s.minutes.refresh();
    await s.minutes.confirm();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(1);
    for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(60_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(FIRST);
    expect(s.stops[0]?.code).toBe('hold_refused');
  });

  it('a renewed hold past the most the owner agreed to before Ring pays no minute past that most', async () => {
    const n = node(() => Date.now(), true);
    const s = session(n, 2, 4 * (BLOCK + FEE));
    await s.minutes.refresh();
    await s.minutes.confirm();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(1);
    for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(60_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(4);
    expect(n.hold.spent_msat).toBe(4 * (BLOCK + FEE));
    expect(s.stops[0]?.code).toBe('hold_refused');
  });

  it('a hold not renewed ends the call at its paid time, nothing paid past it', async () => {
    const n = node(() => Date.now(), false);
    const s = session(n, 2, 240 * (BLOCK + FEE));
    await s.minutes.refresh();
    await s.minutes.confirm();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(1);
    for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(60_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(FIRST);
    expect(n.hold.spent_msat).toBe(n.hold.reserved_msat);
  });
});

describe('the minutes a renewal adds, as the host works them out', () => {
  const hold = (minutes: number): CallReservation => ({
    reserved_msat: minutes * (BLOCK + FEE), spent_msat: 0, remaining_msat: minutes * (BLOCK + FEE),
    per_block_msat: BLOCK, per_block_fee_msat: FEE, max_call_minutes: minutes, released_msat: 0, closed: false,
  });
  it.each([
    ['the agreed renewal, past a shorter first hold', hold(10), 60, 240 * (BLOCK + FEE), 60],
    ['capped by the 4-hour ceiling', hold(200), 60, 240 * (BLOCK + FEE), 40],
    ['capped by the most agreed before Ring, at the pinned price', hold(10), 60, 25 * (BLOCK + FEE) + 1, 15],
    ['none at the ceiling', hold(240), 60, 240 * (BLOCK + FEE), 0],
    ['none without a renewal agreed', hold(10), null, 240 * (BLOCK + FEE), 0],
    ['none without a most agreed', hold(10), 60, null, 0],
  ])('%s', (_name, h, renew, most, adds) => {
    expect(renewalMinutes(h, renew, most)).toBe(adds);
  });
  it('capped by the most the box lets one call last, when it is known', () => {
    const most = 240 * (BLOCK + FEE);
    expect(renewalMinutes(hold(50), 60, most, 60)).toBe(10);
    expect(renewalMinutes(hold(60), 60, most, 60)).toBe(0);
    expect(renewalMinutes(hold(200), 60, most, null)).toBe(40);
  });
});
