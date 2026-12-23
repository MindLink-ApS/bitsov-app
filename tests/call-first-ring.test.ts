/**
 * The first Ring of a node-routed call. The caller's node reserves the call's
 * minutes with the offer, under its own call limit (`max_call_minutes`); a
 * grant that cannot hold that is said before Ring, with the amount to ask
 * for, and nothing is sent. While the call rings, the card follows the node:
 * a call the node ended (no answer, callee unreachable) does not keep ringing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCallEngine, RING_WATCH_MS, type CallDeps, type CallView } from '../src/control/call';
import { STATUS_POLL_MS, type MinutesDeps } from '../src/control/callMinutes';
import { callFit, callHoldMsat, callMinHoldMsat, currentCallLimit, directChannelTo } from '../src/control/ringBudget';
import type { MinutesConsent } from '../src/control/types';
import { setLanguagePref } from '../src/i18n';
import type { ActionError, CallQuote, CallReceipt, CallStatus, NodeGrantSummary } from '../src/control/types';

const A = 'a'.repeat(64);
const ID = '0123456789abcdef0123456789abcdef';
const BLOCK = 10_000;
const FEE = 5_000;
const QUOTE: CallQuote = {
  offer_msat: 10_000, offer_max_routing_fee_msat: 5_000, signal_msat: 1_000, signal_max_routing_fee_msat: 5_000, call_total_msat: 21_000,
  block_msat: BLOCK, block_max_routing_fee_msat: FEE, reservation_max_msat: 240 * (BLOCK + FEE), minutes_payable: true,
};
// The node's default call limit (60 minutes): 60 × (10 + 5) sats, plus the offer and its routing cap (15) and
// the closing hangup and its routing cap (6): 921 sats at most.
const LIMIT = 60;
const HOLD = 921_000;

type Outcome<T> = { ok: true; value: T } | { ok: false; error: ActionError };
const ok = <T,>(value: T): Outcome<T> => ({ ok: true, value });
const fail = (code: string, message = `refused: ${code}`): Outcome<never> => ({ ok: false, error: { code, message } as ActionError });
const grantOf = (remainingMsat: number): NodeGrantSummary => ({
  budget_msat: 500_000, remaining_msat: remainingMsat, per_call_max_msat: 500_000, expires_at_ms: Date.now() + 86_400_000, envelopes: null,
} as NodeGrantSummary);
const ringing = (state: string): CallStatus => ({ id: ID, state, direction: 'outgoing', paid_until_ms: null, next_block_seq: 0, next_block_due_ms: null, reservation: null });

function engine(opts: { minutes: MinutesDeps; grant?: NodeGrantSummary; limit?: number | null; direct?: boolean | null; refuse?: () => Promise<Outcome<CallReceipt>>; over?: Partial<CallDeps> }) {
  const views: CallView[] = [];
  const signals: number[] = [];
  const budgetNeeded: (number | null)[] = [];
  const stream = () => {
    const tracks = [{ kind: 'audio', enabled: true, stop: vi.fn() }];
    return { getTracks: () => tracks, getAudioTracks: () => tracks, getVideoTracks: () => [], addTrack: () => {}, removeTrack: () => {} } as unknown as MediaStream;
  };
  const deps: CallDeps = {
    routed: true,
    minutes: opts.minutes,
    ...(opts.grant ? { grant: () => opts.grant! } : {}),
    callLimitMinutes: () => opts.limit ?? null,
    directChannel: () => opts.direct ?? null,
    onBudgetNeeded: (amount) => budgetNeeded.push(amount),
    quote: async () => ok(QUOTE),
    signal: async (_peer, kind) => {
      signals.push(kind);
      if (kind === 400 && opts.refuse) return opts.refuse();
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
    endCall: async () => ok({ op_id: 'end', kind: 'call_hangup', peer: A, call_id: ID, state: 'settled', cap_msat: 6_000, paid_msat: 0, message_id: 'h' } as never),
    ...opts.over,
  };
  return { engine: createCallEngine(deps), views, signals, budgetNeeded, last: () => views[views.length - 1] };
}
const idleMinutes = (): MinutesDeps => ({ status: vi.fn(async () => ok(ringing('ringing'))), hold: vi.fn(async () => ok(ringing('ringing'))), pay: vi.fn() });

afterEach(() => { setLanguagePref('en'); vi.useRealTimers(); });

describe('the first Ring: the hold the node will make is checked against the grant before anything is sent', () => {
  it('the hold under a known call limit is the amount this check uses', () => {
    expect(callHoldMsat(QUOTE, LIMIT)).toBe(HOLD);
  });

  it('a 500-sat grant cannot hold a 60-minute call: nothing is sent, the card names the amount, and the budget request opens with it', async () => {
    const minutes = idleMinutes();
    const e = engine({ minutes, grant: grantOf(500_000), limit: LIMIT });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.signals).toEqual([]);
    expect(minutes.hold).not.toHaveBeenCalled();
    expect(minutes.pay).not.toHaveBeenCalled();
    expect(e.last()).toMatchObject({ phase: 'ended' });
    expect(e.last().error).toBe('This call needs up to 921 sats. Your node grant has 500 sats remaining. The owner would need to approve enough remaining budget for that ceiling. Nothing was sent or paid.');
    expect(e.budgetNeeded[e.budgetNeeded.length - 1]).toBe(HOLD);
  });

  it('in Danish too', async () => {
    setLanguagePref('da');
    const e = engine({ minutes: idleMinutes(), grant: grantOf(500_000), limit: LIMIT });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.last().error).toBe('Dette opkald kræver højst 921 sats. Din nodes tilladelse har 500 sats tilbage. Ejeren skal godkende nok resterende budget til den grænse. Intet blev sendt eller betalt.');
  });

  it('a known direct channel pins no routing fee: a 700-sat grant covers the 601-sat direct hold plus the offer, and rings', async () => {
    // The node's direct hold for 60 minutes: 60 × 10 sats + 1 sat closing = 601 sats; the offer (10 sats) is paid beside it.
    expect(callMinHoldMsat(QUOTE, LIMIT)).toBe(60 * BLOCK + 1_000 + 10_000);
    const e = engine({ minutes: idleMinutes(), grant: grantOf(700_000), limit: LIMIT, direct: true });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.signals).toEqual([400]);
    expect(e.budgetNeeded.filter((x) => x !== null)).toEqual([]);
    await e.engine.hangup();
  });

  it('a routed call, or one whose route the app cannot tell, is checked against the full routed hold: 700 sats stop before Ring and ask for 921', async () => {
    for (const direct of [false, null]) {
      const e = engine({ minutes: idleMinutes(), grant: grantOf(700_000), limit: LIMIT, direct });
      await e.engine.place(A, 'audio', QUOTE);
      expect(e.signals).toEqual([]);
      expect(e.budgetNeeded[e.budgetNeeded.length - 1]).toBe(HOLD);
      expect(e.last().error).toMatch(/^This call needs up to 921 sats\./);
    }
    const covered = engine({ minutes: idleMinutes(), grant: grantOf(HOLD), limit: LIMIT, direct: null });
    await covered.engine.place(A, 'audio', QUOTE);
    expect(covered.signals).toEqual([400]);
    await covered.engine.hangup();
  });

  it('on a known direct channel the gate is the least the node can hold: one msat below it stops before Ring and asks for the full upper bound', async () => {
    const MIN = callMinHoldMsat(QUOTE, LIMIT)!;
    const short = engine({ minutes: idleMinutes(), grant: grantOf(MIN - 1), limit: LIMIT, direct: true });
    await short.engine.place(A, 'audio', QUOTE);
    expect(short.signals).toEqual([]);
    expect(short.budgetNeeded[short.budgetNeeded.length - 1]).toBe(HOLD);
    expect(short.last().error).toMatch(/^This call needs up to 921 sats\./);
    const enough = engine({ minutes: idleMinutes(), grant: grantOf(MIN), limit: LIMIT, direct: true });
    await enough.engine.place(A, 'audio', QUOTE);
    expect(enough.signals).toEqual([400]);
    await enough.engine.hangup();
  });

  it('the least hold: limit × price + closing (at least 1 sat) + offer, no routing allowance; unknown without a limit or price', () => {
    expect(callMinHoldMsat({ ...QUOTE, signal_msat: 3_000 }, 10)).toBe(10 * BLOCK + 3_000 + 10_000);
    expect(callMinHoldMsat(QUOTE, null)).toBeNull();
    expect(callMinHoldMsat({ ...QUOTE, block_msat: null }, LIMIT)).toBeNull();
    expect(callMinHoldMsat({ ...QUOTE, offer_msat: null }, LIMIT)).toBeNull();
    expect(callMinHoldMsat(QUOTE, LIMIT)!).toBeLessThan(callHoldMsat(QUOTE, LIMIT)!);
  });

  it('a box with a shorter call limit needs less: 10 minutes fit a 500-sat grant', async () => {
    const e = engine({ minutes: idleMinutes(), grant: grantOf(500_000), limit: 10 });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.signals).toEqual([400]);
    await e.engine.hangup();
  });

  it('a grant below even the offer and hangup asks for the whole hold, not the offer and hangup alone', async () => {
    for (const left of [0, QUOTE.call_total_msat! - 1]) {
      const e = engine({ minutes: idleMinutes(), grant: grantOf(left), limit: LIMIT });
      await e.engine.place(A, 'audio', QUOTE);
      expect(e.signals).toEqual([]);
      expect(e.budgetNeeded[e.budgetNeeded.length - 1]).toBe(HOLD);
      expect(e.last().error).toMatch(/^This call needs up to 921 sats\. Your node grant has (about )?(0|20) sats remaining\./);
    }
  });

  it('with the limit unknown, a grant below the offer and hangup still asks for those, as before', async () => {
    const e = engine({ minutes: idleMinutes(), grant: grantOf(0), limit: null });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.signals).toEqual([]);
    expect(e.budgetNeeded[e.budgetNeeded.length - 1]).toBe(QUOTE.call_total_msat);
  });

  it('an unknown call limit leaves the node the authority, as before: the offer goes out', async () => {
    const e = engine({ minutes: idleMinutes(), grant: grantOf(500_000), limit: null });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.signals).toEqual([400]);
    await e.engine.hangup();
  });

  it('the node refusing the reservation for the budget asks for the hold, not the offer and hangup alone', async () => {
    const known = engine({ minutes: idleMinutes(), grant: grantOf(1_000_000), limit: 61, refuse: async () => fail('grant_exhausted', 'budget') });
    await known.engine.place(A, 'audio', QUOTE);
    expect(known.signals).toEqual([400]);
    expect(known.budgetNeeded[known.budgetNeeded.length - 1]).toBe(callHoldMsat(QUOTE, 61));
    const unknown = engine({ minutes: idleMinutes(), grant: grantOf(1_000_000), limit: null, refuse: async () => fail('grant_exhausted', 'budget') });
    await unknown.engine.place(A, 'audio', QUOTE);
    expect(unknown.budgetNeeded[unknown.budgetNeeded.length - 1]).toBe(QUOTE.call_total_msat);
  });
});

describe('a ringing call follows the node', () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });

  it('the node ended the call while it rang (callee unreachable, timeout): the card ends, no Ringing… left behind', async () => {
    let state = 'ringing';
    const minutes: MinutesDeps = { status: vi.fn(async () => ok(ringing(state))), hold: vi.fn(async () => ok(ringing(state))), pay: vi.fn() };
    const e = engine({ minutes, grant: grantOf(1_000_000), limit: LIMIT });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.last().phase).toBe('ringing');
    await vi.advanceTimersByTimeAsync(RING_WATCH_MS * 2);
    expect(e.last().phase).toBe('ringing');
    state = 'ended';
    // One ended read may be their hangup on its way; the next one ends the card.
    await vi.advanceTimersByTimeAsync(RING_WATCH_MS);
    expect(e.last().phase).toBe('ringing');
    await vi.advanceTimersByTimeAsync(RING_WATCH_MS);
    expect(e.last()).toMatchObject({ phase: 'ended', error: 'The call ended before New contact answered. Maybe their computer is asleep, or BitSov is closed there.' });
    expect(minutes.pay).not.toHaveBeenCalled();
  });

  it('a call the node no longer lists ends the card the same way', async () => {
    let listed = true;
    const minutes: MinutesDeps = { status: vi.fn(async () => ok(listed ? ringing('ringing') : null)), hold: vi.fn(async () => ok(ringing('ringing'))), pay: vi.fn() };
    const e = engine({ minutes, grant: grantOf(1_000_000), limit: LIMIT });
    await e.engine.place(A, 'audio', QUOTE);
    listed = false;
    await vi.advanceTimersByTimeAsync(RING_WATCH_MS * 2);
    expect(e.last()).toMatchObject({ phase: 'ended', error: 'The call ended before New contact answered. Maybe their computer is asleep, or BitSov is closed there.' });
  });

  it('a failed read is no evidence: the card keeps ringing', async () => {
    const minutes: MinutesDeps = { status: vi.fn(async () => fail('node_unreachable')), hold: vi.fn(async () => ok(ringing('ringing'))), pay: vi.fn() };
    const e = engine({ minutes, grant: grantOf(1_000_000), limit: LIMIT });
    await e.engine.place(A, 'audio', QUOTE);
    await vi.advanceTimersByTimeAsync(RING_WATCH_MS * 4);
    expect(e.last().phase).toBe('ringing');
    await e.engine.hangup();
  });

  it('reads no faster than the running-cost poll, and stops reading once the card has ended', async () => {
    const minutes = idleMinutes();
    const e = engine({ minutes, grant: grantOf(1_000_000), limit: LIMIT });
    await e.engine.place(A, 'audio', QUOTE);
    expect(RING_WATCH_MS).toBeGreaterThanOrEqual(STATUS_POLL_MS);
    await vi.advanceTimersByTimeAsync(RING_WATCH_MS * 3);
    const reads = vi.mocked(minutes.status).mock.calls.length;
    expect(reads).toBeLessThanOrEqual(3);
    await e.engine.hangup();
    // After the end, the minutes session reads the node until it releases the hold; the ring watch reads no more.
    await vi.advanceTimersByTimeAsync(RING_WATCH_MS);
    const settled = vi.mocked(minutes.status).mock.calls.length;
    expect(settled - reads).toBeLessThanOrEqual(1);
    await vi.advanceTimersByTimeAsync(RING_WATCH_MS * 3);
    expect(vi.mocked(minutes.status).mock.calls.length).toBe(settled);
  });
});

describe('which call limit a new call is checked against', () => {
  const OWN = 'b'.repeat(64);
  it('the node’s current /status limit wins over one seen on an earlier hold', () => {
    // The box lowered its limit from 60 to 10 minutes after a call this session.
    expect(currentCallLimit(OWN, { node_id: OWN, max_call_minutes: 10 }, { node: OWN, minutes: 60 })).toBe(10);
    expect(currentCallLimit(OWN, { node_id: OWN, max_call_minutes: 120 }, { node: OWN, minutes: 60 })).toBe(120);
  });

  it('a lowered limit lets a grant that covers the real hold ring', async () => {
    const limit = currentCallLimit(OWN, { node_id: OWN, max_call_minutes: 10 }, { node: OWN, minutes: 60 });
    const e = engine({ minutes: idleMinutes(), grant: grantOf(500_000), limit });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.signals).toEqual([400]);
    await e.engine.hangup();
  });

  it('the seen limit is only a fallback: an older node without the field, or an out-of-range value', () => {
    expect(currentCallLimit(OWN, { node_id: OWN }, { node: OWN, minutes: 60 })).toBe(60);
    expect(currentCallLimit(OWN, { node_id: OWN, max_call_minutes: null }, { node: OWN, minutes: 60 })).toBe(60);
    expect(currentCallLimit(OWN, { node_id: OWN, max_call_minutes: 0 }, { node: OWN, minutes: 60 })).toBe(60);
    expect(currentCallLimit(OWN, null, { node: OWN, minutes: 60 })).toBe(60);
  });

  it('only this node’s values count; nothing known is unknown', () => {
    const other = 'c'.repeat(64);
    expect(currentCallLimit(OWN, { node_id: other, max_call_minutes: 10 }, { node: other, minutes: 60 })).toBeNull();
    expect(currentCallLimit(OWN, { node_id: other, max_call_minutes: 10 }, { node: OWN, minutes: 60 })).toBe(60);
    expect(currentCallLimit(OWN, null, null)).toBeNull();
    expect(currentCallLimit('', { node_id: '', max_call_minutes: 10 }, null)).toBeNull();
  });
});

describe('whether the callee is a direct channel peer', () => {
  const LN = '02' + 'd'.repeat(64);
  const chan = (over: Partial<{ peer_pubkey: string; active: boolean; local_balance_msat: number }> = {}) => ({
    channel_id: 'c1', peer_pubkey: LN, capacity_msat: 500_000_000, local_balance_msat: 400_000_000, remote_balance_msat: 100_000_000, active: true, ...over,
  });
  it('true only with the peer’s Lightning key from the node and an active channel to it that carries the offer and one minute', () => {
    expect(directChannelTo({ ln_pubkey: LN }, [chan()], QUOTE)).toBe(true);
    expect(directChannelTo({ ln_pubkey: LN.toUpperCase() }, [chan()], QUOTE)).toBe(true);
    expect(directChannelTo({ ln_pubkey: LN }, [chan({ local_balance_msat: 10_000 + BLOCK })], QUOTE)).toBe(true);
  });
  it('false when the node lists channels and none is a usable direct one', () => {
    expect(directChannelTo({ ln_pubkey: LN }, [chan({ active: false })], QUOTE)).toBe(false);
    expect(directChannelTo({ ln_pubkey: LN }, [chan({ peer_pubkey: '03' + 'e'.repeat(64) })], QUOTE)).toBe(false);
    expect(directChannelTo({ ln_pubkey: LN }, [chan({ local_balance_msat: 10_000 + BLOCK - 1 })], QUOTE)).toBe(false);
    expect(directChannelTo({ ln_pubkey: LN }, [], QUOTE)).toBe(false);
  });
  it('unknown (null) without the key (current nodes do not report it), the channel list or the prices', () => {
    expect(directChannelTo({ ln_pubkey: null }, [chan()], QUOTE)).toBeNull();
    expect(directChannelTo({}, [chan()], QUOTE)).toBeNull();
    expect(directChannelTo(undefined, [chan()], QUOTE)).toBeNull();
    expect(directChannelTo({ ln_pubkey: LN }, null, QUOTE)).toBeNull();
    expect(directChannelTo({ ln_pubkey: LN }, [chan()], { ...QUOTE, block_msat: null })).toBeNull();
  });
});

describe('one figure: what Ring shows is what it authorises, on the route it showed', () => {
  type Sent = { kind: number; maxMsat: number; consent?: MinutesConsent; maxHangupMsat?: number };
  const later = () => { let go!: () => void; const p = new Promise<void>((r) => { go = r; }); return { p, go }; };
  const ring = (direct: boolean | null, wait: 'none' | 'approval' | 'microphone' = 'none') => {
    let route = direct;
    const sent: Sent[] = [];
    const setups: ({ mostMsat: number | null } | null)[] = [];
    const held = later();
    const stream = () => {
      const tracks = [{ kind: 'audio', enabled: true, stop: vi.fn() }];
      return { getTracks: () => tracks, getAudioTracks: () => tracks, getVideoTracks: () => [], addTrack: () => {}, removeTrack: () => {} } as unknown as MediaStream;
    };
    const e = engine({ minutes: idleMinutes(), grant: grantOf(5_000_000), limit: LIMIT, over: {
      directChannel: () => route,
      signal: async (_peer, kind, _plain, maxMsat, consent, maxHangupMsat) => {
        sent.push({ kind, maxMsat, consent, maxHangupMsat });
        return ok({ operation_id: `op-${kind}`, message_id: 'm', kind, amount_msat: 1, total_msat: 1, max_routing_fee_msat: 0, delivered: true, accepted: true, sent_at_ms: 0 });
      },
      authorize: async () => { if (wait === 'approval') await held.p; return true; },
      getUserMedia: async () => { if (wait === 'microphone') await held.p; return stream(); },
      onSetup: (s) => setups.push(s),
    } });
    const shown = callFit(QUOTE, LIMIT, grantOf(5_000_000), null, Date.now(), direct)!.mostMsat;
    return { e, sent, setups, shown, held, lose: () => { route = false; } };
  };
  const authorised = (s: Sent) => s.maxMsat + s.consent!.max_hold_msat;

  it.each([['a direct channel', true], ['routed', false], ['a route the app cannot tell', null]] as const)('%s: shown = authorised, and the hold the host may confirm is within it', async (_name, direct) => {
    const r = ring(direct);
    await r.e.engine.place(A, 'audio', QUOTE);
    const offer = r.sent.find((s) => s.kind === 400)!;
    expect(r.setups[0]!.mostMsat).toBe(r.shown);
    expect(authorised(offer)).toBe(r.shown);
    if (direct === true) {
      // No routing allowance on the minutes; the offer and the hangup keep their ceilings, as the card counts them.
      expect(offer.consent!.block_max_routing_fee_msat).toBe(0);
      expect(offer.maxMsat).toBe(QUOTE.offer_msat! + QUOTE.offer_max_routing_fee_msat);
      expect(r.shown).toBe(LIMIT * BLOCK + QUOTE.offer_msat! + QUOTE.offer_max_routing_fee_msat + QUOTE.signal_msat + QUOTE.signal_max_routing_fee_msat);
      expect(r.shown).toBeLessThan(HOLD);
    } else {
      expect(r.shown).toBe(HOLD);
    }
    await r.e.engine.hangup();
  });

  it.each(['approval', 'microphone'] as const)('the direct channel is lost while Ring waits for the %s: nothing more is agreed than the card showed', async (wait) => {
    const r = ring(true, wait);
    const placing = r.e.engine.place(A, 'audio', QUOTE);
    await Promise.resolve();
    r.lose();
    r.held.go();
    await placing;
    const offer = r.sent.find((s) => s.kind === 400)!;
    // Bound to the card's direct figure: a routed hold is above this consent and refused by the host, never confirmed.
    expect(authorised(offer)).toBe(r.shown);
    expect(offer.consent!.max_hold_msat).toBeLessThan(callHoldMsat(QUOTE, LIMIT)! - QUOTE.offer_msat! - QUOTE.offer_max_routing_fee_msat);
    expect(offer.consent!.block_max_routing_fee_msat).toBe(0);
    await r.e.engine.hangup();
  });
});
