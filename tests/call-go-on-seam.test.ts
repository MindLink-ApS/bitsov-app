// The seam between the page's minutes engine and the host, for one press to go on. The real engine
// runs against a scripted host that keeps the host's rules (src-tauri/src/app.rs, `CallConsent`):
// - every read of the hold that the page acts on (status, hold check, a minute) settles a press the
//   app asked for: exactly the asked hold raises the most once and is confirmed; an older hold read
//   by a read begun after the press was marked unknown withdraws it;
// - a minute is paid only within the confirmed hold, and a hold above the most is refused (hung up);
// - the press's answer comes back as gone on, lost (unknown) or refused, possibly after other reads;
//   or the box says yes while its reads still show the old hold for a while: the yes is kept on
//   record, no old hold withdraws it before the held minutes end, and the first read of the pressed
//   stretch raises it once.
// Every order of the box applying the press, the answer, status reads and minutes is run, and
// in each: never a minute past the confirmed hold, never a hangup after an applied press, and the
// card says what the host holds.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCallMinutes, type MinutesView } from '../src/control/callMinutes';
import type { ActionError, CallReceipt, CallStatus } from '../src/control/types';

const PEER = 'a'.repeat(64);
const ID = '0123456789abcdef0123456789abcdef';
const BLOCK = 10_000;
const FEE = 5_000;
const MINUTE = BLOCK + FEE;
const FIRST = 4;
const ADD = 4;

type Outcome<T> = { ok: true; value: T } | { ok: false; error: ActionError };
const ok = <T,>(value: T): Outcome<T> => ({ ok: true, value });
const fail = (code: string): Outcome<never> => ({ ok: false, error: { code, message: code } as ActionError });

type Answer = 'gone_on' | 'lost' | 'refused' | 'yes_shown_later';

/** The box and the host, as app.rs keeps them. */
function scriptedHost(answeredAt: number) {
  const box = { minutes: FIRST, seq: 0, paidUntil: null as number | null, asked: null as { from: number; add: number } | null };
  const host = {
    most: FIRST * MINUTE,
    pressed: 0,
    confirmed: null as number | null,
    renewal: null as { fromMinutes: number; fromMsat: number; add: number } | null,
    unknownMark: null as number | null,
    /** The box said yes; its hold not read yet. Until then no old hold withdraws the ask. */
    yesUntil: null as number | null,
    reads: 0,
    hungUp: false,
    violations: [] as string[],
    paid: [] as number[],
  };
  const reserved = () => box.minutes * MINUTE;
  const limit = () => host.most + host.pressed;
  const hold = () => ({
    reserved_msat: reserved(), spent_msat: box.seq * MINUTE, remaining_msat: reserved() - box.seq * MINUTE,
    per_block_msat: BLOCK, per_block_fee_msat: FEE, max_call_minutes: box.minutes, released_msat: 0, closed: false,
  });
  /** `CallConsent::settle_press`, with the read's start (`next_hold_read`). */
  const settle = (started: number) => {
    const r = host.renewal;
    if (!r) return;
    if (host.confirmed === r.fromMsat && box.minutes === r.fromMinutes + r.add && reserved() === r.fromMsat + r.add * MINUTE) {
      host.pressed += r.add * MINUTE;
      host.confirmed = reserved();
      host.renewal = null; host.unknownMark = null; host.yesUntil = null;
    } else if (box.minutes === r.fromMinutes && (host.yesUntil !== null ? Date.now() >= host.yesUntil : host.unknownMark !== null && started > host.unknownMark)) {
      host.renewal = null; host.unknownMark = null; host.yesUntil = null;
    }
  };
  const status = (): CallStatus => ({
    id: ID, state: 'live', direction: 'outgoing', paid_until_ms: box.paidUntil, next_block_seq: box.seq,
    // The box's own cap: no minute is due past its hold.
    next_block_due_ms: box.seq >= box.minutes ? null : box.paidUntil === null ? answeredAt : box.paidUntil - 20_000,
    reservation: hold(), host_most_msat: limit(), host_confirmed_msat: host.confirmed,
  } as CallStatus);
  /** `checked_call_hold`: settle, then refuse (and hang up) a hold above the most. */
  const checked = (): Outcome<CallStatus> => {
    const started = ++host.reads;
    settle(started);
    if (reserved() > limit()) { host.hungUp = true; return fail('call_hold_above_consent'); }
    return ok(status());
  };
  let answer: ((r: Outcome<boolean>) => void) | null = null;
  const deps = {
    /** `call_status` → `read_settled_call_status`. */
    status: async () => { settle(++host.reads); return ok(status()); },
    hold: async (_p: string, _c: string, confirm: number | null) => {
      const r = checked();
      if (r.ok && confirm !== null && confirm === reserved()) host.confirmed = confirm;
      return r;
    },
    pay: async (_p: string, _c: string, seq: number): Promise<Outcome<CallReceipt>> => {
      const r = checked();
      if (!r.ok) return r;
      if (host.confirmed !== reserved()) return fail('call_hold_unconfirmed');
      if (seq + 1 > host.confirmed / MINUTE) return fail('call_minutes_above_hold');
      if (seq >= box.minutes) host.violations.push(`minute ${seq} past the box's hold`);
      host.paid.push(seq);
      box.seq = seq + 1;
      box.paidUntil = (box.paidUntil ?? answeredAt) + 60_000;
      return ok({ message_id: `blk${seq}`, kind: 404, amount_msat: BLOCK, total_msat: MINUTE, max_routing_fee_msat: FEE, delivered: true, accepted: true, sent_at_ms: 0 });
    },
    goOn: (_p: string, _c: string, minutes: number) => {
      host.renewal = { fromMinutes: box.minutes, fromMsat: reserved(), add: minutes };
      box.asked = { from: box.minutes, add: minutes };
      return new Promise<Outcome<boolean>>((resolve) => { answer = resolve; });
    },
  };
  return {
    box, host, deps, limit,
    /** The box applies the asked stretch (its hold grows); the host does not know yet. */
    apply: () => { const r = box.asked!; box.minutes = r.from + r.add; },
    /** The press's answer reaches the host, then the page. */
    answer: (how: Answer) => {
      if (how === 'gone_on' || how === 'yes_shown_later') {
        // The box's yes, then the host's own read of the hold (`renew_call_hold`).
        settle(++host.reads);
        if (host.renewal === null && host.confirmed === reserved()) answer!(ok(true));
        else {
          // Not shown yet: kept as answered yes until the held minutes end, and a minute's grace.
          host.yesUntil = Date.now() + (box.minutes - box.seq + 1) * 60_000;
          answer!(fail('call_go_on_pending'));
        }
      }
      else if (how === 'lost') { host.unknownMark = ++host.reads; answer!(fail('call_go_on_unknown')); }
      else { host.renewal = null; answer!(fail('call_total_cap')); }
      answer = null;
    },
  };
}

