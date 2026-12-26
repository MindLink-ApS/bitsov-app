/**
 * M6 A2: a node-routed call is paid while it runs. The owner agrees to the
 * callee's per-minute price and the most any node may hold before Ring (sent
 * to the host with the offer); once it rings the card shows the node's exact
 * hold under its own call limit (`max_call_minutes`) and pays no minute until
 * the owner confirms it; a hold the host refuses (none, or above the consent)
 * ends the call with nothing paid; the caller pays one block per minute from
 * the answer on, at the node's reservation price, never an amount of its own;
 * the card shows the node's own running cost; every way the node or the
 * payment stops the call ends it with a plain reason; afterwards the card says
 * what was paid and what was released.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { callHoldBounds, callHoldMsat, callHoldParts, callMinHoldMsat, callReservationMsat } from '../src/control/ringBudget';
import { BETA_SPEND_BOUNDS, weeklyBudgetTerms } from '../src/control/ownerApproval';
import { firstBudgetDefault } from '../src/control/state';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { sourceRelativePath } from './fixtures/sourceRelativePath';
import App from '../src/App';
import { setLanguagePref, t as tr } from '../src/i18n';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { createCallEngine, parseSignal, shownPhase, SILENCED_GRACE_MS, type CallDeps, type CallView } from '../src/control/call';
import * as callEngine from '../src/control/call';
import {
  BLOCK_GRACE_MS, ENDED_CONFIRM_MS, MAX_ATTEMPTS, PASSING_MAX_ATTEMPTS, RETRY_MS, STATUS_POLL_MS,
  callEndsAt, createCallMinutes, waitUntilPaid, type MinutesDeps, type MinutesStop, type MinutesView,
} from '../src/control/callMinutes';
import { createNodeRoutedConnection, LINK_GRACE_MS, nodeRoutedSdp, type MediaSessionEvent } from '../src/control/nodeRoutedConnection';
import type { CallAudio } from '../src/control/callAudio';
import type { MediaBridge, MediaLink } from '../src/control/mediaBridge';
import { amount, clock, day } from '../src/control/format';
import { callEndLine } from '../src/control/callEnd';
import { provenUnpaid } from '../src/control/paymentOutcome';
import type { ActionError, CallQuote, CallReceipt, CallReservation, CallStatus, MinutesConsent, NodeGrantSummary, SpendView } from '../src/control/types';
import type { PairingView as OnboardingPairingView } from '../src/onboarding/pairing';
import { holdRenewal } from '../src/control/callCapabilities';
import NODE_STATUS_OVERVIEW from './fixtures/node-status-overview.json';

const OWN = '1'.repeat(64);
const A = 'a'.repeat(64);
const LN_A = '02' + 'b'.repeat(64);
const ID = '0123456789abcdef0123456789abcdef';
const BLOCK = 10_000;
const FEE = 5_000;
const QUOTE: CallQuote = {
  offer_msat: 10_000, offer_max_routing_fee_msat: 5_000, signal_msat: 1_000, signal_max_routing_fee_msat: 5_000, call_total_msat: 21_000,
  block_msat: BLOCK, block_max_routing_fee_msat: FEE, reservation_max_msat: 240 * (BLOCK + FEE), minutes_payable: true,
};
const CONSENT = { block_msat: BLOCK, block_max_routing_fee_msat: FEE, max_hold_msat: 240 * (BLOCK + FEE) };
const ABOVE = 'Your node reserved 36 sats for this call, more than you agreed to before calling. No minute was paid. The app hung up the call; your node releases what it held.';

type Outcome<T> = { ok: true; value: T } | { ok: false; error: ActionError };
const ok = <T,>(value: T): Outcome<T> => ({ ok: true, value });
const fail = (code: string, message = `refused: ${code}`): Outcome<never> => ({ ok: false, error: { code, message } as ActionError });
const receipt = (seq: number): CallReceipt => ({ message_id: `blk${seq}`, kind: 404, amount_msat: BLOCK, total_msat: BLOCK + FEE, max_routing_fee_msat: FEE, delivered: true, accepted: true, sent_at_ms: 0 });

/**
 * The caller's node as `GET /calls?peer=` reports one call: answered at
 * `answeredAt`, a reservation of `minutes` blocks (its call limit, 240 by
 * default), and blocks settling when paid.
 */
function fakeNode(opts: { now: () => number; perBlock?: number; reservation?: boolean; minutes?: number } ) {
  const perBlock = opts.perBlock ?? BLOCK;
  const minutes = opts.minutes ?? 240;
  const node = {
    answeredAt: opts.now(),
    seq: 0,
    paidUntil: null as number | null,
    ended: false,
    reservation: opts.reservation === false ? null : {
      reserved_msat: minutes * (perBlock + FEE), spent_msat: 0, remaining_msat: minutes * (perBlock + FEE),
      per_block_msat: perBlock, per_block_fee_msat: FEE, max_call_minutes: minutes, released_msat: 0, closed: false,
    } as CallReservation | null,
    status: (): CallStatus => ({
      id: ID, state: node.ended ? 'ended' : 'live', direction: 'outgoing', paid_until_ms: node.paidUntil, next_block_seq: node.seq,
      next_block_due_ms: node.ended ? null : node.paidUntil === null ? node.answeredAt : node.paidUntil - 20_000,
      reservation: node.reservation ? { ...node.reservation } : null,
    }),
    /** A block settles: one more paid minute from the previous boundary. */
    settle: (seq: number) => {
      node.seq = seq + 1;
      node.paidUntil = (node.paidUntil ?? node.answeredAt) + 60_000;
      if (node.reservation) {
        node.reservation.spent_msat += perBlock + FEE;
        node.reservation.remaining_msat -= perBlock + FEE;
      }
    },
    /** The call ended: the node closes the reservation and releases the rest. */
    close: () => {
      node.ended = true;
      if (node.reservation) {
        node.reservation.released_msat = node.reservation.remaining_msat;
        node.reservation.remaining_msat = 0;
        node.reservation.closed = true;
      }
    },
  };
  return node;
}

describe('paying the minutes of one outgoing call', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_790_000_000_000); });
  afterEach(() => { vi.useRealTimers(); });

  function session(node: ReturnType<typeof fakeNode>, pay?: MinutesDeps['pay'], pays = true, hold?: MinutesDeps['hold'], most: number = QUOTE.reservation_max_msat!, boxMinutes?: number, boxMostMinutes?: number) {
    const views: MinutesView[] = [];
    const stops: MinutesStop[] = [];
    const deps: MinutesDeps = {
      status: vi.fn(async () => ok(node.status())),
      hold: vi.fn(hold ?? (async () => ok(node.status()))),
      pay: vi.fn(pay ?? (async (_peer, _call, seq) => { node.settle(seq); return ok(receipt(seq)); })),
    };
    const minutes = createCallMinutes({
      peer: A, callId: ID, agreedBlockMsat: BLOCK, reservationMaxMsat: most, pays, deps, now: () => Date.now(),
      ...(boxMinutes ? { boxMinutes: () => boxMinutes } : {}),
      ...(boxMostMinutes ? { boxMostMinutes: () => boxMostMinutes } : {}),
      onChange: (v) => views.push(v), onStop: (s) => stops.push(s),
    });
    const last = () => views[views.length - 1];
    /** Rung: the host checked the node's hold; the owner confirmed it as shown. */
    const confirmed = async () => { await minutes.refresh(); await minutes.confirm(); expect(last().confirmed).toBe(true); };
    return { minutes, deps, views, stops, last, confirmed };
  }

  /** A session the owner's Ring tap armed (`confirmWithinAgreed`), with the hold replies given. */
  function ringSession(node: ReturnType<typeof fakeNode>, o: { armed?: boolean; most?: number; hold?: MinutesDeps['hold']; pay?: MinutesDeps['pay'] } = {}) {
    const views: MinutesView[] = [];
    const stops: MinutesStop[] = [];
    const deps: MinutesDeps = {
      status: vi.fn(async () => ok(node.status())),
      hold: vi.fn(o.hold ?? (async () => ok(node.status()))),
      pay: vi.fn(o.pay ?? (async (_peer, _call, seq) => { node.settle(seq); return ok(receipt(seq)); })),
    };
    const minutes = createCallMinutes({
      peer: A, callId: ID, agreedBlockMsat: BLOCK, reservationMaxMsat: o.most ?? QUOTE.reservation_max_msat!, pays: true, deps, now: () => Date.now(),
      onChange: (v) => views.push(v), onStop: (s) => stops.push(s), confirmWithinAgreed: o.armed ?? true,
    });
    const confirms = () => (deps.hold as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[2] !== null);
    return { minutes, deps, views, stops, last: () => views[views.length - 1], confirms };
  }

  it('one action: a hold within what Ring showed is confirmed once by the app, at the node’s exact total', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 10 });
    const s = ringSession(node);
    await s.minutes.refresh();
    await vi.advanceTimersByTimeAsync(1);
    expect(s.confirms()).toEqual([[A, ID, 10 * (BLOCK + FEE)]]);
    expect(s.last()).toMatchObject({ confirmed: true, autoConfirming: false, holdError: null });
    // Reading the same hold again confirms nothing more.
    await s.minutes.refresh();
    await vi.advanceTimersByTimeAsync(1);
    expect(s.confirms()).toHaveLength(1);
    expect(s.deps.pay).not.toHaveBeenCalled();
  });

  it('one action: a hold above what Ring showed, or a dearer minute, is never confirmed by the app', async () => {
    const above = ringSession(fakeNode({ now: () => Date.now(), minutes: 10 }), { most: 10 * (BLOCK + FEE) - 1 });
    await above.minutes.refresh();
    await vi.advanceTimersByTimeAsync(1);
    expect(above.confirms()).toEqual([]);
    expect(above.last()).toMatchObject({ confirmed: false });
    expect(above.last().autoConfirming ?? false).toBe(false);
    const dearer = ringSession(fakeNode({ now: () => Date.now(), minutes: 10, perBlock: BLOCK + 1 }));
    await dearer.minutes.refresh();
    await vi.advanceTimersByTimeAsync(1);
    expect(dearer.confirms()).toEqual([]);
    expect(dearer.last().confirmed).toBe(false);
  });

  it('one action: a call that no Ring tap placed never confirms its own hold', async () => {
    const s = ringSession(fakeNode({ now: () => Date.now(), minutes: 10 }), { armed: false });
    await s.minutes.refresh();
    await vi.advanceTimersByTimeAsync(1);
    expect(s.confirms()).toEqual([]);
    expect(s.last().confirmed).toBe(false);
    // The owner's own button still works there.
    await s.minutes.confirm();
    expect(s.confirms()).toHaveLength(1);
    expect(s.last().confirmed).toBe(true);
  });

  it('one action: a device that may not spend is refused at the host, nothing is confirmed, and the app does not try again', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 10 });
    const s = ringSession(node, { hold: async (_p, _c, confirm) => confirm === null ? ok(node.status()) : fail('spend_not_allowed', 'This device needs spending approval. Nothing was held.') });
    await s.minutes.refresh();
    await vi.advanceTimersByTimeAsync(1);
    expect(s.confirms()).toHaveLength(1);
    expect(s.last()).toMatchObject({ confirmed: false, autoConfirming: false, holdError: 'This device needs spending approval. Nothing was held.' });
    for (let i = 0; i < 3; i++) { await s.minutes.refresh(); await vi.advanceTimersByTimeAsync(1); }
    expect(s.confirms()).toHaveLength(1);
    expect(s.deps.pay).not.toHaveBeenCalled();
  });

  it.each([
    ['room for one such hold and a half: the second is the owner’s to confirm', 1.5, 1],
    ['room for two: the app may confirm the second too', 2, 2],
  ] as const)('one action: what the app confirms by itself for one call never adds up past what Ring showed (%s)', async (_name, room, expected) => {
    const node = fakeNode({ now: () => Date.now(), minutes: 10 });
    const total = 10 * (BLOCK + FEE);
    // The host has no confirmation for the first minute (it lost it): the hold is unconfirmed again.
    let lost = false;
    const s = ringSession(node, { most: total * room, pay: async (_p, _c, seq) => {
      if (!lost) { lost = true; return fail('call_hold_unconfirmed', 'Confirm the hold first. Nothing was paid.'); }
      node.settle(seq); return ok(receipt(seq));
    } });
    await s.minutes.refresh();
    await vi.advanceTimersByTimeAsync(1);
    expect(s.confirms()).toEqual([[A, ID, total]]);
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(lost).toBe(true);
    expect(s.confirms()).toHaveLength(expected);
    expect(s.last().confirmed).toBe(expected === 2);
  });

  it('one action: a confirmation of the app’s own that fails turns it off for the rest of the call', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 10 });
    let failed = false;
    const s = ringSession(node, { hold: async (_p, _c, confirm) => {
      if (confirm !== null && !failed) { failed = true; return fail('node_unreachable', 'Your box could not be reached. Nothing was paid.'); }
      return ok(node.status());
    } });
    await s.minutes.refresh();
    await vi.advanceTimersByTimeAsync(1);
    expect(s.last()).toMatchObject({ confirmed: false, holdError: 'Your box could not be reached. Nothing was paid.' });
    // Even a different, smaller hold is the owner's to confirm now.
    node.reservation = { ...node.reservation!, reserved_msat: 5 * (BLOCK + FEE), remaining_msat: 5 * (BLOCK + FEE), max_call_minutes: 5 };
    await s.minutes.refresh();
    await vi.advanceTimersByTimeAsync(1);
    expect(s.confirms()).toHaveLength(1);
    await s.minutes.confirm();
    expect(s.confirms()).toHaveLength(2);
    expect(s.last().confirmed).toBe(true);
  });

  it('a call is paid to its hold, at the exact boundary, and a minute past it is refused and ends the call', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 3 });
    const s = session(node);
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(1);
    for (let i = 0; i < 2; i++) await vi.advanceTimersByTimeAsync(60_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(3);
    expect(s.stops).toEqual([]);
    expect(node.reservation!.spent_msat).toBe(node.reservation!.reserved_msat);
    // A node that still asks for a minute past the hold: nothing is paid for it.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(3);
    expect(s.stops[0]?.code).toBe('hold_refused');
    expect(s.stops[0]?.message).toMatch(/nothing was paid for it/i);
  });

  it('no renewal agreed (beta): one press near the end goes on for the agreed minutes again, at most once per press', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 3 });
    const s = session(node);
    const asked: number[] = [];
    // The node renews the hold by the minutes asked, at its pinned price; the host says true.
    s.deps.goOn = vi.fn(async (_peer: string, _call: string, minutes: number) => {
      asked.push(minutes);
      node.reservation!.reserved_msat += minutes * (BLOCK + FEE);
      node.reservation!.remaining_msat += minutes * (BLOCK + FEE);
      node.reservation!.max_call_minutes += minutes;
      return ok(true);
    });
    await s.confirmed();
    expect(s.last().firstMinutes).toBe(3);
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(2);
    // The press: the same three minutes again; nothing is asked of the node without it.
    expect(asked).toEqual([]);
    await s.minutes.goOn();
    expect(asked).toEqual([3]);
    expect(s.last().goOnAnswer).toBe('gone_on');
    for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(60_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(6);
    // Past the renewed hold, with no second press: nothing more is paid.
    expect(s.stops[0]?.code).toBe('hold_refused');
    expect(asked).toEqual([3]);
  });

  it('a press the node does not grant says so and pays nothing past the agreed time', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 2 });
    const s = session(node);
    s.deps.goOn = vi.fn(async () => ok(false));
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(1);
    await s.minutes.goOn();
    expect(s.last().goOnAnswer).toBe('refused');
    for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(60_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(2);
    expect(s.stops[0]?.code).toBe('hold_refused');
  });

  /** The node renews by the minutes asked, as `/calls/renew` does; the host says true. */
  const renewing = (node: ReturnType<typeof fakeNode>, asked: number[]) => vi.fn(async (_peer: string, _call: string, minutes: number) => {
    asked.push(minutes);
    node.reservation!.reserved_msat += minutes * (BLOCK + FEE);
    node.reservation!.remaining_msat += minutes * (BLOCK + FEE);
    node.reservation!.max_call_minutes += minutes;
    return ok(true);
  });

  it('a refusal keeps the box\'s reason, renews nothing and pays nothing past the agreed time', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 2 });
    const s = session(node);
    s.deps.goOn = vi.fn(async () => fail('grant_recipient', 'Your budget for this contact is used up.'));
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(1);
    await s.minutes.goOn();
    expect(s.last()).toMatchObject({ goOnAnswer: 'refused', goOnRefusal: { code: 'grant_recipient' } });
    expect(callEndsAt(s.last())).toBe(node.answeredAt + 2 * 60_000);
    for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(60_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(2);
    expect(s.stops[0]?.code).toBe('hold_refused');
  });

  it('a lost answer is neither renewed nor refused: the end stays where the confirmed minutes end', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 2 });
    const s = session(node);
    // The node did renew, but its answer never came back to the app.
    s.deps.goOn = vi.fn(async (_p: string, _c: string, minutes: number) => {
      node.reservation!.reserved_msat += minutes * (BLOCK + FEE);
      node.reservation!.remaining_msat += minutes * (BLOCK + FEE);
      node.reservation!.max_call_minutes += minutes;
      return fail('call_go_on_unknown');
    });
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(1);
    await s.minutes.goOn();
    expect(s.last()).toMatchObject({ goOnAnswer: 'unknown', heldMinutes: 2 });
    await s.minutes.refresh();
    expect(s.last().reservation!.max_call_minutes).toBe(4);
    expect(callEndsAt(s.last())).toBe(node.answeredAt + 2 * 60_000);
  });

  it('beta: the first card\'s most is the first stretch; a press is its own consent for the next, and minute 21 is paid', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 20 });
    const status = node.status;
    node.status = () => { const st = status(); return st.next_block_seq >= node.reservation!.max_call_minutes ? { ...st, next_block_due_ms: null } : st; };
    // The most agreed before Ring: exactly the 20 minutes held, no room for one more.
    const s = session(node, undefined, true, undefined, 20 * (BLOCK + FEE));
    const asked: number[] = [];
    s.deps.goOn = renewing(node, asked);
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(18 * 60_000);
    expect(s.last().reservationMaxMsat).toBe(20 * (BLOCK + FEE));
    await s.minutes.goOn();
    expect(asked).toEqual([20]);
    expect(s.last()).toMatchObject({ goOnAnswer: 'gone_on', reservationMaxMsat: 40 * (BLOCK + FEE) });
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    // Minute 21 and on are paid from the stretch pressed; nothing stopped.
    expect(s.deps.pay).toHaveBeenCalledTimes(22);
    expect(s.stops).toEqual([]);
  });

  it('a press never asks for more than the box lets one call last in all', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 6 });
    const s = session(node, undefined, true, undefined, 6 * (BLOCK + FEE), 10, 9);
    const asked: number[] = [];
    s.deps.goOn = renewing(node, asked);
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(s.last().boxMostMinutes).toBe(9);
    await s.minutes.goOn();
    expect(asked).toEqual([3]);
    // At the most: no press goes to the host at all.
    await vi.advanceTimersByTimeAsync(10);
    expect(s.last().reservation?.max_call_minutes).toBe(9);
    await s.minutes.goOn();
    expect(asked).toEqual([3]);
  });

  it('with nothing known of the box yet, a press is offered only as far as the host itself renews', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 6 });
    const status = node.status;
    node.status = () => ({ ...status(), host_most_minutes: 8 });
    const s = session(node, undefined, true, undefined, 6 * (BLOCK + FEE), 10);
    const asked: number[] = [];
    s.deps.goOn = renewing(node, asked);
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(s.last().boxMostMinutes).toBe(8);
    await s.minutes.goOn();
    expect(asked).toEqual([2]);
  });

  it('a box whose call limit is 10 is asked for 10 by one press, whatever the first hold held', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 6 });
    const status = node.status;
    node.status = () => { const st = status(); return st.next_block_seq >= node.reservation!.max_call_minutes ? { ...st, next_block_due_ms: null } : st; };
    const s = session(node, undefined, true, undefined, 6 * (BLOCK + FEE), 10);
    const asked: number[] = [];
    s.deps.goOn = renewing(node, asked);
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(s.last().boxMinutes).toBe(10);
    await s.minutes.goOn();
    expect(asked).toEqual([10]);
    expect(s.last()).toMatchObject({ goOnAnswer: 'gone_on', reservationMaxMsat: 16 * (BLOCK + FEE) });
  });

  it('a press whose answer was lost, then applied: the host\'s raise arrives on its own, the card says gone on, and minute 21 is paid', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 20 });
    const most = 20 * (BLOCK + FEE);
    let host: { most: number, confirmed: number } | null = null;
    const status = node.status;
    node.status = () => {
      const st = status();
      const base = st.next_block_seq >= node.reservation!.max_call_minutes ? { ...st, next_block_due_ms: null } : st;
      return host ? { ...base, host_most_msat: host.most, host_confirmed_msat: host.confirmed } : base;
    };
    const s = session(node, undefined, true, undefined, most);
    const asked: number[] = [];
    const applied = renewing(node, asked);
    // The box applied the press; its answer never came back.
    s.deps.goOn = vi.fn(async (peer: string, call: string, minutes: number) => { await applied(peer, call, minutes); return fail('call_go_on_unknown'); });
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(18 * 60_000);
    await s.minutes.goOn();
    expect(s.last()).toMatchObject({ goOnAnswer: 'unknown', heldMinutes: 20, reservationMaxMsat: most });
    // A host read that is not the confirmed hold yet changes nothing.
    host = { most: 2 * most, confirmed: most };
    await vi.advanceTimersByTimeAsync(5_000);
    expect(s.last()).toMatchObject({ goOnAnswer: 'unknown', reservationMaxMsat: most });
    // The next minute's read found exactly the asked hold: the host raised the most and confirmed it.
    host = { most: 2 * most, confirmed: node.reservation!.reserved_msat };
    await vi.advanceTimersByTimeAsync(5_000);
    expect(s.last()).toMatchObject({ goOnAnswer: 'gone_on', reservationMaxMsat: 2 * most, heldMinutes: null });
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(22);
    expect(s.stops).toEqual([]);
  });

  it('a lost answer keeps the minutes confirmed before the press, even if the poll replaced the hold meanwhile', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 2 });
    const s = session(node);
    s.deps.goOn = vi.fn(async () => {
      node.reservation!.max_call_minutes += 7;
      await s.minutes.refresh();
      return fail('call_go_on_unknown');
    });
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(1);
    await s.minutes.goOn();
    expect(s.last()).toMatchObject({ goOnAnswer: 'unknown', heldMinutes: 2 });
  });

  it('a press at the last second goes on; renewed twice, each press once', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 20 });
    // As the node reports it: after the hold's last minute no block is due (it ends the call at its boundary).
    const status = node.status;
    node.status = () => { const st = status(); return st.next_block_seq >= node.reservation!.max_call_minutes ? { ...st, next_block_due_ms: null } : st; };
    const s = session(node);
    const asked: number[] = [];
    s.deps.goOn = renewing(node, asked);
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(1);
    // To 19:59: blocks 0..19 paid; the held time ends at 20:00.
    await vi.advanceTimersByTimeAsync(19 * 60_000 + 59_000 - 1);
    expect(s.stops).toEqual([]);
    expect(s.deps.pay).toHaveBeenCalledTimes(20);
    expect(callEndsAt(s.last())).toBe(node.answeredAt + 20 * 60_000);
    await s.minutes.goOn();
    expect(s.last().goOnAnswer).toBe('gone_on');
    await s.minutes.refresh();
    expect(callEndsAt(s.last())).toBe(node.answeredAt + 40 * 60_000);
    // On to 39:59 with no second press: nothing asked.
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(asked).toEqual([20]);
    expect(s.deps.pay).toHaveBeenCalledTimes(40);
    await s.minutes.goOn();
    await s.minutes.refresh();
    expect(asked).toEqual([20, 20]);
    expect(callEndsAt(s.last())).toBe(node.answeredAt + 60 * 60_000);
    expect(s.stops).toEqual([]);
  });

  it('a stop past the hold is marked as the hold used up; a hold above the consent is not', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 1 });
    const s = session(node);
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.stops.map((x) => [x.code, x.pastHold])).toEqual([['hold_refused', true]]);
    const host = session(fakeNode({ now: () => Date.now() }), async () => fail('call_minutes_above_hold', 'past the hold'));
    await host.confirmed();
    host.minutes.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.stops.map((x) => [x.code, x.pastHold])).toEqual([['hold_refused', true]]);
    const above = session(fakeNode({ now: () => Date.now() }), async () => fail('call_hold_above_consent', ABOVE));
    await above.confirmed();
    above.minutes.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(above.stops.map((x) => [x.code, x.pastHold])).toEqual([['hold_refused', undefined]]);
  });

  it('the sum of paid receipts stops a minute when the node’s spent figure lags', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 2 });
    const settle = node.settle;
    node.settle = (seq) => { settle(seq); node.reservation!.spent_msat = 0; };
    const s = session(node);
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(2);
    expect(s.stops[0]?.code).toBe('hold_refused');
  });

  it('a direct call (no routing fee), with its hold above the minutes, is not cut short', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 3 });
    node.reservation = { ...node.reservation!, per_block_fee_msat: 0, reserved_msat: 3 * BLOCK + 1_000, remaining_msat: 3 * BLOCK + 1_000 };
    const settle = node.settle;
    node.settle = (seq) => { settle(seq); node.reservation!.spent_msat = (seq + 1) * BLOCK; };
    const s = session(node, async (_peer, _call, seq) => { node.settle(seq); return ok({ ...receipt(seq), total_msat: BLOCK, max_routing_fee_msat: 0 }); });
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(1);
    for (let i = 0; i < 2; i++) await vi.advanceTimersByTimeAsync(60_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(3);
    expect(s.stops).toEqual([]);
  });

  it('pays no minute before the owner confirms the node’s exact hold, then pays block 0', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 60 });
    const s = session(node);
    await s.minutes.refresh();
    expect(s.deps.hold).toHaveBeenLastCalledWith(A, ID, null);
    expect(s.last()).toMatchObject({ confirmed: false, reservation: { max_call_minutes: 60, reserved_msat: 60 * (BLOCK + FEE) } });
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(STATUS_POLL_MS * 2);
    expect(s.deps.pay).not.toHaveBeenCalled();
    await s.minutes.confirm();
    // The confirmation names the node's own total; the host checks it is still that hold.
    expect(s.deps.hold).toHaveBeenLastCalledWith(A, ID, 60 * (BLOCK + FEE));
    await vi.advanceTimersByTimeAsync(0);
    expect(s.deps.pay).toHaveBeenCalledTimes(1);
    expect(s.deps.pay).toHaveBeenLastCalledWith(A, ID, 0);
    s.minutes.dispose();
  });

  it('no reservation at the node: the host refuses the hold and hangs up, and no minute is ever paid', async () => {
    const node = fakeNode({ now: () => Date.now(), reservation: false });
    const s = session(node, undefined, true, async () => fail('call_no_reservation', 'Your node keeps no reservation for this call’s minutes, so the app pays none of them. No minute was paid. The app hung up the call; your node releases what it held.'));
    await s.minutes.refresh();
    expect(s.stops).toEqual([{ code: 'hold_refused', message: expect.stringContaining('keeps no reservation'), raw: expect.stringContaining('keeps no reservation') }]);
    expect(s.stops[0].message).toContain('does not match what you agreed to');
    s.minutes.start();
    await s.minutes.confirm();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(s.deps.pay).not.toHaveBeenCalled();
    expect(s.deps.hold).toHaveBeenCalledTimes(1);
  });

  it('a hold above the consent is hung up by the host before block 0: zero minutes paid', async () => {
    const node = fakeNode({ now: () => Date.now(), perBlock: BLOCK * 2 });
    const s = session(node, undefined, true, async () => fail('call_hold_above_consent', ABOVE));
    await s.minutes.refresh();
    expect(s.stops.map((x) => x.code)).toEqual(['hold_refused']);
    expect(s.stops[0].message).toContain(ABOVE);
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(s.deps.pay).not.toHaveBeenCalled();
  });

  it('a block the host refuses for the hold stops the call; a changed hold must be confirmed again', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const s = session(node, async () => fail('call_hold_above_consent', ABOVE));
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.stops.map((x) => x.code)).toEqual(['hold_refused']);
    expect(s.deps.pay).toHaveBeenCalledTimes(1);
    // The hold changed between the card and the confirmation: not confirmed, read again, nothing paid.
    const changed = session(fakeNode({ now: () => Date.now() }), undefined, true,
      vi.fn(async (_p: string, _c: string, confirm: number | null) => confirm === null ? ok(node.status()) : fail('call_hold_changed', 'Your node’s hold for this call is not the one you confirmed.')));
    await changed.minutes.refresh();
    await changed.minutes.confirm();
    expect(changed.last()).toMatchObject({ confirmed: false, confirming: false, holdError: expect.stringContaining('not the one you confirmed') });
    changed.minutes.start();
    await vi.advanceTimersByTimeAsync(STATUS_POLL_MS * 2);
    expect(changed.deps.pay).not.toHaveBeenCalled();
    changed.minutes.dispose();
  });

  it('pays block 0 at the answer and each next block when the node says it is due, never naming an amount', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const s = session(node);
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.deps.pay).toHaveBeenCalledTimes(1);
    expect(s.deps.pay).toHaveBeenLastCalledWith(A, ID, 0);
    // The running cost is the node's: one block spent, the rest still reserved.
    expect(s.last().reservation).toMatchObject({ spent_msat: BLOCK + FEE, remaining_msat: 239 * (BLOCK + FEE) });
    expect(s.last().blocks).toBe(1);
    // Block 1 is due 20 s before block 0 ends (40 s after the answer), not earlier.
    await vi.advanceTimersByTimeAsync(39_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(2);
    expect(s.deps.pay).toHaveBeenLastCalledWith(A, ID, 1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(3);
    expect(s.last()).toMatchObject({ blocks: 3, stop: null, paying: false });
    expect(s.stops).toEqual([]);
    s.minutes.dispose();
  });

  it('pays nothing when the node reserved a higher per-minute price than the owner agreed to', async () => {
    const node = fakeNode({ now: () => Date.now(), perBlock: BLOCK + 1 });
    const s = session(node);
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.deps.pay).not.toHaveBeenCalled();
    expect(s.stops).toEqual([{ code: 'price_changed', message: expect.stringContaining('asks more per minute') }]);
  });

  it('their node now asks more per minute: the block is refused and the call stops', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const s = session(node, async () => fail('call_price_changed'));
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.stops.map((x) => x.code)).toEqual(['price_changed']);
  });

  it('a refused minute stops the call with the refusal, and nothing else is paid', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const s = session(node, async () => fail('grant_paused', 'Your node paused spending after failed payments. Nothing was sent.'));
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.stops).toHaveLength(1);
    expect(s.stops[0].code).toBe('payment_failed');
    expect(s.stops[0].message).toContain('could not be paid');
    expect(s.stops[0].message).toContain('paused spending');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(1);
  });

  it('a minute the node did not dispatch is tried again a few times, then the call stops', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const s = session(node, async () => fail('not_dispatched', 'Nothing was paid.'));
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(RETRY_MS * MAX_ATTEMPTS + 1);
    expect(s.deps.pay).toHaveBeenCalledTimes(MAX_ATTEMPTS);
    expect(s.stops.map((x) => x.code)).toEqual(['payment_failed']);
  });

  // The refusal a real node gives while its chain source is silent.
  const NOT_READY = 'Money is not ready yet. Your box will retry automatically.';

  it('a minute refused for a passing reason keeps the call: tried again, paid once when it clears', async () => {
    // `call_uplink_silent`: the host carries no audio from this device right now; audio again, and the minute is paid.
    expect(provenUnpaid('call_uplink_silent')).toBe(true);
    for (const code of ['not_ready', 'peer_not_ready', 'grant_rate_limited', 'grant_velocity', 'call_liquidity_unavailable', 'call_uplink_silent']) {
      const node = fakeNode({ now: () => Date.now() });
      let refusals = 8;
      const s = session(node, async (_peer, _call, seq) => {
        if (refusals-- > 0) return fail(code, NOT_READY);
        node.settle(seq);
        return ok(receipt(seq));
      });
      await s.confirmed();
      s.minutes.start();
      await vi.advanceTimersByTimeAsync(RETRY_MS * 8 + 1);
      expect(s.stops, code).toEqual([]);
      expect(s.deps.pay, code).toHaveBeenCalledTimes(9);
      expect(node.seq, code).toBe(1);
      expect((s.deps.pay as ReturnType<typeof vi.fn>).mock.calls.every(([, , seq]) => seq === 0), code).toBe(true);
      expect(s.last().receiptsMsat, code).toBe(BLOCK + FEE);
      s.minutes.dispose();
    }
  });

  it('a paid minute starts the count of passing refusals again', async () => {
    // Silent for a while before each of two minutes: more refusals in all than one minute may have in a row.
    const node = fakeNode({ now: () => Date.now() });
    const each = PASSING_MAX_ATTEMPTS - 5;
    let refusals = each;
    const s = session(node, async (_peer, _call, seq) => {
      if (refusals-- > 0) return fail('call_uplink_silent', 'This device is sending no call audio, so this minute was not paid. Nothing was paid.');
      node.settle(seq);
      return ok(receipt(seq));
    });
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(RETRY_MS * each + 1);
    expect(node.seq).toBe(1);
    refusals = each;
    await vi.advanceTimersByTimeAsync(40_000 + RETRY_MS * each + 1);
    expect(each * 2).toBeGreaterThan(PASSING_MAX_ATTEMPTS);
    expect(s.stops).toEqual([]);
    expect(node.seq).toBe(2);
    expect(s.deps.pay).toHaveBeenCalledTimes(each * 2 + 2);
    s.minutes.dispose();
  });

  it('a passing refusal is tried again only while paid time and grace remain', async () => {
    const node = fakeNode({ now: () => Date.now() });
    let refusing = false;
    const s = session(node, async (_peer, _call, seq) => {
      if (refusing) return fail('not_ready', NOT_READY);
      node.settle(seq);
      return ok(receipt(seq));
    });
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(node.seq).toBe(1);
    refusing = true;
    // Block 1 falls due 20 seconds before the paid time ends; the node's grace ends 10 seconds after it.
    await vi.advanceTimersByTimeAsync(39_000);
    (s.deps.pay as ReturnType<typeof vi.fn>).mockClear();
    await vi.advanceTimersByTimeAsync(20_000 + BLOCK_GRACE_MS);
    const tries = (s.deps.pay as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(tries).toBeGreaterThan(MAX_ATTEMPTS);
    expect(tries).toBeLessThanOrEqual(PASSING_MAX_ATTEMPTS);
    expect(s.stops.map((x) => x.code)).toEqual(['payment_failed']);
    expect(s.stops[0].message).toContain('could not be paid');
    await vi.advanceTimersByTimeAsync(120_000);
    expect((s.deps.pay as ReturnType<typeof vi.fn>).mock.calls.length).toBe(tries);
    expect(node.seq).toBe(1);
  });

  it('a call that never paid its first minute stops trying after the bound', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const s = session(node, async () => fail('not_ready', NOT_READY));
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(RETRY_MS * PASSING_MAX_ATTEMPTS + 1);
    expect(s.deps.pay).toHaveBeenCalledTimes(PASSING_MAX_ATTEMPTS);
    expect(s.stops.map((x) => x.code)).toEqual(['payment_failed']);
    expect(node.seq).toBe(0);
  });

  it('the call ending stops the tries of a passing refusal', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const s = session(node, async () => fail('not_ready', NOT_READY));
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(RETRY_MS + 1);
    expect(s.deps.pay).toHaveBeenCalledTimes(2);
    s.minutes.finish();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(2);
    expect(s.stops).toEqual([]);
  });

  it('a budget that has no room ends the call at once with its own plain reason, in both languages', async () => {
    for (const code of ['budget_exhausted', 'ceiling_exhausted']) {
      for (const [language, words] of [['en', 'You have reached your budget'], ['da', 'Du har nået dit budget']] as const) {
        setLanguagePref(language);
        const node = fakeNode({ now: () => Date.now() });
        const s = session(node, async () => fail(code, 'You have used 42 sats of 50 sats for this contact in the last 24 hours, and this costs 10 sats. Raise the budget to send.'));
        await s.confirmed();
        s.minutes.start();
        await vi.advanceTimersByTimeAsync(0);
        expect(s.stops.map((x) => x.code), code).toEqual(['budget_limit']);
        expect(s.stops[0].message, code).toContain(words);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(s.deps.pay, code).toHaveBeenCalledTimes(1);
      }
    }
    setLanguagePref('system');
  });

  it.each(['budget_exhausted', 'ceiling_exhausted'])('keeps the exact %s refusal when stopping the minutes', async code => {
    const node = fakeNode({ now: () => Date.now() });
    const message = 'You have used 42 sats of 50 sats for this contact in the last 24 hours, and this costs 10 sats. Raise the budget to send.';
    const s = session(node, async () => fail(code, message));
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.last().stop).toMatchObject({ code: 'budget_limit', limit: { code, message } });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(1);
    expect(node.reservation!.spent_msat).toBe(0);
  });

  it('keeps an exhausted node grant for display without changing the payment failure or retrying', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const message = "Your node's spend budget has 8 sats left, less than this costs. Nothing was sent. Ask for a new budget.";
    const s = session(node, async () => fail('grant_exhausted', message));
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.last().stop).toMatchObject({ code: 'payment_failed', limit: { code: 'grant_exhausted', message } });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(1);
    expect(node.reservation!.spent_msat).toBe(0);
  });

  it('a minute whose result is unknown is never paid again on top of it', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const s = session(node, async () => fail('spend_unknown', 'The node did not return a complete response.'));
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.stops.map((x) => x.code)).toEqual(['payment_unknown']);
    expect(s.stops[0].message).toContain('Check the pending result');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(1);
  });

  it('the call ends while a minute is being paid and its result is lost: the view says so, nothing is paid again', async () => {
    const node = fakeNode({ now: () => Date.now() });
    let answer: (r: Outcome<CallReceipt>) => void = () => {};
    const s = session(node, () => new Promise((resolve) => { answer = resolve; }));
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.deps.pay).toHaveBeenCalledTimes(1);
    s.minutes.finish();
    answer(fail('spend_unknown', 'The node did not return a complete response.'));
    await vi.advanceTimersByTimeAsync(0);
    expect(s.last().lostMinute).toBe(true);
    expect(s.stops).toEqual([]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(1);
  });

  it('a minute that came back paid or proven unpaid after the call ended is not lost', async () => {
    for (const reply of [ok(receipt(0)), fail('not_dispatched', 'Nothing was paid.'), fail('call_not_live', 'Nothing was paid.')]) {
      const node = fakeNode({ now: () => Date.now() });
      let answer: (r: Outcome<CallReceipt>) => void = () => {};
      const s = session(node, () => new Promise((resolve) => { answer = resolve; }));
      await s.confirmed();
      s.minutes.start();
      await vi.advanceTimersByTimeAsync(0);
      s.minutes.finish();
      answer(reply);
      await vi.advanceTimersByTimeAsync(0);
      expect(s.last().lostMinute).toBe(false);
      s.minutes.dispose();
    }
  });

  it('a paid minute that comes back after the call ended is not unknown, through the whole settlement poll', async () => {
    for (const [code, undelivered] of [['failed_paid', false], ['payment_settled_undelivered', true]] as const) {
      const node = fakeNode({ now: () => Date.now() });
      let answer: (r: Outcome<CallReceipt>) => void = () => {};
      const s = session(node, () => new Promise((resolve) => { answer = resolve; }));
      await s.confirmed();
      s.minutes.start();
      await vi.advanceTimersByTimeAsync(0);
      s.minutes.finish();
      answer(fail(code));
      await vi.advanceTimersByTimeAsync(25_000);
      expect(s.last().final, code).toBe(true);
      expect(s.views.some((v) => v.lostMinute), code).toBe(false);
      expect(s.last().undeliveredMinute, code).toBe(undelivered);
      expect(s.stops, code).toEqual([]);
      expect(s.deps.pay, code).toHaveBeenCalledTimes(1);
    }
  });

  it('an undelivered minute keeps its settled price only when the host reported it; never a ceiling', async () => {
    for (const [undelivered, price] of [[{ paid_msat: 10_000, retry: true }, 10_000], [undefined, undefined], [{ paid_msat: 0, retry: true }, undefined]] as const) {
      const node = fakeNode({ now: () => Date.now() });
      let answer: (r: Outcome<CallReceipt>) => void = () => {};
      const s = session(node, () => new Promise((resolve) => { answer = resolve; }));
      await s.confirmed();
      s.minutes.start();
      await vi.advanceTimersByTimeAsync(0);
      s.minutes.finish();
      answer({ ok: false, error: { code: 'payment_settled_undelivered', message: 'Paid, not delivered.', ...(undelivered ? { undelivered } : {}) } });
      await vi.advanceTimersByTimeAsync(25_000);
      expect(s.last().undeliveredMinute).toBe(true);
      expect(s.last().undeliveredPaidMsat).toBe(price);
      s.minutes.dispose();
    }
  });

  it('an unknown minute while the call runs ends it through End, which checks that minute itself', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const s = session(node, async () => fail('spend_unknown', 'The node did not return a complete response.'));
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.stops.map((x) => x.code)).toEqual(['payment_unknown']);
    expect(s.last().lostMinute).toBe(false);
  });

  it('Unpaid: the node ended the call after its paid time and grace ran out', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const s = session(node);
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(0);
    // Paying stops elsewhere (say, the app was suspended): the node ends the call once grace runs out.
    node.ended = true;
    vi.setSystemTime(node.paidUntil! + BLOCK_GRACE_MS + 1);
    await vi.advanceTimersByTimeAsync(STATUS_POLL_MS);
    expect(s.stops.map((x) => x.code)).toEqual(['unpaid']);
    expect(s.stops[0].message).toBe('Payment for the call stopped, so their node ended it.');
  });

  it('the node ended the call for another reason: their hangup gets a moment to name it first', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const s = session(node);
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(0);
    node.ended = true;
    await vi.advanceTimersByTimeAsync(STATUS_POLL_MS);
    expect(s.stops).toEqual([]);
    await vi.advanceTimersByTimeAsync(ENDED_CONFIRM_MS);
    expect(s.stops.map((x) => x.code)).toEqual(['node_ended']);
  });

  it('a block the node keeps refusing as not live ends with node_ended, never as an unknown payment', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const s = session(node, async () => fail('call_not_live', 'The node refused this call signal before payment. Nothing was paid.'));
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(s.deps.pay).toHaveBeenCalledTimes(MAX_ATTEMPTS);
    expect(s.stops.map((x) => x.code)).toEqual(['node_ended']);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(MAX_ATTEMPTS);
  });

  it('a minute refused at the call\'s time limit ends the call once, never as an unknown payment', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const said = 'This call has reached its longest time. The next minute was not paid. Call again to keep talking.';
    const s = session(node, async () => fail('call_duration_cap', said));
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(1);
    expect(s.stops.map((x) => [x.code, x.raw])).toEqual([['node_ended', said]]);
  });

  it('after the call it pays nothing more and reads the node until the reservation is released', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const s = session(node);
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(0);
    s.minutes.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.last().settled).toBe(false);
    node.close();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(s.last()).toMatchObject({ settled: true, final: true });
    expect(s.last().reservation).toMatchObject({ spent_msat: BLOCK + FEE, released_msat: 239 * (BLOCK + FEE), closed: true });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(1);
    expect(s.stops).toEqual([]);
  });

  /** A session whose call can end from inside a published view, as the call engine's own checks do. */
  function endable(node: ReturnType<typeof fakeNode>, clock: { skew: number }, endOn: (v: MinutesView) => boolean, canPay?: () => boolean) {
    const deps: MinutesDeps = {
      status: vi.fn(async () => ok(node.status())),
      hold: vi.fn(async () => ok(node.status())),
      pay: vi.fn(async (_peer: string, _call: string, seq: number) => { node.settle(seq); return ok(receipt(seq)); }),
    };
    const views: MinutesView[] = [];
    let ending = false;
    const minutes = createCallMinutes({
      peer: A, callId: ID, agreedBlockMsat: BLOCK, reservationMaxMsat: QUOTE.reservation_max_msat!, pays: true, deps,
      now: () => Date.now() + clock.skew, canPay,
      onChange: (v) => { views.push(v); if (!ending && endOn(v)) { ending = true; minutes.finish(); } },
      onStop: () => {},
    });
    return { minutes, deps, views, last: () => views[views.length - 1] };
  }

  it('a status that ends the call when it is shown is followed by no payment, though a minute is due', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const clock = { skew: 0 };
    let endNow = false;
    const s = endable(node, clock, () => endNow);
    await s.minutes.refresh();
    await s.minutes.confirm();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(1);
    // The next poll arrives late, with block 1 overdue; showing it ends the call.
    clock.skew = 21_000;
    endNow = true;
    await vi.advanceTimersByTimeAsync(STATUS_POLL_MS);
    expect(s.deps.pay).toHaveBeenCalledTimes(1);
    // Ended: the session reads the node until it releases the reservation, and never pays again.
    node.close();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(1);
    expect(s.last()).toMatchObject({ paying: false, settled: true, final: true });
  });

  it('a call that ends when the payment is announced is not paid', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const s = endable(node, { skew: 0 }, (v) => v.paying);
    await s.minutes.refresh();
    await s.minutes.confirm();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(s.deps.pay).not.toHaveBeenCalled();
    expect(s.last().paying).toBe(false);
  });

  it('pays nothing for a call that is no longer going on', async () => {
    const node = fakeNode({ now: () => Date.now() });
    let going = true;
    const s = endable(node, { skew: 0 }, () => false, () => going);
    await s.minutes.refresh();
    await s.minutes.confirm();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.deps.pay).toHaveBeenCalledTimes(1);
    going = false;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(s.deps.pay).toHaveBeenCalledTimes(1);
    s.minutes.dispose();
  });

  it('a call its node no longer lists retires the last reservation snapshot: never shown as still held', async () => {
    const node = fakeNode({ now: () => Date.now() });
    let listed = true;
    const s = session(node);
    s.deps.status = vi.fn(async () => ok(listed ? node.status() : null));
    await s.confirmed();
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.last().reservation).toMatchObject({ closed: false });
    s.minutes.finish();
    listed = false;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(s.last()).toMatchObject({ settled: true, final: true, reservation: null });
    expect(s.last().receiptsMsat).toBe(BLOCK + FEE);
  });

  it('the callee only watches: it never pays, and ends when its node ends the call unpaid', async () => {
    const node = fakeNode({ now: () => Date.now(), reservation: false });
    node.settle(0);
    const s = session(node, undefined, false);
    s.minutes.start();
    await vi.advanceTimersByTimeAsync(STATUS_POLL_MS * 3);
    node.ended = true;
    vi.setSystemTime(node.paidUntil! + BLOCK_GRACE_MS + 1);
    await vi.advanceTimersByTimeAsync(STATUS_POLL_MS);
    expect(s.deps.pay).not.toHaveBeenCalled();
    expect(s.stops.map((x) => x.code)).toEqual(['unpaid']);
  });

  it('media waits for the node to report the first minute paid, and gives up when the call ends or the window runs out', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const status = async () => ok(node.status());
    const paid = waitUntilPaid(status, A, ID, () => Date.now());
    await vi.advanceTimersByTimeAsync(3_000);
    node.settle(0);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(paid).resolves.toBe(true);
    const ended = fakeNode({ now: () => Date.now() });
    const refused = waitUntilPaid(async () => ok(ended.status()), A, ID, () => Date.now());
    ended.ended = true;
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(refused).resolves.toBe(false);
    const never = waitUntilPaid(async () => ok(fakeNode({ now: () => Date.now() }).status()), A, ID, () => Date.now());
    await vi.advanceTimersByTimeAsync(31_000);
    await expect(never).resolves.toBe(false);
  });
});

describe('the call engine with paid minutes', () => {
  const stream = () => {
    const tracks = [{ kind: 'audio', enabled: true, stop: vi.fn() }];
    return { getTracks: () => tracks, getAudioTracks: () => tracks, getVideoTracks: () => [], addTrack: () => {}, removeTrack: () => {} } as unknown as MediaStream;
  };
  function engine(minutes: MinutesDeps, refuse?: () => Promise<Outcome<CallReceipt>>, grant?: NodeGrantSummary, more: Partial<CallDeps> = {}) {
    const views: CallView[] = [];
    const signals: { kind: number; plaintext: string; minutes?: unknown }[] = [];
    const ended: string[] = [];
    const deps: CallDeps = {
      routed: true,
      minutes,
      ...(grant ? { grant: () => grant } : {}),
      ...more,
      quote: async () => ok(QUOTE),
      signal: async (_peer, kind, plaintext, _max, consent) => {
        signals.push({ kind, plaintext, ...(consent ? { minutes: consent } : {}) });
        if (refuse) return refuse();
        return ok({ operation_id: `op-${kind}`, message_id: 'm', kind, amount_msat: 1, total_msat: 1, max_routing_fee_msat: 0, delivered: true, accepted: true, sent_at_ms: 0 });
      },
      getUserMedia: async () => stream(),
      peerConnection: () => {
        const conn = { connectionState: 'new', onconnectionstatechange: null, localDescription: null as unknown };
        return Object.assign(conn, {
          iceGatheringState: 'complete', iceConnectionState: 'new',
          addTrack: () => ({}), createOffer: async () => ({ type: 'offer', sdp: 'x' }), createAnswer: async () => ({ type: 'answer', sdp: 'x' }),
          setLocalDescription: async (d: unknown) => { conn.localDescription = d; },
          setRemoteDescription: async () => {}, addIceCandidate: async () => {}, getStats: async () => new Map(), close: () => {}, restartIce: () => {},
          addEventListener: () => {}, removeEventListener: () => {},
        }) as unknown as RTCPeerConnection;
      },
      now: () => Date.now(),
      onView: (v) => views.push(v),
      onStreams: () => {},
      newCallId: () => ID,
      endCall: async (callId) => { ended.push(callId); return ok({ op_id: 'end', kind: 'call_hangup', peer: A, call_id: ID, state: 'settled', cap_msat: 6_000, paid_msat: 6_000, message_id: 'h' } as never); },
    };
    return { engine: createCallEngine(deps), views, signals, ended, last: () => views[views.length - 1] };
  }
  const minutesOf = (node: ReturnType<typeof fakeNode>, pay: MinutesDeps['pay'], hold?: MinutesDeps['hold']): MinutesDeps =>
    ({ status: vi.fn(async () => ok(node.status())), hold: vi.fn(hold ?? (async () => ok(node.status()))), pay });
  const answer = (e: ReturnType<typeof engine>) => e.engine.receive({ id: 'ans', kind: 401, sender: A, recipient: OWN, timestamp: 0, plaintext: JSON.stringify({ v: 1, call_id: ID, sdp: nodeRoutedSdp('answer', ID) }), payment_amount_msat: 1 }, OWN);

  it('a refused Accept clears its short-approval line once a later Accept goes through', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const grant: NodeGrantSummary = { budget_msat: 2_000_000, remaining_msat: 2_000_000, per_call_max_msat: 2_000_000, expires_at_ms: Date.now() + 5 * 60_000, envelopes: null } as NodeGrantSummary;
    const e = engine(minutesOf(node, vi.fn()), undefined, grant);
    await e.engine.receive({ id: 'off', kind: 400, sender: A, recipient: OWN, timestamp: 0,
      plaintext: JSON.stringify({ v: 1, call_id: ID, media: 'audio', sdp: nodeRoutedSdp('offer', ID) }), payment_amount_msat: 1 }, OWN);
    await e.engine.accept(QUOTE);
    expect(e.last()).toMatchObject({ phase: 'incoming' });
    expect(e.last().error).toMatch(/ends in/);
    grant.expires_at_ms = Date.now() + 86_400_000;   // the box owner approves a whole day
    await e.engine.accept(QUOTE);
    expect(e.signals.map((x) => x.kind)).toEqual([401]);
    expect(e.last().phase).not.toBe('incoming');
    expect(e.last().error ?? '').not.toMatch(/ends in/);
  });

  it('one action: a call placed without the Ring tap’s mark never confirms its own hold; the Ring tap’s call does, once', async () => {
    const confirmsOf = (m: MinutesDeps) => (m.hold as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[2] !== null);
    // Any caller of place() that is not a Ring button (an assistant, a link, a notification): no mark, no consent.
    const plain = minutesOf(fakeNode({ now: () => Date.now() }), vi.fn());
    const a = engine(plain);
    await a.engine.place(A, 'audio', QUOTE);
    await vi.waitFor(() => expect((plain.hold as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(confirmsOf(plain)).toEqual([]);
    expect(a.last().minutes).toMatchObject({ confirmed: false });
    a.engine.dismiss();
    // The same call from the Ring button.
    const node = fakeNode({ now: () => Date.now() });
    const rung = minutesOf(node, vi.fn());
    const b = engine(rung);
    await b.engine.place(A, 'audio', QUOTE, true);
    await vi.waitFor(() => expect(confirmsOf(rung)).toEqual([[A, ID, node.reservation!.reserved_msat]]));
    await vi.waitFor(() => expect(b.last().minutes).toMatchObject({ confirmed: true }));
    await new Promise((r) => setTimeout(r, 50));
    expect(confirmsOf(rung)).toHaveLength(1);
    b.engine.dismiss();
  });

  it('one action: only the two Ring buttons mark a call as placed by Ring, anywhere in the app', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const files: string[] = [];
    const walk = (dir: string) => { for (const f of readdirSync(dir)) { const p = join(dir, f); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f)) files.push(p); } };
    const sourceRoot = join(__dirname, '..', 'src');
    walk(sourceRoot);
    // Every call of the engine's place() with a fourth argument, and every other way to arm the session.
    const marked: string[] = [];
    const armed: string[] = [];
    for (const file of files) {
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (/\.place\([^;]*,[^;]*,[^;]*,[^;)]+\)/.test(line)) marked.push(`${sourceRelativePath(sourceRoot, file)}: ${line.trim()}`);
        if (/confirmWithinAgreed\s*:/.test(line) && !/^\s*(\*|\/\/)/.test(line)) armed.push(`${sourceRelativePath(sourceRoot, file)}: ${line.trim()}`);
      }
    }
    // One place marks a call as placed by Ring, after the Ring check (`ringCall`).
    expect(marked).toEqual(['control/Shell.tsx: return calls.place(peer, media, q, true, startedFrom ?? null);']);
    // The session is armed in one place, and only from that mark.
    expect(armed).toEqual(['control/call.ts: confirmWithinAgreed: pays && byRing,']);
    // placeCallByRing, the action that carries the mark, is called only by the Ring buttons' own place().
    const shell = readFileSync(join(__dirname, '..', 'src', 'control', 'Shell.tsx'), 'utf8');
    expect(shell.match(/placeCallByRing\(/g)).toHaveLength(1);
    // ringCall's callers: the Ring button's action and Ring on an ended call.
    expect(shell.split('\n').filter((l) => /[^.\w]ringCall\(/.test(l)).map((l) => l.trim())).toEqual([
      'placeCallByRing: (peer, media, quote, startedFrom) => ringCall(peer, media, quote, startedFrom),',
      'callAgain={(peer, media, quote) => { if (callGate() === null) ringCall(peer, media, quote); }}',
    ]);
    expect(shell).not.toMatch(/\bplaceCall\b/);
    expect(shell).toContain('const place = (media: CallMedia) => { const q = quote(); if (q && !off() && priceReady()) return props.actions.placeCallByRing(props.peer, media, q, me); };');
    // Ring on an ended call: its one caller is the priced call-again button.
    const again = shell.split('\n').filter((l) => /callAgain\(/.test(l));
    expect(again).toHaveLength(1);
    expect(again[0]).toContain('data-call-again-confirm');
    // And that place() runs only from the header confirm's Ring button.
    expect(shell.match(/[^.\w]placeInView\(m\)/g)).toHaveLength(1);
    expect(shell.match(/[^.\w]place\(media\)/g)).toHaveLength(1);
    // Ring also waits while the node's 10-minute spending window cannot take the call (a stricter check, never a looser one),
    // and is not there at all while the call does not fit yet (the card says when it will), or while the press can only
    // fail for want of an approval nobody can give now (the card says why). A contact budget too small for
    // the call no longer holds Ring: the press asks one approval sized for the call (`ringCall`).
    expect(shell).toContain('<Show when={!waits() && !cannotRing()}>');
    expect(shell).toContain('data-call-confirm={media()} disabled={off() || !priceReady() || velocity()} onClick={() => { if (off() || !priceReady() || velocity() || waits() || cannotRing()) return; const m = media(); setArmed(null); placeInView(m); }}');
    expect(shell).toContain('if (contactShortFor(peer, q)) {');
  });

  it('one action: the host’s hold confirmation can never raise a Touch ID or approval prompt (it would appear while it rings)', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const host = readFileSync(join(__dirname, '..', 'src-tauri', 'src', 'app.rs'), 'utf8');
    // The command is the window check and do_call_hold, nothing else.
    const cmd = host.slice(host.indexOf('async fn call_hold('), host.indexOf('/// `POST /messages/compose` for one call signal'));
    expect(cmd.length).toBeLessThan(1500);
    expect(cmd.length).toBeGreaterThan(100);
    expect(cmd).toContain('reject_sealed_window(&window)?;');
    expect(cmd).toContain('do_call_hold(state.inner(), &peer, &call_id, confirm_reserved_msat).await');
    // Everything do_call_hold runs: the node's call status, the kept consent, and a hangup when refused.
    const path = host.slice(host.indexOf('async fn hang_up_unpaid_call('), host.indexOf('async fn read_call_status('));
    expect(path.length).toBeLessThan(40_000);
    expect(path).toContain('async fn checked_call_hold(');
    expect(path).toContain('async fn do_call_hold(');
    for (const body of [cmd, path]) {
      expect(body).not.toMatch(/local_owner|owner_approval|enclave|biometr|touch_id|presence|keychain|[a-z_]*sign[a-z_]*\(/i);
    }
  });

  it('the offer carries the minutes agreed before Ring, for the host to keep; never from an owner session', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const e = engine(minutesOf(node, vi.fn()));
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.signals).toEqual([{ kind: 400, plaintext: expect.any(String), minutes: CONSENT }]);
    e.engine.dismiss();
    const owner = engine(minutesOf(node, vi.fn()));
    await owner.engine.place(A, 'audio', { ...QUOTE, minutes_payable: false });
    expect(owner.signals).toEqual([]);
    expect(owner.last()).toMatchObject({ phase: 'ended', error: expect.stringContaining('keeps no reservation for a call’s minutes') });
  });

  it('a hold above the consent ends the call while ringing: the host hung up, no minute was paid', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const pay = vi.fn(async () => ok(receipt(0)));
    const e = engine(minutesOf(node, pay, async () => fail('call_hold_above_consent', ABOVE)));
    await e.engine.place(A, 'audio', QUOTE);
    await vi.waitFor(() => expect(e.last().phase).toBe('ended'));
    expect(e.last().error).toContain(ABOVE);
    expect(e.signals.map((x) => x.kind)).toEqual([400]);
    expect(e.ended).toEqual([ID]);
    await answer(e);
    expect(pay).not.toHaveBeenCalled();
    expect(e.last().paidMsat).toBe(1);
  });

  it('the signed per-payment limit binds one agreed minute; the 6-sat message cap does not', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const grant = (per: number): NodeGrantSummary => ({ expires_at_ms: Date.now() + 86_400_000, budget_msat: 500_000, remaining_msat: 500_000, per_call_max_msat: per, message_per_payment_max_msat: Math.min(per, 6_000), call_per_payment_max_msat: per });
    // A 25-sat minute (its price; the 5-sat allowance stays in the hold): above the owner's 21-sat limit.
    const dear = { ...QUOTE, block_msat: 25_000, reservation_max_msat: 240 * 30_000 };
    const owner = engine(minutesOf(node, vi.fn()), undefined, grant(21_000));
    await owner.engine.place(A, 'audio', dear);
    expect(owner.signals).toEqual([]);
    expect(owner.last()).toMatchObject({ phase: 'ended', error: expect.stringContaining('This call needs up to 25 sats per payment. Your node grant allows 21 sats per payment.') });
    // A 30-sat signed limit: messages stay at 6 sats, the 30-sat minute fits.
    const wide = engine(minutesOf(node, vi.fn()), undefined, grant(30_000));
    await wide.engine.place(A, 'audio', dear);
    expect(wide.signals.map((x) => x.kind)).toEqual([400]);
    wide.engine.dismiss();
  });

  it.each([[10_000, true], [10_001, false]] as const)('compares a minute at its price with the signed limit: block %i', async (block, dials) => {
    // The node pins no routing fee for a usable direct channel; the 5-sat allowance stays in the hold.
    const node = fakeNode({ now: () => Date.now() });
    const grant: NodeGrantSummary = { expires_at_ms: Date.now() + 86_400_000, budget_msat: 500_000, remaining_msat: 500_000,
      per_call_max_msat: 10_000, message_per_payment_max_msat: 6_000, call_per_payment_max_msat: 10_000 };
    const q = { ...QUOTE, offer_msat: 1_000, call_total_msat: 12_000, block_msat: block, reservation_max_msat: 240 * (block + FEE) };
    const e = engine(minutesOf(node, vi.fn()), undefined, grant);
    await e.engine.place(A, 'audio', q);
    if (dials) {
      expect(e.signals.map((x) => x.kind)).toEqual([400]);
      e.engine.dismiss();
    } else {
      expect(e.signals).toEqual([]);
      expect(e.last()).toMatchObject({ phase: 'ended', error: expect.stringContaining(`This call needs up to ${amount(10_001, 'up')} per payment. Your node grant allows ${amount(10_000, 'up')} per payment.`) });
    }
  });

  it('places no call whose hangup the message cap could not pay', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const grant = (message: number): NodeGrantSummary => ({ expires_at_ms: Date.now() + 86_400_000, budget_msat: 500_000, remaining_msat: 500_000,
      per_call_max_msat: 50_000, message_per_payment_max_msat: message, call_per_payment_max_msat: 50_000 });
    // QUOTE's hangup: 1 sat plus a 5-sat routing allowance.
    const tight = engine(minutesOf(node, vi.fn()), undefined, grant(5_999));
    await tight.engine.place(A, 'audio', QUOTE);
    expect(tight.signals).toEqual([]);
    expect(tight.last()).toMatchObject({ phase: 'ended', error: expect.stringContaining('could not be ended') });
    expect(tight.last().error).toContain('Nothing was sent or paid.');
    // A lower signed limit: the owner could approve enough.
    expect(tight.last().error).toContain(`The owner would need to approve at least ${amount(6_000, 'up')} per payment.`);
    const fits = engine(minutesOf(node, vi.fn()), undefined, grant(6_000));
    await fits.engine.place(A, 'audio', QUOTE);
    expect(fits.signals.map((x) => x.kind)).toEqual([400]);
    fits.engine.dismiss();
  });

  it.each([
    ['en', 'A larger per-payment limit would not change that.', 'approve'],
    ['da', 'En højere grænse pr. betaling ville ikke ændre det.', 'godkende'],
  ] as const)('a hangup above the 6-sat message maximum asks for no larger limit (%s)', async (lang, words, ask) => {
    setLanguagePref(lang);
    try {
      const node = fakeNode({ now: () => Date.now() });
      const grant: NodeGrantSummary = { expires_at_ms: Date.now() + 3_600_000, budget_msat: 500_000, remaining_msat: 500_000,
        per_call_max_msat: 50_000, message_per_payment_max_msat: 6_000, call_per_payment_max_msat: 50_000 };
      // A 2-sat hangup plus its 5-sat routing allowance: above what any message payment may carry.
      const e = engine(minutesOf(node, vi.fn()), undefined, grant);
      await e.engine.place(A, 'audio', { ...QUOTE, signal_msat: 2_000 });
      expect(e.signals).toEqual([]);
      const error = e.last().error ?? '';
      expect(error).toContain(words);
      expect(error).toContain(amount(7_000, 'up'));
      expect(error).toContain(amount(6_000, 'up'));
      expect(error).not.toContain(ask);
    } finally {
      setLanguagePref('en');
    }
  });

  it('places no call without the per-minute price the owner agreed to', async () => {
    const e = engine({ status: vi.fn(), hold: vi.fn(), pay: vi.fn() });
    await e.engine.place(A, 'audio', { ...QUOTE, block_msat: null, reservation_max_msat: null });
    expect(e.signals).toEqual([]);
    expect(e.last()).toMatchObject({ phase: 'ended', error: 'Their node does not advertise a per-minute call price, so this call cannot be placed. Nothing was paid.' });
  });

  it('a liquidity or grant refusal of the reservation ends the call with a plain reason, nothing paid', async () => {
    for (const [code, message, words] of [
      ['grant_per_call', 'This is more than the 3,000 sats per payment your node allows. Nothing was sent.', 'reserves the call’s minutes when it rings'],
    ] as const) {
      const e = engine({ status: vi.fn(async () => ok(null)), hold: vi.fn(), pay: vi.fn() }, async () => fail(code, message));
      await e.engine.place(A, 'audio', QUOTE);
      expect(e.last().phase).toBe('ended');
      expect(e.last().error).toContain(words);
      expect(e.last().error).toContain(message);
      expect(e.last().paidMsat).toBe(0);
    }
  });

  it('without a minutes session a liquidity refusal is the app’s own line (EN/DA), the host’s text only under Details', async () => {
    const host = 'Your node’s channel cannot hold this call’s reservation right now. Nothing was paid. Add outbound capacity, then call again.';
    for (const [language, line, nothing] of [
      ['en', 'Your box’s channel can’t carry this call right now. Nothing was paid. If your box just restarted, wait a minute and call again.', 'Nothing was paid'],
      ['da', 'Din boks’ kanal kan ikke bære dette opkald lige nu. Intet blev betalt. Hvis din boks lige er genstartet, så vent et minut og ring igen.', 'Intet blev betalt'],
    ] as const) {
      setLanguagePref(language);
      const e = engine(undefined as unknown as MinutesDeps, async () => fail('call_liquidity_insufficient', host));
      await e.engine.place(A, 'audio', QUOTE);
      expect(e.last().phase).toBe('ended');
      expect(e.last().error).toBe(line);
      expect(e.last().error).toContain(nothing);
      expect(e.last().endRaw).toBe(host);
      expect(e.last().paidMsat).toBe(0);
    }
    setLanguagePref('system');
  });

  it('what was paid for certain is the receipts’ price only; the fee ceilings stay out of the floor', async () => {
    const e = engine(undefined as unknown as MinutesDeps, async () => ok({ operation_id: 'op', message_id: 'm', kind: 400, amount_msat: 10_000, total_msat: 15_000, max_routing_fee_msat: 5_000, delivered: true, accepted: true, sent_at_ms: 0 }));
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.last().paidMsat).toBe(15_000);
    expect(e.last().paidFloorMsat).toBe(10_000);
    // The next call starts from nothing: its floor is its own receipt, not added to the call before.
    await e.engine.hangup();
    expect(e.last().phase).toBe('ended');
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.last().phase).not.toBe('ended');
    expect(e.last().paidFloorMsat).toBe(10_000);
  });

  it('while the box’s own channel is getting its connection, the refusal says that and never too little', async () => {
    const host = 'Your node’s channel cannot hold this call’s reservation right now. Nothing was paid. Add outbound capacity, then call again.';
    for (const minutes of [undefined as unknown as MinutesDeps, { status: vi.fn(async () => ok(null)), hold: vi.fn(), pay: vi.fn() }]) {
      for (const [language, line] of [
        ['en', 'Your box is getting its connection, so the call could not start. Nothing was paid, and your money is there.'],
        ['da', 'Din boks er ved at få forbindelse, så opkaldet kunne ikke begynde. Intet blev betalt, og dine penge er der.'],
      ] as const) {
        setLanguagePref(language);
        const e = engine(minutes, async () => fail('call_liquidity_insufficient', host), undefined, { moneyConnecting: () => true });
        await e.engine.place(A, 'audio', QUOTE);
        expect(e.last().phase).toBe('ended');
        expect(e.last().error).toBe(line);
        expect(e.last().endRaw).toBe(host);
        expect(e.last().paidMsat).toBe(0);
      }
    }
    setLanguagePref('system');
  });

  it('a liquidity refusal does not only ask for capacity: a node just restarted says the same, and waiting is enough', async () => {
    for (const [language, wait, capacity] of [['en', 'wait a minute and call again', 'doesn’t have enough in it for calls'], ['da', 'vent et minut og ring igen', 'ikke nok i sig til opkald']] as const) {
      setLanguagePref(language);
      const e = engine({ status: vi.fn(async () => ok(null)), hold: vi.fn(), pay: vi.fn() },
        async () => fail('call_liquidity_insufficient', 'Your node’s channel cannot hold this call’s reservation right now. Nothing was paid. Add outbound capacity, then call again.'));
      await e.engine.place(A, 'audio', QUOTE);
      expect(e.last().phase).toBe('ended');
      expect(e.last().error).toContain(wait);
      expect(e.last().error).toContain(capacity);
      expect(e.last().error).not.toContain('Add outbound capacity, then');
      expect(e.last().paidMsat).toBe(0);
    }
    setLanguagePref('system');
  });

  it('the box refusing the call for this contact’s budget (grant_recipient) ends it in plain words (EN/DA), nothing held or paid', async () => {
    const cases = [
      ['en', 'Your box turned the call down: this contact’s budget on your box can’t hold the call. Nothing was paid. Press Ring again to approve exactly this call once.'],
      ['da', 'Din boks afviste opkaldet: kontaktens budget på boksen kan ikke rumme opkaldet. Der er ikke betalt noget. Tryk Ring igen for at godkende netop dette opkald én gang.'],
    ] as const;
    try {
      for (const [lang, words] of cases) {
        setLanguagePref(lang);
        const hold = vi.fn();
        const pay = vi.fn();
        const e = engine({ status: vi.fn(async () => ok(null)), hold, pay },
          async () => fail('grant_recipient', 'Your node’s budget for this recipient has 50 sats left, less than this costs. Nothing was sent.'));
        await e.engine.place(A, 'audio', QUOTE);
        expect(e.last()).toMatchObject({ phase: 'ended', error: words, paidMsat: 0 });
        expect(hold).not.toHaveBeenCalled();
        expect(pay).not.toHaveBeenCalled();
      }
    } finally { setLanguagePref('en'); }
  });

  it('their node refusing the offer above the agreed price or hold ends the call in plain words (EN/DA), nothing sent, held or paid', async () => {
    const cases = [
      ['call_offer_price_above_consent', 'Their node now asks more per minute than you agreed to, so your node did not place the call. Nothing was sent, held or paid. Check the price and call again.',
        'Deres node beder nu om mere pr. minut, end du accepterede, så din node foretog ikke opkaldet. Der blev ikke sendt, reserveret eller betalt noget. Tjek prisen, og ring igen.'],
      ['call_offer_hold_above_consent', 'Your node would hold more for this call’s minutes than you agreed to, so it did not place the call. Nothing was sent, held or paid.',
        'Din node ville reservere mere til opkaldets minutter, end du accepterede, så den foretog ikke opkaldet. Der blev ikke sendt, reserveret eller betalt noget.'],
    ] as const;
    try {
      for (const [code, en, da] of cases) {
        expect(provenUnpaid(code)).toBe(true);
        for (const [lang, words] of [['en', en], ['da', da]] as const) {
          setLanguagePref(lang);
          const hold = vi.fn();
          const pay = vi.fn();
          const e = engine({ status: vi.fn(async () => ok(null)), hold, pay }, async () => fail(code, 'host words'));
          await e.engine.place(A, 'audio', QUOTE);
          expect(e.signals.map((s) => s.kind)).toEqual([400]);
          expect(e.last()).toMatchObject({ phase: 'ended', error: words, paidMsat: 0 });
          expect(hold).not.toHaveBeenCalled();
          expect(pay).not.toHaveBeenCalled();
        }
      }
    } finally { setLanguagePref('en'); }
  });

  it('pays block 0 when their answer arrives, and their node’s `unpaid` hangup ends the call', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const pay = vi.fn(async (_p: string, _c: string, seq: number) => { node.settle(seq); return ok(receipt(seq)); });
    const e = engine(minutesOf(node, pay));
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.signals.map((s) => s.kind)).toEqual([400]);
    expect(e.last().phase).toBe('ringing');
    expect(e.last().minutes).toMatchObject({ agreedBlockMsat: BLOCK, reservationMaxMsat: QUOTE.reservation_max_msat });
    await vi.waitFor(() => expect(e.last().minutes?.reservation).not.toBeNull());
    await e.engine.confirmMinutes();
    expect(pay).not.toHaveBeenCalled();
    await answer(e);
    await vi.waitFor(() => expect(pay).toHaveBeenCalledWith(A, ID, 0));
    await vi.waitFor(() => expect(e.last().minutes?.reservation?.spent_msat).toBe(BLOCK + FEE));
    // Their node ended it for payment: a 403 `unpaid` bound to our offer.
    expect(parseSignal(403, JSON.stringify({ v: 1, call_id: ID, reason: 'unpaid' }))?.reason).toBe('unpaid');
    await e.engine.receive({ id: 'end', kind: 403, sender: A, recipient: OWN, timestamp: 0, plaintext: JSON.stringify({ v: 1, call_id: ID, reason: 'unpaid' }), payment_amount_msat: 1, admission_operation_id: 'op-400' }, OWN);
    expect(e.last()).toMatchObject({ phase: 'ended', reason: 'unpaid' });
    e.engine.dismiss();
  });

  it('the first ended view of the owner’s hangup already says closing: a minute lost then is End’s to answer', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const e = engine(minutesOf(node, () => new Promise(() => {})));
    await e.engine.place(A, 'audio', QUOTE);
    await vi.waitFor(() => expect(e.last().minutes?.reservation).not.toBeNull());
    await e.engine.confirmMinutes();
    await answer(e);
    void e.engine.hangup();
    const ended = e.views.find((v) => v.phase === 'ended')!;
    expect(ended.close).toEqual({ status: 'closing', message: null });
    expect(e.ended).toEqual([]);
    await vi.waitFor(() => expect(e.ended).toHaveLength(1));
    await vi.waitFor(() => expect(e.last().close?.status).toBe('closed'));
  });

  it('their hangup ends nothing at the host, and the ended card says no closing', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const e = engine(minutesOf(node, () => new Promise(() => {})));
    await e.engine.place(A, 'audio', QUOTE);
    await vi.waitFor(() => expect(e.last().minutes?.reservation).not.toBeNull());
    await e.engine.confirmMinutes();
    await answer(e);
    await e.engine.receive({ id: 'bye', kind: 403, sender: A, recipient: OWN, timestamp: 0, plaintext: JSON.stringify({ v: 1, call_id: ID, reason: 'hangup' }), payment_amount_msat: 1, admission_operation_id: 'op-400' }, OWN);
    await vi.waitFor(() => expect(e.last().phase).toBe('ended'));
    expect(e.last().close).toBeNull();
    expect(e.ended).toEqual([]);
  });

  it('a stop while the call runs ends it at once, never left connected', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const e = engine(minutesOf(node, vi.fn(async () => fail('grant_paused', 'Your node paused spending.'))));
    await e.engine.place(A, 'audio', QUOTE);
    await vi.waitFor(() => expect(e.last().minutes?.reservation).not.toBeNull());
    await e.engine.confirmMinutes();
    await answer(e);
    await vi.waitFor(() => expect(e.last().phase).toBe('ended'));
    expect(e.last().error).toContain('A minute of the call could not be paid');
    expect(e.last().reason).toBe('failed');
  });
});