type Step = 'apply' | 'answer' | 'wait';
/**
 * Every place of the box's apply (if any) and the answer among `waits` waits. A box applies before it
 * answers, except when its yes comes first and its reads show the new hold only later (`late`).
 */
function orders(applied: boolean, waits: number, late = false): Step[][] {
  const out: Step[][] = [];
  const slots = waits + 1;
  for (let a = applied ? 0 : -1; a < (applied ? slots : 0); a++) {
    for (let r = 0; r < slots; r++) {
      if (applied && (late ? a < r : r < a)) continue;
      const steps: Step[] = [];
      for (let i = 0; i < slots; i++) {
        if (late && i === r) steps.push('answer');
        if (i === a) steps.push('apply');
        if (!late && i === r) steps.push('answer');
        if (i < waits) steps.push('wait');
      }
      out.push(steps);
    }
  }
  return out;
}

describe('one press to go on, in every order of the box, the answer, reads and minutes', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_790_000_000_000); });
  afterEach(() => { vi.useRealTimers(); });

  const cases: { applied: boolean; how: Answer }[] = [
    { applied: true, how: 'gone_on' }, { applied: true, how: 'lost' },
    { applied: false, how: 'lost' }, { applied: false, how: 'refused' },
    { applied: true, how: 'yes_shown_later' },
  ];
  for (const { applied, how } of cases) {
    it(`box ${applied ? 'applied' : 'did not apply'} the press, answer ${how}`, async () => {
      for (const steps of orders(applied, 5, how === 'yes_shown_later')) {
        const s = scriptedHost(Date.now());
        const views: MinutesView[] = [];
        const stops: string[] = [];
        const minutes = createCallMinutes({
          peer: PEER, callId: ID, agreedBlockMsat: BLOCK, reservationMaxMsat: FIRST * MINUTE, pays: true, deps: s.deps, now: () => Date.now(),
          boxMinutes: () => ADD,
          onChange: (v) => {
            views.push(v);
            // The page never takes a most the host does not hold.
            if (v.reservationMaxMsat !== null && v.reservationMaxMsat > s.limit()) s.host.violations.push(`card most ${v.reservationMaxMsat} above the host's ${s.limit()}`);
          },
          onStop: (stop) => stops.push(stop.code),
        });
        const last = () => views[views.length - 1];
        await minutes.refresh();
        await minutes.confirm();
        minutes.start();
        // Minutes 1 to 3 are paid; the press comes in the last two minutes of the four.
        await vi.advanceTimersByTimeAsync(2 * 60_000 + 45_000);
        const pressed = minutes.goOn();
        for (const step of steps) {
          if (step === 'apply') s.apply();
          else if (step === 'answer') s.answer(how);
          else await vi.advanceTimersByTimeAsync(9_000);
        }
        await pressed;
        await vi.advanceTimersByTimeAsync(8 * 60_000);
        const label = `${steps.join(' ')}`;
        expect(s.host.violations, label).toEqual([]);
        expect(s.host.paid.every((seq) => seq < (s.host.confirmed ?? 0) / MINUTE), label).toBe(true);
        if (applied) {
          // An applied press is never hung up: the four more minutes are paid.
          expect(s.host.hungUp, label).toBe(false);
          expect(stops, label).toEqual([]);
          expect(s.host.paid, label).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
        } else {
          // Not applied: not one minute past the first four.
          expect(s.host.paid, label).toEqual([0, 1, 2, 3]);
        }
        // The card says what the host holds.
        expect(last().reservationMaxMsat, label).toBe(s.limit());
        expect(last().goOnAnswer, label).toBe(applied ? 'gone_on' : how === 'lost' ? 'unknown' : 'refused');
        if (applied) expect(last().heldMinutes ?? null, label).toBeNull();
        minutes.dispose();
      }
    });
  }
});