describe('node-routed calls carry audio only, and a dead media session stops the minutes', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_790_000_000_000); });
  afterEach(() => { vi.useRealTimers(); });

  const audioStream = () => {
    const tracks = [{ kind: 'audio', enabled: true, stop: vi.fn() }];
    return { getTracks: () => tracks, getAudioTracks: () => tracks, getVideoTracks: () => [], addTrack: () => {}, removeTrack: () => {} } as unknown as MediaStream;
  };
  const okReceipt = (kind: number): Outcome<CallReceipt> =>
    ok({ operation_id: `op-${kind}`, message_id: 'm', kind, amount_msat: 1, total_msat: 1, max_routing_fee_msat: 0, delivered: true, accepted: true, sent_at_ms: 0 });
  const minutesOf = (node: ReturnType<typeof fakeNode>, pay: MinutesDeps['pay']): MinutesDeps =>
    ({ status: vi.fn(async () => ok(node.status())), hold: vi.fn(async () => ok(node.status())), pay });
  const answerMessage = { id: 'ans', kind: 401, sender: A, recipient: OWN, timestamp: 0, plaintext: JSON.stringify({ v: 1, call_id: ID, sdp: nodeRoutedSdp('answer', ID) }), payment_amount_msat: 1 };

  /** The engine on the real node-routed adapter, a fake host socket and a fake audio engine. */
  function routedEngine(minutes: MinutesDeps, over: Partial<CallDeps> = {}) {
    const views: CallView[] = [];
    const signals: { kind: number; plaintext: string }[] = [];
    const sessions: MediaSessionEvent[] = [];
    const media: MediaStreamConstraints[] = [];
    let link: ((l: MediaLink) => void) | null = null;
    let frame: ((f: Uint8Array) => void) | null = null;
    let fatal: (() => void) | null = null;
    const bridge: MediaBridge = { open: async (_c, _p, f, l) => { link = l; frame = f; }, send: () => {}, close: async () => {} };
    const audio = (_s: MediaStream, _t: unknown, onFatal: () => void): CallAudio => {
      fatal = onFatal;
      return { ready: Promise.resolve(), feed: () => {}, setMuted: () => {}, codecs: () => ({ sending: 'pcmu', localCaps: 1, peerCaps: null }), stats: async () => null, close: async () => {} } as CallAudio;
    };
    let calls: ReturnType<typeof createCallEngine> | null = null;
    const deps: CallDeps = {
      routed: true,
      minutes,
      quote: async () => ok(QUOTE),
      signal: async (_peer, kind, plaintext) => { signals.push({ kind, plaintext }); return okReceipt(kind); },
      getUserMedia: async (c) => { media.push(c); return audioStream(); },
      peerConnection: () => createNodeRoutedConnection({
        callId: () => calls?.view().callId ?? null, peer: () => calls?.view().peer ?? null, bridge, audio,
        onSession: (event) => { sessions.push(event); if (event.state === 'closed') calls?.mediaClosed(event.callId, { refused: event.refused === true }); },
      }),
      now: () => Date.now(),
      onView: (v) => views.push(v),
      onStreams: () => {},
      newCallId: () => ID,
      endCall: async () => ok({ op_id: 'end', kind: 'call_hangup', peer: A, call_id: ID, state: 'settled', cap_msat: 6_000, paid_msat: 6_000, message_id: 'h' } as never),
      ...over,
    };
    calls = createCallEngine(deps);
    return { engine: calls, views, signals, sessions, media, last: () => views[views.length - 1], link: (l: MediaLink) => link?.(l), frame: () => frame?.(new Uint8Array([0, 0, 0, 1, 1, 2, 3])), fatal: () => fatal?.() };
  }

  it('a video offer to a node-routed app rings as audio and is answered without the camera', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const e = routedEngine(minutesOf(node, vi.fn()));
    await e.engine.receive({ id: 'off', kind: 400, sender: A, recipient: OWN, timestamp: 0,
      plaintext: JSON.stringify({ v: 1, call_id: ID, media: 'video', sdp: nodeRoutedSdp('offer', ID) }), payment_amount_msat: 1 }, OWN);
    expect(e.last()).toMatchObject({ phase: 'incoming', media: 'audio', camera: false });
    await e.engine.accept(QUOTE);
    expect(e.media).toEqual([{ audio: true, video: false }]);
    expect(e.signals.map((x) => x.kind)).toEqual([401]);
    expect(e.last().camera).toBe(false);
  });

  it('a node-routed call placed as video goes out as audio, with no camera', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const e = routedEngine(minutesOf(node, vi.fn()));
    await e.engine.place(A, 'video', QUOTE);
    expect(e.media).toEqual([{ audio: true, video: false }]);
    expect(JSON.parse(e.signals[0].plaintext).media).toBe('audio');
    expect(e.last()).toMatchObject({ media: 'audio', camera: false });
  });

  it('fatal audio mid-call closes the media session once and the minutes stop: no further block is paid', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const pay = vi.fn(async (_p: string, _c: string, seq: number) => { node.settle(seq); return ok(receipt(seq)); });
    const e = routedEngine(minutesOf(node, pay));
    await e.engine.place(A, 'audio', QUOTE);
    await vi.waitFor(() => expect(e.last().minutes?.reservation).not.toBeNull());
    await e.engine.confirmMinutes();
    await e.engine.receive(answerMessage, OWN);
    await vi.waitFor(() => expect(pay).toHaveBeenCalledWith(A, ID, 0));
    await vi.advanceTimersByTimeAsync(0);
    e.link({ link: 'open', detail: null });
    await vi.waitFor(() => expect(e.last().phase).toBe('live'));
    expect(e.sessions.map((x) => x.state)).toEqual(['open']);
    e.fatal();
    expect(e.last()).toMatchObject({ phase: 'ended', reason: 'failed' });
    expect(e.sessions.map((x) => x.state)).toEqual(['open', 'closed']);
    // Long past every renewal: the minutes stopped with the media session.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(pay).toHaveBeenCalledTimes(1);
    expect(e.sessions.map((x) => x.state)).toEqual(['open', 'closed']);
  });

  // The real adapter and engine: the node refuses the media socket after the box approval ended.
  it.each([
    [false, 401, true], [false, 403, true], [true, 403, false], [false, 503, false],
  ] as const)('continuity %s, the node refusing media with %s after the approval ended: budget ran out = %s', async (continuity, code, budget) => {
    const node = fakeNode({ now: () => Date.now(), minutes: 10 });
    const pay = vi.fn(async (_p: string, _c: string, seq: number) => { node.settle(seq); return ok(receipt(seq)); });
    const grantEnds = Date.now() + 4 * 60_000;
    const e = routedEngine(minutesOf(node, pay), {
      // A renewing box (renewals agreed before Ring), so its 10-minute hold is within the consent.
      callLimitMinutes: () => 2, callContinuity: () => continuity, holdRenew: () => true,
      grant: () => ({ budget_msat: 5_000_000, remaining_msat: 5_000_000, per_call_max_msat: 5_000_000, expires_at_ms: grantEnds, envelopes: null }),
    });
    await e.engine.place(A, 'audio', QUOTE);
    await vi.waitFor(() => expect(e.last().minutes?.reservation).not.toBeNull());
    await e.engine.confirmMinutes();
    await e.engine.receive(answerMessage, OWN);
    await vi.waitFor(() => expect(pay).toHaveBeenCalledWith(A, ID, 0));
    await vi.advanceTimersByTimeAsync(0);
    e.link({ link: 'open', detail: null });
    await vi.waitFor(() => expect(e.last().phase).toBe('live'));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(e.last().phase).toBe('live');
    e.link({ link: 'ended', detail: `the node refused the media socket (${code})` });
    expect(e.last()).toMatchObject({ phase: 'ended', budgetEnded: budget });
    expect(callEndLine(e.last(), 'Robin').text === 'The budget ran out during the call, so it ended.').toBe(budget);
  });

  /** A routed call to a node with a call limit of `minutes`, answered, its audio link open, minutes paid as they fall due. */
  async function cappedCall(minutes: number, capAtNode = true) {
    const node = fakeNode({ now: () => Date.now(), minutes });
    // A real node asks for no block past its call limit (`next_block_due_ms` null) and ends the call when the paid time runs out.
    const status = node.status;
    if (capAtNode) node.status = () => { const s = status(); return node.seq >= minutes ? { ...s, next_block_due_ms: null } : s; };
    const pay = vi.fn(async (_p: string, _c: string, seq: number) => { node.settle(seq); return ok(receipt(seq)); });
    const e = routedEngine(minutesOf(node, pay));
    await e.engine.place(A, 'audio', QUOTE);
    await vi.waitFor(() => expect(e.last().minutes?.reservation).not.toBeNull());
    await e.engine.confirmMinutes();
    await e.engine.receive(answerMessage, OWN);
    await vi.waitFor(() => expect(pay).toHaveBeenCalledWith(A, ID, 0));
    await vi.advanceTimersByTimeAsync(0);
    e.link({ link: 'open', detail: null });
    await vi.waitFor(() => expect(e.last().phase).toBe('live'));
    return { e, node, pay };
  }

  it('the node ends the call when its paid minutes run out: the card says the call time is used up, never a lost connection (EN and DA)', async () => {
    const { e, pay } = await cappedCall(3);
    await vi.advanceTimersByTimeAsync(2 * 60_000 + 50_000);
    expect(pay).toHaveBeenCalledTimes(3);
    expect(e.last().phase).toBe('live');
    // At the end of the third paid minute the node closes the call's media.
    await vi.advanceTimersByTimeAsync(10_000);
    e.link({ link: 'ended', detail: 'the node closed the media link' });
    expect(e.last()).toMatchObject({ phase: 'ended', reason: 'failed' });
    expect(callEndLine(e.last(), 'Robin').text).toBe('Your call time is used up (3 min). Call again to keep talking.');
    try {
      setLanguagePref('da');
      expect(callEndLine(e.last(), 'Robin').text).toBe('Din opkaldstid er brugt (3 min). Ring op igen for at fortsætte.');
    } finally { setLanguagePref('en'); }
    expect(pay).toHaveBeenCalledTimes(3);
  });

  it('the hold reaching its end before the node limit also says the call time is used up', async () => {
    const { e, pay } = await cappedCall(3, false);
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(pay).toHaveBeenCalledTimes(3);
    expect(e.last()).toMatchObject({ phase: 'ended' });
    expect(e.last().minutes?.stop?.code).toBe('hold_refused');
    expect(callEndLine(e.last(), 'Robin').text).toBe('Your call time is used up (3 min). Call again to keep talking.');
  });

  it('a real drop while paid time remains still says the connection was lost', async () => {
    const { e, pay } = await cappedCall(3);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(pay).toHaveBeenCalledTimes(2);
    e.link({ link: 'ended', detail: 'the node closed the media link' });
    expect(e.last()).toMatchObject({ phase: 'ended', reason: 'failed' });
    expect(callEndLine(e.last(), 'Robin').text).toBe('The connection to Robin was lost.');
  });

  it('a drop in the last paid minute, well before it runs out, is still a lost connection', async () => {
    const { e, pay } = await cappedCall(3);
    await vi.advanceTimersByTimeAsync(2 * 60_000 + 25_000);
    expect(pay).toHaveBeenCalledTimes(3);
    e.link({ link: 'ended', detail: 'the node closed the media link' });
    expect(callEndLine(e.last(), 'Robin').text).toBe('The connection to Robin was lost.');
  });

  it('hanging up yourself in the last minute is said as a hangup, not as time used up', async () => {
    const { e } = await cappedCall(1);
    await vi.advanceTimersByTimeAsync(55_000);
    e.engine.hangup();
    await vi.advanceTimersByTimeAsync(0);
    expect(e.last().phase).toBe('ended');
    expect(callEndLine(e.last(), 'Robin').text).not.toMatch(/used up/);
  });

  it('the node closes the hold before its media end arrives: still the call time used up, never "your node ended the call"', async () => {
    const { e, node, pay } = await cappedCall(3);
    await vi.advanceTimersByTimeAsync(2 * 60_000 + 50_000);
    expect(pay).toHaveBeenCalledTimes(3);
    // The paid time runs out; the node's status says ended (hold closed) before its media end reaches the app.
    await vi.advanceTimersByTimeAsync(10_000);
    node.close();
    await vi.advanceTimersByTimeAsync(STATUS_POLL_MS + 1_000);
    e.link({ link: 'ended', detail: 'the node closed the media link' });
    await vi.advanceTimersByTimeAsync(0);
    expect(e.last().phase).toBe('ended');
    expect(callEndLine(e.last(), 'Robin').text).toBe('Your call time is used up (3 min). Call again to keep talking.');
    expect(pay).toHaveBeenCalledTimes(3);
  });

  it('a call whose time was used up leaves nothing of that behind: the next call refused before ringing says its own refusal', async () => {
    const { e } = await cappedCall(3);
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    e.link({ link: 'ended', detail: 'the node closed the media link' });
    await vi.advanceTimersByTimeAsync(0);
    expect(callEndLine(e.last(), 'Robin').text).toBe('Your call time is used up (3 min). Call again to keep talking.');
    await vi.waitFor(() => expect(e.last().pendingCount).toBe(0));
    e.engine.dismiss();
    expect(e.last().phase).toBe('idle');
    await e.engine.place(A, 'audio', { ...QUOTE, block_msat: null });
    expect(e.last().phase).toBe('ended');
    expect(e.last().timeUsedUp ?? null).toBeNull();
    expect(callEndLine(e.last(), 'Robin').text).toBe(tr('caMinutesNoPrice'));
  });

  it('with the node’s call limit known, the offer’s consent lets the host renew the hold by that many minutes', async () => {
    const node = fakeNode({ now: () => Date.now(), minutes: 10 });
    const offered: unknown[] = [];
    const e = routedEngine(minutesOf(node, vi.fn()), {
      callLimitMinutes: () => 10,
      callMostMinutes: () => 60,
      holdRenew: () => true,
      signal: async (_peer, kind, _plaintext, _max, minutes) => { offered.push({ kind, minutes }); return okReceipt(kind); },
    });
    await e.engine.place(A, 'audio', QUOTE);
    await vi.waitFor(() => expect(offered.length).toBe(1));
    expect(offered[0]).toEqual({ kind: 400, minutes: { ...CONSENT, renew_minutes: 10 } });
    await vi.waitFor(() => expect(e.last().minutes?.renews).toBe(true));
    expect(e.last().minutes?.boxMostMinutes).toBe(60);
  });

  it.each([0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY, 241, Number.MAX_SAFE_INTEGER + 2])('a call limit of %s agrees no renewal: the offer carries none', async (limit) => {
    const node = fakeNode({ now: () => Date.now(), minutes: 10 });
    const offered: unknown[] = [];
    const e = routedEngine(minutesOf(node, vi.fn()), {
      callLimitMinutes: () => limit,
      holdRenew: () => true,
      signal: async (_peer, kind, _plaintext, _max, minutes) => { offered.push({ kind, minutes }); return okReceipt(kind); },
    });
    await e.engine.place(A, 'audio', QUOTE);
    await vi.waitFor(() => expect(offered.length).toBe(1));
    expect(offered[0]).toMatchObject({ kind: 400 });
    expect((offered[0] as { minutes: MinutesConsent }).minutes).not.toHaveProperty('renew_minutes');
    await vi.waitFor(() => expect(e.last().minutes?.renews).toBe(false));
  });

  it.each([1, 240])('a call limit of %s is agreed as the renewal', async (limit) => {
    const node = fakeNode({ now: () => Date.now(), minutes: 10 });
    const offered: { kind: number, minutes: MinutesConsent }[] = [];
    const e = routedEngine(minutesOf(node, vi.fn()), {
      callLimitMinutes: () => limit,
      holdRenew: () => true,
      signal: async (_peer, kind, _plaintext, _max, minutes) => { offered.push({ kind, minutes: minutes! }); return okReceipt(kind); },
    });
    await e.engine.place(A, 'audio', QUOTE);
    await vi.waitFor(() => expect(offered.length).toBe(1));
    expect(offered[0].minutes.renew_minutes).toBe(limit);
  });

  it('a node that does not renew holds gets no renewal in the offer, and the card does not say the call goes on', async () => {
    for (const holdRenew of [undefined, () => false]) {
      const node = fakeNode({ now: () => Date.now(), minutes: 10 });
      const offered: unknown[] = [];
      const e = routedEngine(minutesOf(node, vi.fn()), {
        callLimitMinutes: () => 10,
        ...(holdRenew ? { holdRenew } : {}),
        signal: async (_peer, kind, _plaintext, _max, minutes) => { offered.push({ kind, minutes }); return okReceipt(kind); },
      });
      await e.engine.place(A, 'audio', QUOTE);
      await vi.waitFor(() => expect(offered.length).toBe(1));
      // No renewal agreed: the most is the first stretch, not the 4-hour ceiling. Going on past it is a press
      // of its own. The consent is exactly what the box holds, 10 minutes and the closing hangup: the offer
      // is paid before the hold and is not in it.
      const first = 10 * (BLOCK + FEE) + Math.max(QUOTE.signal_msat + QUOTE.signal_max_routing_fee_msat, 1_000);
      expect(offered[0]).toEqual({ kind: 400, minutes: { ...CONSENT, max_hold_msat: first } });
      await vi.waitFor(() => expect(e.last().minutes?.renews).toBe(false));
    }
  });

  it('frozen media: a node link down for 3 s shows Reconnecting, back to Live when it returns, and ends after its grace; nothing extra is sent', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const pay = vi.fn(async (_p: string, _c: string, seq: number) => { node.settle(seq); return ok(receipt(seq)); });
    const e = routedEngine(minutesOf(node, pay));
    await e.engine.place(A, 'audio', QUOTE);
    await vi.waitFor(() => expect(e.last().minutes?.reservation).not.toBeNull());
    await e.engine.confirmMinutes();
    await e.engine.receive(answerMessage, OWN);
    await vi.waitFor(() => expect(pay).toHaveBeenCalledWith(A, ID, 0));
    await vi.advanceTimersByTimeAsync(0);
    e.link({ link: 'open', detail: null });
    await vi.waitFor(() => expect(e.last().phase).toBe('live'));
    const sent = e.signals.length;
    // A short blip stays Live.
    e.link({ link: 'closed', detail: null });
    await vi.advanceTimersByTimeAsync(2_900);
    expect(e.last().phase).toBe('live');
    // Frozen past about 3 s: shown as Reconnecting, with when the link's own grace (30 s) ends the call.
    // Display only: the engine's phase stays live, so no recovery path can see it.
    await vi.advanceTimersByTimeAsync(100);
    expect(e.last()).toMatchObject({ phase: 'live', interruptedUntil: Date.now() - 3_000 + LINK_GRACE_MS });
    expect(shownPhase(e.last())).toBe('reconnecting');
    e.link({ link: 'open', detail: null });
    expect(e.last()).toMatchObject({ phase: 'live', interruptedUntil: null });
    expect(shownPhase(e.last())).toBe('live');
    // Lost for good: Reconnecting, then the card ends (never just gone), at the existing 30 s deadline.
    e.link({ link: 'closed', detail: null });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(shownPhase(e.last())).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(LINK_GRACE_MS - 3_000);
    expect(e.last()).toMatchObject({ phase: 'ended', reason: 'failed' });
    // Display only: no restart offer or other signal was sent for any of it.
    expect(e.signals.slice(sent).map((x) => x.kind)).toEqual([]);
  });

  it('frames stalling on an open link: a short stall stays Live, past 3 s it shows Reconnecting, frames back clear it, and a stall past the grace ends the call; nothing extra is sent', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const pay = vi.fn(async (_p: string, _c: string, seq: number) => { node.settle(seq); return ok(receipt(seq)); });
    const e = routedEngine(minutesOf(node, pay));
    await e.engine.place(A, 'audio', QUOTE);
    await vi.waitFor(() => expect(e.last().minutes?.reservation).not.toBeNull());
    await e.engine.confirmMinutes();
    await e.engine.receive(answerMessage, OWN);
    await vi.waitFor(() => expect(pay).toHaveBeenCalledWith(A, ID, 0));
    await vi.advanceTimersByTimeAsync(0);
    e.link({ link: 'open', detail: null });
    await vi.waitFor(() => expect(e.last().phase).toBe('live'));
    const sent = e.signals.length;
    e.frame();
    // A short stall (2 s) with the link open: still Live.
    await vi.advanceTimersByTimeAsync(2_000);
    e.frame();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(shownPhase(e.last())).toBe('live');
    // Frames stop while the link stays open (its heartbeat still answers): Reconnecting within about 3 s.
    const lastFrame = Date.now() - 2_000;
    await vi.advanceTimersByTimeAsync(1_500);
    expect(e.last()).toMatchObject({ phase: 'live', interruptedUntil: lastFrame + LINK_GRACE_MS });
    expect(shownPhase(e.last())).toBe('reconnecting');
    // Frames resume: Live again, no deadline.
    e.frame();
    expect(e.last().interruptedUntil).toBeNull();
    expect(shownPhase(e.last())).toBe('live');
    // Frames stop for good: Reconnecting, then the call ends at the existing 30 s grace, counted from the last frame.
    await vi.advanceTimersByTimeAsync(LINK_GRACE_MS - 1_000);
    expect(shownPhase(e.last())).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(e.last()).toMatchObject({ phase: 'ended', reason: 'failed' });
    expect(e.signals.slice(sent).map((x) => x.kind)).toEqual([]);
  });

  /** A live routed call whose frames flowed at the returned time and then stopped; Reconnecting shows after 3 s. */
  async function frozenAfterFrames(pay: MinutesDeps['pay'], node: ReturnType<typeof fakeNode>) {
    const e = routedEngine(minutesOf(node, pay));
    await e.engine.place(A, 'audio', QUOTE);
    await vi.waitFor(() => expect(e.last().minutes?.reservation).not.toBeNull());
    await e.engine.confirmMinutes();
    await e.engine.receive(answerMessage, OWN);
    await vi.waitFor(() => expect(pay).toHaveBeenCalledWith(A, ID, 0));
    await vi.advanceTimersByTimeAsync(0);
    e.link({ link: 'open', detail: null });
    await vi.waitFor(() => expect(e.last().phase).toBe('live'));
    e.frame();
    const lastFrame = Date.now();
    await vi.advanceTimersByTimeAsync(3_500);
    expect(shownPhase(e.last())).toBe('reconnecting');
    return { e, lastFrame };
  }

  it('a socket that reopens without frames is not recovery: still Reconnecting, and the call ends at last frame + 30 s', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const pay = vi.fn(async (_p: string, _c: string, seq: number) => { node.settle(seq); return ok(receipt(seq)); });
    const { e, lastFrame } = await frozenAfterFrames(pay, node);
    const sent = e.signals.length;
    await vi.advanceTimersByTimeAsync(20_000 - 3_500);
    e.link({ link: 'closed', detail: null });
    await vi.advanceTimersByTimeAsync(1_000);
    e.link({ link: 'open', detail: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(e.last()).toMatchObject({ phase: 'live', interruptedUntil: lastFrame + LINK_GRACE_MS });
    expect(shownPhase(e.last())).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(lastFrame + LINK_GRACE_MS - 1 - Date.now());
    expect(e.last().phase).toBe('live');
    await vi.advanceTimersByTimeAsync(1);
    expect(e.last()).toMatchObject({ phase: 'ended', reason: 'failed' });
    // Said as it was: not a word about the money, which the card counts as before.
    expect(callEndLine(e.last(), 'Robin')).toEqual({ text: 'The connection to Robin was lost. No sound came from there for the last half minute.', detail: null });
    setLanguagePref('da');
    expect(callEndLine(e.last(), 'Robin').text).toBe('Forbindelsen til Robin forsvandt. Der kom ingen lyd derfra det sidste halve minut.');
    setLanguagePref('en');
    expect(e.signals.slice(sent).map((x) => x.kind)).toEqual([]);
  });

  it('after a socket reopen, a frame arriving again is what clears Reconnecting and its deadline', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const pay = vi.fn(async (_p: string, _c: string, seq: number) => { node.settle(seq); return ok(receipt(seq)); });
    const { e } = await frozenAfterFrames(pay, node);
    e.link({ link: 'closed', detail: null });
    await vi.advanceTimersByTimeAsync(1_000);
    e.link({ link: 'open', detail: null });
    expect(shownPhase(e.last())).toBe('reconnecting');
    e.frame();
    expect(e.last().interruptedUntil).toBeNull();
    expect(shownPhase(e.last())).toBe('live');
    // Frames keep coming: no deadline is left to end the call.
    for (let i = 0; i < 40; i++) { await vi.advanceTimersByTimeAsync(1_000); e.frame(); }
    expect(e.last().phase).toBe('live');
  });

  it('an interruption while an answer receipt is still on its way never starts a paid recovery', async () => {
    const node = fakeNode({ now: () => Date.now() });
    let land: (r: Outcome<CallReceipt>) => void = () => {};
    const signals: number[] = [];
    const authorize = vi.fn(async () => true);
    const e = routedEngine(minutesOf(node, vi.fn()), {
      authorize,
      signal: (_peer, kind) => { signals.push(kind); return kind === 401 ? new Promise((r) => { land = r; }) : Promise.resolve(okReceipt(kind)); },
    });
    await e.engine.receive({ id: 'off', kind: 400, sender: A, recipient: OWN, timestamp: 0,
      plaintext: JSON.stringify({ v: 1, call_id: ID, media: 'audio', sdp: nodeRoutedSdp('offer', ID) }), payment_amount_msat: 1 }, OWN);
    const accepting = e.engine.accept(QUOTE);
    await vi.waitFor(() => expect(signals).toEqual([401]));
    const asked = authorize.mock.calls.length;
    // The caller got the answer first: the link opens and the call is live before our receipt lands.
    e.link({ link: 'open', detail: null });
    await vi.waitFor(() => expect(e.last().phase).toBe('live'));
    e.link({ link: 'closed', detail: null });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(shownPhase(e.last())).toBe('reconnecting');
    land(okReceipt(401));
    await accepting;
    await vi.advanceTimersByTimeAsync(5_000);
    // No recovery request, offer or approval for one: only the answer was ever sent.
    expect(signals).toEqual([401]);
    expect(authorize).toHaveBeenCalledTimes(asked);
    expect(e.last().recoveryUsed).toBe(false);
  });

  it('a phone locked mid-call: minutes are paid during the grace, then the call is hung up and no further minute is paid', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const pay = vi.fn(async (_p: string, _c: string, seq: number) => { node.settle(seq); return ok(receipt(seq)); });
    const ended: string[] = [];
    const e = routedEngine(minutesOf(node, pay), {
      stopWhenSilenced: true,
      endCall: async (callId) => { ended.push(callId); return ok({ op_id: 'end', kind: 'call_hangup', peer: A, call_id: ID, state: 'settled', cap_msat: 6_000, paid_msat: 6_000, message_id: 'h' } as never); },
    });
    await e.engine.place(A, 'audio', QUOTE);
    await vi.waitFor(() => expect(e.last().minutes?.reservation).not.toBeNull());
    await e.engine.confirmMinutes();
    await e.engine.receive(answerMessage, OWN);
    await vi.waitFor(() => expect(pay).toHaveBeenCalledWith(A, ID, 0));
    await vi.advanceTimersByTimeAsync(0);
    e.link({ link: 'open', detail: null });
    await vi.waitFor(() => expect(e.last().phase).toBe('live'));
    // Locked 30 s in: the next minute falls due inside the grace and is still paid...
    await vi.advanceTimersByTimeAsync(30_000);
    e.engine.setBackgrounded(true);
    await vi.advanceTimersByTimeAsync(SILENCED_GRACE_MS - 1);
    expect(e.last().phase).toBe('live');
    expect(pay).toHaveBeenCalledTimes(2);
    // ...and once the grace is over the call ends through the normal hangup.
    await vi.advanceTimersByTimeAsync(1);
    expect(e.last()).toMatchObject({ phase: 'ended', reason: 'hangup', stopped: { cause: 'background', endsAt: null } });
    expect(ended).toEqual([ID]);
    expect(e.sessions.map((x) => x.state)).toEqual(['open', 'closed']);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(pay).toHaveBeenCalledTimes(2);
  });

  it('a closed media session ends its call even when the connection never reports it; another call id is ignored', async () => {
    const node = fakeNode({ now: () => Date.now() });
    const pay = vi.fn(async (_p: string, _c: string, seq: number) => { node.settle(seq); return ok(receipt(seq)); });
    const e = engine(minutesOf(node, pay));
    await e.engine.place(A, 'audio', QUOTE);
    await vi.waitFor(() => expect(e.last().minutes?.reservation).not.toBeNull());
    await e.engine.confirmMinutes();
    await e.engine.receive(answerMessage, OWN);
    await vi.waitFor(() => expect(pay).toHaveBeenCalledWith(A, ID, 0));
    e.engine.mediaClosed('f'.repeat(32));
    expect(e.last().phase).not.toBe('ended');
    e.engine.mediaClosed(ID);
    expect(e.last()).toMatchObject({ phase: 'ended', reason: 'failed' });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(pay).toHaveBeenCalledTimes(1);
  });

  function engine(minutes: MinutesDeps) {
    const views: CallView[] = [];
    const deps: CallDeps = {
      routed: true,
      minutes,
      quote: async () => ok(QUOTE),
      signal: async (_peer, kind) => okReceipt(kind),
      getUserMedia: async () => audioStream(),
      peerConnection: () => {
        const conn = { connectionState: 'new', onconnectionstatechange: null, localDescription: null as unknown };
        return Object.assign(conn, {
          iceGatheringState: 'complete', iceConnectionState: 'new',
          addTrack: () => ({}), createOffer: async () => ({ type: 'offer', sdp: 'x' }), createAnswer: async () => ({ type: 'answer', sdp: 'x' }),
          setLocalDescription: async (d: unknown) => { conn.localDescription = d; },
          setRemoteDescription: async () => {}, addIceCandidate: async () => {}, getStats: async () => new Map(), close: () => {}, restartIce: () => {},
          addEventListener: () => {}, removeEventListener: () => {},
        }) as unknown as RTCPeerConnection;
      },
      now: () => Date.now(),
      onView: (v) => views.push(v),
      onStreams: () => {},
      newCallId: () => ID,
      endCall: async () => ok({ op_id: 'end', kind: 'call_hangup', peer: A, call_id: ID, state: 'settled', cap_msat: 6_000, paid_msat: 6_000, message_id: 'h' } as never),
    };
    return { engine: createCallEngine(deps), last: () => views[views.length - 1] };
  }
});

// ---- the shell ---------------------------------------------------------------

class FakePc { constructor() { throw new Error('no RTCPeerConnection in M6'); } }
class FakeAudioNode {
  port = { postMessage: vi.fn(), onmessage: null as unknown };
  gain = { value: 1 };
  connect<T>(next: T) { return next; }
  disconnect() {}
}
class FakeAudioContext {
  sampleRate = 48_000;
  currentTime = 0;
  destination = new FakeAudioNode();
  audioWorklet = { addModule: async () => {} };
  async resume() {}
  async close() {}
  createMediaStreamSource() { return new FakeAudioNode(); }
  createGain() { return new FakeAudioNode(); }
}
const micStream = () => {
  const tracks = [{ kind: 'audio', enabled: true, stop: vi.fn() }];
  return { getTracks: () => tracks, getAudioTracks: () => tracks, getVideoTracks: () => [], addTrack: () => {}, removeTrack: () => {} } as unknown as MediaStream;
};
const paired = { state: 'paired', scopes: ['read', 'receive', 'spend'], node_id: OWN, expires_at_ms: Date.now() + 3_600_000 } as unknown as OnboardingPairingView;

type Reply = (args?: Record<string, unknown>) => unknown;

function stubHost(opts: { endLater?: (settle: () => void) => void; quote?: CallQuote | Reply; peers?: string[]; grant?: NodeGrantSummary; offer?: Reply; block?: Reply; hold?: Reply; confirmFailsOnce?: boolean; spendRequest?: Reply; ownerCanGrant?: boolean; minutes?: number; retireOnEnd?: boolean; endKeepsHold?: boolean; endLeavesUnresolved?: boolean; pairing?: Reply; spend?: SpendView; request?: Reply; reconcile?: Reply; dismiss?: Reply; budget?: Reply; cancel?: Reply; replies?: Record<string, Reply> } = {}) {
  let retired = false;
  let confirmFailed = false;
  resetContactsForTests();
  setPetname(A, 'Robin');
  const calls: { cmd: string; args?: unknown }[] = [];
  const callbacks = new Map<number, (e: unknown) => void>();
  let mediaIndex = 0;
  const node = fakeNode({ now: () => Date.now(), minutes: opts.minutes });
  let callId: string | null = null;
  let spending: SpendView = { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 };
  const REPLIES: Record<string, Reply> = {
    node_status: () => ({ ready: true, node_id: OWN, error: null }),
    trust_acknowledge: () => true,
    pairing_status: opts.pairing ?? (() => paired),
    node_overview: () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 1, pending_deliveries: 0,
      lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), capabilities: [] }),
    peers_list: () => (opts.peers ?? [A]).map((node_id) => ({ node_id, addr: null, label: node_id === A ? 'Robin' : 'Other contact', connected: true, fingerprint: null, meetings: true })),
    rooms_list: () => [],
    messages_list: () => [],
    price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
    payments_overview: () => ({ balance_msat: 1_000_000, lightning_outbound_msat: 500_000, channels: [] }),
    fund_state: () => null,
    spend_status: () => opts.spend ?? spending,
    spend_request: opts.request ?? ((args) => {
      opts.spendRequest?.(args);
      return spending = { ...(args?.budget_msat ? spending : { state: 'pending', basis: null, open_until_ms: null, window_ms: 600_000 }),
        pending: { op_id: 'ab12', expires_at_ms: Date.now() + 600_000, owner_action: 'konsensus grant --op ab12', owner_can_grant: opts.ownerCanGrant ?? true } };
    }),
    spend_cancel: opts.cancel ?? (() => spending),
    budget_status: opts.budget ?? (() => opts.grant ? {
      paused: false, autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null },
      waiting_for_owner: false, preset: 'careful', ceiling_msat: 500_000, spent_msat: 0,
      unsettled_msat: 0, rows: [], presets: [], window_ms: 86_400_000, max_daily_msat: 100_000_000,
      node_grant: opts.grant,
    } : null),
    call_quote: (args) => typeof opts.quote === 'function' ? opts.quote(args) : opts.quote ?? QUOTE,
    call_signal: (args) => {
      const kind = (args as { kind: number }).kind;
      if (kind === 400) {
        // A refused offer leaves no call (and no reservation) at the node.
        if (opts.offer) return opts.offer(args);
        callId = JSON.parse((args as { plaintext: string }).plaintext).call_id;
      }
      return { operation_id: `op-${kind}`, message_id: 'sig', kind, amount_msat: 10_000, total_msat: 15_000, max_routing_fee_msat: 5000, delivered: true, accepted: true, sent_at_ms: Date.now() };
    },
    // retireOnEnd: once ended, the node no longer lists the call.
    call_status: (args) => (!retired && callId && (args as { call_id: string }).call_id === callId ? { ...node.status(), id: callId } : null),
    // The host's check of the node's hold (and the owner's confirmation of its exact total).
    call_hold: (args) => {
      if (opts.hold) return opts.hold(args);
      const confirm = (args as { confirm_reserved_msat?: number }).confirm_reserved_msat;
      // The app's own confirmation did not get through once: the owner's button is the way on.
      if (opts.confirmFailsOnce && confirm !== undefined && !confirmFailed) { confirmFailed = true; throw { code: 'node_unreachable', message: 'Your box could not be reached. Nothing was paid.' }; }
      if (confirm !== undefined && confirm !== node.reservation?.reserved_msat) throw { code: 'call_hold_changed', message: 'Your node’s hold for this call is not the one you confirmed.' };
      return { ...node.status(), id: callId };
    },
    call_block: (args) => {
      if (opts.block) return opts.block(args);
      const seq = (args as { seq: number }).seq;
      node.settle(seq);
      return receipt(seq);
    },
    op_end_call: (args) => {
      if (!callId) throw { code: 'call_not_found', message: 'No outgoing admission is recorded for this call.' };
      // A node that is slow to release: the hold stays until the test closes it.
      if (!opts.endKeepsHold) node.close();
      // A minute whose payment is still unresolved stays in the closed hold.
      if (opts.endLeavesUnresolved && node.reservation) { node.reservation.remaining_msat = BLOCK + FEE; node.reservation.released_msat -= BLOCK + FEE; }
      if (opts.retireOnEnd) retired = true;
      const settled = { op_id: 'end', kind: 'call_hangup', peer: A, call_id: (args as { call_id: string }).call_id, state: 'settled', cap_msat: 6_000, paid_msat: 6_000, message_id: 'hangup' };
      // The close at the box settles when the test says so (a previous call settling late).
      if (opts.endLater) return new Promise((resolve) => opts.endLater!(() => resolve(settled)));
      return settled;
    },
    ...(opts.reconcile ? { spend_reconcile: opts.reconcile } : {}),
    ...(opts.dismiss ? { spend_dismiss_undelivered: opts.dismiss } : {}),
    op_list: () => ({ operations: [], skipped: 0, has_more: false }),
    live_link: () => null,
    call_media_open: () => null,
    call_media_send: () => null,
    call_media_close: () => null,
    'plugin:event|listen': () => 1,
    'plugin:event|unlisten': () => null,
    ...opts.replies,
  };
  vi.stubGlobal('__TAURI_INTERNALS__', {
    transformCallback: (cb: (e: unknown) => void) => { const id = callbacks.size + 1; callbacks.set(id, cb); return id; },
    invoke: (cmd: string, args?: unknown) => {
      calls.push({ cmd, args });
      const reply = REPLIES[cmd];
      if (!reply) return Promise.reject(new Error(`unexpected ${cmd}`));
      try { return Promise.resolve(reply(args as Record<string, unknown>)); } catch (e) { return Promise.reject(e); }
    },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  return {
    node,
    calls,
    callId: () => callId!,
    setSpending: (value: SpendView) => { spending = value; },
    used: (cmd: string) => calls.filter((c) => c.cmd === cmd),
    emitLive: (payload: unknown) => {
      const listen = calls.find((c) => c.cmd === 'plugin:event|listen');
      callbacks.get((listen!.args as { handler: number }).handler)!({ event: 'node-live', id: 1, payload });
    },
    media: (message: unknown) => {
      const opens = calls.filter((c) => c.cmd === 'call_media_open');
      const channel = (opens[opens.length - 1]!.args as { on_frame: { id: number } }).on_frame;
      callbacks.get(channel.id)!({ message, index: mediaIndex++ });
    },
  };
}

describe('the shell: consent, running cost, stop states and summary', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;
  beforeEach(() => {
    vi.stubEnv('VITE_CALL_MEDIA', 'node');
    vi.stubGlobal('isTauri', true);
    vi.stubGlobal('RTCPeerConnection', FakePc);
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('AudioWorkletNode', FakeAudioNode);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => micStream() } });
  });
  afterEach(() => {
    dispose?.();
    dispose = undefined;
    mount?.remove();
    setLanguagePref('en');
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
  async function openShell() {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect([...mount.querySelectorAll('button')].some((b) => b.hasAttribute('data-trust-continue'))).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.hasAttribute('data-trust-continue'))!.click();
    await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="audio"]')!.disabled).toBe(false));
  }
  it.each([
    ['node', 'audio', 'approve', { call_peer: A }],
    ['node', 'video', 'approve', { call_peer: A }],
    ['node', 'audio', 'ask-again', { call_peer: A }],
    ['node', 'video', 'ask-again', { call_peer: A }],
    ['webrtc', 'audio', 'approve', {}],
    ['webrtc', 'audio', 'ask-again', {}],
  ] as const)('keeps the request context after a pairing read fails: %s %s %s',
  async (route, media, button, expected) => {
    vi.stubEnv('VITE_CALL_MEDIA', route);
    vi.stubEnv('VITE_CALL_VIDEO', 'node');
    let failNextPairing = false;
    const host = stubHost({
      pairing: () => {
        if (failNextPairing) {
          failNextPairing = false;
          throw { code: 'read_failed', message: 'Pairing status is temporarily unavailable.' };
        }
        return { ...paired, scopes: ['read', 'receive'] };
      },
      spend: {
        state: 'expired', basis: null, open_until_ms: null,
        pending: null, window_ms: 600_000, lapse: 'lost',
      },
    });
    const capture = vi.spyOn(navigator.mediaDevices, 'getUserMedia');
    await openShell();
    $<HTMLButtonElement>('[data-call="' + media + '"]')!.click();
    await vi.waitFor(() =>
      expect($<HTMLButtonElement>('[data-call-confirm="' + media + '"]')?.disabled).toBe(false));
    failNextPairing = true;
    $<HTMLButtonElement>('[data-call-confirm="' + media + '"]')!.click();
    await vi.waitFor(() =>
      expect($('[data-call-approval]')?.textContent).toContain('Pairing status is temporarily unavailable.'));
    expect(host.used('spend_request')).toHaveLength(0);
    const selector = button === 'approve'
      ? '[data-call-approve]'
      : '[data-call-approval] [data-spend-ask-again]';
    await vi.waitFor(() => expect($<HTMLButtonElement>(selector)?.disabled).toBe(false));
    $<HTMLButtonElement>(selector)!.click();
    await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    expect(host.used('spend_request')[0].args).toEqual(expected);
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
    expect(capture).not.toHaveBeenCalled();
  });

  it.each(['approve', 'ask-again'] as const)(
    'uses the later contact after closing a failed pairing check through %s',
    async button => {
      const other = 'b'.repeat(64);
      let failNextPairing = false;
      const host = stubHost({
        peers: [A, other],
        pairing: () => {
          if (failNextPairing) {
            failNextPairing = false;
            throw { code: 'read_failed', message: 'Pairing status is temporarily unavailable.' };
          }
          return { ...paired, scopes: ['read', 'receive'] };
        },
        spend: {
          state: 'expired', basis: null, open_until_ms: null,
          pending: null, window_ms: 600_000, lapse: 'lost',
        },
      });
      const capture = vi.spyOn(navigator.mediaDevices, 'getUserMedia');
      await openShell();
      for (const peer of [A, other]) {
        $<HTMLButtonElement>('[data-track="peer:' + peer + '"]')!.click();
        await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="audio"]')?.disabled).toBe(false));
        $<HTMLButtonElement>('[data-call="audio"]')!.click();
        await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
        failNextPairing = true;
        $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
        await vi.waitFor(() =>
          expect($('[data-call-approval]')?.textContent).toContain('Pairing status is temporarily unavailable.'));
        if (peer === A) {
          [...$('[data-call-approval]')!.querySelectorAll('button')]
            .find(b => b.textContent === 'Close')!.click();
          await vi.waitFor(() => expect($('[data-call-approval]')).toBeNull());
        }
      }
      const selector = button === 'approve'
        ? '[data-call-approve]'
        : '[data-call-approval] [data-spend-ask-again]';
      await vi.waitFor(() => expect($<HTMLButtonElement>(selector)?.disabled).toBe(false));
      $<HTMLButtonElement>(selector)!.click();
      await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
      expect(host.used('spend_request')[0].args).toEqual({ call_peer: other });
      expect(host.used('call_signal')).toHaveLength(0);
      expect(host.used('call_block')).toHaveLength(0);
      expect(capture).not.toHaveBeenCalled();
    });

  it.each(['approve', 'ask-again'] as const)(
    'keeps incoming approval ordinary after a delayed pairing failure through %s',
    async button => {
      const incomingPeer = 'b'.repeat(64);
      const pairing = { ...paired, scopes: ['read', 'receive'] };
      let reply: Reply = () => pairing;
      const host = stubHost({
        peers: [A, incomingPeer],
        pairing: args => reply(args),
        spend: {
          state: 'expired', basis: null, open_until_ms: null,
          pending: null, window_ms: 600_000, lapse: 'lost',
        },
      });
      const capture = vi.spyOn(navigator.mediaDevices, 'getUserMedia');
      await openShell();
      let rejectPairing!: (reason: unknown) => void;
      reply = () => new Promise<OnboardingPairingView>((_resolve, reject) => {
        rejectPairing = reject;
      });
      $<HTMLButtonElement>('[data-call="audio"]')!.click();
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
      $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
      await vi.waitFor(() => expect(rejectPairing).toBeTypeOf('function'));
      host.emitLive({
        type: 'message', room_id: null,
        message: {
          id: 'incoming', kind: 400, sender: incomingPeer, recipient: OWN,
          timestamp: Date.now(),
          plaintext: JSON.stringify({ v: 1, call_id: ID, media: 'audio', sdp: nodeRoutedSdp('offer', ID) }),
          payment_amount_msat: 10_000,
        },
      });
      await vi.waitFor(() => expect($('[data-call-panel="incoming"]')).not.toBeNull());
      reply = () => pairing;
      rejectPairing({ code: 'read_failed', message: 'Pairing status is temporarily unavailable.' });
      await vi.waitFor(() =>
        expect($('[data-call-approval]')?.textContent).toContain('Pairing status is temporarily unavailable.'));
      const selector = button === 'approve'
        ? '[data-call-approve]'
        : '[data-call-approval] [data-spend-ask-again]';
      await vi.waitFor(() => expect($<HTMLButtonElement>(selector)?.disabled).toBe(false));
      $<HTMLButtonElement>(selector)!.click();
      await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
      expect(host.used('spend_request')[0].args).toEqual({});
      expect(host.used('call_signal')).toHaveLength(0);
      expect(host.used('call_block')).toHaveLength(0);
      expect(capture).not.toHaveBeenCalled();
    });
  it.each([['audio', 'approve'], ['video', 'approve'], ['audio', 'ask-again'], ['video', 'ask-again']])('requests a call-specific budget for %s through %s without sending a call', async (media, button) => {
    vi.stubEnv('VITE_CALL_VIDEO', 'node');
    const host = stubHost({
      pairing: () => ({ ...paired, scopes: ['read', 'receive'] }),
      spend: { state: 'expired', basis: null, open_until_ms: null, pending: null, window_ms: 600_000, lapse: 'lost' },
    });
    const capture = vi.spyOn(navigator.mediaDevices, 'getUserMedia');
    await openShell();
    $<HTMLButtonElement>(`[data-call="${media}"]`)!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>(`[data-call-confirm="${media}"]`)?.disabled).toBe(false));
    $<HTMLButtonElement>(`[data-call-confirm="${media}"]`)!.click();
    await vi.waitFor(() => expect($('[data-call-approval]')).not.toBeNull());
    $<HTMLButtonElement>(button === 'approve' ? '[data-call-approve]' : '[data-call-approval] [data-spend-ask-again]')!.click();
    await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    expect(host.used('spend_request')[0].args).toEqual({ call_peer: A });
    expect(capture).not.toHaveBeenCalled();
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
  });
  it.each([['approve', 'reopened'], ['ask-again', 'reopened'], ['approve', 'left open'], ['ask-again', 'left open']])('keeps incoming approval ordinary through %s with the outgoing panel %s', async (button, panel) => {
    const incomingPeer = 'b'.repeat(64);
    const host = stubHost({
      peers: [A, incomingPeer],
      pairing: () => ({ ...paired, scopes: ['read', 'receive'] }),
      spend: { state: 'expired', basis: null, open_until_ms: null, pending: null, window_ms: 600_000, lapse: 'lost' },
    });
    const capture = vi.spyOn(navigator.mediaDevices, 'getUserMedia');
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-approval]')).not.toBeNull());
    if (panel === 'reopened') [...$('[data-call-approval]')!.querySelectorAll('button')].find(b => b.textContent === 'Close')!.click();
    host.emitLive({ type: 'message', room_id: null, message: { id: 'incoming', kind: 400, sender: incomingPeer, recipient: OWN,
      timestamp: Date.now(), plaintext: JSON.stringify({ v: 1, call_id: ID, media: 'audio', sdp: nodeRoutedSdp('offer', ID) }), payment_amount_msat: 10_000 } });
    await vi.waitFor(() => expect($('[data-call-spend-approve]')).not.toBeNull());
    if (panel === 'reopened') $<HTMLButtonElement>('[data-call-spend-approve]')!.click();
    await vi.waitFor(() => expect($('[data-call-approval]')).not.toBeNull());
    $<HTMLButtonElement>(button === 'approve' ? '[data-call-approve]' : '[data-call-approval] [data-spend-ask-again]')!.click();
    await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    expect(host.used('spend_request')[0].args).toEqual({});
    expect(capture).not.toHaveBeenCalled();
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
  });
  it.each(['approve', 'ask-again'])('keeps an in-call %s request free of the initial Ring peer', async button => {
    const host = stubHost({ block: () => {
      host.setSpending({ state: 'expired', basis: null, open_until_ms: null, pending: null, window_ms: 600_000, lapse: 'lost' });
      throw { code: 'spend_expired', message: 'Spending approval expired.' };
    } });
    await openShell();
    await ringAndAnswer(host);
    await vi.waitFor(() => expect($('[data-call-approval] [data-spend="expired"]')).not.toBeNull());
    const signals = host.used('call_signal').length;
    const blocks = host.used('call_block').length;
    $<HTMLButtonElement>(button === 'approve' ? '[data-call-approve]' : '[data-call-approval] [data-spend-ask-again]')!.click();
    await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    expect(host.used('spend_request')[0].args).toEqual({});
    expect(host.used('call_signal')).toHaveLength(signals);
    expect(host.used('call_block')).toHaveLength(blocks);
  });
  it.each(['approve', 'ask-again'])('keeps incoming %s ordinary when it arrives during outgoing authorization', async button => {
    const incomingPeer = 'b'.repeat(64);
    const pairing = { ...paired, scopes: ['read', 'receive'] };
    let reply: Reply = () => pairing;
    const host = stubHost({
      peers: [A, incomingPeer], pairing: args => reply(args),
      spend: { state: 'expired', basis: null, open_until_ms: null, pending: null, window_ms: 600_000, lapse: 'lost' },
    });
    const capture = vi.spyOn(navigator.mediaDevices, 'getUserMedia');
    await openShell();
    let finish!: (value: OnboardingPairingView) => void;
    reply = () => new Promise<OnboardingPairingView>(resolve => { finish = resolve; });
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    host.emitLive({ type: 'message', room_id: null, message: { id: 'incoming', kind: 400, sender: incomingPeer, recipient: OWN,
      timestamp: Date.now(), plaintext: JSON.stringify({ v: 1, call_id: ID, media: 'audio', sdp: nodeRoutedSdp('offer', ID) }), payment_amount_msat: 10_000 } });
    await vi.waitFor(() => expect($('[data-call-panel="incoming"]')).not.toBeNull());
    reply = () => pairing;
    finish(pairing);
    await vi.waitFor(() => expect($('[data-call-approval]')).not.toBeNull());
    $<HTMLButtonElement>(button === 'approve' ? '[data-call-approve]' : '[data-call-approval] [data-spend-ask-again]')!.click();
    await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    expect(host.used('spend_request')[0].args).toEqual({});
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
    expect(capture).not.toHaveBeenCalled();
  });
  it('keeps Ask again ordinary after dismissing a refused Ring and starting another call', async () => {
    // A whole-day approval: a window ending before the call could is refused on its own (below).
    const grant: NodeGrantSummary = { budget_msat: 10_000, remaining_msat: 10_000, per_call_max_msat: 10_000,
      expires_at_ms: Date.now() + 86_400_000, envelopes: null };
    const host = stubHost({
      grant,
      block: () => {
        host.setSpending({ state: 'expired', basis: null, open_until_ms: null, pending: null, window_ms: 600_000, lapse: 'lost' });
        throw { code: 'spend_expired', message: 'Spending approval expired.' };
      },
    });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-budget-sats]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-dismiss]')!.click();
    expect($('[data-call-approval]')).toBeNull();
    Object.assign(grant, { budget_msat: 10_000_000, remaining_msat: 10_000_000, per_call_max_msat: 10_000_000 });
    host.emitLive({ type: 'link', state: 'open' });
    await ringAndAnswer(host);
    await vi.waitFor(() => expect($('[data-call-approval] [data-spend-ask-again]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-approval] [data-spend-ask-again]')!.click();
    await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    expect(host.used('spend_request')[0].args).toEqual({});
    expect(host.used('call_block')).toHaveLength(1);
  });
  // A box approval that ends mid-call cuts the call off (the callee's media is refused).
  // So a node-routed call is never placed or answered inside a window that ends first.
  const SHORT = () => ({ budget_msat: 2_000_000, remaining_msat: 2_000_000, per_call_max_msat: 2_000_000, expires_at_ms: Date.now() + 5 * 60_000 - 1_000, envelopes: null });
  const visibleText = (el: Element) => {
    const copy = el.cloneNode(true) as Element;
    copy.querySelectorAll('details:not([open])').forEach((d) => [...d.childNodes].forEach((n) => { if (!(n instanceof Element && n.tagName === 'SUMMARY')) n.remove(); }));
    return copy.textContent ?? '';
  };
  it.each([
    ['en', 'Your box’s approval ends in 5 min, before this call could end, and the call would stop there. Nothing was paid. Ask the person who set up your box for a new approval, then call again.'],
    ['da', 'Godkendelsen fra din boks udløber om 5 min, før opkaldet kan nå at slutte, så opkaldet ville stoppe der. Intet blev betalt. Bed den, der har sat din boks op, om en ny godkendelse, og ring igen.'],
  ] as const)('refuses to ring when the box approval ends before the call could (%s)', async (lang, said) => {
    const capture = vi.spyOn(navigator.mediaDevices, 'getUserMedia');
    const host = stubHost({ grant: SHORT() });
    await openShell(); setLanguagePref(lang);
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    expect($('[data-call-ended]')!.textContent).toBe(said);
    expect(visibleText($('[data-call-panel]')!)).not.toMatch(/konsensus\s|--op\b|Terminal/);
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
    expect(capture).not.toHaveBeenCalled();
  });
  it('rings as before inside a whole-day approval', async () => {
    const host = stubHost({ grant: { ...SHORT(), expires_at_ms: Date.now() + 86_400_000 } });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-panel="ringing"]')).not.toBeNull());
    expect(host.used('call_signal').map((c) => (c.args as { kind: number }).kind)).toEqual([400]);
  });
  it.each([
    ['en', 'Your box’s approval ends in 5 min, before this call could end, and the call would stop there. Nothing was paid. Ask the person who set up your box for a new approval. The caller keeps ringing until it times out.'],
    ['da', 'Godkendelsen fra din boks udløber om 5 min, før opkaldet kan nå at slutte, så opkaldet ville stoppe der. Intet blev betalt. Bed den, der har sat din boks op, om en ny godkendelse. Det ringer hos den anden, til opkaldet udløber.'],
  ] as const)('refuses to answer when the box approval ends before the call could, and pays nothing (%s)', async (lang, said) => {
    const capture = vi.spyOn(navigator.mediaDevices, 'getUserMedia');
    const host = stubHost({ grant: SHORT() });
    await openShell(); setLanguagePref(lang);
    host.emitLive({ type: 'message', room_id: null, message: { id: 'incoming', kind: 400, sender: A, recipient: OWN,
      timestamp: Date.now(), plaintext: JSON.stringify({ v: 1, call_id: ID, media: 'audio', sdp: nodeRoutedSdp('offer', ID) }), payment_amount_msat: 10_000 } });
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-accept]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-accept]')!.click();
    await vi.waitFor(() => expect($('[data-call-error]')?.textContent).toBe(said));
    expect($('[data-call-panel="incoming"]')).not.toBeNull();
    expect(host.used('call_signal')).toHaveLength(0);
    expect(capture).not.toHaveBeenCalled();
  });
  // A node that keeps an admitted call through its approval's end (`call_continuity_v1`):
  // the same short approval no longer refuses the call. The legacy refusals above stay.
  const OVERVIEW = (capabilities: string[]) => () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 1, pending_deliveries: 0,
    lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), capabilities });
  it('a continuity node rings with one minute left on the box approval', async () => {
    const host = stubHost({ grant: { ...SHORT(), expires_at_ms: Date.now() + 60_000 }, replies: { node_overview: OVERVIEW(['call_continuity_v1']) } });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-panel="ringing"]')).not.toBeNull());
    expect(host.used('call_signal').map((c) => (c.args as { kind: number }).kind)).toEqual([400]);
  });
  it('a continuity node answers with five minutes left on the box approval', async () => {
    const host = stubHost({ grant: SHORT(), replies: { node_overview: OVERVIEW(['call_continuity_v1']) } });
    await openShell();
    host.emitLive({ type: 'message', room_id: null, message: { id: 'incoming', kind: 400, sender: A, recipient: OWN,
      timestamp: Date.now(), plaintext: JSON.stringify({ v: 1, call_id: ID, media: 'audio', sdp: nodeRoutedSdp('offer', ID) }), payment_amount_msat: 10_000 } });
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-accept]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-accept]')!.click();
    await vi.waitFor(() => expect(host.used('call_signal').map((c) => (c.args as { kind: number }).kind)).toEqual([401]));
    expect($('[data-call-error]')).toBeNull();
  });
  it('with free replies on both nodes, Accept needs no price and shows no paid Details', async () => {
    let priced = true;
    const host = stubHost({ grant: { ...SHORT(), expires_at_ms: Date.now() + 86_400_000 },
      quote: () => { if (priced) return QUOTE; throw { code: 'call_price_unknown', message: 'Their node gave no live call price.' }; },
      replies: {
        node_overview: OVERVIEW(['call_reply_free_v1']),
        peers_list: () => [{ node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null, meetings: true, free_replies: true }],
        call_free_reply: (args) => ({ message_id: 'r1', kind: (args as { kind: number }).kind, amount_msat: 0, total_msat: 0, max_routing_fee_msat: 0, delivered: true, accepted: true, sent_at_ms: Date.now() }),
      } });
    await openShell();
    // Their node gives no price for this call.
    priced = false;
    host.emitLive({ type: 'message', room_id: null, message: { id: 'incoming', kind: 400, sender: A, recipient: OWN,
      timestamp: Date.now(), plaintext: JSON.stringify({ v: 1, call_id: ID, media: 'audio', sdp: nodeRoutedSdp('offer', ID) }), payment_amount_msat: 10_000 } });
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-accept]')?.disabled).toBe(false));
    expect($('[data-call-answer-detail]')).toBeNull();
    expect($('[data-call-answer-price]')).toBeNull();
    $<HTMLButtonElement>('[data-call-accept]')!.click();
    await vi.waitFor(() => expect(host.used('call_free_reply').map((c) => (c.args as { kind: number }).kind)).toEqual([401]));
    expect(host.used('call_signal')).toHaveLength(0);
  });
  it.each([
    ['allowance or free replies alone', ['standing_allowance_v1', 'call_reply_free_v1']],
    ['a near name', ['call_continuity_v2']],
  ] as const)('%s does not lift the guard: a short approval still rings nothing', async (_name, capabilities) => {
    const host = stubHost({ grant: SHORT(), replies: { node_overview: OVERVIEW([...capabilities]) } });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    expect(host.used('call_signal')).toHaveLength(0);
  });
  it.each([
    ['en', 'a whole day', 86_400_000, [], null],
    ['da', 'a whole day', 86_400_000, [], null],
    ['en', 'five minutes on a continuity node', 5 * 60_000 - 1_000, ['call_continuity_v1'], null],
    ['en', 'five minutes', 5 * 60_000 - 1_000, [], 'Not ready for calls: your box’s approval ends in 5 min, before a call could end.'],
    ['da', 'five minutes', 5 * 60_000 - 1_000, [], 'Ikke klar til opkald: godkendelsen fra din boks udløber om 5 min, før et opkald kan nå at slutte.'],
    ['en', 'an expired grant', -1_000, ['call_continuity_v1', 'standing_allowance_v1'], 'Not ready for calls yet: your box has not approved spending for this app.'],
    ['da', 'an expired grant', -1_000, ['standing_allowance_v1'], 'Ikke klar til opkald endnu: din boks har ikke godkendt betalinger for denne app.'],
  ] as const)('the ring confirm says why calls are not ready, and nothing when they are (%s, %s)', async (lang, _name, left, capabilities, said) => {
    stubHost({ grant: { ...SHORT(), expires_at_ms: Date.now() + left }, replies: { node_overview: OVERVIEW([...capabilities]) } });
    await openShell(); setLanguagePref(lang);
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    if (said === null) {
      // Ready says nothing: the card's Ring is the sign.
      await vi.waitFor(() => expect($('[data-call-cost-line], [data-call-cost-one]')).not.toBeNull());
      expect($('[data-call-ready]')).toBeNull();
      expect(visibleText($('[data-call-confirm-box]')!)).not.toMatch(/Ready for calls|Klar til opkald/);
      // A heading in plain words, and one Details holding both the cost rules and the route.
      const box = $('[data-call-confirm-box]')!;
      expect(box.querySelector('.call-confirm-text strong')?.textContent).toMatch(lang === 'da' ? /^Ring til .+\?$/ : /^Call .+\?$/);
      expect([...box.querySelectorAll('details')].filter((d) => !d.parentElement!.closest('details'))).toHaveLength(1);
      expect(box.querySelector('[data-call-cost-detail] [data-call-stun-source]')).not.toBeNull();
      expect(box.querySelector('[data-call-stun-detail]')).toBeNull();
    } else {
      await vi.waitFor(() => expect($('[data-call-ready]')?.textContent).toBe(said));
      expect($('[data-call-ready]')!.getAttribute('data-call-ready')).toBe('not-ready');
    }
    expect(visibleText($('[data-call-confirm-box]')!)).not.toMatch(/konsensus\s|--op\b|--config\b|Terminal/);
  });

  const LOCKED = { state: 'locked', basis: null, open_until_ms: null, pending: null, window_ms: 600_000 } as SpendView;
  it.each([
    ['da', 'Ring beder først om en godkendelse fra din boks. Tryk Ring igen, når den er givet.'],
    ['en', 'Ring first asks for an approval from your box. When it is given, press Ring again.'],
  ] as const)('no approval yet (%s): the card says what Ring leads to, and Ring leads there', async (lang, said) => {
    const host = stubHost({ grant: { ...SHORT(), expires_at_ms: Date.now() - 1_000 }, spend: LOCKED, replies: { node_overview: OVERVIEW(['call_continuity_v1']) },
      offer: () => { throw { code: 'spend_locked', message: 'x' }; } });
    await openShell(); setLanguagePref(lang);
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-ready]')?.textContent).toBe(said));
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-approval]')).not.toBeNull());
    expect(host.used('call_block')).toHaveLength(0);
  });
  it('an approval nobody can give now (Touch ID on the box\'s own Mac): the reason and the step, and no Ring to press', async () => {
    const host = stubHost({ grant: { ...SHORT(), expires_at_ms: Date.now() - 1_000 }, spend: LOCKED, replies: { node_overview: OVERVIEW(['call_continuity_v1']),
      node_status: () => ({ ready: true, node_id: OWN, error: null, local_owner: true, box_started_here: true }),
      device_key_status: () => ({ available: false, state: 'unavailable', fingerprint: null, owner_action: null, expires_at_ms: null }) } });
    await openShell(); setLanguagePref('da');
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-ready]')?.textContent).toMatch(/^Touch ID kan ikke bruges lige nu\. Åbn låget/));
    expect($('[data-call-confirm="audio"]')).toBeNull();
    expect($('[data-call-confirm-cancel]')).not.toBeNull();
    // Nothing on the card speaks of a price "before you press Ring" either.
    expect(visibleText($('[data-call-confirm-box]')!)).not.toMatch(/trykker Ring|sats/);
    expect(host.used('call_signal')).toHaveLength(0);
  });

  // The box's call limit is unknown until its first hold: assume the most any node allows (240 min).
  const HOUR = () => ({ ...SHORT(), expires_at_ms: Date.now() + 60 * 60_000 });
  it('an unknown call limit counts as the longest any box allows: a one-hour approval rings nothing and pays nothing', async () => {
    const capture = vi.spyOn(navigator.mediaDevices, 'getUserMedia');
    const host = stubHost({ grant: HOUR() });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    expect($('[data-call-ended]')!.textContent).toMatch(/ends in 60 min/);
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
    expect(capture).not.toHaveBeenCalled();
  });
  it('an unknown call limit counts as the longest any box allows: a one-hour approval answers nothing and pays nothing', async () => {
    const capture = vi.spyOn(navigator.mediaDevices, 'getUserMedia');
    const host = stubHost({ grant: HOUR() });
    await openShell();
    host.emitLive({ type: 'message', room_id: null, message: { id: 'incoming', kind: 400, sender: A, recipient: OWN,
      timestamp: Date.now(), plaintext: JSON.stringify({ v: 1, call_id: ID, media: 'audio', sdp: nodeRoutedSdp('offer', ID) }), payment_amount_msat: 10_000 } });
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-accept]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-accept]')!.click();
    await vi.waitFor(() => expect($('[data-call-error]')?.textContent).toMatch(/ends in 60 min/));
    expect(host.used('call_signal')).toHaveLength(0);
    expect(capture).not.toHaveBeenCalled();
  });
  // Time passes while the microphone is prepared: the approval is checked again right before the paid step.
  const LONG_ENOUGH = () => ({ ...SHORT(), expires_at_ms: Date.now() + 250 * 60_000 });
  const slowMicrophone = () => {
    const real = Date.now.bind(Date);
    const media = navigator.mediaDevices;
    const prepare = media.getUserMedia.bind(media);
    let shift = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => real() + shift);
    vi.spyOn(media, 'getUserMedia').mockImplementation(async (c) => { shift = 15 * 60_000; return prepare(c); });
  };
  it('re-checks the approval at the paid step: a ring whose approval ran short during setup sends and pays nothing', async () => {
    const host = stubHost({ grant: LONG_ENOUGH() });
    await openShell();
    slowMicrophone();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    expect($('[data-call-ended]')!.textContent).toMatch(/ends in 235 min/);
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
  });
  it('re-checks the approval at the paid step: an answer whose approval ran short during setup sends and pays nothing', async () => {
    const host = stubHost({ grant: LONG_ENOUGH() });
    await openShell();
    slowMicrophone();
    host.emitLive({ type: 'message', room_id: null, message: { id: 'incoming', kind: 400, sender: A, recipient: OWN,
      timestamp: Date.now(), plaintext: JSON.stringify({ v: 1, call_id: ID, media: 'audio', sdp: nodeRoutedSdp('offer', ID) }), payment_amount_msat: 10_000 } });
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-accept]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-accept]')!.click();
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    expect($('[data-call-ended]')!.textContent).toMatch(/ends in 235 min/);
    expect(host.used('call_signal')).toHaveLength(0);
  });
  it.each([
    ['en', 'Their box stopped the call. Its approval may have run out. Nothing was paid for that minute.'],
    ['da', 'Den andens boks stoppede opkaldet. Dens godkendelse kan være udløbet. Der blev ikke betalt for det minut.'],
  ] as const)('a minute their box refused ends with a plain cause, the raw node text only under Details (%s)', async (lang, said) => {
    const raw = 'Not sent - nothing was paid. callee refused the call block invoice: deadline margin, call sequence or no E2EE session; nothing was paid';
    const host = stubHost({ block: () => { throw { code: 'not_dispatched', message: raw, reason: 'call_block_unpayable' }; } });
    await openShell(); setLanguagePref(lang);
    await ringAndAnswer(host);
    // Not dispatched: tried again a few times (2 s apart), then the call ends.
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull(), { timeout: 12_000 });
    expect($('[data-call-ended]')?.textContent).toBe(said);
    const panel = $('[data-call-panel]')!;
    expect(visibleText(panel)).not.toContain('callee refused');
    expect(visibleText(panel)).not.toContain('E2EE');
    const details = $<HTMLDetailsElement>('[data-call-end-detail]')!;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain('callee refused the call block invoice');
  }, 20_000);
  it.each(['approve', 'ask-again'])('keeps recovery %s approval ordinary after the initial call', async (button) => {
    let scopes = paired.scopes;
    const spend: SpendView = { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 };
    const host = stubHost({ pairing: () => ({ ...paired, scopes }), spend });
    await openShell();
    const callId = await ringAndAnswer(host);
    await vi.waitFor(() => expect(host.used('call_media_open')).toHaveLength(1), { timeout: 3_000 });
    host.media({ link: 'open', detail: null });
    await vi.waitFor(() => expect($('[data-call-panel="live"]')).not.toBeNull());
    scopes = ['read', 'receive'];
    Object.assign(spend, { state: 'expired', basis: null, open_until_ms: null, lapse: 'lost' });
    const signals = host.used('call_signal').length;
    const blocks = host.used('call_block').length;
    const capture = vi.spyOn(navigator.mediaDevices, 'getUserMedia');
    host.emitLive({ type: 'message', room_id: null, message: { id: 'restart', kind: 402, sender: A, recipient: OWN,
      timestamp: Date.now(), plaintext: JSON.stringify({ v: 1, call_id: callId, candidate: '', sdp_mid: 'bitsov-restart-v1' }), payment_amount_msat: 1000 } });
    await vi.waitFor(() => expect($('[data-call-approval]')).not.toBeNull());
    $<HTMLButtonElement>(button === 'approve' ? '[data-call-approve]' : '[data-call-approval] [data-spend-ask-again]')!.click();
    await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    expect(host.used('spend_request')[0].args).toEqual({});
    expect(host.used('call_signal')).toHaveLength(signals);
    expect(host.used('call_block')).toHaveLength(blocks);
    expect(capture).not.toHaveBeenCalled();
  });
  it.each([
    ['en', 'A request already waiting for approval may not cover this call. If it was made before the call, cancel it, then request approval again here.'],
    ['da', 'En anmodning, der allerede venter på godkendelse, dækker måske ikke dette opkald. Hvis den blev oprettet før opkaldet, skal du annullere den og bede om godkendelse igen her.'],
  ] as const)('explains an earlier pending request before calling in %s', async (language, hint) => {
    const spend: SpendView = { state: 'pending', basis: null, open_until_ms: null, window_ms: 600_000,
      pending: { op_id: 'ordinary', expires_at_ms: Date.now() + 600_000, owner_action: 'Approve the waiting request at your node.', owner_can_grant: true } };
    const host = stubHost({ pairing: () => ({ ...paired, scopes: ['read', 'receive'] }), spend,
      cancel: () => { Object.assign(spend, { state: 'locked', pending: null }); return { ...spend }; } });
    const capture = vi.spyOn(navigator.mediaDevices, 'getUserMedia');
    await openShell();
    setLanguagePref(language);
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-approval]')).not.toBeNull());
    expect($('[data-call-pending-budget-hint]')?.textContent).toBe(hint);
    expect($('[data-call-approve]')).toBeNull();
    expect(host.used('spend_request')).toHaveLength(0);
    expect(host.used('spend_cancel')).toHaveLength(0);
    $<HTMLButtonElement>('[data-call-approval] [data-spend-cancel]')!.click();
    await vi.waitFor(() => expect($('[data-call-approve]')).not.toBeNull());
    expect(host.used('spend_cancel')).toHaveLength(1);
    expect($('[data-call-pending-budget-hint]')).toBeNull();
    $<HTMLButtonElement>('[data-call-approve]')!.click();
    await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    expect(host.used('spend_request')[0].args).toEqual({ call_peer: A });
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
    expect(capture).not.toHaveBeenCalled();
  });
  it('keeps an incoming pending approval free of outgoing budget guidance', async () => {
    const host = stubHost({ pairing: () => ({ ...paired, scopes: ['read', 'receive'] }),
      spend: { state: 'pending', basis: null, open_until_ms: null, window_ms: 600_000,
        pending: { op_id: 'ordinary', expires_at_ms: Date.now() + 600_000, owner_action: 'Approve the waiting request at your node.', owner_can_grant: true } } });
    await openShell();
    host.emitLive({ type: 'message', room_id: null, message: { id: 'incoming', kind: 400, sender: A, recipient: OWN,
      timestamp: Date.now(), plaintext: JSON.stringify({ v: 1, call_id: ID, media: 'audio', sdp: nodeRoutedSdp('offer', ID) }), payment_amount_msat: 10_000 } });
    await vi.waitFor(() => expect($('[data-call-spend-approve]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-spend-approve]')!.click();
    await vi.waitFor(() => expect($('[data-call-approval] [data-approval="pending"]')).not.toBeNull());
    expect($('[data-call-pending-budget-hint]')).toBeNull();
    expect(host.used('spend_request')).toHaveLength(0);
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
  });
  it.each([['audio', 'approve'], ['video', 'approve'], ['audio', 'ask-again'], ['video', 'ask-again']])('hides unrelated-request guidance after a pending %s budget request through %s', async (media, button) => {
    vi.stubEnv('VITE_CALL_VIDEO', 'node');
    const spend: SpendView = { state: 'expired', basis: null, open_until_ms: null, pending: null, window_ms: 600_000, lapse: 'lost' };
    const host = stubHost({ pairing: () => ({ ...paired, scopes: ['read', 'receive'] }), spend,
      request: () => {
        Object.assign(spend, { state: 'pending', pending: { op_id: 'call-budget', expires_at_ms: Date.now() + 600_000,
          owner_action: 'Approve the call budget at your node.', owner_can_grant: true } });
        return { ...spend };
      } });
    const capture = vi.spyOn(navigator.mediaDevices, 'getUserMedia');
    await openShell();
    $<HTMLButtonElement>(`[data-call="${media}"]`)!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>(`[data-call-confirm="${media}"]`)?.disabled).toBe(false));
    $<HTMLButtonElement>(`[data-call-confirm="${media}"]`)!.click();
    await vi.waitFor(() => expect($('[data-call-approval]')).not.toBeNull());
    $<HTMLButtonElement>(button === 'approve' ? '[data-call-approve]' : '[data-call-approval] [data-spend-ask-again]')!.click();
    await vi.waitFor(() => expect($('[data-call-approval] [data-approval="pending"]')).not.toBeNull());
    expect(host.used('spend_request')).toHaveLength(1);
    expect(host.used('spend_request')[0].args).toEqual({ call_peer: A });
    expect($('[data-call-pending-budget-hint]')).toBeNull();
    expect($('[data-call-approve]')).toBeNull();
    expect(host.used('spend_cancel')).toHaveLength(0);
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
    expect(capture).not.toHaveBeenCalled();
  });
  it('replaces earlier-request guidance with the pending call budget and restores it for a different request', async () => {
    const spend: SpendView = { state: 'pending', basis: null, open_until_ms: null, window_ms: 600_000,
      pending: { op_id: 'ordinary', expires_at_ms: Date.now() + 600_000, owner_action: 'Approve the waiting request at your node.', owner_can_grant: true } };
    const host = stubHost({ pairing: () => ({ ...paired, scopes: ['read', 'receive'] }), spend,
      cancel: () => { Object.assign(spend, { state: 'locked', pending: null }); return { ...spend }; },
      request: () => {
        Object.assign(spend, { state: 'pending', pending: { op_id: 'call-budget', expires_at_ms: Date.now() + 600_000,
          owner_action: 'Approve the call budget at your node.', owner_can_grant: true } });
        return { ...spend };
      } });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-pending-budget-hint]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-approval] [data-spend-cancel]')!.click();
    await vi.waitFor(() => expect($('[data-call-approve]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-approve]')!.click();
    await vi.waitFor(() => expect($('[data-call-approval] [data-approval="pending"]')).not.toBeNull());
    expect(host.used('spend_request')[0].args).toEqual({ call_peer: A });
    expect($('[data-call-pending-budget-hint]')).toBeNull();

    host.emitLive({ type: 'link', state: 'open' });
    await vi.waitFor(() => expect(host.used('spend_status').length).toBeGreaterThan(1));
    expect($('[data-call-pending-budget-hint]')).toBeNull();
    spend.pending = { ...spend.pending!, op_id: 'different-request' };
    const reads = host.used('spend_status').length;
    host.emitLive({ type: 'link', state: 'closed' });
    host.emitLive({ type: 'link', state: 'open' });
    await vi.waitFor(() => expect(host.used('spend_status').length).toBeGreaterThan(reads));
    await vi.waitFor(() => expect($('[data-call-pending-budget-hint]')).not.toBeNull());
    expect(host.used('spend_cancel')).toHaveLength(1);
    expect(host.used('spend_request')).toHaveLength(1);
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
  });
  it.each([A, 'b'.repeat(64)])('remembers a pending call budget only for its peer when opening approval for %s', async (peer) => {
    const spend: SpendView = { state: 'locked', basis: null, open_until_ms: null, pending: null, window_ms: 600_000 };
    const host = stubHost({ peers: [A, 'b'.repeat(64)], pairing: () => ({ ...paired, scopes: ['read', 'receive'] }), spend,
      request: () => {
        Object.assign(spend, { state: 'pending', pending: { op_id: 'call-budget', expires_at_ms: Date.now() + 600_000,
          owner_action: 'Approve the call budget at your node.', owner_can_grant: true } });
        return { ...spend };
      } });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-approve]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-approve]')!.click();
    await vi.waitFor(() => expect($('[data-call-approval] [data-approval="pending"]')).not.toBeNull());
    [...$('[data-call-approval]')!.querySelectorAll('button')].find(b => b.textContent === 'Close')!.click();
    $<HTMLButtonElement>(`[data-track="peer:${peer}"]`)!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-approval] [data-approval="pending"]')).not.toBeNull());
    expect(!!$('[data-call-pending-budget-hint]')).toBe(peer !== A);
    expect(host.used('spend_request')).toHaveLength(1);
    expect(host.used('spend_request')[0].args).toEqual({ call_peer: A });
    expect(host.used('spend_cancel')).toHaveLength(0);
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
  });
  it.each(['recheck', 'call-first', 'ordinary-first'])('keeps pending request origin accurate during an ordinary approval: %s', async (sequence) => {
    const spend: SpendView = { state: 'expired', basis: null, open_until_ms: null, pending: null, window_ms: 600_000, lapse: 'lost' };
    let finishRequest: ((view: SpendView) => void) | undefined;
    const host = stubHost({ pairing: () => ({ ...paired, scopes: ['read', 'receive'] }), spend,
      replies: { spend_status: () => ({ ...spend }), sponsor_status: () => ({ enabled: true, gift_msat: 20_000_000, fee_msat: 100_000,
        purse_msat: 100_000_000, purse_used_msat: 0, kits_per_day: 2, kits_today: 0 }) },
      request: args => {
        if (sequence === 'call-first' && args?.call_peer) return new Promise<SpendView>(resolve => { finishRequest = resolve; });
        Object.assign(spend, { state: 'pending', pending: spend.pending ?? { op_id: sequence === 'recheck' ? 'call-budget' : 'ordinary',
          expires_at_ms: Date.now() + 600_000, owner_action: 'Approve the waiting request at your node.', owner_can_grant: true } });
        if (sequence === 'ordinary-first' && !args?.call_peer) return new Promise<SpendView>(resolve => { finishRequest = resolve; });
        return { ...spend };
      } });
    const openApproval = async () => {
      $<HTMLButtonElement>(`[data-track="peer:${A}"]`)!.click();
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="audio"]')?.disabled).toBe(false));
      $<HTMLButtonElement>('[data-call="audio"]')!.click();
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
      $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
      await vi.waitFor(() => expect($('[data-call-approval]')).not.toBeNull());
    };
    const ordinaryApproval = async () => {
      $<HTMLButtonElement>('[data-track="new"]')!.click();
      await vi.waitFor(() => expect($('[data-starter-include]')).not.toBeNull());
      $<HTMLButtonElement>('[data-starter-include]')!.click();
    };
    await openShell();
    if (sequence === 'ordinary-first') {
      await ordinaryApproval();
      await vi.waitFor(() => expect(finishRequest).toBeDefined());
    }
    await openApproval();
    $<HTMLButtonElement>('[data-call-approve]')!.click();
    await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(sequence === 'ordinary-first' ? 2 : 1));
    if (sequence !== 'ordinary-first') {
      if (sequence === 'recheck') await vi.waitFor(() => expect($('[data-call-approval] [data-approval="pending"]')).not.toBeNull());
      [...$('[data-call-approval]')!.querySelectorAll('button')].find(b => b.textContent === 'Close')!.click();
      await ordinaryApproval();
      await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(2));
    }
    finishRequest?.({ ...spend });
    await vi.waitFor(() => expect($('[data-spend="pending"]')).not.toBeNull());
    if (sequence !== 'ordinary-first') await openApproval();
    await vi.waitFor(() => expect($('[data-call-approval] [data-approval="pending"]')).not.toBeNull());
    expect(!!$('[data-call-pending-budget-hint]')).toBe(sequence !== 'recheck');
    expect(host.used('spend_request').map(call => call.args)).toEqual(sequence === 'ordinary-first' ? [{}, { call_peer: A }] : [{ call_peer: A }, {}]);
    expect(host.used('spend_cancel')).toHaveLength(0);
    expect(host.used('sponsor_offer')).toHaveLength(0);
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
  });
  it.each(['pending', 'unreadable'])('keeps guidance for an unobserved existing request when prior status is %s', async (priorStatus) => {
    let spend: SpendView = { state: 'expired', basis: null, open_until_ms: null, pending: null, window_ms: 600_000, lapse: 'lost' };
    let priorUnreadable = false;
    const host = stubHost({ pairing: () => ({ ...paired, scopes: ['read', 'receive'] }),
      replies: { spend_status: () => {
        if (priorUnreadable) throw { code: 'read_failed', message: 'Spending status is temporarily unavailable.' };
        return { ...spend };
      } }, request: () => ({ ...spend }) });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-approve]')).not.toBeNull());
    spend = { state: 'pending', basis: null, open_until_ms: null, window_ms: 600_000,
      pending: { op_id: 'unobserved-ordinary', expires_at_ms: Date.now() + 600_000,
        owner_action: 'Approve the waiting request at your node.', owner_can_grant: true } };
    priorUnreadable = priorStatus === 'unreadable';
    $<HTMLButtonElement>('[data-call-approve]')!.click();
    await vi.waitFor(() => expect($('[data-call-approval] [data-approval="pending"]')).not.toBeNull());
    expect($('[data-call-pending-budget-hint]')).not.toBeNull();
    expect(host.used('spend_request')).toHaveLength(1);
    expect(host.used('spend_request')[0].args).toEqual({ call_peer: A });
    expect(host.used('spend_cancel')).toHaveLength(0);
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
  });
  it('approves answering without requiring a reservation price from the caller', async () => {
    let quote = QUOTE;
    const host = stubHost({
      quote: () => quote,
      pairing: () => ({ ...paired, scopes: ['read', 'receive'] }),
      spend: { state: 'locked', basis: null, open_until_ms: null, pending: null, window_ms: 600_000 },
    });
    await openShell();
    quote = { ...QUOTE, block_msat: null, reservation_max_msat: null };
    host.emitLive({ type: 'message', room_id: null, message: { id: 'incoming', kind: 400, sender: A, recipient: OWN,
      timestamp: Date.now(), plaintext: JSON.stringify({ v: 1, call_id: ID, media: 'audio', sdp: nodeRoutedSdp('offer', ID) }), payment_amount_msat: 10_000 } });
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-accept]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-accept]')!.click();
    await vi.waitFor(() => expect($('[data-call-approval]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-approve]')!.click();
    await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    expect(host.used('spend_request')[0].args).toEqual({});
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
  });
  async function ringAndAnswer(host: ReturnType<typeof stubHost>, media: 'audio' | 'video' = 'audio') {
    $<HTMLButtonElement>(`[data-call="${media}"]`)!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>(`[data-call-confirm="${media}"]`)?.disabled).toBe(false));
    $<HTMLButtonElement>(`[data-call-confirm="${media}"]`)!.click();
    await vi.waitFor(() => expect($('[data-call-panel="ringing"]')).not.toBeNull());
    // One action is enough: the hold is within what Ring showed, so the app confirms the node's
    // exact total itself. No second button is ever on screen.
    await vi.waitFor(() => expect(host.used('call_hold').some((c) => (c.args as { confirm_reserved_msat?: number }).confirm_reserved_msat !== undefined)).toBe(true));
    expect($('[data-call-minutes-confirm]')).toBeNull();
    await vi.waitFor(() => expect($('[data-call-minutes="confirm"]')).toBeNull());
    const callId = host.callId();
    host.emitLive({ type: 'message', room_id: null, message: { id: 'ans', kind: 401, sender: A, recipient: OWN, timestamp: Date.now(), plaintext: JSON.stringify({ v: 1, call_id: callId, sdp: nodeRoutedSdp('answer', callId) }), payment_amount_msat: 1000 } });
    return callId;
  }

  it.each(['en', 'da'] as const)('a cached grant that is too small offers a request before any signal (%s)', async lang => {
    const host = stubHost({
      quote: { ...QUOTE, offer_msat: 600_000, offer_max_routing_fee_msat: 0, signal_msat: 1_000, signal_max_routing_fee_msat: 0, call_total_msat: 601_000 },
      grant: { budget_msat: 500_000, remaining_msat: 499_000, per_call_max_msat: 500_000, expires_at_ms: Date.now() + 600_000, envelopes: null },
    });
    await openShell(); setLanguagePref(lang);
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    expect($<HTMLInputElement>('[data-call-budget-sats]')?.value).toBe('601');
    expect($('[data-call-approval] strong')?.textContent).toBe(lang === 'en'
      ? 'Approve spending before calling' : 'Godkend betalinger før opkald');
    expect($('[data-call-approval]')?.textContent).toContain(lang === 'en'
      ? 'After approval, press Call or Answer again.' : 'Tryk Ring eller Besvar igen, når du har godkendt.');
    expect($('[data-call-approval]')?.textContent).not.toContain(lang === 'en'
      ? 'ask them to call again' : 'bed dem derefter ringe igen');
    expect(host.used('call_signal')).toHaveLength(0);
    $<HTMLButtonElement>('[data-call-budget-request]')!.click();
    await vi.waitFor(() => expect($('[data-call-approval] [data-approval="pending"]')).not.toBeNull());
    expect(host.used('spend_request').map(c => c.args)).toEqual([{ budget_msat: 601_000 }]);
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
  });

  it('closes and resets replacement approval when pending clears into an already open grant', async () => {
    const grant: NodeGrantSummary = { budget_msat: 500_000, remaining_msat: 499_000,
      per_call_max_msat: 500_000, expires_at_ms: Date.now() + 600_000, envelopes: null };
    const host = stubHost({
      quote: { ...QUOTE, offer_msat: 600_000, offer_max_routing_fee_msat: 0,
        signal_msat: 1_000, signal_max_routing_fee_msat: 0, call_total_msat: 601_000 }, grant,
    });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-budget-request]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-budget-request]')!.click();
    await vi.waitFor(() => expect($('[data-call-approval] [data-approval="pending"]')).not.toBeNull());
    expect($('[data-call-approval] [data-spend="open"]')).not.toBeNull();

    Object.assign(grant, { budget_msat: 700_000, remaining_msat: 700_000, per_call_max_msat: 700_000 });
    host.setSpending({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000,
      pending: null, granted_op: 'ab12', armed_by_request: 'ab12', window_ms: 600_000 });
    host.emitLive({ type: 'link', state: 'open' });
    await vi.waitFor(() => expect($('[data-call-approval]')).toBeNull());
    expect($('[data-call-budget-sats]')).toBeNull();
    expect(host.used('spend_request')).toHaveLength(1);
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
  });

  it('blocks a replacement amount already covered by the live grant', async () => {
    const host = stubHost({
      quote: { ...QUOTE, offer_msat: 600_000, offer_max_routing_fee_msat: 0,
        signal_msat: 1_000, signal_max_routing_fee_msat: 0, call_total_msat: 601_000 },
      grant: { budget_msat: 500_000, remaining_msat: 499_000, per_call_max_msat: 500_000,
        expires_at_ms: Date.now() + 600_000, envelopes: null },
    });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-budget-sats]')).not.toBeNull());
    const input = $<HTMLInputElement>('[data-call-budget-sats]')!;
    input.value = '499'; input.dispatchEvent(new Event('input', { bubbles: true }));
    const submit = $<HTMLButtonElement>('[data-call-budget-request]')!;
    expect(submit.disabled).toBe(true);
    submit.click();
    expect(host.used('spend_request')).toHaveLength(0);
    input.value = '500'; input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(submit.disabled).toBe(false);
    expect(host.used('call_signal')).toHaveLength(0);
  });

  it.each(['', '100001', '499'])('guards expired-window Ask again for replacement amount %j', async value => {
    const host = stubHost({
      quote: { ...QUOTE, offer_msat: 600_000, offer_max_routing_fee_msat: 0,
        signal_msat: 1_000, signal_max_routing_fee_msat: 0, call_total_msat: 601_000 },
      grant: { budget_msat: 500_000, remaining_msat: 499_000, per_call_max_msat: 500_000,
        expires_at_ms: Date.now() + 600_000, envelopes: null },
      spend: { state: 'expired', basis: null, open_until_ms: null, pending: null, window_ms: 600_000, lapse: 'lost' },
    });
    const capture = vi.spyOn(navigator.mediaDevices, 'getUserMedia');
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-budget-sats]')).not.toBeNull());
    const input = $<HTMLInputElement>('[data-call-budget-sats]')!;
    input.value = value; input.dispatchEvent(new Event('input', { bubbles: true }));
    const approve = $<HTMLButtonElement>('[data-call-approve]')!;
    const askAgain = $<HTMLButtonElement>('[data-call-approval] [data-spend-ask-again]')!;
    expect(approve.disabled).toBe(true);
    expect(askAgain.disabled).toBe(true);
    askAgain.click();
    expect(host.used('spend_request')).toHaveLength(0);
    input.value = '601'; input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(approve.disabled).toBe(false);
    expect(askAgain.disabled).toBe(false);
    askAgain.click();
    await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    expect(host.used('spend_request')[0].args).toEqual({ budget_msat: 601_000 });
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
    expect(capture).not.toHaveBeenCalled();
  });

  it('a host refusal for a too-short approval is proven unpaid: Call again stays, nothing counts as maybe paid', async () => {
    // The app's own checks pass on its last-read whole-day grant; the host then
    // finds the node's grant short and refuses before anything is sent.
    const host = stubHost({
      grant: { budget_msat: 2_000_000, remaining_msat: 2_000_000, per_call_max_msat: 2_000_000, expires_at_ms: Date.now() + 86_400_000, envelopes: null },
      offer: () => { throw { code: 'call_window_short', message: 'Your box’s approval ends before this call could end, and the call would stop there. Nothing was sent or paid. Ask the person who set up your box for a new approval.' }; },
    });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    expect(host.used('call_signal')).toHaveLength(1);
    expect(host.used('call_block')).toHaveLength(0);
    await vi.waitFor(() => expect($('[data-call-again]')).not.toBeNull());
    expect($('[data-call-panel]')!.textContent).not.toMatch(/may have been paid|kan være betalt|unknown|ukendt/i);
  });
  it.each(['en', 'da'] as const)('an exhausted active grant offers a larger owner request without ringing again (%s)', async lang => {
    const host = stubHost({
      quote: { ...QUOTE, offer_msat: 600_000, offer_max_routing_fee_msat: 0, signal_msat: 1_000, signal_max_routing_fee_msat: 0, call_total_msat: 601_000 },
      offer: () => { throw { code: 'grant_exhausted', message: 'Your node\'s spend budget has 499 sats left, less than this costs. Nothing was sent. Ask for a new budget.' }; },
    });
    await openShell();
    setLanguagePref(lang);
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    const input = $<HTMLInputElement>('[data-call-budget-sats]');
    expect(input?.value).toBe('601');
    expect($('[data-call-budget-request]')?.textContent).toBe(lang === 'en' ? 'Ask for a bigger budget' : 'Bed om et større budget');
    expect(host.used('spend_request')).toHaveLength(0);
    input!.value = '700'; input!.dispatchEvent(new Event('input', { bubbles: true }));
    $<HTMLButtonElement>('[data-call-budget-request]')!.click();
    await vi.waitFor(() => expect($('[data-call-approval] [data-approval="pending"]')).not.toBeNull());
    expect(host.used('spend_request').map(c => c.args)).toEqual([{ budget_msat: 700_000 }]);
    expect(host.used('call_signal')).toHaveLength(1);
    expect(host.used('call_block')).toHaveLength(0);
    expect($('[data-call-budget-request]')).toBeNull();
  });

  it.each(['en', 'da'] as const)('an unavailable replacement keeps the existing window without offering approval instructions (%s)', async lang => {
    const host = stubHost({
      ownerCanGrant: false,
      offer: () => { throw { code: 'grant_exhausted', message: 'Not enough remaining budget.' }; },
    });
    await openShell(); setLanguagePref(lang);
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-budget-request]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-budget-request]')!.click();
    await vi.waitFor(() => expect($('[data-call-approval] [data-approval="unavailable"]')).not.toBeNull());
    expect($('[data-call-approval] [data-approval="pending"]')).toBeNull();
    expect($('[data-call-budget-request]')).toBeNull();
    expect($('[data-call-approval] [data-spend="open"]')).not.toBeNull();
    expect(host.used('spend_request').map(c => c.args)).toEqual([{ budget_msat: 21_000 }]);
    expect(host.used('call_signal')).toHaveLength(1);
  });

  it('a failed larger-budget request keeps its amount available for retry', async () => {
    let reject = true;
    const host = stubHost({
      offer: () => { throw { code: 'grant_exhausted', message: 'Not enough remaining budget.' }; },
      spendRequest: () => { if (reject) throw { code: 'node', message: 'Request unavailable.' }; },
    });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    expect($<HTMLInputElement>('[data-call-budget-sats]')?.value).toBe('21');
    $<HTMLButtonElement>('[data-call-budget-request]')!.click();
    await vi.waitFor(() => expect($('[data-call-approval]')?.textContent).toContain('Request unavailable.'));
    expect($<HTMLInputElement>('[data-call-budget-sats]')?.value).toBe('21');
    reject = false;
    $<HTMLButtonElement>('[data-call-budget-request]')!.click();
    await vi.waitFor(() => expect($('[data-call-approval] [data-approval="pending"]')).not.toBeNull());
    expect(host.used('spend_request')).toHaveLength(2);
    expect(host.used('call_signal')).toHaveLength(1);
  });

  it('before Ring, one line says the minute price first, then the whole call\'s ceiling as the host binds it', async () => {
    vi.stubEnv('VITE_CALL_VIDEO', 'node');
    const host = stubHost({ quote: () => QUOTE });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-cost-line]')).not.toBeNull());
    // Ringing: the offer and hangup with recovery (2 x call_total_msat), as the header said before.
    const ring = 2 * QUOTE.call_total_msat!;
    // At most: the ring plus the consent's most held for the minutes, which renewals never raise.
    const whole = ring + QUOTE.reservation_max_msat!;
    expect($('[data-call-cost-line]')!.getAttribute('data-call-cost-line')).toBe(String(whole));
    // Each minute's network fee allowance is on the visible line, not only under Details.
    expect($('[data-call-cost-line]')!.textContent).toBe('10 sats a minute + up to 5 sats network fee · you pay at most 3\u202f642 sats for the whole call (up to 4 hours) · 42 sats of that to ring. Nothing is paid until you press Ring.');
    // The figure is first, and only one "up to" is left on the sheet.
    expect($('[data-call-confirm-box]')!.textContent).not.toMatch(/Up to \d/);
    // The full rules are one tap away, word for word.
    expect($('[data-call-cost-detail] [data-call-minute-price]')).not.toBeNull();
    expect($('[data-call-cost-detail] [data-call-reservation-max]')).not.toBeNull();
    // The consent the node gets is the hold in that ceiling: max_hold_msat = whole - ring.
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect(host.used('call_signal')).toHaveLength(1));
    expect(host.used('call_signal')[0].args).toMatchObject({ minutes: { max_hold_msat: whole - ring } });
  });

  it('before Ring, with the box\'s call limit known, the call\'s ceiling on this box is said as "at most"', async () => {
    vi.stubEnv('VITE_CALL_VIDEO', 'node');
    stubHost({ quote: () => QUOTE, replies: { node_overview: () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 1, pending_deliveries: 0,
      lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), capabilities: [], max_call_minutes: 10 }) } });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-box-ceiling]')).not.toBeNull());
    // One figure with "at most X for N minutes" and the approval: the minutes, the offer and the closing hangup.
    expect($('[data-call-box-ceiling]')!.getAttribute('data-call-box-ceiling')).toBe(String(callHoldMsat(QUOTE, 10)));
    expect($('[data-call-box-ceiling]')!.textContent).toContain('up to 10 minutes');
    expect($('[data-call-box-ceiling]')!.textContent).toContain('at most');
  });

  /**
   * Two new friends, a box the app just made: the weekly budget approved (one approval),
   * the contact's own budget set by the first message, then Ring. The call limit and the
   * minute price are read from the settings the app writes for a new box, so a change there
   * shows here.
   */
  const written = (() => {
    const src = readFileSync(join(__dirname, '..', 'src-tauri', 'src', 'local_owner.rs'), 'utf8');
    const minutes = Number(/"calls":\s*\{"max_call_minutes":\s*(\d+)/.exec(src)?.[1]);
    const price = Number(/"pricing":\s*\{"call_block_msat":\s*([\d_]+)/.exec(src)?.[1]?.replace(/_/g, ''));
    return { minutes, price };
  })();
  function freshBox(minutes: number, direct = false): { host: ReturnType<typeof stubHost>; quote: CallQuote; terms: ReturnType<typeof weeklyBudgetTerms>; contact: number; firstMessage: number; hold: number } {
    vi.stubEnv('VITE_CALL_VIDEO', 'node');
    vi.stubEnv('VITE_BETA_SPEND_LIMITS', '1');
    const quote: CallQuote = { ...QUOTE, block_msat: written.price, reservation_max_msat: 240 * (written.price + FEE) };
    // The weekly budget as the card asks it on a beta box (12 500 a day, 6 000 a call), approved.
    const terms = weeklyBudgetTerms({ VITE_BETA_SPEND_LIMITS: '1' }, BETA_SPEND_BOUNDS);
    // The contact's own budget, set by the first message (one message paid from it).
    const firstMessage = 3_000;
    const contact = firstBudgetDefault({ kind: 'first', again: false, suggest: 0, ceiling: terms.weekly_msat } as never, null, firstMessage);
    const grant: NodeGrantSummary = {
      expires_at_ms: Date.now() + 86_400_000, budget_msat: terms.daily_msat, remaining_msat: terms.daily_msat - firstMessage,
      per_call_max_msat: terms.per_call_max_msat, envelopes: null,
      recipient_left_msat_by_recipient: { [A]: contact - firstMessage },
      breakers: { limits: { max_msat_per_10_minutes: BETA_SPEND_BOUNDS.max_msat_per_10_minutes }, reserved_msat_last_10_minutes: firstMessage },
    } as never;
    const host = stubHost({ minutes, grant, quote,
      budget: () => ({
        paused: false, autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null },
        waiting_for_owner: false, preset: 'careful', ceiling_msat: terms.weekly_msat, spent_msat: firstMessage,
        unsettled_msat: 0, rows: [], presets: [], window_ms: 86_400_000, max_daily_msat: terms.daily_msat, node_grant: grant,
        spend_bounds: { ...BETA_SPEND_BOUNDS, reported: true },
        box_budget: { daily_msat: terms.daily_msat, day_left_msat: terms.daily_msat - firstMessage, weekly_msat: terms.weekly_msat, week_left_msat: terms.weekly_msat - firstMessage },
      }),
      replies: { node_overview: () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 1, pending_deliveries: 0,
        lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), capabilities: [], max_call_minutes: minutes }),
        // A direct channel to the callee: its Lightning key, an active channel with room for the offer and a minute.
        ...(direct ? {
          peers_list: () => [{ node_id: A, ln_pubkey: LN_A, addr: null, label: 'Robin', connected: true, fingerprint: null, meetings: true }],
          payments_overview: () => ({ balance_msat: 1_000_000, lightning_outbound_msat: 500_000,
            channels: [{ channel_id: 'c1', peer_pubkey: LN_A, capacity_msat: 1_000_000, local_balance_msat: 500_000, remote_balance_msat: 500_000, active: true }] }),
        } : {}) } });
    return { host, quote, terms, contact, firstMessage, hold: callHoldMsat(quote, minutes)! };
  }

  it.each([
    ['the limit the app writes for a new box', (): number => written.minutes, 'audio'],
    ['20 minutes', (): number => 20, 'audio'],
    ['the limit the app writes for a new box', (): number => written.minutes, 'video'],
    ['20 minutes', (): number => 20, 'video'],
  ] as const)('two new friends on a box the app made (%s, %s): Ring rings with no second approval, and the first minute is paid', async (_name, limit, media) => {
    const minutes = limit();
    expect(Number.isInteger(minutes) && minutes > 0).toBe(true);
    expect(written.price).toBeGreaterThan(0);
    const { host, quote, terms, contact, firstMessage, hold } = freshBox(minutes);
    // The whole call fits the contact's budget and each bound the box reports, with the exact hold.
    expect(hold).toBeLessThanOrEqual(contact - firstMessage);
    expect(hold).toBeLessThanOrEqual(terms.per_call_max_msat);
    expect(hold).toBeLessThanOrEqual(BETA_SPEND_BOUNDS.daily_max_msat - firstMessage);
    expect(hold).toBeLessThanOrEqual(BETA_SPEND_BOUNDS.max_msat_per_10_minutes - firstMessage);
    expect(written.price + FEE).toBeLessThanOrEqual(BETA_SPEND_BOUNDS.per_payment_max_msat);
    if (media === 'video') {
      // A camera too: a real stream object, so the call's own picture can show it.
      const tracks = [{ kind: 'audio', enabled: true, stop: vi.fn() }, { kind: 'video', enabled: true, stop: vi.fn() }];
      const stream = () => Object.assign(new MediaStream(), { getTracks: () => tracks, getAudioTracks: () => tracks.slice(0, 1), getVideoTracks: () => tracks.slice(1), addTrack: () => {}, removeTrack: () => {} });
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => stream() } });
    }
    await openShell();
    const callId = await ringAndAnswer(host, media);
    expect(host.used('spend_request')).toHaveLength(0);
    expect(host.used('call_signal')[0].args).toMatchObject({ kind: 400, minutes: { max_hold_msat: callReservationMsat(quote, minutes) } });
    await vi.waitFor(() => expect(host.used('call_block')).toHaveLength(1));
    expect(host.used('call_block')[0].args).toEqual({ peer: A, call_id: callId, seq: 0 });
    expect(host.node.reservation!.spent_msat).toBe(written.price + FEE);
  });

  it.each([
    ['routed', false, (): number => written.minutes],
    ['routed', false, (): number => 20],
    ['a direct channel', true, (): number => written.minutes],
    ['a direct channel', true, (): number => 20],
  ] as const)('before Ring (%s, %#): the one line\'s most and its Details are one price basis and add up', async (_route, direct, limit) => {
    const minutes = limit();
    const { quote } = freshBox(minutes, direct);
    const parts = callHoldParts(quote, minutes, direct)!;
    // The same figure every check uses on this route.
    expect(parts.mostMsat).toBe(callHoldBounds(quote, minutes, direct).most);
    // On a direct channel the minutes carry no routing; the offer and the hangup keep their ceilings (what Ring authorises).
    expect(parts.mostMsat).toBe(direct ? callHoldMsat(quote, minutes)! - minutes * FEE : callHoldMsat(quote, minutes));
    expect(parts.routingMsat).toBe(direct ? 0 : FEE);
    expect(parts.ringMsat).toBeGreaterThan(0);
    expect(minutes * (parts.minuteMsat + parts.routingMsat) + parts.ringMsat).toBe(parts.mostMsat);
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-cost-one]')).not.toBeNull());
    expect($('[data-call-cost-one]')!.getAttribute('data-call-cost-one')).toBe(String(parts.mostMsat));
    const shown = $('[data-call-cost-parts]')!;
    expect(shown.getAttribute('data-call-cost-ring')).toBe(String(parts.ringMsat));
    expect(shown.getAttribute('data-call-cost-routing')).toBe(String(parts.routingMsat));
    // Whole sats here, so the shown figures add up to the line: minutes × (price + routing) + ring.
    const sats = (msat: number) => msat / 1000;
    expect(minutes * (sats(quote.block_msat!) + sats(parts.routingMsat)) + sats(parts.ringMsat)).toBe(sats(parts.mostMsat));
    expect($('[data-call-cost-one]')!.textContent).toContain(amount(parts.mostMsat, 'up'));
    expect(shown.textContent).toContain(`${amount(parts.ringMsat, 'up')} to ring and end the call, for ${minutes} minutes`);
    if (direct) expect(shown.textContent).toContain('No routing');
    else expect(shown.textContent).toContain(`up to ${amount(FEE, 'up')} routing a minute`);
  });

  it('a box made elsewhere with the node\'s 60 minutes: the first call asks one approval for its whole hold, and nothing is placed', async () => {
    const { host, contact, firstMessage, hold } = freshBox(60);
    expect(hold).toBe(60 * (written.price + FEE) + QUOTE.offer_msat! + QUOTE.offer_max_routing_fee_msat + 6_000);
    expect(hold).toBeGreaterThan(contact - firstMessage);
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect(mount.textContent).toContain(`The call to Robin costs at most ${amount(hold, 'up')}.`));
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
  });

  it('on a box that renews the hold, the box\'s figure is the first hold only, and the whole call\'s most is said with it', async () => {
    vi.stubEnv('VITE_CALL_VIDEO', 'node');
    stubHost({ quote: () => QUOTE, replies: { node_overview: () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 1, pending_deliveries: 0,
      lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), capabilities: ['call_hold_renew_v1'], max_call_minutes: 10 }) } });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-box-first]')).not.toBeNull());
    const ring = 2 * QUOTE.call_total_msat!;
    const line = $('[data-call-box-ceiling]')!.textContent!;
    expect(line).toContain(`the first 10 minutes cost at most ${amount(callHoldMsat(QUOTE, 10)!, 'up')}`);
    expect($('[data-call-box-ceiling]')!.getAttribute('data-call-box-ceiling')).toBe(String(callHoldMsat(QUOTE, 10)));
    // The real consent ceiling: the ring plus the most any renewal may reach.
    expect(line).toContain(`never past ${amount(ring + QUOTE.reservation_max_msat!, 'up')} in all`);
    expect(line).not.toContain('so this call costs at most');
  });

  describe('a call that ends at 60 minutes in all, where the app cannot set the box', () => {
    // As the host gives it for real bitcoin: sixty minutes and the closing hangup, and sixty in all.
    const HOUR: CallQuote = { ...QUOTE, reservation_max_msat: 60 * (BLOCK + FEE) + 6_000 };
    const hourBox = (limit: number, budget?: () => unknown, replies: Record<string, Reply> = {}, capabilities = ['call_hold_renew_v1']) => stubHost({ quote: () => HOUR, ...(budget ? { budget } : {}),
      replies: { ...replies, node_overview: () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 1, pending_deliveries: 0,
        lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(),
        capabilities, max_call_minutes: limit, max_renewed_call_minutes: 60 }) } });
    const card = async () => {
      await openShell();
      $<HTMLButtonElement>('[data-call="audio"]')!.click();
      await vi.waitFor(() => expect($('[data-call-minute-price], [data-call-never]')).not.toBeNull());
      return $('[data-call-confirm-box]')!.textContent!;
    };
    const agreed = async (host: ReturnType<typeof stubHost>) => {
      $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
      await vi.waitFor(() => expect(host.used('call_signal')).toHaveLength(1));
      return (host.used('call_signal')[0].args as { minutes?: unknown }).minutes;
    };

    it.each([['en', 'At most 921 sats for 60 minutes.'], ['da', 'Højst 921 sats for 60 minutter.']] as const)('a box that holds the whole hour: one figure, no renewal agreed (%s)', async (lang, said) => {
      const host = hourBox(60);
      setLanguagePref(lang);
      const text = await card();
      expect(text).toContain(said);
      expect(text).not.toMatch(/4 hours|4 timer|2 hours|2 timer/);
      expect($('[data-call-box-first]')).toBeNull();
      expect(await agreed(host)).toEqual({ block_msat: BLOCK, block_max_routing_fee_msat: FEE, max_hold_msat: 906_000 });
    });

    it('a box that holds ten minutes at a time: the call goes on, to one hour and no further', async () => {
      const host = hourBox(10);
      const text = await card();
      expect(text).toContain('for the whole call (up to 1 hour)');
      expect(text).toContain('Your box sets money aside 10 minutes at a time');
      expect(text).toContain('(1 hour, the most a call may last here)');
      expect(text).not.toMatch(/4 hours|2 hours/);
      expect(await agreed(host)).toEqual({ block_msat: BLOCK, block_max_routing_fee_msat: FEE, max_hold_msat: 906_000, renew_minutes: 10 });
    });

    it.each([['en', 'Your box sets aside 90 minutes for each call, and here a call is at most 60 minutes.'], ['da', 'Din boks sætter 90 minutter til side til hvert opkald, og her er et opkald højst 60 minutter.']] as const)('a box that holds more than the hour: said before Ring, and there is no Ring (%s)', async (lang, said) => {
      const host = hourBox(90);
      setLanguagePref(lang);
      expect(await card()).toContain(said);
      expect($('[data-call-confirm="audio"]')).toBeNull();
      expect(host.used('call_signal')).toHaveLength(0);
    });

    const book = (over: object, grant: object = {}) => () => ({
      paused: false, waiting_for_owner: false, ceiling_msat: 2_500_000, max_daily_msat: 2_500_000, spent_msat: 0, unsettled_msat: 0,
      preset: 'careful', presets: [{ id: 'careful', contact_msat: 50_000, room_msat: 100_000, ceiling_msat: 500_000 }],
      rows: [], autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null }, window_ms: 600_000,
      node_grant: { expires_at_ms: Date.now() + 86_400_000, budget_msat: 2_500_000, remaining_msat: 2_500_000, per_call_max_msat: 2_500_000, recipient_left_msat_by_recipient: {}, ...grant },
      ...over,
    });

    it.each([
      ['en', 'You have not paid Robin before, so a call cannot start yet. Send a message first. Nothing was paid.'],
      ['da', 'Du har ikke betalt Robin før, så et opkald kan ikke begynde endnu. Send en besked først. Intet blev betalt.'],
    ] as const)('a contact with no budget at all in an open budget approval: said before Ring, not refused after it (%s)', async (lang, said) => {
      const host = hourBox(60, book({ autopay: { state: 'open', open_until_ms: Date.now() + 600_000, ceiling_msat: 2_500_000, basis: 'node_grant' } }));
      setLanguagePref(lang);
      expect(await card()).toContain(said);
      expect($('[data-call-confirm="audio"]')).toBeNull();
      expect(host.used('call_signal')).toHaveLength(0);
    });

    it('a contact the box has no approval for, where each contact has its own: Ring asks the approval, and never rings first', async () => {
      const host = hourBox(60, book({}, { envelopes: { ['c'.repeat(64)]: Date.now() + 9e6 }, call_per_payment_max_msat: null }));
      await card();
      expect($('[data-call-contact-approve]')).not.toBeNull();
      $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
      await vi.waitFor(() => expect($('[data-call-approval-most]')?.getAttribute('data-call-approval-most')).toBe('921000'));
      expect(host.used('call_signal')).toHaveLength(0);
    });

    it.each([
      ['en', 'The app’s daily limit for Robin leaves 93 sats; the call stops there.'],
      ['da', 'Appens døgngrænse for Robin har 93 sats tilbage; opkaldet slutter, når de er brugt.'],
    ] as const)('the app’s own limit for a contact is less than the call: the card says the call ends there (%s)', async (lang, said) => {
      hourBox(60, book({ rows: [{ target: A, room: false, limit_msat: 100_000, spent_msat: 7_000, unsettled_msat: 0, accounted_msat: 7_000 }] }));
      setLanguagePref(lang);
      expect(await card()).toContain(said);
      expect($('[data-call-confirm="audio"]')).not.toBeNull();
    });

    it('that line has one button: Budget opens on this contact with what the call needs, and only Save changes it', async () => {
      const row = { target: A, room: false, limit_msat: 100_000, spent_msat: 7_000, unsettled_msat: 0, accounted_msat: 7_000 };
      const saved = book({ rows: [{ ...row, limit_msat: 928_000 }] });
      const host = hourBox(60, book({ rows: [row] }), { budget_set: saved });
      await card();
      $<HTMLButtonElement>('[data-call-app-limit-change]')!.click();
      await vi.waitFor(() => expect($<HTMLInputElement>('[data-budget-input]')?.value).toBe('928'));
      expect($(`[data-budget-row="${A}"] [data-budget-input]`)).not.toBeNull();
      expect(host.used('budget_set')).toHaveLength(0);
      $<HTMLButtonElement>('[data-budget-save]')!.click();
      await vi.waitFor(() => expect(host.used('budget_set').map((c) => c.args)).toEqual([{ target: A, room: false, limit_msat: 928_000 }]));
      expect(host.used('call_signal')).toHaveLength(0);
    });

    it.each([
      ['never above 1,000 sats a day', { limit_msat: 100_000, accounted_msat: 95_000 }, {}, '1000'],
      ['never above the app’s own day', { limit_msat: 100_000, accounted_msat: 0 }, { ceiling_msat: 500_000 }, '500'],
      ['never above the box’s day', { limit_msat: 100_000, accounted_msat: 0 }, { spend_bounds: { per_payment_max_msat: 300_000, daily_max_msat: 300_000, weekly_max_msat: 2_100_000, max_msat_per_10_minutes: 1_000_000, reported: true } }, '300'],
      ['nothing to offer at 1,000 already', { limit_msat: 1_000_000, accounted_msat: 500_000 }, {}, null],
    ] as const)('what that button suggests: %s', async (_name, row, over, value) => {
      hourBox(60, book({ rows: [{ target: A, room: false, spent_msat: 0, unsettled_msat: 0, ...row }], ...over }));
      await card();
      expect($('[data-call-app-limit]')).not.toBeNull();
      if (value === null) { expect($('[data-call-app-limit-change]')).toBeNull(); return; }
      $<HTMLButtonElement>('[data-call-app-limit-change]')!.click();
      await vi.waitFor(() => expect($<HTMLInputElement>('[data-budget-input]')?.value.replace(/\s/g, '')).toBe(value));
    });

    it.each([
      ['en', 'This call can take 921 sats, and this app pays at most 500 sats a day. So no call can start. Nothing was paid.'],
      ['da', 'Opkaldet kan koste 921 sats, og appen betaler højst 500 sats i døgnet. Derfor kan intet opkald begynde. Intet blev betalt.'],
    ] as const)('a call above the most this app may pay in a day: said before Ring, and no Ring (%s)', async (lang, said) => {
      const host = hourBox(60, book({ ceiling_msat: 500_000, max_daily_msat: 500_000 }));
      setLanguagePref(lang);
      expect(await card()).toContain(said);
      expect($('[data-call-confirm="audio"]')).toBeNull();
      expect(host.used('spend_request')).toHaveLength(0);
    });

    it.each([
      ['the day', { ceiling_msat: 2_500_000, spent_msat: 2_000_000, accounted_msat: 2_000_000 }],
      ['the week', { week_msat: 17_500_000, week_accounted_msat: 17_000_000 }],
    ])('what the app has left in all of %s is less than the call: said before Ring', async (_name, over) => {
      hourBox(60, book(over));
      expect(await card()).toContain('The app’s own limit leaves 500 sats in all; the call stops there.');
      expect($('[data-call-confirm="audio"]')).not.toBeNull();
    });

    const week = (per: number) => ({ box_budget: { daily_msat: 2_500_000, day_left_msat: 0, weekly_msat: 17_500_000, week_left_msat: 15_000_000, per_call_max_msat: per } });
    const OWNER = ['call_hold_renew_v1', 'owner_device_approval_v1', 'owner_device_approval_local_self_v1', 'owner_device_approval_weekly_budget_v1', 'owner_device_approval_weekly_budget_self_v1'];
    const owner: Record<string, Reply> = {
      device_key_status: () => ({ state: 'registered', fingerprint: 'AB' }),
      owner_device_keys: () => ({ device_approvals: 'enabled', owner_device_count: 1, owner_device_root: true, owner_key_cooldown_until: null, local_owner_device: true,
        device_keys: [{ key_id: 'k1', fingerprint: 'AB', name: null, registered_at: 1 }] }),
      owner_approvals_pending: () => [],
    };

    it.each([
      ['en', 'Your weekly budget allows 700 sats a payment; this call can take 921 sats. Ring first asks for a new one.', '1\u202f000 sats'],
      ['da', 'Dit ugebudget tillader 700 sats pr. betaling; opkaldet kan koste 921 sats. Ring beder først om et nyt.', '1\u202f000 sats'],
    ] as const)('a weekly budget signed with 700 a payment: said before Ring, and Ring opens the new one, never the call (%s)', async (lang, said, asks) => {
      const host = hourBox(60, book(week(700_000), { per_call_max_msat: 700_000 }), owner, OWNER);
      setLanguagePref(lang);
      await card();
      await vi.waitFor(() => expect($('[data-call-weekly-renew]')?.textContent).toBe(said));
      $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
      await vi.waitFor(() => expect($('[data-call-weekly] [data-weekly-ask]')).not.toBeNull());
      expect($('[data-call-weekly] [data-weekly-terms-line]')!.textContent).toContain(asks);
      expect(host.used('call_signal')).toHaveLength(0);
      expect(host.used('spend_request')).toHaveLength(0);
    });

    it('the new weekly budget approved there: back at Ring, nothing more to say, and still no call by itself', async () => {
      let per = 700_000;
      const asked = { op_id: 'wk', node: 'fp', client_id: 'c', client_pubkey: 'ab'.repeat(32), epoch: 1, grant_op: null, nonce: '11'.repeat(16), expires_at: Math.floor(Date.now() / 1000) + 300,
        request: { kind: 'weekly_budget', terms: { weekly_msat: 17_500_000, daily_msat: 2_500_000, per_call_max_msat: 1_000_000, days: 7 } },
        approval_message: 'm', status: 'pending', owner_action: null, self_approval: true };
      const host = hourBox(60, () => book(week(per), { per_call_max_msat: per })(), { ...owner,
        owner_approval_request: () => asked, weekly_budget_self_approve: () => ({ ...asked, status: 'consumed' }),
        weekly_budget_open: () => { per = 1_000_000; return { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 }; } }, OWNER);
      await card();
      await vi.waitFor(() => expect($('[data-call-weekly-renew]')).not.toBeNull());
      $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
      await vi.waitFor(() => expect($('[data-call-weekly] [data-weekly-ask]')).not.toBeNull());
      $<HTMLButtonElement>('[data-call-weekly] [data-weekly-ask]')!.click();
      await vi.waitFor(() => expect($('[data-call-approval]')).toBeNull(), { timeout: 4_000 });
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
      expect($('[data-call-weekly-renew]')).toBeNull();
      expect(host.used('owner_approval_request').map((c) => c.args)).toEqual([{ request: asked.request }]);
      expect(host.used('call_signal')).toHaveLength(0);
    });

    it('no way to renew it here: the reason and who can, and no Ring', async () => {
      const host = hourBox(60, book(week(700_000), { per_call_max_msat: 700_000 }));
      expect(await card()).toContain('Your weekly budget allows 700 sats a payment; this call can take 921 sats.');
      expect($('[data-call-never]')).not.toBeNull();
      expect($('[data-call-confirm="audio"]')).toBeNull();
      expect(host.used('call_signal')).toHaveLength(0);
    });

    it.each([
      ['a weekly budget of 1,000 a payment', week(1_000_000), { per_call_max_msat: 1_000_000 }],
      ['an approval the owner wrote beside it, which allows more', week(700_000), { per_call_max_msat: 2_500_000 }],
      ['an older host that does not say', { box_budget: { daily_msat: 2_500_000, day_left_msat: 0, weekly_msat: 17_500_000, week_left_msat: 15_000_000 } }, { per_call_max_msat: 700_000 }],
    ])('%s: nothing is said, and Ring calls', async (_name, over, grant) => {
      const host = hourBox(60, book(over, grant));
      await card();
      expect($('[data-call-weekly-renew], [data-call-never]')).toBeNull();
      await agreed(host);
    });
  });

  it.each([
    ['a phone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X)', true],
    ['a computer', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', false],
  ] as const)('before Ring on %s, the dialog says whether leaving the app ends the call', async (_name, agent, said) => {
    vi.stubEnv('VITE_CALL_VIDEO', 'node');
    stubHost({ quote: () => QUOTE });
    await openShell();
    // The dialog asks the platform when it draws, so the shell itself opens as it always does here.
    const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent);
    try {
      ($<HTMLButtonElement>('[data-call-price="audio"]') ?? $<HTMLButtonElement>('[data-call="audio"]'))!.click();
      await vi.waitFor(() => expect($('[data-call-cost-line]')).not.toBeNull());
      const note = $('[data-call-leave-note="before"]');
      if (!said) expect(note).toBeNull();
      else expect(note!.textContent).toBe('Leaving BitSov or locking the phone ends the call. Money set aside for the call and not used is freed again, usually within a minute or two. Minutes already paid stay paid.');
    } finally {
      ua.mockRestore();
    }
  });

  it('a minute with no routing allowance says the minute price alone', async () => {
    vi.stubEnv('VITE_CALL_VIDEO', 'node');
    stubHost({ quote: () => ({ ...QUOTE, block_max_routing_fee_msat: 0, reservation_max_msat: 240 * BLOCK }) });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-cost-line]')).not.toBeNull());
    expect($('[data-call-cost-line]')!.textContent).toMatch(/^10 sats a minute · you pay at most /);
    expect($('[data-call-cost-line]')!.textContent).not.toContain('network fee');
  });

  it.each([[90, '90 minutes'], [60, '1 hour'], [120, '2 hours']] as const)('the length in the cost line is read from the hold (%i minutes), not assumed', async (minutes, words) => {
    vi.stubEnv('VITE_CALL_VIDEO', 'node');
    stubHost({ quote: () => ({ ...QUOTE, reservation_max_msat: minutes * (BLOCK + FEE) }) });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-cost-line]')).not.toBeNull());
    expect($('[data-call-cost-line]')!.textContent).toContain(`for the whole call (up to ${words})`);
  });

  it.each(['audio', 'video'] as const)('refreshes the minute price before enabling %s Ring and submits the displayed limits', async (media) => {
    vi.stubEnv('VITE_CALL_VIDEO', 'node');
    let reply: Reply = () => QUOTE;
    const host = stubHost({ quote: (args) => reply(args) });
    await openShell();
    let finish!: (q: CallQuote) => void;
    reply = () => new Promise<CallQuote>((resolve) => { finish = resolve; });
    $<HTMLButtonElement>(`[data-call="${media}"]`)!.click();
    const ring = $<HTMLButtonElement>(`[data-call-confirm="${media}"]`)!;
    expect(ring.disabled).toBe(true);
    expect($('[data-call-minute-price]')).toBeNull();
    expect($('[data-call-reservation-max]')).toBeNull();
    expect($('[data-call-confirm-box]')?.textContent).toContain('Fetching price…');
    ring.click();
    expect(host.used('call_signal')).toHaveLength(0);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    finish({ ...QUOTE, block_msat: 20_000, block_max_routing_fee_msat: 6_000, reservation_max_msat: 6_240_000 });
    await vi.waitFor(() => expect(ring.disabled).toBe(false));
    expect($('[data-call-minute-price]')?.textContent).toBe('Then 20 sats a minute, plus up to 6 sats routing a minute, paid by your node while the call runs.');
    expect($('[data-call-reservation-max]')?.textContent).toContain('6\u202f240 sats');
    expect(host.used('call_signal')).toHaveLength(0);
    ring.click();
    await vi.waitFor(() => expect(host.used('call_signal')).toHaveLength(1));
    expect(host.used('call_signal')[0].args).toMatchObject({ peer: A, kind: 400,
      minutes: { block_msat: 20_000, block_max_routing_fee_msat: 6_000, max_hold_msat: 6_240_000 } });
    expect(host.used('call_block')).toHaveLength(0);
  });

  it('reads the minute price again every time the dialog opens', async () => {
    let q = QUOTE;
    const host = stubHost({ quote: () => q });
    await openShell();
    for (const price of [20_000, 30_000]) {
      q = { ...QUOTE, block_msat: price, reservation_max_msat: 240 * (price + FEE) };
      $<HTMLButtonElement>('[data-call="audio"]')!.click();
      await vi.waitFor(() => expect($('[data-call-minute-price]')?.textContent).toContain(`${price / 1000} sats a minute`));
      $<HTMLButtonElement>('[data-call-confirm-cancel]')!.click();
    }
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
  });

  it.each([
    ['no minute price', { ...QUOTE, block_msat: null }],
    ['no reservation', { ...QUOTE, minutes_payable: false }],
    ['no offer price', { ...QUOTE, offer_msat: null, call_total_msat: null }],
  ] as const)('cannot ring when the refreshed quote has %s', async (_reason, unavailable) => {
    let q: CallQuote = QUOTE;
    const host = stubHost({ quote: () => q });
    await openShell();
    q = unavailable;
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-confirm-box]')).toBeNull());
    expect($<HTMLButtonElement>('[data-call="audio"]')!.disabled).toBe(true);
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
  });

  it('a failed dialog price read hides the old amounts and cannot ring, then reopening retries', async () => {
    let reply: Reply = () => QUOTE;
    const host = stubHost({ quote: () => reply() });
    await openShell();
    reply = () => { throw { code: 'node', message: 'Call price is unavailable.' }; };
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    // The app's own words, never the host's text.
    await vi.waitFor(() => expect($('[data-call-confirm-box]')?.textContent).toContain('Their call price could not be read, so this was not sent. Nothing was paid.'));
    expect($('[data-call-confirm-box]')?.textContent).not.toContain('Call price is unavailable.');
    expect($('[data-call-minute-price]')).toBeNull();
    expect($('[data-call-reservation-max]')).toBeNull();
    expect($<HTMLButtonElement>('[data-call-confirm="audio"]')!.disabled).toBe(true);
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    expect(host.used('call_signal')).toHaveLength(0);
    $<HTMLButtonElement>('[data-call-confirm-cancel]')!.click();
    reply = () => ({ ...QUOTE, block_msat: 30_000 });
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-minute-price]')?.textContent).toContain('30 sats a minute'));
    expect($<HTMLButtonElement>('[data-call-confirm="audio"]')!.disabled).toBe(false);
  });

  it('a cancelled dialog read cannot replace the next dialog price or enable Ring', async () => {
    const pending: ((q: CallQuote) => void)[] = [];
    let reply: Reply = () => QUOTE;
    const host = stubHost({ quote: () => reply() });
    await openShell();
    reply = () => new Promise<CallQuote>((resolve) => { pending.push(resolve); });
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    $<HTMLButtonElement>('[data-call-confirm-cancel]')!.click();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    pending[0]({ ...QUOTE, block_msat: 20_000 });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect($<HTMLButtonElement>('[data-call-confirm="audio"]')!.disabled).toBe(true);
    expect($('[data-call-minute-price]')).toBeNull();
    pending[1]({ ...QUOTE, block_msat: 30_000 });
    await vi.waitFor(() => expect($('[data-call-minute-price]')?.textContent).toContain('30 sats a minute'));
    expect($<HTMLButtonElement>('[data-call-confirm="audio"]')!.disabled).toBe(false);
    expect(host.used('call_signal')).toHaveLength(0);
  });

  it('a price read with an empty error cannot reuse the cached consent', async () => {
    let reply: Reply = () => QUOTE;
    const host = stubHost({ quote: () => reply() });
    await openShell();
    reply = () => { throw { code: 'node', message: '' }; };
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect(host.used('call_quote')).toHaveLength(2));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect($<HTMLButtonElement>('[data-call-confirm="audio"]')!.disabled).toBe(true);
    expect($('[data-call-minute-price]')).toBeNull();
    expect($('[data-call-confirm-box] [role="status"]')?.textContent).toBeTruthy();
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    expect(host.used('call_signal')).toHaveLength(0);
  });

  it('an old contact read cannot overwrite the refreshed dialog after navigating away and back', async () => {
    const other = 'b'.repeat(64);
    let finish!: (q: CallQuote) => void;
    let reads = 0;
    const host = stubHost({ peers: [A, other], quote: (args) => {
      if (args?.peer === A && ++reads === 1) return new Promise<CallQuote>((resolve) => { finish = resolve; });
      return { ...QUOTE, block_msat: 30_000 };
    } });
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect([...mount.querySelectorAll('button')].some((b) => b.hasAttribute('data-trust-continue'))).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.hasAttribute('data-trust-continue'))!.click();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    $<HTMLButtonElement>(`[data-track="peer:${other}"]`)!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>(`[data-track="peer:${A}"]`)!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    expect($('[data-call-minute-price]')?.textContent).toContain('30 sats a minute');
    finish(QUOTE);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect($('[data-call-minute-price]')?.textContent).toContain('30 sats a minute');
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect(host.used('call_signal')).toHaveLength(1));
    expect(host.used('call_signal')[0].args).toMatchObject({ peer: A, kind: 400, minutes: { block_msat: 30_000 } });
  });

  it('shows the per-minute price and the most the node will hold before Ring; nothing is dialled until Ring', async () => {
    const host = stubHost();
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    expect($('[data-call-minute-price]')?.textContent).toBe(`Then ${amount(BLOCK, 'up')} a minute, plus up to ${amount(FEE, 'up')} routing a minute, paid by your node while the call runs.`);
    expect($('[data-call-reservation-max]')?.textContent).toBe(`Your node sets aside at most ${amount(240 * (BLOCK + FEE), 'up')} for the minutes and gives back what is not used. If it would need more, it does not ring and nothing is paid. You confirm before the first minute is paid.`);
    // The full rules, word for word, one tap away behind Details.
    expect($<HTMLDetailsElement>('[data-call-reservation-detail]')!.open).toBe(false);
    expect($('[data-call-reservation-detail] p')?.textContent).toBe(`When it rings, your node holds the minutes under its own call limit. The call goes out with your limits: this per-minute price and a hold of at most ${amount(240 * (BLOCK + FEE), 'up')} (4 hours, the most a box allows). If their live price or the hold would be higher, your node does not ring them and nothing is paid. You see the exact hold and confirm it before the first minute is paid.`);
    expect(host.used('call_signal')).toHaveLength(0);
    $<HTMLButtonElement>('[data-call-confirm-cancel]')!.click();
    expect($('[data-call-confirm-box]')).toBeNull();
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
  });

  it('says it in Danish too', async () => {
    stubHost();
    setLanguagePref('da');
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    expect($('[data-call-minute-price]')?.textContent).toContain('pr. minut');
    expect($('[data-call-reservation-max]')?.textContent).toBe(`Din node reserverer højst ${amount(240 * (BLOCK + FEE), 'up')} til minutterne og giver det ubrugte tilbage. Skulle den bruge mere, ringer den ikke op, og der betales intet. Du bekræfter, før det første minut betales.`);
    expect($('[data-call-reservation-detail] p')?.textContent).toContain('ringer din node ikke op');
  });

  it('a contact budget too small for the call: Ring asks one approval sized for it, with its true most, once the box’s call limit is known', async () => {
    let left = 50_000;
    const host = stubHost({ minutes: 10, confirmFailsOnce: true, budget: () => ({
      paused: false, waiting_for_owner: false, ceiling_msat: 500_000, max_daily_msat: 100_000_000, spent_msat: 0, unsettled_msat: 0,
      preset: 'careful', presets: [{ id: 'careful', contact_msat: 50_000, room_msat: 100_000, ceiling_msat: 500_000 }],
      rows: [], autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null }, window_ms: 600_000,
      node_grant: { expires_at_ms: Date.now() + 86_400_000, budget_msat: 5_000_000, remaining_msat: 5_000_000, per_call_max_msat: 5_000_000,
        recipient_left_msat_by_recipient: { [A]: left } },
    }) });
    await openShell();
    // The limit is unknown before any call: no warning, Ring enabled.
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    expect($('[data-call-reservation-max]')).not.toBeNull();
    expect($('[data-call-contact-budget-short]')).toBeNull();
    expect($<HTMLButtonElement>('[data-call-confirm="audio"]')!.disabled).toBe(false);
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    // The box pins its 10-minute limit on the reservation.
    await vi.waitFor(() => expect($('[data-call-hold]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-hangup]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-dismiss]')?.disabled).toBe(false), { timeout: 4_000 });
    $<HTMLButtonElement>('[data-call-dismiss]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="audio"]')!.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    expect($('[data-call-contact-approve]')?.textContent).toBe('The budget for Robin on your box cannot hold this call. Ring first asks one approval for exactly this call.');
    expect($('[data-call-approval]')).toBeNull();
    expect(document.body.textContent).not.toMatch(/own computer|egen computer/);
    // Ring stays: its press asks the approval, with the call's one true most: the offer with its
    // routing (15), ten minutes at price and routing (150) and one closing hangup (6) = 171 sats.
    const offers = host.used('call_signal').length;
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-approval-most]')).not.toBeNull());
    const most = 171_000;
    expect(most).toBe(callHoldMsat(QUOTE, 10));
    expect($('[data-call-approval-most]')!.getAttribute('data-call-approval-most')).toBe(String(most));
    expect($('[data-call-approval-most]')!.textContent?.trim()).toBe(`The call to Robin costs at most ${amount(most, 'up')}. Approve it once here, then press Ring. Only the budget for Robin changes, to ${amount(most, 'up')}; your other contacts keep what they have.`);
    expect(host.used('call_signal')).toHaveLength(offers);
    expect(host.used('call_block')).toHaveLength(0);
    // The approval, asked for this call: then straight back to the Ring confirm for Robin. Nothing rings by itself.
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-approve]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-approve]')!.click();
    await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    expect(host.used('spend_request')[0].args).toEqual({ call_peer: A });
    left = 5_000_000;
    host.setSpending({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000,
      pending: null, granted_op: 'ab12', armed_by_request: 'ab12', window_ms: 600_000 });
    host.emitLive({ type: 'link', state: 'open' });
    await vi.waitFor(() => expect($('[data-call-approval]')).toBeNull());
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    expect(host.used('call_signal')).toHaveLength(offers);
  }, 15_000);

  it('an approval that leaves the contact budget as it was: back at Ring it says when the call can go, never the same approval again', async () => {
    const ends = Date.now() + 86_400_000;
    const host = stubHost({ minutes: 10, confirmFailsOnce: true, budget: () => ({
      paused: false, waiting_for_owner: false, ceiling_msat: 500_000, max_daily_msat: 100_000_000, spent_msat: 0, unsettled_msat: 0,
      preset: 'careful', presets: [{ id: 'careful', contact_msat: 50_000, room_msat: 100_000, ceiling_msat: 500_000 }],
      rows: [], autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null }, window_ms: 600_000,
      node_grant: { expires_at_ms: ends, budget_msat: 5_000_000, remaining_msat: 5_000_000, per_call_max_msat: 5_000_000,
        recipient_left_msat_by_recipient: { [A]: 50_000 } },
    }) });
    await openShell();
    // The first call teaches the app the box's 10-minute limit.
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-hold]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-hangup]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-dismiss]')?.disabled).toBe(false), { timeout: 4_000 });
    $<HTMLButtonElement>('[data-call-dismiss]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="audio"]')!.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-approve]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-approve]')!.click();
    await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    // The approval opens, but over the same approval: the contact's budget is what it was.
    host.setSpending({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000,
      pending: null, granted_op: 'ab12', armed_by_request: 'ab12', window_ms: 600_000 });
    host.emitLive({ type: 'link', state: 'open' });
    await vi.waitFor(() => expect($('[data-call-approval]')).toBeNull());
    await vi.waitFor(() => expect($('[data-call-wait="contact"]')).not.toBeNull());
    expect($('[data-call-wait="contact"]')!.textContent).toBe(`You can call Robin again ${day(ends)} ${clock(ends)}, when your approval ends. Nothing has been paid.`);
    expect($('[data-call-contact-approve]')).toBeNull();
    expect($('[data-call-confirm="audio"]')).toBeNull();
    expect(host.used('spend_request')).toHaveLength(1);
    expect(host.used('call_block')).toHaveLength(0);
  }, 15_000);

  /** A box with a 10-minute call limit and a contact budget too small for a 10-minute call. */
  const liftBox = (over: { peers?: string[] } = {}) => {
    let left = 50_000;
    const ends = Date.now() + 86_400_000;
    const host = stubHost({ minutes: 10, confirmFailsOnce: true, peers: over.peers, budget: () => ({
      paused: false, waiting_for_owner: false, ceiling_msat: 500_000, max_daily_msat: 100_000_000, spent_msat: 0, unsettled_msat: 0,
      preset: 'careful', presets: [{ id: 'careful', contact_msat: 50_000, room_msat: 100_000, ceiling_msat: 500_000 }],
      rows: [], autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null }, window_ms: 600_000,
      node_grant: { expires_at_ms: ends, budget_msat: 5_000_000, remaining_msat: 5_000_000, per_call_max_msat: 5_000_000,
        recipient_left_msat_by_recipient: { [A]: left } },
    }) });
    const openSpending = () => {
      host.setSpending({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000,
        pending: null, granted_op: 'ab12', armed_by_request: 'ab12', window_ms: 600_000 });
      host.emitLive({ type: 'link', state: 'open' });
    };
    return { host, ends, openSpending, lift: (to: number) => { left = to; } };
  };
  /** The first call teaches the app the box's 10-minute limit; then the next Ring knows the call does not fit. */
  const learnLimit = async () => {
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-hold]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-hangup]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-dismiss]')?.disabled).toBe(false), { timeout: 4_000 });
    $<HTMLButtonElement>('[data-call-dismiss]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="audio"]')!.disabled).toBe(false));
  };

  it('spending approved from an ordinary Ring is not the contact lift: a later call too big for the contact still asks the one approval sized for it', async () => {
    const { host, openSpending } = liftBox();
    // Spending is not open: the first Ring asks for it (the ordinary approval, with the contact named).
    host.setSpending({ state: 'expired', basis: null, open_until_ms: null, pending: null, window_ms: 600_000, lapse: 'lost' } as never);
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-approve]')?.disabled).toBe(false));
    expect($('[data-call-approval-most]')).toBeNull();
    $<HTMLButtonElement>('[data-call-approve]')!.click();
    await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    openSpending();
    await vi.waitFor(() => expect($('[data-call-approval]')).toBeNull());
    // Back at Ring, the call goes; the box pins its 10-minute limit; then it ends.
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-hold]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-hangup]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-dismiss]')?.disabled).toBe(false), { timeout: 4_000 });
    $<HTMLButtonElement>('[data-call-dismiss]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="audio"]')!.disabled).toBe(false));
    // The next call does not fit the contact's budget: Ring asks the one approval sized for it, never "wait until it ends".
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-contact-approve]')).not.toBeNull());
    expect($('[data-call-wait="contact"]')).toBeNull();
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-approval-most]')).not.toBeNull());
    expect($('[data-call-approval-most]')!.getAttribute('data-call-approval-most')).toBe(String(callHoldMsat(QUOTE, 10)));
  }, 20_000);

  it('a video Ring that asked the contact approval comes back as the video confirm, and is still counted as tried for that contact', async () => {
    vi.stubEnv('VITE_CALL_VIDEO', 'node');
    const { host, openSpending } = liftBox();
    await openShell();
    await learnLimit();
    $<HTMLButtonElement>('[data-call="video"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="video"]')?.disabled).toBe(false));
    expect($('[data-call-contact-approve]')).not.toBeNull();
    $<HTMLButtonElement>('[data-call-confirm="video"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-approve]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-approve]')!.click();
    await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    openSpending();
    await vi.waitFor(() => expect($('[data-call-approval]')).toBeNull());
    // The same approval is still in force and the budget is what it was: the wait line, under the video confirm's own media.
    await vi.waitFor(() => expect($('[data-call-wait="contact"]')).not.toBeNull());
    expect($('[data-call-confirm-box="audio"]')).toBeNull();
    expect($('[data-call-confirm-box="video"]')).not.toBeNull();
    expect(host.used('call_block')).toHaveLength(0);
  }, 20_000);

  it('a video Ring whose approval lifts the budget comes back as video; leaving for another contact drops it', async () => {
    vi.stubEnv('VITE_CALL_VIDEO', 'node');
    const other = 'b'.repeat(64);
    for (const leave of [false, true]) {
      dispose?.(); mount?.remove();
      const { host, openSpending, lift } = liftBox({ peers: [A, other] });
      await openShell();
      await learnLimit();
      $<HTMLButtonElement>('[data-call="video"]')!.click();
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="video"]')?.disabled).toBe(false));
      $<HTMLButtonElement>('[data-call-confirm="video"]')!.click();
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-approve]')?.disabled).toBe(false));
      $<HTMLButtonElement>('[data-call-approve]')!.click();
      await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
      if (leave) $<HTMLButtonElement>(`[data-track="peer:${other}"]`)!.click();
      lift(5_000_000);
      openSpending();
      await vi.waitFor(() => expect($('[data-call-approval]')).toBeNull());
      if (leave) {
        $<HTMLButtonElement>(`[data-track="peer:${A}"]`)!.click();
        await vi.waitFor(() => expect($('[data-call="audio"]')).not.toBeNull());
        await new Promise((r) => setTimeout(r, 50));
        expect($('[data-call-confirm-box]')).toBeNull();
      } else {
        await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="video"]')?.disabled).toBe(false));
        expect($('[data-call-confirm-box="audio"]')).toBeNull();
      }
      expect(host.used('call_block')).toHaveLength(0);
    }
  }, 30_000);

  it.each(['en', 'da'] as const)('the phone icon of a contact who is offline says why when pressed, and pays nothing (%s)', async (lang) => {
    const host = stubHost({ replies: {
      peers_list: () => [{ node_id: A, addr: null, label: 'Robin', connected: false, fingerprint: null, meetings: true }],
      call_quote: () => { throw { code: 'peer_offline', message: 'The contact is not connected.' }; },
    } });
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect([...mount.querySelectorAll('button')].some((b) => b.hasAttribute('data-trust-continue'))).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.hasAttribute('data-trust-continue'))!.click();
    await vi.waitFor(() => expect($('[data-call="audio"][data-call-offline]')).not.toBeNull());
    setLanguagePref(lang);
    const icon = $<HTMLButtonElement>('[data-call="audio"]')!;
    expect(icon.disabled).toBe(false);
    expect($('[data-call-offline-why]')).toBeNull();
    icon.click();
    await vi.waitFor(() => expect($('[data-call-offline-why]')).not.toBeNull());
    expect($('[data-call-offline-why]')!.textContent).toBe(lang === 'en'
      ? 'Robin is offline, so you can’t call right now. Nothing has been paid. Try again when it says online by Robin’s name.'
      : 'Robin er offline, så du kan ikke ringe lige nu. Der er ikke betalt noget. Prøv igen, når der står online ved Robins navn.');
    expect($('[data-call-confirm-box]')).toBeNull();
    expect(host.used('call_signal')).toHaveLength(0);
    // One reason everywhere: the tooltip says the same as the button's name, and no unread price is said beside it.
    const reason = lang === 'en' ? 'Robin is offline, so you can’t call them right now.' : 'Robin er offline, så du kan ikke ringe til dem lige nu.';
    expect(icon.title).toBe(reason);
    expect(icon.getAttribute('aria-label')).toContain(reason);
    expect(document.body.textContent).not.toMatch(/price can’t be read|Prisen kan ikke hentes/i);
  });

  it('the call card shows one cost: the beta line replaces the price on the phone button, and an approval card keeps its buttons in view', () => {
    const shell = readFileSync('src/control/Shell.tsx', 'utf8');
    expect(shell).toContain("oneCost() ? `${tr('uiCall95', props.name, '')}. ${oneCost()}` :");
    expect(shell).toContain("?? (props.offline && buttonOff() ? offWhy() : null) ?? why() ?? oneCost() ??");
    // The weekly card is not shown twice while the call's approval shows it, and that approval gives one reason.
    expect(shell).toContain("weeklyNeeded() && !weeklyLater() && !callApproval() && track()?.kind !== 'new' && hasSomeone() ? weeklyCard(actions) : null");
    expect(shell).toContain("!(weeklyNeeded() || callRenew() || (callApprovalPeer() && callApprovalMost() !== null))");
    expect(readFileSync('src/styles.css', 'utf8')).toContain('.call-panel > .call-actions:empty { display: none; }');
  });

  it('from the Ring press the call stays in view with Cancel while the box has not answered, and says nothing about payment', async () => {
    let answer: (() => void) | null = null;
    let held = false;
    // The box takes its time over the pairing read the call needs first.
    const host = stubHost({ minutes: 60, pairing: () => held ? new Promise((resolve) => { answer = () => { held = false; resolve(paired); }; }) : paired });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    held = true;
    const reads = host.used('pairing_status').length;
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-placing]')).not.toBeNull());
    expect($('[data-call-placing]')!.textContent).toContain('Calling Robin…');
    expect($('[data-call-placing]')!.textContent).not.toMatch(/sat|paid|pay/i);
    expect($('[data-call-placing-cancel]')).not.toBeNull();
    await vi.waitFor(() => expect(answer).not.toBeNull());
    // Cancel before the box answered: once it does, nothing is sent.
    $<HTMLButtonElement>('[data-call-placing-cancel]')!.click();
    expect($('[data-call-placing]')).toBeNull();
    answer!();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(host.used('pairing_status').length).toBeGreaterThanOrEqual(reads);
    expect(host.used('call_signal')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(0);
  });

  it.each([
    ...(['pairing', 'authorize', 'microphone', 'offer'] as const).flatMap((wait) => (['audio', 'video'] as const).map((media) => [wait, media] as const)),
  ])('Cancel while it waits for the %s (%s) ends the attempt wholly: Ring again at once rings, and nothing of the first comes late', async (wait, media) => {
    vi.stubEnv('VITE_CALL_VIDEO', 'node');
    const late: (() => void)[] = [];
    let holding = false;
    const hold = <T,>(value: () => T): T | Promise<T> => holding ? new Promise<T>((resolve) => { late.push(() => resolve(value())); }) : value();
    // One pairing read is held; for 'authorize' it answers, late, that this device may not spend.
    const notSpending = { ...paired, scopes: ['read', 'receive'] };
    const offers: unknown[] = [];
    const host = stubHost({ minutes: 60,
      pairing: () => (wait === 'pairing' ? hold(() => paired) : wait === 'authorize' ? (holding ? hold(() => notSpending) : paired) : paired),
      offer: (args) => { offers.push(args); return wait === 'offer' ? hold(() => ({ operation_id: 'op-400', message_id: 'sig', kind: 400, amount_msat: 10_000, total_msat: 15_000, max_routing_fee_msat: 5000, delivered: true, accepted: true, sent_at_ms: Date.now() })) : { operation_id: 'op-400', message_id: 'sig', kind: 400, amount_msat: 10_000, total_msat: 15_000, max_routing_fee_msat: 5000, delivered: true, accepted: true, sent_at_ms: Date.now() }; },
    });
    const stopped = vi.fn();
    const stream = () => {
      const tracks = [{ kind: 'audio', enabled: true, stop: stopped }, ...(media === 'video' ? [{ kind: 'video', enabled: true, stop: stopped }] : [])];
      return Object.assign(new MediaStream(), { getTracks: () => tracks, getAudioTracks: () => tracks.slice(0, 1), getVideoTracks: () => tracks.slice(1), addTrack: () => {}, removeTrack: () => {} });
    };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => (wait === 'microphone' ? hold(stream) : stream()) } });
    await openShell();
    const ring = async () => {
      $<HTMLButtonElement>(`[data-call="${media}"]`)!.click();
      await vi.waitFor(() => expect($<HTMLButtonElement>(`[data-call-confirm="${media}"]`)?.disabled).toBe(false));
      $<HTMLButtonElement>(`[data-call-confirm="${media}"]`)!.click();
    };
    // The app's own reads at start are answered; from this Ring press the one wait is held.
    holding = true;
    await ring();
    await vi.waitFor(() => expect(late).toHaveLength(1));
    // Cancel where the person is: the placing line's Cancel before the call card, else the card's own end.
    if ($('[data-call-placing-cancel]')) $<HTMLButtonElement>('[data-call-placing-cancel]')!.click();
    else $<HTMLButtonElement>('[data-call-hangup]')!.click();
    // Ring again at once: it goes, nothing waits on the first attempt.
    holding = false;
    await vi.waitFor(() => expect($<HTMLButtonElement>(`[data-call="${media}"]`)?.disabled).toBe(false));
    const sentBefore = offers.length;
    await ring();
    await vi.waitFor(() => expect(offers.length).toBe(sentBefore + 1));
    await vi.waitFor(() => expect($('[data-call-panel="ringing"]')).not.toBeNull());
    // The first attempt's late answer changes nothing: no sheet, no second ring, its media stopped.
    const stopsBefore = stopped.mock.calls.length;
    for (const go of late.splice(0)) go();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect($('[data-call-approval]')).toBeNull();
    expect(offers.length).toBe(sentBefore + 1);
    expect($('[data-call-panel="ringing"]')).not.toBeNull();
    if (wait === 'microphone') expect(stopped.mock.calls.length).toBeGreaterThan(stopsBefore);
    expect(host.used('call_block')).toHaveLength(0);
  }, 20_000);

  it.each(['audio', 'video'] as const)('cancel, Ring again, the first answer comes late: the second keeps its card and its Cancel, which works on it (%s)', async (media) => {
    vi.stubEnv('VITE_CALL_VIDEO', 'node');
    const answers: (() => void)[] = [];
    let holding = false;
    const host = stubHost({ minutes: 60, pairing: () => (holding ? new Promise((resolve) => { answers.push(() => resolve(paired)); }) : paired) });
    const stream = () => {
      const tracks = [{ kind: 'audio', enabled: true, stop: vi.fn() }, ...(media === 'video' ? [{ kind: 'video', enabled: true, stop: vi.fn() }] : [])];
      return Object.assign(new MediaStream(), { getTracks: () => tracks, getAudioTracks: () => tracks.slice(0, 1), getVideoTracks: () => tracks.slice(1), addTrack: () => {}, removeTrack: () => {} });
    };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => stream() } });
    await openShell();
    const ring = async () => {
      await vi.waitFor(() => expect($<HTMLButtonElement>(`[data-call="${media}"]`)?.disabled).toBe(false));
      $<HTMLButtonElement>(`[data-call="${media}"]`)!.click();
      await vi.waitFor(() => expect($<HTMLButtonElement>(`[data-call-confirm="${media}"]`)?.disabled).toBe(false));
      $<HTMLButtonElement>(`[data-call-confirm="${media}"]`)!.click();
    };
    holding = true;
    await ring();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    $<HTMLButtonElement>('[data-call-placing-cancel]')!.click();
    await ring();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    await vi.waitFor(() => expect($('[data-call-placing]')).not.toBeNull());
    // The first attempt's answer comes late: the second's card and its Cancel stay.
    answers[0]();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect($('[data-call-placing]')).not.toBeNull();
    expect($('[data-call-placing-cancel]')).not.toBeNull();
    expect(host.used('call_signal')).toHaveLength(0);
    // Its Cancel works on the second: once the box answers it too, nothing is sent.
    $<HTMLButtonElement>('[data-call-placing-cancel]')!.click();
    expect($('[data-call-placing]')).toBeNull();
    answers[1]();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(host.used('call_signal')).toHaveLength(0);
    expect($('[data-call-approval]')).toBeNull();
    // And the next Ring goes.
    holding = false;
    await ring();
    await vi.waitFor(() => expect(host.used('call_signal').some((c) => (c.args as { kind: number }).kind === 400)).toBe(true));
  }, 20_000);

  it('leaving the contact while its Ring waits for the box ends that attempt the same way: back again, Ring rings at once', async () => {
    const other = 'b'.repeat(64);
    let release: (() => void) | null = null;
    let holding = false;
    const notSpending = { ...paired, scopes: ['read', 'receive'] };
    const host = stubHost({ minutes: 60, peers: [A, other],
      pairing: () => (holding ? new Promise((resolve) => { release = () => resolve(notSpending); }) : paired) });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    holding = true;
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect(release).not.toBeNull());
    holding = false;
    $<HTMLButtonElement>(`[data-track="peer:${other}"]`)!.click();
    release!();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect($('[data-call-approval]')).toBeNull();
    $<HTMLButtonElement>(`[data-track="peer:${A}"]`)!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect(host.used('call_signal').some((c) => (c.args as { kind: number }).kind === 400)).toBe(true));
    expect($('[data-call-approval]')).toBeNull();
  }, 20_000);

  // One Ring attempt at a time: the whole small state machine of a contact's call buttons, every
  // press in every state. While an attempt is placing (or its call is up) no press starts another or
  // changes anything, not even a press that reaches a button anyway; after Cancel they work at once.
  type RingState = 'idle' | 'confirm' | 'placing' | 'card' | 'cancelled';
  type RingPress = 'sound' | 'video' | 'Ring' | 'Ring by keyboard' | 'call back' | 'Cancel';
  type RingResult = 'opens its confirm' | 'closes the confirm' | 'switches the confirm to video' | 'moves the confirm to the call back' | 'places the call' | 'ends the attempt' | 'nothing' | 'not there';
  const RING_TABLE: [RingState, RingPress, RingResult][] = [
    ['idle', 'sound', 'opens its confirm'],
    ['idle', 'video', 'opens its confirm'],
    ['idle', 'Ring', 'not there'],
    ['idle', 'Ring by keyboard', 'not there'],
    ['idle', 'call back', 'opens its confirm'],
    ['idle', 'Cancel', 'not there'],
    ['confirm', 'sound', 'closes the confirm'],
    ['confirm', 'video', 'switches the confirm to video'],
    ['confirm', 'Ring', 'places the call'],
    ['confirm', 'Ring by keyboard', 'places the call'],
    ['confirm', 'call back', 'moves the confirm to the call back'],
    ['confirm', 'Cancel', 'not there'],
    ['placing', 'sound', 'nothing'],
    ['placing', 'video', 'nothing'],
    ['placing', 'Ring', 'not there'],
    ['placing', 'Ring by keyboard', 'not there'],
    ['placing', 'call back', 'nothing'],
    ['placing', 'Cancel', 'ends the attempt'],
    ['card', 'sound', 'nothing'],
    ['card', 'video', 'nothing'],
    ['card', 'Ring', 'not there'],
    ['card', 'Ring by keyboard', 'not there'],
    ['card', 'call back', 'nothing'],
    ['card', 'Cancel', 'not there'],
    ['cancelled', 'sound', 'opens its confirm'],
    ['cancelled', 'video', 'opens its confirm'],
    ['cancelled', 'Ring', 'not there'],
    ['cancelled', 'Ring by keyboard', 'not there'],
    ['cancelled', 'call back', 'opens its confirm'],
    ['cancelled', 'Cancel', 'not there'],
  ];
  it.each(RING_TABLE)('one Ring attempt at a time: in %s, a press on %s %s', async (state, press, result) => {
    vi.stubEnv('VITE_CALL_VIDEO', 'node');
    const answers: (() => void)[] = [];
    let holding = false;
    const host = stubHost({ minutes: 60, pairing: () => (holding ? new Promise((resolve) => { answers.push(() => resolve(paired)); }) : paired) });
    const stream = () => {
      const tracks = [{ kind: 'audio', enabled: true, stop: vi.fn() }];
      return Object.assign(new MediaStream(), { getTracks: () => tracks, getAudioTracks: () => tracks, getVideoTracks: () => [], addTrack: () => {}, removeTrack: () => {} });
    };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => stream() } });
    await openShell();
    // A missed call from Robin puts a "call back" in the thread: a second set of call buttons.
    const missed = 'cccccccccccccccccccccccccccccccc';
    host.emitLive({ type: 'message', room_id: null, message: { id: 'missed-offer', kind: 400, sender: A, recipient: OWN, timestamp: Date.now(),
      plaintext: JSON.stringify({ v: 1, call_id: missed, media: 'audio', sdp: nodeRoutedSdp('offer', missed) }), payment_amount_msat: 10_000 } });
    host.emitLive({ type: 'message', room_id: null, message: { id: 'missed-bye', kind: 403, sender: A, recipient: OWN, timestamp: Date.now(),
      plaintext: JSON.stringify({ v: 1, call_id: missed, reason: 'hangup' }), payment_amount_msat: 1000 } });
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-missed-call] [data-call-back]')?.disabled).toBe(false));
    const button = (p: RingPress) => (p === 'sound' ? $<HTMLButtonElement>('[data-call="audio"]:not([data-call-back])')
      : p === 'video' ? $<HTMLButtonElement>('[data-call="video"]')
      : p === 'call back' ? $<HTMLButtonElement>('[data-missed-call] [data-call-back]')
      : p === 'Cancel' ? $<HTMLButtonElement>('[data-call-placing-cancel]')
      : $<HTMLButtonElement>('[data-call-confirm]'));
    const ring = async () => {
      $<HTMLButtonElement>('[data-call="audio"]:not([data-call-back])')!.click();
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
      $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    };
    // Into the state.
    if (state === 'confirm') {
      $<HTMLButtonElement>('[data-call="audio"]:not([data-call-back])')!.click();
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    }
    if (state === 'placing' || state === 'cancelled') {
      holding = true;
      await ring();
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      await vi.waitFor(() => expect($('[data-call-placing-cancel]')).not.toBeNull());
      if (state === 'cancelled') { $<HTMLButtonElement>('[data-call-placing-cancel]')!.click(); holding = false; }
    }
    if (state === 'card') {
      await ring();
      await vi.waitFor(() => expect($('[data-call-panel="ringing"]')).not.toBeNull());
    }
    const reads = host.used('pairing_status').length;
    const signals = host.used('call_signal').length;
    const placingBefore = $('[data-call-placing]')?.outerHTML ?? null;
    const target = button(press);
    if (result === 'not there') {
      expect(target).toBeNull();
      return;
    }
    expect(target).not.toBeNull();
    if (press === 'Ring by keyboard') {
      target!.focus();
      target!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      target!.click();
    } else if (result === 'nothing') {
      // Switched off, and a press that reaches it anyway (a stale render, a script) starts nothing either.
      expect(target!.disabled).toBe(true);
      target!.disabled = false;
      target!.click();
    } else {
      target!.click();
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    switch (result) {
      case 'opens its confirm':
        expect($(press === 'call back' ? '[data-missed-call] [data-call-confirm="audio"]' : `[data-call-confirm="${press === 'video' ? 'video' : 'audio'}"]`)).not.toBeNull();
        expect($('[data-call-placing]')).toBeNull();
        expect(host.used('call_signal')).toHaveLength(signals);
        break;
      case 'closes the confirm':
        expect($('[data-call-confirm]')).toBeNull();
        break;
      case 'switches the confirm to video':
        expect($('[data-call-confirm="video"]')).not.toBeNull();
        expect($('[data-call-confirm="audio"]')).toBeNull();
        break;
      case 'moves the confirm to the call back':
        expect(document.querySelectorAll('[data-call-confirm]')).toHaveLength(1);
        expect($('[data-missed-call] [data-call-confirm="audio"]')).not.toBeNull();
        break;
      case 'places the call':
        await vi.waitFor(() => expect($('[data-call-panel="ringing"]')).not.toBeNull());
        expect(host.used('call_signal').filter((c) => (c.args as { kind: number }).kind === 400)).toHaveLength(1);
        break;
      case 'ends the attempt':
        expect($('[data-call-placing]')).toBeNull();
        // Its buttons work again at once.
        expect(button('sound')!.disabled).toBe(false);
        expect(button('video')!.disabled).toBe(false);
        expect(button('call back')!.disabled).toBe(false);
        answers[0]();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(host.used('call_signal')).toHaveLength(signals);
        break;
      case 'nothing':
        // No new attempt: no read, no confirm, no signal; the one placing (or the call) stays as it was.
        expect(host.used('pairing_status').length).toBe(reads);
        expect($('[data-call-confirm]')).toBeNull();
        expect(host.used('call_signal')).toHaveLength(signals);
        expect($('[data-call-placing]')?.outerHTML ?? null).toBe(placingBefore);
        if (state === 'placing') {
          // Its Cancel still works on it: once the box answers, nothing is sent; then Ring goes at once.
          $<HTMLButtonElement>('[data-call-placing-cancel]')!.click();
          expect($('[data-call-placing]')).toBeNull();
          holding = false;
          answers[0]();
          await new Promise((resolve) => setTimeout(resolve, 50));
          expect(host.used('call_signal')).toHaveLength(0);
          await ring();
          await vi.waitFor(() => expect($('[data-call-panel="ringing"]')).not.toBeNull());
          expect(host.used('call_signal').filter((c) => (c.args as { kind: number }).kind === 400)).toHaveLength(1);
        } else {
          expect($('[data-call-panel="ringing"]')).not.toBeNull();
        }
        break;
    }
  }, 20_000);

  it.each(['pairing', 'microphone', 'offer'] as const)('the previous call settling late while a Ring waits for the %s: that Ring keeps its own card and Cancel, no second Ring starts, and Cancel ends that very one', async (wait) => {
    let settle: (() => void) | null = null;
    const late: (() => void)[] = [];
    let holding = false;
    const hold = <T,>(value: () => T): T | Promise<T> => holding ? new Promise<T>((resolve) => { late.push(() => resolve(value())); }) : value();
    const sent = (kind: number) => ({ operation_id: `op-${kind}`, message_id: 'sig', kind, amount_msat: 10_000, total_msat: 15_000, max_routing_fee_msat: 5000, delivered: true, accepted: true, sent_at_ms: Date.now() });
    const opts: Parameters<typeof stubHost>[0] = { minutes: 60, endLater: (done) => { settle = done; },
      pairing: () => (wait === 'pairing' ? hold(() => paired) : paired) };
    const host = stubHost(opts);
    const offers = () => host.used('call_signal').filter((c) => (c.args as { kind: number }).kind === 400).length;
    const stream = () => {
      const tracks = [{ kind: 'audio', enabled: true, stop: vi.fn() }];
      return Object.assign(new MediaStream(), { getTracks: () => tracks, getAudioTracks: () => tracks, getVideoTracks: () => [], addTrack: () => {}, removeTrack: () => {} });
    };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => (wait === 'microphone' ? hold(stream) : stream()) } });
    await openShell();
    const sound = () => $<HTMLButtonElement>('[data-call="audio"]:not([data-call-back])')!;
    const ring = async () => {
      await vi.waitFor(() => expect(sound()?.disabled).toBe(false));
      sound().click();
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
      $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    };
    // A first call is answered and hung up; its close at the box has not settled.
    await ringAndAnswer(host);
    $<HTMLButtonElement>('[data-call-hangup]')!.click();
    await vi.waitFor(() => expect(settle).not.toBeNull());
    expect(offers()).toBe(1);
    // From the next Ring on, its one wait is held (the offer: until the test answers it).
    if (wait === 'offer') opts.offer = () => hold(() => sent(400));
    holding = true;
    await ring();
    await vi.waitFor(() => expect(late).toHaveLength(1));
    // Where the person is: the "Calling…" line before the call's own card, else that card.
    const cancel = wait === 'pairing' ? '[data-call-placing-cancel]' : '[data-call-hangup]';
    expect($(cancel)).not.toBeNull();
    // The first call's close settles now.
    settle!();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect($(cancel)).not.toBeNull();
    expect(sound().disabled).toBe(true);
    // A press that reaches the button anyway starts nothing.
    sound().disabled = false;
    sound().click();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect($('[data-call-confirm]')).toBeNull();
    // Cancel ends this very one: whatever answers late, nothing more rings or pays.
    $<HTMLButtonElement>(cancel)!.click();
    expect($('[data-call-placing]')).toBeNull();
    holding = false;
    for (const go of late.splice(0)) go();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(offers()).toBe(wait === 'offer' ? 2 : 1);
    expect($('[data-call-panel="ringing"]')).toBeNull();
  }, 20_000);

  it('two presses in the same tick (Ring, then the call button): one set-up, one ring', async () => {
    const answers: (() => void)[] = [];
    let holding = false;
    const host = stubHost({ minutes: 60, pairing: () => (holding ? new Promise((resolve) => { answers.push(() => resolve(paired)); }) : paired) });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    holding = true;
    const ringBtn = $<HTMLButtonElement>('[data-call-confirm="audio"]')!;
    const sound = $<HTMLButtonElement>('[data-call="audio"]')!;
    ringBtn.click();
    sound.click();
    ringBtn.click();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(answers).toHaveLength(1);
    expect($('[data-call-confirm]')).toBeNull();
    expect(document.querySelectorAll('[data-call-placing]')).toHaveLength(1);
    holding = false;
    answers[0]();
    await vi.waitFor(() => expect($('[data-call-panel="ringing"]')).not.toBeNull());
    expect(host.used('call_signal').filter((c) => (c.args as { kind: number }).kind === 400)).toHaveLength(1);
  }, 20_000);

  it('a switched-off call button says its one true reason to a screen reader, never a price', async () => {
    stubHost({ replies: {
      peers_list: () => [{ node_id: A, addr: null, label: 'Robin', connected: false, fingerprint: null, meetings: true }],
      call_quote: () => ({ ...QUOTE, offer_msat: null, offer_max_routing_fee_msat: 0, call_total_msat: null }),
    } });
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect([...mount.querySelectorAll('button')].some((b) => b.hasAttribute('data-trust-continue'))).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.hasAttribute('data-trust-continue'))!.click();
    await vi.waitFor(() => expect($('[data-call="audio"]')?.getAttribute('aria-label')).toBe('Call Robin. Robin is offline, so you can’t call them right now.'));
    expect($('[data-call="audio"]')!.getAttribute('aria-label')).not.toMatch(/sat|up to/i);
  });

  it('Ring is the one action: a hold within what Ring showed is confirmed with no confirm on screen, once', async () => {
    const host = stubHost({ minutes: 60 });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    let sawButton = false;
    const watch = new MutationObserver(() => { if ($('[data-call-minutes-confirm]')) sawButton = true; });
    watch.observe(document.body, { childList: true, subtree: true });
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    const confirms = () => host.used('call_hold').filter((c) => (c.args as { confirm_reserved_msat?: number }).confirm_reserved_msat !== undefined);
    await vi.waitFor(() => expect(confirms()).toHaveLength(1));
    // The node's exact total, never a figure of the app's own.
    expect(confirms()[0].args).toEqual({ peer: A, call_id: host.callId(), confirm_reserved_msat: 60 * (BLOCK + FEE) });
    await vi.waitFor(() => expect($('[data-call-minutes="confirm"]')).toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    watch.disconnect();
    expect(sawButton).toBe(false);
    expect(confirms()).toHaveLength(1);
    // Confirming the hold pays nothing: block 0 is due only from the answer.
    expect(host.used('call_block')).toHaveLength(0);
  });

  it('when the app’s own confirmation fails, the card shows the node’s exact hold under its call limit (max_call_minutes) to confirm', async () => {
    const host = stubHost({ minutes: 60, confirmFailsOnce: true });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-hold]')).not.toBeNull());
    expect($('[data-call-hold]')!.textContent).toBe(
      `Your node holds ${amount(60 * (BLOCK + FEE), 'up')} for this call: up to 60 minutes (its call limit) at ${amount(BLOCK, 'up')} a minute plus up to ${amount(FEE, 'up')} routing. It releases what is not used when the call ends. No minute is paid until you confirm.`);
    expect(host.used('call_block')).toHaveLength(0);
    await vi.waitFor(() => expect($('[data-call-minutes-confirm]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-minutes-confirm]')!.click();
    await vi.waitFor(() => expect(host.used('call_hold').slice(-1)[0]?.args).toEqual({ peer: A, call_id: host.callId(), confirm_reserved_msat: 60 * (BLOCK + FEE) }));
    await vi.waitFor(() => expect($('[data-call-hold]')).toBeNull());
    expect(host.used('call_block')).toHaveLength(0);
  });

  it.each([
    [10, 60, 60],
    [200, 240, 40],
  ])('a call that goes on: a %i-minute hold under a %i-minute call limit says the renewal adds %i minutes', async (held, limit, adds) => {
    const host = stubHost({ minutes: held, confirmFailsOnce: true, replies: {
      node_overview: () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 1, pending_deliveries: 0,
        lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(),
        capabilities: ['call_hold_renew_v1'], max_call_minutes: limit }),
    } });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect(host.used('call_signal')).toHaveLength(1));
    expect(host.used('call_signal')[0].args).toMatchObject({ kind: 400, minutes: { renew_minutes: limit } });
    await vi.waitFor(() => expect($('[data-call-hold-renews]')).not.toBeNull());
    expect($('[data-call-hold-renews]')!.textContent).toBe(
      `The call does not stop after ${held} minutes. Shortly before then, your node extends the hold by another ${adds} minutes at the same price, as long as your approval and budget allow (4 hours at most). If it cannot, the call ends when the paid time is used up.`);
    expect(host.used('call_block')).toHaveLength(0);
  });

  it('a node whose status lists call_hold_renew_v1: the overview the host projects keeps it, and the offer asks for renewals', async () => {
    // `overview` is what the host's projection of `status` gives (control.rs checks it against this same file).
    const overview = NODE_STATUS_OVERVIEW.overview;
    expect(NODE_STATUS_OVERVIEW.status.api_capabilities).toContain('call_hold_renew_v1');
    expect(overview.node_id).toBe(OWN);
    expect(holdRenewal(overview.capabilities)).toBe(true);
    const host = stubHost({ minutes: 10, replies: { node_overview: () => ({ ...overview, read_at: Date.now() }) } });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect(host.used('call_signal')).toHaveLength(1));
    expect(host.used('call_signal')[0].args).toMatchObject({ kind: 400, minutes: { renew_minutes: overview.max_call_minutes } });
    expect(host.used('call_block')).toHaveLength(0);
  });

  it('a call that goes on, with a hold already at the 4-hour ceiling: the card does not say it is extended', async () => {
    stubHost({ minutes: 240, confirmFailsOnce: true, replies: {
      node_overview: () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 1, pending_deliveries: 0,
        lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(),
        capabilities: ['call_hold_renew_v1'], max_call_minutes: 240 }),
    } });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-hold]')).not.toBeNull());
    expect($('[data-call-hold-renews]')).toBeNull();
  });

  it('next to Confirm hold, the card says the call connects only after you confirm (EN and DA); the line goes once confirmed', async () => {
    const host = stubHost({ minutes: 60, confirmFailsOnce: true });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-minutes-confirm]')).not.toBeNull());
    expect($('[data-call-hold-needed]')?.textContent).toBe('Press Confirm hold now: the call connects only after you confirm. No minute is paid before.');
    try {
      setLanguagePref('da');
      expect($('[data-call-hold-needed]')?.textContent).toBe('Tryk Bekræft reservation nu: opkaldet forbindes først, når du har bekræftet. Der betales intet minut før.');
      expect($('[data-call-minutes-confirm]')?.textContent).toBe('Bekræft reservation');
    } finally { setLanguagePref('en'); }
    expect(host.used('call_block')).toHaveLength(0);
    $<HTMLButtonElement>('[data-call-minutes-confirm]')!.click();
    await vi.waitFor(() => expect($('[data-call-hold-needed]')).toBeNull());
  });

  it('says the hold in Danish too, with the node’s call limit', async () => {
    stubHost({ minutes: 60, confirmFailsOnce: true });
    setLanguagePref('da');
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-hold]')).not.toBeNull());
    expect($('[data-call-hold]')!.textContent).toContain('højst 60 minutter (dens opkaldsgrænse)');
    await vi.waitFor(() => expect($('[data-call-minutes-confirm]')?.textContent).toBe('Bekræft reservation'));
  });

  it('a hold above the consent: the host hung up, the card ends with the reason, and no minute is paid', async () => {
    const host = stubHost({ hold: () => { throw { code: 'call_hold_above_consent', message: ABOVE }; } });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    // One plain line; the node's own words wait under a closed Details.
    expect($('[data-call-ended]')?.textContent).toBe('Your node’s hold for this call does not match what you agreed to, so the call ended.');
    expect($<HTMLDetailsElement>('[data-call-end-detail]')!.open).toBe(false);
    expect($('[data-call-end-detail]')!.textContent).toContain(ABOVE);
    expect(host.used('call_block')).toHaveLength(0);
    expect(host.used('call_media_open')).toHaveLength(0);
  });

  it('an owner session (no reservation from its node) cannot ring a paid-minutes call, and the button says why', async () => {
    const host = stubHost({ quote: { ...QUOTE, minutes_payable: false } });
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect([...mount.querySelectorAll('button')].some((b) => b.hasAttribute('data-trust-continue'))).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.hasAttribute('data-trust-continue'))!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="audio"]')?.title).toContain('keeps no reservation for a call’s minutes'));
    expect($<HTMLButtonElement>('[data-call="audio"]')!.disabled).toBe(true);
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    expect(host.used('call_signal')).toHaveLength(0);
  });

  it('a callee without a per-minute price cannot be rung, and the button says why', async () => {
    const host = stubHost({ quote: { ...QUOTE, block_msat: null, block_max_routing_fee_msat: 0, reservation_max_msat: null } });
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect([...mount.querySelectorAll('button')].some((b) => b.hasAttribute('data-trust-continue'))).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.hasAttribute('data-trust-continue'))!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="audio"]')?.title).toContain('does not advertise a per-minute call price'));
    expect($<HTMLButtonElement>('[data-call="audio"]')!.disabled).toBe(true);
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    expect(host.used('call_signal')).toHaveLength(0);
  });

  it('pays the first minute at the answer, opens audio only once it is paid, and shows the node’s running cost', async () => {
    const host = stubHost();
    await openShell();
    const callId = await ringAndAnswer(host);
    await vi.waitFor(() => expect(host.used('call_block')).toHaveLength(1));
    // The renderer names no amount: the host pays the node's reservation price.
    expect(host.used('call_block')[0].args).toEqual({ peer: A, call_id: callId, seq: 0 });
    expect(host.used('call_signal')[0].args).toMatchObject({ kind: 400, minutes: CONSENT });
    expect(host.used('call_hold').map((c) => c.args)).toEqual([{ peer: A, call_id: callId }, { peer: A, call_id: callId, confirm_reserved_msat: 240 * (BLOCK + FEE) }]);
    await vi.waitFor(() => expect(host.used('call_media_open')).toHaveLength(1), { timeout: 3_000 });
    // The socket opened after the minute was paid, never before (the node would refuse it).
    expect(host.calls.findIndex((c) => c.cmd === 'call_media_open')).toBeGreaterThan(host.calls.findIndex((c) => c.cmd === 'call_block'));
    await vi.waitFor(() => expect($('[data-call-minutes="running"]')?.textContent).toBe(
      `${amount(BLOCK, 'up')} a minute (plus up to ${amount(FEE, 'up')} routing). Paid so far: ${amount(BLOCK + FEE, 'up')}. Still reserved: ${amount(239 * (BLOCK + FEE), 'up')}.`));
    host.media({ link: 'open', detail: null });
    await vi.waitFor(() => expect($('[data-call-panel="live"]')).not.toBeNull());
    expect($('[data-call-route="node"]')).not.toBeNull();
  });

  it('Unpaid: their node ends the call for payment; the card ends with the reason, not live', async () => {
    const host = stubHost();
    await openShell();
    const callId = await ringAndAnswer(host);
    await vi.waitFor(() => expect(host.used('call_media_open')).toHaveLength(1), { timeout: 3_000 });
    host.media({ link: 'open', detail: null });
    await vi.waitFor(() => expect($('[data-call-panel="live"]')).not.toBeNull());
    host.emitLive({ type: 'message', room_id: null, message: { id: 'unpaid', kind: 403, sender: A, recipient: OWN, timestamp: Date.now(), plaintext: JSON.stringify({ v: 1, call_id: callId, reason: 'unpaid' }), payment_amount_msat: 1000, admission_operation_id: 'op-400' } });
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    expect($('[data-call-ended]')?.textContent).toBe('Payment stopped, so the call ended.');
    await vi.waitFor(() => expect(host.used('call_media_close').length).toBeGreaterThan(0));
  });

  /** Their hangup arrives while the first minute is being paid; then that minute's result comes back unknown. */
  async function peerHangsUpOnALostMinute(reconcile: Reply, code = 'spend_unknown', dismiss?: Reply, budget?: Reply) {
    let lose: (error: unknown) => void = () => {};
    const host = stubHost({ block: () => new Promise((_, reject) => { lose = reject; }), reconcile, dismiss, budget });
    await openShell();
    const callId = await ringAndAnswer(host);
    await vi.waitFor(() => expect(host.used('call_block')).toHaveLength(1));
    host.emitLive({ type: 'message', room_id: null, message: { id: 'gone', kind: 403, sender: A, recipient: OWN, timestamp: Date.now(), plaintext: JSON.stringify({ v: 1, call_id: callId, reason: 'hangup' }), payment_amount_msat: 1000, admission_operation_id: 'op-400' } });
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    expect($('[data-call-lost-minute]')).toBeNull();
    expect(host.used('spend_reconcile')).toHaveLength(0);
    lose({ code, message: 'Outcome unknown; another spend is blocked until reconciled. The node did not return a complete response.' });
    return host;
  }
  /** The node still holds the reservation, so the card goes on reading it about once a second. */
  const THROUGH_THE_POLL = 2_500;
  const FAILED_PAID = 'Paid, and the recipient’s node refused this message for good. The payment is not refundable. Do not send it again.';
  const STILL_UNKNOWN = { code: 'payment_unknown', message: 'Payment unknown: the original send may still reach your node.' };
  const NOTHING = 'Not sent - nothing was paid: your node reports no payment for this message. Nothing was dispatched again.';

  it('a minute lost to their hangup: the ended card checks it once by itself, and a settled result needs nothing more', async () => {
    const host = await peerHangsUpOnALostMinute(() => NOTHING);
    await vi.waitFor(() => expect($('[data-call-pay-status="checked"]')?.textContent).toBe(NOTHING));
    expect(host.used('spend_reconcile')).toHaveLength(1);
    expect($('[data-call-lost-minute]')).toBeNull();
    expect($('[data-call-panel="ended"] [data-spend-reconcile]')).toBeNull();
    expect(host.used('call_block')).toHaveLength(1);
    expect(host.used('op_end_call')).toHaveLength(0);
  });

  it('a minute lost to their hangup, still unknown: one plain line and one action on the card, and the action clears it', async () => {
    let settled = false;
    const host = await peerHangsUpOnALostMinute(() => { if (!settled) throw STILL_UNKNOWN; return NOTHING; });
    await vi.waitFor(() => expect($('[data-call-lost-minute]')).not.toBeNull());
    expect($('[data-call-lost-minute]')!.textContent).toBe('The result of this call’s last minute is not known yet, so other payments wait until it is checked.');
    await vi.waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1));
    const actions = () => mount.querySelectorAll<HTMLButtonElement>('[data-call-panel="ended"] [data-spend-reconcile]');
    expect(actions()).toHaveLength(1);
    expect(actions()[0].textContent).toBe('Check pending result');
    settled = true;
    actions()[0].click();
    await vi.waitFor(() => expect($('[data-call-lost-minute]')).toBeNull());
    expect(host.used('spend_reconcile')).toHaveLength(2);
    await vi.waitFor(() => expect($('[data-call-pay-status="checked"]')?.textContent).toBe(NOTHING));
    expect(actions()).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(1);
    expect(host.used('op_end_call')).toHaveLength(0);
  });

  it('a check that failed is not run again by the card’s later updates', async () => {
    const host = await peerHangsUpOnALostMinute(() => { throw STILL_UNKNOWN; });
    await vi.waitFor(() => expect($('[data-call-lost-minute]')).not.toBeNull());
    const reads = host.used('call_status').length;
    await new Promise((resolve) => setTimeout(resolve, THROUGH_THE_POLL));
    expect(host.used('call_status').length).toBeGreaterThan(reads);
    expect(host.used('spend_reconcile')).toHaveLength(1);
    expect($('[data-call-lost-minute]')).not.toBeNull();
  }, 10_000);

  it('a minute refused for good after their hangup is closed at the host: no line, no check, through the settlement poll', async () => {
    const host = await peerHangsUpOnALostMinute(() => NOTHING, 'failed_paid');
    await new Promise((resolve) => setTimeout(resolve, THROUGH_THE_POLL));
    expect($('[data-call-lost-minute]')).toBeNull();
    expect($('[data-call-panel="ended"] [data-spend-reconcile]')).toBeNull();
    expect(host.used('spend_reconcile')).toHaveLength(0);
  }, 10_000);

  // The host's reply while a paid, undelivered record stays pending: every paid action waits.
  const ACCOUNTED = { code: 'undelivered_pending', message: 'Accounted: 10000 msat paid, and the message is not delivered yet. Your node keeps resending it; nothing was dispatched again.', pending_id: 'rec-9' };
  const STOPPED = 'Stopped retrying. 10000 msat was paid and the message was not delivered; nothing more will be paid for it.';
  const UNDELIVERED_LINE = 'This call’s last minute was paid but not delivered, so other payments wait until you stop retrying it.';
  const actions = (name: string) => mount.querySelectorAll<HTMLButtonElement>(`[data-call-panel="ended"] [${name}]`);

  /** The record stays until the owner stops retrying: the line, one action, through the poll, and then nothing. */
  async function stoppingClearsIt(host: ReturnType<typeof stubHost>) {
    await vi.waitFor(() => expect(actions('data-stop-retrying')).toHaveLength(1));
    expect($('[data-call-lost-minute]')!.textContent).toBe(UNDELIVERED_LINE);
    expect(actions('data-spend-reconcile')).toHaveLength(0);
    await new Promise((resolve) => setTimeout(resolve, THROUGH_THE_POLL));
    expect($('[data-call-lost-minute]')!.textContent).toBe(UNDELIVERED_LINE);
    expect(actions('data-stop-retrying')).toHaveLength(1);
    actions('data-stop-retrying')[0].click();
    await vi.waitFor(() => expect($('[data-call-lost-minute]')).toBeNull());
    expect(host.used('spend_dismiss_undelivered').map((c) => c.args)).toEqual([{ pending_id: 'rec-9' }]);
    await vi.waitFor(() => expect($('[data-call-pay-status="checked"]')?.textContent).toBe(STOPPED));
    expect(actions('data-stop-retrying')).toHaveLength(0);
    expect(host.used('call_block')).toHaveLength(1);
    expect(host.used('op_end_call')).toHaveLength(0);
  }
  const accountedThenStopped = { reconcile: () => { throw ACCOUNTED; }, dismiss: () => STOPPED };

  it('a minute paid and not delivered after their hangup: the card says so, and stopping retries clears it', async () => {
    let lose: (error: unknown) => void = () => {};
    const host = stubHost({ block: () => new Promise((_, reject) => { lose = reject; }), ...accountedThenStopped });
    await openShell();
    const callId = await ringAndAnswer(host);
    await vi.waitFor(() => expect(host.used('call_block')).toHaveLength(1));
    host.emitLive({ type: 'message', room_id: null, message: { id: 'gone', kind: 403, sender: A, recipient: OWN, timestamp: Date.now(), plaintext: JSON.stringify({ v: 1, call_id: callId, reason: 'hangup' }), payment_amount_msat: 1000, admission_operation_id: 'op-400' } });
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    lose({ code: 'payment_settled_undelivered', message: 'Paid, not delivered.', pending_id: 'rec-9', undelivered: { paid_msat: 10_000, retry: false } });
    await stoppingClearsIt(host);
    expect(host.used('spend_reconcile')).toHaveLength(1);
  }, 15_000);

  it('a minute paid and not delivered offers stopping that record while the automatic check is still out', async () => {
    let lose: (error: unknown) => void = () => {};
    const host = stubHost({ block: () => new Promise((_, reject) => { lose = reject; }), reconcile: () => new Promise(() => {}), dismiss: () => STOPPED });
    await openShell();
    const callId = await ringAndAnswer(host);
    await vi.waitFor(() => expect(host.used('call_block')).toHaveLength(1));
    host.emitLive({ type: 'message', room_id: null, message: { id: 'gone', kind: 403, sender: A, recipient: OWN, timestamp: Date.now(), plaintext: JSON.stringify({ v: 1, call_id: callId, reason: 'hangup' }), payment_amount_msat: 1000, admission_operation_id: 'op-400' } });
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    lose({ code: 'payment_settled_undelivered', message: 'Paid, not delivered.', pending_id: 'rec-9', undelivered: { paid_msat: 10_000, retry: false } });
    await vi.waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1));
    await vi.waitFor(() => expect($('[data-call-lost-minute]')).not.toBeNull());
    expect($('[data-call-lost-minute]')!.textContent).toBe(UNDELIVERED_LINE);
    expect(actions('data-stop-retrying')).toHaveLength(1);
    expect(actions('data-spend-reconcile')).toHaveLength(0);
    actions('data-stop-retrying')[0].click();
    await vi.waitFor(() => expect($('[data-call-lost-minute]')).toBeNull());
    expect(host.used('spend_dismiss_undelivered').map((c) => c.args)).toEqual([{ pending_id: 'rec-9' }]);
  });

  it('the automatic check returning undelivered_pending keeps the line and the action: the record is still pending', async () => {
    const other = await peerHangsUpOnALostMinute(accountedThenStopped.reconcile);
    await vi.waitFor(() => expect(actions('data-stop-retrying')).toHaveLength(1));
    expect($('[data-call-lost-minute]')!.textContent).toBe(UNDELIVERED_LINE);
    expect(actions('data-spend-reconcile')).toHaveLength(0);
    expect(other.used('spend_reconcile')).toHaveLength(1);
  });

  it('the owner’s check returning undelivered_pending keeps the line and offers stopping retries', async () => {
    let checks = 0;
    const host = await peerHangsUpOnALostMinute(() => { if (++checks === 1) throw STILL_UNKNOWN; throw ACCOUNTED; }, 'spend_unknown', accountedThenStopped.dismiss);
    await vi.waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1));
    await vi.waitFor(() => expect(actions('data-spend-reconcile')).toHaveLength(1));
    actions('data-spend-reconcile')[0].click();
    await stoppingClearsIt(host);
    expect(host.used('spend_reconcile')).toHaveLength(2);
  }, 15_000);

  it('stopping retries that is refused leaves the line and the action', async () => {
    let refuse = true;
    const host = await peerHangsUpOnALostMinute(accountedThenStopped.reconcile, 'spend_unknown', () => {
      if (refuse) throw { code: 'money_busy', message: 'Another payment action is still running. Nothing was changed; try again in a moment.' };
      return STOPPED;
    });
    await vi.waitFor(() => expect(actions('data-stop-retrying')).toHaveLength(1));
    actions('data-stop-retrying')[0].click();
    await vi.waitFor(() => expect(host.used('spend_dismiss_undelivered')).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect($('[data-call-lost-minute]')).not.toBeNull();
    expect(actions('data-stop-retrying')).toHaveLength(1);
    refuse = false;
    actions('data-stop-retrying')[0].click();
    await vi.waitFor(() => expect($('[data-call-lost-minute]')).toBeNull());
  });

  it('the automatic check finding the minute paid settles the line, with what it found', async () => {
    const host = await peerHangsUpOnALostMinute(() => { throw { code: 'failed_paid', message: FAILED_PAID }; });
    await vi.waitFor(() => expect($('[data-call-pay-status="checked"]')?.textContent).toBe(FAILED_PAID));
    await new Promise((resolve) => setTimeout(resolve, THROUGH_THE_POLL));
    expect($('[data-call-lost-minute]')).toBeNull();
    expect($('[data-call-panel="ended"] [data-spend-reconcile]')).toBeNull();
    expect(host.used('spend_reconcile')).toHaveLength(1);
  }, 10_000);

  it('the owner’s check finding the minute paid settles the line too', async () => {
    let checks = 0;
    const host = await peerHangsUpOnALostMinute(() => { if (++checks === 1) throw STILL_UNKNOWN; throw { code: 'failed_paid', message: FAILED_PAID }; });
    await vi.waitFor(() => expect($('[data-call-lost-minute]')).not.toBeNull());
    await vi.waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1));
    $<HTMLButtonElement>('[data-call-panel="ended"] [data-spend-reconcile]')!.click();
    await vi.waitFor(() => expect($('[data-call-lost-minute]')).toBeNull());
    expect($('[data-call-pay-status="checked"]')?.textContent).toBe(FAILED_PAID);
  });

  it('a record already stopped from another card settles the line when stopping finds it gone', async () => {
    const gone = 'That message is no longer waiting for delivery. Nothing was changed.';
    await peerHangsUpOnALostMinute(accountedThenStopped.reconcile, 'spend_unknown', () => { throw { code: 'retry_unavailable', message: gone }; });
    await vi.waitFor(() => expect(actions('data-stop-retrying')).toHaveLength(1));
    actions('data-stop-retrying')[0].click();
    await vi.waitFor(() => expect($('[data-call-lost-minute]')).toBeNull());
    expect($('[data-call-pay-status="checked"]')?.textContent).toBe(gone);
  });

  /** The minute is held at the host, so the wallet offers the check too. */
  const HELD_BUDGET: Reply = () => ({
    paused: false, waiting_for_owner: false, ceiling_msat: 500_000, max_daily_msat: 100_000_000, spent_msat: 0, unsettled_msat: 10_000,
    preset: 'careful', presets: [{ id: 'careful', contact_msat: 50_000, room_msat: 100_000, ceiling_msat: 500_000 }],
    rows: [{ target: A, room: false, limit_msat: 50_000, spent_msat: 0 }],
    autopay: { state: 'open', open_until_ms: Date.now() + 86_400_000, ceiling_msat: 500_000, basis: 'node_grant' },
    window_ms: 600_000, node_grant: null,
  });
  async function checkFromTheWallet() {
    $<HTMLButtonElement>('[data-profile]')!.click();
    $<HTMLButtonElement>('[data-open-wallet]')!.click();
    await vi.waitFor(() => expect($('[data-wallet-tab="send"]')).not.toBeNull());
    $<HTMLButtonElement>('[data-wallet-tab="send"]')!.click();
    await vi.waitFor(() => expect($('[data-wallet-page] [data-spend-reconcile]')).not.toBeNull());
    $<HTMLButtonElement>('[data-wallet-page] [data-spend-reconcile]')!.click();
  }

  it('a check from the wallet finding the minute refused for good settles the ended card’s warning', async () => {
    let checks = 0;
    const host = await peerHangsUpOnALostMinute(() => { if (++checks === 1) throw STILL_UNKNOWN; throw { code: 'failed_paid', message: FAILED_PAID }; }, 'spend_unknown', undefined, HELD_BUDGET);
    await vi.waitFor(() => expect($('[data-call-lost-minute]')).not.toBeNull());
    await vi.waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1));
    await checkFromTheWallet();
    await vi.waitFor(() => expect($('[data-call-lost-minute]')).toBeNull());
    expect($('[data-call-pay-status="checked"]')?.textContent).toBe(FAILED_PAID);
  });

  it('a check from the wallet finding the minute undelivered keeps the card’s warning, now with its action, and stopping from the wallet clears it', async () => {
    let checks = 0;
    const host = await peerHangsUpOnALostMinute(() => { if (++checks === 1) throw STILL_UNKNOWN; throw ACCOUNTED; }, 'spend_unknown', accountedThenStopped.dismiss, HELD_BUDGET);
    await vi.waitFor(() => expect($('[data-call-lost-minute]')).not.toBeNull());
    await vi.waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1));
    await checkFromTheWallet();
    await vi.waitFor(() => expect($('[data-call-lost-minute]')!.textContent).toBe(UNDELIVERED_LINE));
    expect(actions('data-stop-retrying')).toHaveLength(1);
    await vi.waitFor(() => expect($('[data-wallet-page] [data-stop-retrying]')).not.toBeNull());
    $<HTMLButtonElement>('[data-wallet-page] [data-stop-retrying]')!.click();
    await vi.waitFor(() => expect($('[data-call-lost-minute]')).toBeNull());
    expect(host.used('spend_dismiss_undelivered').map((c) => c.args)).toEqual([{ pending_id: 'rec-9' }]);
  });

  it('a record stopped mid-call is not the ended card’s minute: their hangup on an unknown minute keeps the lost line and its check', async () => {
    const MID_CALL = { ...ACCOUNTED, pending_id: 'msg-42' };
    let lose: (error: unknown) => void = () => {};
    let checks = 0;
    const host = stubHost({
      block: () => new Promise((_, reject) => { lose = reject; }),
      reconcile: () => { if (++checks === 1) throw MID_CALL; throw STILL_UNKNOWN; },
      dismiss: () => STOPPED,
      budget: HELD_BUDGET,
    });
    await openShell();
    const callId = await ringAndAnswer(host);
    await vi.waitFor(() => expect(host.used('call_block')).toHaveLength(1));
    // Mid-call: an earlier payment is paid, not delivered, and the owner stops retrying it.
    await checkFromTheWallet();
    await vi.waitFor(() => expect($('[data-wallet-page] [data-stop-retrying]')).not.toBeNull());
    $<HTMLButtonElement>('[data-wallet-page] [data-stop-retrying]')!.click();
    await vi.waitFor(() => expect(host.used('spend_dismiss_undelivered')).toHaveLength(1));
    // Their hangup, then the minute in flight comes back unknown.
    host.emitLive({ type: 'message', room_id: null, message: { id: 'gone', kind: 403, sender: A, recipient: OWN, timestamp: Date.now(), plaintext: JSON.stringify({ v: 1, call_id: callId, reason: 'hangup' }), payment_amount_msat: 1000, admission_operation_id: 'op-400' } });
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    lose({ code: 'spend_unknown', message: 'The node did not return a complete response.' });
    await vi.waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(2));
    await vi.waitFor(() => expect($('[data-call-lost-minute]')).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect($('[data-call-lost-minute]')!.textContent).toBe('The result of this call’s last minute is not known yet, so other payments wait until it is checked.');
    expect(actions('data-spend-reconcile')).toHaveLength(1);
    expect(actions('data-stop-retrying')).toHaveLength(0);
    expect(host.used('spend_dismiss_undelivered').map((c) => c.args)).toEqual([{ pending_id: 'msg-42' }]);
  });

  it('a check still out says nothing: the line and the link stay, and a failed one changes neither', async () => {
    let finish: (value: unknown) => void = () => {};
    const host = await peerHangsUpOnALostMinute(() => new Promise((_, reject) => { finish = reject; }));
    await vi.waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1));
    await vi.waitFor(() => expect($('[data-call-lost-minute]')).not.toBeNull());
    expect(actions('data-spend-reconcile')).toHaveLength(1);
    finish(STILL_UNKNOWN);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect($('[data-call-lost-minute]')).not.toBeNull();
    expect(actions('data-spend-reconcile')).toHaveLength(1);
    expect(actions('data-stop-retrying')).toHaveLength(0);
  });

  it('says the undelivered minute in Danish too', async () => {
    setLanguagePref('da');
    await peerHangsUpOnALostMinute(accountedThenStopped.reconcile);
    await vi.waitFor(() => expect(actions('data-stop-retrying')).toHaveLength(1));
    expect($('[data-call-lost-minute]')!.textContent).toBe('Opkaldets sidste minut blev betalt, men ikke leveret, så andre betalinger venter, til du stopper genforsøgene.');
    expect(actions('data-stop-retrying')[0].textContent).toBe('Stop genforsøg');
  });

  it('says the lost minute in Danish too', async () => {
    setLanguagePref('da');
    await peerHangsUpOnALostMinute(() => { throw STILL_UNKNOWN; });
    await vi.waitFor(() => expect($('[data-call-lost-minute]')).not.toBeNull());
    expect($('[data-call-lost-minute]')!.textContent).toBe('Resultatet af opkaldets sidste minut kendes ikke endnu, så andre betalinger venter, til det er kontrolleret.');
    expect($('[data-call-panel="ended"] [data-spend-reconcile]')!.textContent).toBe('Kontrollér afventende resultat');
  });

  it('a minute in flight when the owner hangs up: End answers for it, and the card adds no check of its own', async () => {
    let lose: (error: unknown) => void = () => {};
    const host = stubHost({ block: () => new Promise((_, reject) => { lose = reject; }), reconcile: () => NOTHING });
    await openShell();
    await ringAndAnswer(host);
    await vi.waitFor(() => expect(host.used('call_block')).toHaveLength(1));
    $<HTMLButtonElement>('[data-call-hangup]')!.click();
    await vi.waitFor(() => expect(host.used('op_end_call')).toHaveLength(1));
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    lose({ code: 'spend_unknown', message: 'The node did not return a complete response.' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect($('[data-call-lost-minute]')).toBeNull();
    expect(host.used('spend_reconcile')).toHaveLength(0);
  });

  it('payment_failed: a refused minute ends the call with a plain reason', async () => {
    const host = stubHost({ block: () => { throw { code: 'grant_paused', message: 'Your node paused spending after failed payments. Nothing was sent.' }; } });
    await openShell();
    await ringAndAnswer(host);
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    expect($('[data-call-ended]')?.textContent).toBe('A minute of the call could not be paid, so the call ended. Nothing was paid for that minute.');
    expect($('[data-call-end-detail]')!.textContent).toContain('Your node paused spending after failed payments. Nothing was sent.');
    expect(host.used('call_media_open')).toHaveLength(0);
  });

  it.each([
    ['en', 'da', 'Et minut af opkaldet kunne ikke betales, så opkaldet sluttede. Der blev ikke betalt for det minut.'],
    ['da', 'en', 'A minute of the call could not be paid, so the call ended. Nothing was paid for that minute.'],
  ] as const)('changing the language on an ended card (%s to %s) re-words the cause and keeps the node text under Details', async (from, to, said) => {
    const RAW = 'node says: callee_block_refused (seq 0)';
    const host = stubHost({ block: () => { throw { code: 'grant_paused', message: RAW }; } });
    setLanguagePref(from);
    try {
      await openShell();
      await ringAndAnswer(host);
      await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
      expect($('[data-call-ended]')!.textContent).not.toContain(RAW);
      setLanguagePref(to);
      await vi.waitFor(() => expect($('[data-call-ended]')!.textContent).toBe(said));
      expect($<HTMLDetailsElement>('[data-call-end-detail]')!.open).toBe(false);
      expect($('[data-call-end-detail]')!.textContent).toContain(RAW);
    } finally { setLanguagePref('en'); }
  });

  it('a budget with no room ends the call with its own plain reason, not as a failed payment', async () => {
    const host = stubHost({ block: () => { throw { code: 'budget_exhausted', message: 'You have used 42 sats of 50 sats for this contact in the last 24 hours, and this costs 10 sats. Raise the budget to send.' }; } });
    await openShell();
    await ringAndAnswer(host);
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    expect($('[data-call-ended]')?.textContent).toBe('This contact’s rolling 24-hour limit cannot cover the next minute, so the call ended. Nothing was paid for that minute.');
    expect(host.used('call_block')).toHaveLength(1);
  });

  it.each([[true], [false]])('in the app for real bitcoin a call stopped at the fixed day never points to a control that does not exist (the host knows when it opens: %s)', async (knows) => {
    const fixed = 'You have used 2 490 sats of the 2 500 sats this app pays in 24 hours, and this costs 15 sats. That limit is fixed in this app. Nothing was sent.';
    const opens = Date.now() + 3_600_000;
    const { setMainnetBuild } = await import('../src/control/testMoney');
    setMainnetBuild(true);
    try {
      const host = stubHost({ block: () => { throw { code: 'ceiling_exhausted', message: fixed, ...(knows ? { opens_at_ms: opens } : {}) }; } });
      await openShell();
      await ringAndAnswer(host);
      await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
      const detail = $('[data-call-budget-limit="ceiling_exhausted"]')!.textContent!;
      expect(detail).toContain(fixed);
      expect(detail).not.toMatch(/in Budget|Raise/);
      expect(detail.includes('It opens again')).toBe(knows);
      expect(detail.trim().endsWith(knows ? 'Call again then.' : 'Nothing was sent.')).toBe(true);
    } finally { setMainnetBuild(false); }
  });

  it.each([
    ['budget_exhausted', 'You have used 42 sats of 50 sats for this contact in the last 24 hours, and this costs 10 sats. Raise the budget to send.',
      'Change this contact’s rolling 24-hour limit in Budget, then call again.',
      'Ret kontaktens grænse for de seneste 24 timer under Budget, og ring igen.'],
    ['ceiling_exhausted', 'You have used 42 sats of your 50 sats app all-in payment limit (rolling 24 hours), and this costs 10 sats. Raise the limit to send.',
      'Change the app’s rolling 24-hour total in Budget, then call again.',
      'Ret appens samlede grænse for de seneste 24 timer under Budget, og ring igen.'],
  ] as const)('the ended card identifies %s separately from a call hold or node grant', async (code, message, english, danish) => {
    const host = stubHost({ block: () => { throw { code, message }; } });
    await openShell();
    await ringAndAnswer(host);
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    const detail = $(`[data-call-budget-limit="${code}"]`);
    expect(detail?.textContent).toContain(message);
    expect(detail?.textContent).toContain(english);
    setLanguagePref('da');
    expect(detail?.textContent).toContain(code === 'budget_exhausted'
      ? 'Du har brugt 42 sats af 50 sats til denne kontakt'
      : 'Du har brugt 42 sats af appens samlede betalingsgrænse på 50 sats');
    expect(detail?.textContent).toContain(danish);
    expect(host.used('call_block')).toHaveLength(1);
    expect(host.used('call_media_open')).toHaveLength(0);
  });

  it.each([[false], [true]] as const)('the weekly limit says "call again" only when the host knows when the week opens (known: %s)', async (known) => {
    const message = 'The weekly limit cannot cover this.';
    const opens = Date.now() + 3 * 86_400_000;
    const host = stubHost({ block: () => { throw { code: 'week_exhausted', message, ...(known ? { opens_at_ms: opens } : {}) }; } });
    await openShell();
    await ringAndAnswer(host);
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    const detail = $('[data-call-budget-limit="week_exhausted"]');
    expect(detail?.textContent).toContain('The weekly limit frees up as the 7 days roll on.');
    expect(detail?.textContent?.includes('Call again then.'), detail?.textContent ?? '').toBe(known);
    expect(detail?.textContent?.includes('It opens again')).toBe(known);
    setLanguagePref('da');
    expect(detail?.textContent).toContain('Ugegrænsen bliver fri, efterhånden som de 7 dage går.');
    expect(detail?.textContent?.includes('Ring igen til den tid.')).toBe(known);
  });

  it.each([
    ['budget_exhausted', 'You have used 42 sats of 50 sats for this contact in the last 24 hours, and this costs 10 sats. Raise the budget to send.',
      'This contact’s rolling 24-hour limit cannot cover the next minute, so the call ended. Nothing was paid for that minute.',
      'Kontaktens grænse for de seneste 24 timer kan ikke dække det næste minut, så opkaldet sluttede. Der blev ikke betalt for det minut.',
      'Change this contact’s rolling 24-hour limit in Budget, then call again.',
      'Ret kontaktens grænse for de seneste 24 timer under Budget, og ring igen.',
      'Du har brugt 42 sats af 50 sats til denne kontakt de seneste 24 timer, og dette koster 10 sats. Hæv budgettet for at sende.'],
    ['ceiling_exhausted', 'You have used 42 sats of your 50 sats app all-in payment limit (rolling 24 hours), and this costs 10 sats. Raise the limit to send.',
      'The app’s rolling 24-hour total limit cannot cover the next minute, so the call ended. Nothing was paid for that minute.',
      'Appens samlede grænse for de seneste 24 timer kan ikke dække det næste minut, så opkaldet sluttede. Der blev ikke betalt for det minut.',
      'Change the app’s rolling 24-hour total in Budget, then call again.',
      'Ret appens samlede grænse for de seneste 24 timer under Budget, og ring igen.',
      'Du har brugt 42 sats af appens samlede betalingsgrænse på 50 sats (seneste 24 timer), og dette koster 10 sats. Hæv grænsen for at sende.'],
    ['grant_exhausted', "Your node's spend budget has 8 sats left, less than this costs. Nothing was sent. Ask for a new budget.",
      'Your node grant cannot cover the next minute, so the call ended. Nothing was paid for that minute.',
      'Boksens forbrugsbudget kan ikke dække det næste minut, så opkaldet sluttede. Der blev ikke betalt for det minut.',
      'Ask the owner to approve a new node grant, then call again.',
      'Bed ejeren godkende et nyt forbrugsbudget på boksen, og ring igen.',
      'Din boks’ forbrugsbudget har 8 sats tilbage, mindre end dette koster. Intet blev sendt. Bed om et nyt budget.'],
  ] as const)('the ended card leads with the true %s limit in both languages', async (code, message, english, danish, englishAction, danishAction, danishMessage) => {
    const host = stubHost({ block: () => { throw { code, message }; } });
    await openShell();
    await ringAndAnswer(host);
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    expect($('[data-call-ended]')?.textContent).toBe(english);
    const detail = $(`[data-call-budget-limit="${code}"]`);
    expect(detail?.textContent).toContain(message);
    expect(detail?.textContent).toContain(englishAction);
    setLanguagePref('da');
    expect($('[data-call-ended]')?.textContent).toBe(danish);
    expect(detail?.textContent).toContain(danishAction);
    expect(detail?.textContent).toBe(`${danishMessage} ${danishAction}`);
    expect(host.used('call_block')).toHaveLength(1);
    expect(host.used('call_media_open')).toHaveLength(0);
  });

  it.each([
    ['budget_exhausted', 'You have used 42 sats of 50 sats for this contact in the last 24 hours, and this costs 10 sats. Raise the budget to send.'],
    ['ceiling_exhausted', 'You have used 42 sats of your 50 sats app all-in payment limit (rolling 24 hours), and this costs 10 sats. Raise the limit to send.'],
    ['grant_exhausted', "Your node's spend budget has 8 sats left, less than this costs. Nothing was sent. Ask for a new budget."],
  ] as const)('a stuck closing call hides %s call-again guidance in both languages until it clears', async (code, message) => {
    const original = callEngine.createCallEngine;
    let latest: CallView | undefined;
    let publish: CallDeps['onView'] = () => {};
    vi.spyOn(callEngine, 'createCallEngine').mockImplementation(deps => {
      publish = deps.onView;
      return original({ ...deps, onView: view => {
        latest = view;
        deps.onView(view.minutes?.stop?.limit ? { ...view, stuck: { opId: 'closing-call' } } : view);
      } });
    });
    const host = stubHost({ block: () => { throw { code, message }; } });
    await openShell();
    await ringAndAnswer(host);
    await vi.waitFor(() => expect($('[data-call-end-stuck]')).not.toBeNull());
    expect(latest?.minutes?.stop?.limit).toEqual({ code, message });
    expect($('[data-call-ended]')?.textContent).toBe('A call to Robin is still closing at your node. Nothing was paid for this one. End it to call again.');
    expect($('[data-call-budget-limit]')).toBeNull();
    expect($('[data-call-again]')).toBeNull();
    expect($('[data-call-end-stuck]')?.textContent).toBe('End that call');
    setLanguagePref('da');
    expect($('[data-call-ended]')?.textContent).toBe('Et opkald til Robin lukkes stadig på din node. Intet blev betalt for dette. Afslut det for at ringe igen.');
    expect($('[data-call-budget-limit]')).toBeNull();
    expect($('[data-call-again]')).toBeNull();
    expect($('[data-call-end-stuck]')?.textContent).toBe('Afslut det opkald');
    publish(latest!);
    expect($(`[data-call-budget-limit="${code}"]`)).not.toBeNull();
    expect($('[data-call-end-stuck]')).toBeNull();
    expect(host.used('call_block')).toHaveLength(1);
    expect(host.used('call_media_open')).toHaveLength(0);
  });

  it('money not ready does not end the call: the shell holds the minute until the node reads ready, then it is paid once', async () => {
    let refusals = 1;
    const host = stubHost({ block: (args) => {
      if (refusals-- > 0) throw { code: 'not_ready', message: 'Money is not ready yet. Your box will retry automatically.' };
      const seq = (args as { seq: number }).seq;
      host.node.settle(seq);
      return receipt(seq);
    } });
    await openShell();
    await ringAndAnswer(host);
    await vi.waitFor(() => expect(host.used('call_block')).toHaveLength(1));
    // Until the next overview read the shell refuses the tries itself, so the host hears of none.
    await vi.waitFor(() => expect(host.node.seq).toBe(1), { timeout: 14_000 });
    expect($('[data-call-panel="ended"]')).toBeNull();
    expect(host.used('call_block').map((c) => (c.args as { seq: number }).seq)).toEqual([0, 0]);
  }, 20_000);

  it('a liquidity refusal of the reservation ends the call before ringing, nothing paid', async () => {
    const host = stubHost({ offer: () => { throw { code: 'call_liquidity_insufficient', message: 'Your node’s channel cannot hold this call’s reservation right now. Nothing was paid. Add outbound capacity, then call again.' }; } });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    expect($('[data-call-ended]')?.textContent).toBe('Your box’s channel can’t hold this call’s reservation right now. Nothing was paid. If your box just restarted, wait a minute and call again. If it keeps happening, your box’s channel doesn’t have enough in it for calls.');
    expect($('[data-call-paid="nothing"]')).not.toBeNull();
    expect(host.used('call_block')).toHaveLength(0);
  });

  it('a box with no channel at all says so before Ring, and Call waits', async () => {
    const host = stubHost({ replies: { payments_overview: () => ({ balance_msat: 3_000_000_000, lightning_outbound_msat: 0, channels: [] }) } });
    // openShell waits for Call to be enabled; here it never is.
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect([...mount.querySelectorAll('button')].some((b) => b.hasAttribute('data-trust-continue'))).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.hasAttribute('data-trust-continue'))!.click();
    await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="audio"]')?.disabled).toBe(true));
    expect($('[data-call-phone-gate]')?.textContent).toBe('Your box can’t pay for calls yet: it has no open channel. Calls work once its first channel is open.');
    expect($('[data-call="audio"]')?.getAttribute('aria-describedby')).toBe($('[data-call-phone-gate]')?.id);
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    expect($('[data-call-confirm="audio"]')).toBeNull();
    expect(host.used('call_offer')).toHaveLength(0);
  });

  it.each([
    ['a channel that is not active yet (reconnecting after a restart)', () => ({ balance_msat: 1, lightning_outbound_msat: 0,
      channels: [{ channel_id: 'c1', peer_pubkey: A, capacity_msat: 1_000_000, local_balance_msat: 0, remote_balance_msat: 0, active: false }] })],
    ['no channel listed but outbound reported', () => ({ balance_msat: 1, lightning_outbound_msat: 500_000, channels: [] })],
    ['a wallet read that fails', () => { throw { code: 'node_unreachable', message: 'read failed' }; }],
  ])('%s: Ring stays as it was, never blocked on what is not known', async (_case, wallet) => {
    stubHost({ replies: { payments_overview: wallet } });
    await openShell();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="audio"]')?.disabled).toBe(false));
    expect($('[data-call-phone-gate]')).toBeNull();
  });

  it('after hanging up: what the minutes cost and what the node released', async () => {
    const host = stubHost();
    await openShell();
    await ringAndAnswer(host);
    await vi.waitFor(() => expect(host.used('call_media_open')).toHaveLength(1), { timeout: 3_000 });
    host.media({ link: 'open', detail: null });
    await vi.waitFor(() => expect($('[data-call-panel="live"]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-hangup]')!.click();
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    await vi.waitFor(() => expect($('[data-call-minutes="released"]')?.textContent).toBe(
      `Minutes not used were released back to your budget: ${amount(239 * (BLOCK + FEE), 'up')}.`), { timeout: 4_000 });
    expect(host.used('call_block')).toHaveLength(1);
  }, 15_000);

  it('the ended card shows one total for the call, minutes included, never a second "paid" figure (EN and DA)', async () => {
    const host = stubHost();
    await openShell();
    await ringAndAnswer(host);
    await vi.waitFor(() => expect(host.used('call_media_open')).toHaveLength(1), { timeout: 3_000 });
    host.media({ link: 'open', detail: null });
    await vi.waitFor(() => expect($('[data-call-panel="live"]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-hangup]')!.click();
    await vi.waitFor(() => expect($('[data-call-minutes="released"]')).not.toBeNull(), { timeout: 4_000 });
    await vi.waitFor(() => expect($('[data-call-paid="settled"]')).not.toBeNull(), { timeout: 4_000 });
    const total = $('[data-call-paid="settled"]')!.textContent!;
    // The offer's signal (15 sats at most), the hangup (6 sats at most) and one minute (15 sats at most): one figure for all.
    expect(total).toBe(`This call cost up to ${amount(15_000 + 6_000 + BLOCK + FEE, 'up')} in all, minutes included: each payment’s price plus its routing-fee cap; the exact fees are not reported.`);
    const panel = $('[data-call-panel]')!.textContent!;
    expect(panel).not.toMatch(/Minutes: paid/);
    expect(panel).not.toMatch(/This call paid up to/);
    try {
      setLanguagePref('da');
      expect($('[data-call-paid="settled"]')!.textContent).toBe(`Dette opkald kostede højst ${amount(15_000 + 6_000 + BLOCK + FEE, 'up')} i alt, minutter medregnet: hver betalings pris plus dens loft for routinggebyr; de præcise gebyrer oplyses ikke.`);
      expect($('[data-call-panel]')!.textContent).not.toMatch(/Minutter: betalt/);
    } finally { setLanguagePref('en'); }
  }, 15_000);

  it('a minute whose payment is still unknown when the call ends keeps the card from saying one "up to" total', async () => {
    let fail: (() => void) | null = null;
    const host = stubHost({ block: () => new Promise((_resolve, reject) => { fail = () => reject({ code: 'payment_unknown', message: 'Outcome unknown.' }); }) });
    await openShell();
    await ringAndAnswer(host);
    await vi.waitFor(() => expect(host.used('call_block')).toHaveLength(1));
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-hangup]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-hangup]')!.click();
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    // The minute's payment comes back unknown only after the end: it may still cost up to a minute.
    fail!();
    await new Promise((r) => setTimeout(r, 1_500));
    // No single "up to" figure that leaves that minute out: the signals and the minutes are said apart.
    const panel = $('[data-call-panel]')!.textContent!;
    expect(panel).not.toMatch(/in all, minutes included/);
    // Nor a settled signal figure: with that minute unknown the cost is not known; only the receipts' price is said, as a floor.
    expect($('[data-call-paid="settled"]')).toBeNull();
    expect($('[data-call-paid="unknown"]')!.textContent).toMatch(/^Not sure yet what this call cost: at least \S+ sats? was paid, and a minute’s payment result is not known yet\./);
    expect($('[data-call-minutes]')).not.toBeNull();
  }, 15_000);

  it('a node that no longer lists the call: the minutes receipts go into the one total, no separate minutes figure', async () => {
    const host = stubHost({ retireOnEnd: true });
    await openShell();
    await ringAndAnswer(host);
    await vi.waitFor(() => expect(host.used('call_media_open')).toHaveLength(1), { timeout: 3_000 });
    host.media({ link: 'open', detail: null });
    await vi.waitFor(() => expect($('[data-call-panel="live"]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-hangup]')!.click();
    await vi.waitFor(() => expect($('[data-call-paid="settled"]')).not.toBeNull(), { timeout: 4_000 });
    await new Promise((r) => setTimeout(r, 1_500));
    expect($('[data-call-minutes]')).toBeNull();
    expect($('[data-call-paid="settled"]')!.textContent!.startsWith(`This call cost up to ${amount(15_000 + 6_000 + BLOCK + FEE, 'up')} in all, minutes included`)).toBe(true);
  }, 15_000);

  it('one minute of call time left: the live card says when it ends, to the second, in one line (EN and DA)', async () => {
    const host = stubHost({ minutes: 1 });
    await openShell();
    await ringAndAnswer(host);
    await vi.waitFor(() => expect(host.used('call_block')).toHaveLength(1));
    await vi.waitFor(() => expect(host.used('call_media_open')).toHaveLength(1), { timeout: 3_000 });
    host.media({ link: 'open', detail: null });
    await vi.waitFor(() => expect($('[data-call-panel="live"]')).not.toBeNull());
    // The ticking end replaces the older "about one minute" line: one line, never both.
    await vi.waitFor(() => expect($('[data-call-ends-in]')?.textContent).toMatch(/^The call ends in [01]:\d\d\.$/), { timeout: 7_000 });
    expect($('[data-call-time-warning]')).toBeNull();
    try {
      setLanguagePref('da');
      expect($('[data-call-ends-in]')?.textContent).toMatch(/^Opkaldet slutter om [01]:\d\d\.$/);
    } finally { setLanguagePref('en'); }
  }, 15_000);

  it('no warning while more paid minutes fit the hold', async () => {
    const host = stubHost();
    await openShell();
    await ringAndAnswer(host);
    await vi.waitFor(() => expect(host.used('call_block')).toHaveLength(1));
    await vi.waitFor(() => expect($('[data-call-minutes="running"]')).not.toBeNull());
    expect($('[data-call-time-warning]')).toBeNull();
  }, 15_000);

  it('a call cancelled before an answer pays no minutes and shows no minutes line, so it keeps "media was not billed" (EN and DA)', async () => {
    const host = stubHost({ retireOnEnd: true });
    await openShell();
    $<HTMLButtonElement>('[data-call="audio"]')!.click();
    // Ring waits for the fresh quote.
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call-confirm="audio"]')!.click();
    await vi.waitFor(() => expect($('[data-call-panel="ringing"]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-hangup]')!.click();
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    await vi.waitFor(() => expect($('[data-call-paid="settled"]')).not.toBeNull(), { timeout: 4_000 });
    // Let the node's last read land: it no longer lists the call.
    await new Promise((r) => setTimeout(r, 1_500));
    expect(host.used('call_block')).toHaveLength(0);
    expect($('[data-call-minutes]')).toBeNull();
    expect($('[data-call-paid="settled"]')!.textContent).toMatch(/the exact fees are not reported\. Media was not billed\.$/);
    try {
      setLanguagePref('da');
      expect($('[data-call-paid="settled"]')!.textContent).toMatch(/de præcise gebyrer oplyses ikke\. Medier blev ikke faktureret\.$/);
    } finally { setLanguagePref('en'); }
  }, 15_000);

  it('a caller whose minutes were paid is never told media was not billed, live or after; the ended total includes the minutes (EN and DA)', async () => {
    const host = stubHost();
    await openShell();
    await ringAndAnswer(host);
    await vi.waitFor(() => expect(host.used('call_media_open')).toHaveLength(1), { timeout: 3_000 });
    host.media({ link: 'open', detail: null });
    await vi.waitFor(() => expect($('[data-call-panel="live"]')).not.toBeNull());
    await vi.waitFor(() => expect(host.used('call_block')).toHaveLength(1), { timeout: 4_000 });
    // Live: the signal cap waits behind Details, and says the minutes are apart.
    await vi.waitFor(() => expect($('[data-call-details] [data-call-paid]')).not.toBeNull());
    expect($('[data-call-details] [data-call-paid]')!.textContent).toMatch(/\(includes maximum routing fees; settled amount may be lower\)\. The minutes are counted separately\.$/);
    expect($('[data-call-panel]')!.textContent).not.toMatch(/not billed/i);
    $<HTMLButtonElement>('[data-call-hangup]')!.click();
    await vi.waitFor(() => expect($('[data-call-minutes="released"]')).not.toBeNull(), { timeout: 4_000 });
    await vi.waitFor(() => expect($('[data-call-paid="settled"]')).not.toBeNull(), { timeout: 4_000 });
    expect($('[data-call-paid="settled"]')!.textContent).toMatch(/^This call cost up to .+ in all, minutes included: each payment’s price plus its routing-fee cap; the exact fees are not reported\.$/);
    expect($('[data-call-panel]')!.textContent).not.toMatch(/not billed/i);
    try {
      setLanguagePref('da');
      expect($('[data-call-paid="settled"]')!.textContent).toMatch(/i alt, minutter medregnet: hver betalings pris plus dens loft for routinggebyr; de præcise gebyrer oplyses ikke\.$/);
      expect($('[data-call-panel]')!.textContent).not.toMatch(/ikke faktureret/i);
    } finally { setLanguagePref('en'); }
  }, 15_000);

  it('a closed hold that still holds an unresolved minute never says "nothing more is paid"', async () => {
    const host = stubHost({ endLeavesUnresolved: true });
    await openShell();
    await ringAndAnswer(host);
    await vi.waitFor(() => expect(host.used('call_media_open')).toHaveLength(1), { timeout: 3_000 });
    host.media({ link: 'open', detail: null });
    await vi.waitFor(() => expect($('[data-call-panel="live"]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-hangup]')!.click();
    await vi.waitFor(() => expect($('[data-call-minutes="released"]')).not.toBeNull(), { timeout: 4_000 });
    await vi.waitFor(() => expect($('[data-call-close]')).toBeNull(), { timeout: 4_000 });
    await new Promise((r) => setTimeout(r, 300));
    expect($('[data-call-nothing-more]')).toBeNull();
  }, 15_000);

  it('"nothing more is paid" waits for the node to release the minutes hold', async () => {
    const host = stubHost({ endKeepsHold: true });
    await openShell();
    await ringAndAnswer(host);
    await vi.waitFor(() => expect(host.used('call_media_open')).toHaveLength(1), { timeout: 3_000 });
    host.media({ link: 'open', detail: null });
    await vi.waitFor(() => expect($('[data-call-panel="live"]')).not.toBeNull());
    expect($('[data-call-nothing-more]')).toBeNull();
    $<HTMLButtonElement>('[data-call-hangup]')!.click();
    await vi.waitFor(() => expect($('[data-call-panel="ended"]')).not.toBeNull());
    // The node still holds minutes for this call: never "nothing more".
    await vi.waitFor(() => expect($('[data-call-minutes="held"]')).not.toBeNull(), { timeout: 4_000 });
    // The end is done at the host, but the node still holds minutes: still not "nothing more".
    await vi.waitFor(() => expect($('[data-call-close]')).toBeNull(), { timeout: 4_000 });
    await new Promise((r) => setTimeout(r, 300));
    expect($('[data-call-minutes="held"]')).not.toBeNull();
    expect($('[data-call-nothing-more]')).toBeNull();
    expect($('[data-call-nothing-more]')).toBeNull();
    host.node.close();
    await vi.waitFor(() => expect($('[data-call-minutes="released"]')).not.toBeNull(), { timeout: 8_000 });
    await vi.waitFor(() => expect($('[data-call-nothing-more]')?.textContent).toBe('The call is over. Nothing more is paid for it.'), { timeout: 4_000 });
  }, 20_000);
});
