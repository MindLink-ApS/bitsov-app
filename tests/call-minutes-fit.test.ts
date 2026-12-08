/**
 * A call to a contact whose budget cannot hold the node's full call limit
 * (a contact added through a first contact). On a node that takes asked
 * minutes (`call_minutes_request_v1`) the app holds only the minutes that fit
 * what is left of the approval, the contact's budget and the 10-minute
 * spending breaker, and says so before Ring. No limit is loosened: the hold
 * only shrinks.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCallEngine, type CallDeps, type CallView } from '../src/control/call';
import type { MinutesDeps } from '../src/control/callMinutes';
import { callHoldMsat, callMinutesFit, callMinutesFitText, callMinutesRequest } from '../src/control/ringBudget';
import { setLanguagePref } from '../src/i18n';
import type { ActionError, CallQuote, CallReceipt, CallStatus, MinutesConsent, NodeGrantSummary } from '../src/control/types';

const A = 'a'.repeat(64);
const ID = '0123456789abcdef0123456789abcdef';
const BLOCK = 10_000;
const FEE = 5_000;
const QUOTE: CallQuote = {
  offer_msat: 10_000, offer_max_routing_fee_msat: 5_000, signal_msat: 1_000, signal_max_routing_fee_msat: 5_000, call_total_msat: 21_000,
  block_msat: BLOCK, block_max_routing_fee_msat: FEE, reservation_max_msat: 240 * (BLOCK + FEE), minutes_payable: true,
};
const LIMIT = 60;
// Offer + its routing cap (15 sats) and the closing hangup + its routing cap (6 sats), held around the minutes.
const FIXED = 21_000;
const PER_MINUTE = BLOCK + FEE;

type Outcome<T> = { ok: true; value: T } | { ok: false; error: ActionError };
const ok = <T,>(value: T): Outcome<T> => ({ ok: true, value });
const grant = (opts: { remaining?: number; contact?: number; velocityLeft?: number } = {}): NodeGrantSummary => ({
  budget_msat: 5_000_000, remaining_msat: opts.remaining ?? 5_000_000, per_call_max_msat: 5_000_000, expires_at_ms: Date.now() + 86_400_000, envelopes: null,
  ...(opts.contact !== undefined ? { recipient_left_msat_by_recipient: { [A]: opts.contact } } : {}),
  ...(opts.velocityLeft !== undefined ? { breakers: {
    limits: { max_payments_per_minute: 10, max_payments_per_hour: 60, max_consecutive_failures: 5, max_msat_per_10_minutes: 1_000_000 },
    payments_last_minute: 0, payments_last_hour: 0, reserved_msat_last_10_minutes: 1_000_000 - opts.velocityLeft,
    consecutive_failures: 0, unresolved_payments: 0, paused: false,
  } } : {}),
} as NodeGrantSummary);
const ringing = (): CallStatus => ({ id: ID, state: 'ringing', direction: 'outgoing', paid_until_ms: null, next_block_seq: 0, next_block_due_ms: null, reservation: null });
const idleMinutes = (): MinutesDeps => ({ status: vi.fn(async () => ok(ringing())), hold: vi.fn(async () => ok(ringing())), pay: vi.fn() });

function engine(opts: { grant: NodeGrantSummary; capable: boolean; limit?: number | null; renew?: boolean }) {
  const views: CallView[] = [];
  const offers: (MinutesConsent | undefined)[] = [];
  const signals: number[] = [];
  const stream = () => {
    const tracks = [{ kind: 'audio', enabled: true, stop: vi.fn() }];
    return { getTracks: () => tracks, getAudioTracks: () => tracks, getVideoTracks: () => [], addTrack: () => {}, removeTrack: () => {} } as unknown as MediaStream;
  };
  const deps: CallDeps = {
    routed: true,
    minutes: idleMinutes(),
    grant: () => opts.grant,
    callLimitMinutes: () => (opts.limit === undefined ? LIMIT : opts.limit),
    callMinutesRequest: () => opts.capable,
    holdRenew: () => opts.renew ?? false,
    directChannel: () => null,
    quote: async () => ok(QUOTE),
    signal: async (_peer, kind, _plaintext, _max, minutes) => {
      signals.push(kind);
      if (kind === 400) offers.push(minutes);
      return ok({ operation_id: `op-${kind}`, message_id: 'm', kind, amount_msat: 1, total_msat: 1, max_routing_fee_msat: 0, delivered: true, accepted: true, sent_at_ms: 0 } as CallReceipt);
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
  };
  return { engine: createCallEngine(deps), offers, signals, last: () => views[views.length - 1] };
}

afterEach(() => { setLanguagePref('en'); });

describe('the minutes a call can hold', () => {
  it('fit what is left of the contact budget: 100 sats hold 5 minutes at 15 sats, after the offer and the closing', () => {
    expect(callMinutesFit(grant({ contact: 100_000 }), A, QUOTE, LIMIT, Date.now())).toEqual({ minutes: 5, limit: LIMIT });
    // The hold for those minutes is inside the budget; one minute more is not.
    expect(callHoldMsat(QUOTE, 5)!).toBeLessThanOrEqual(100_000);
    expect(callHoldMsat(QUOTE, 6)!).toBeGreaterThan(100_000);
    expect(callHoldMsat(QUOTE, 5)).toBe(FIXED + 5 * PER_MINUTE);
  });

  it('take the smallest of the approval, the contact budget and the 10-minute breaker', () => {
    const now = Date.now();
    expect(callMinutesFit(grant({ remaining: 66_000, contact: 1_000_000 }), A, QUOTE, LIMIT, now)!.minutes).toBe(3);
    expect(callMinutesFit(grant({ contact: 1_000_000, velocityLeft: 51_000 }), A, QUOTE, LIMIT, now)!.minutes).toBe(2);
    // A contact key in upper case is the same contact.
    expect(callMinutesFit(grant({ contact: 100_000 }), A.toUpperCase(), QUOTE, LIMIT, now)!.minutes).toBe(5);
  });

  it('never go above the node limit, and are zero when not even the offer and closing fit', () => {
    const now = Date.now();
    expect(callMinutesFit(grant(), A, QUOTE, LIMIT, now)).toEqual({ minutes: LIMIT, limit: LIMIT });
    expect(callMinutesFit(grant({ contact: FIXED + PER_MINUTE - 1 }), A, QUOTE, LIMIT, now)!.minutes).toBe(0);
    expect(callMinutesFit(grant({ contact: FIXED }), A, QUOTE, LIMIT, now)!.minutes).toBe(0);
    expect(callMinutesFit(grant({ contact: 0 }), A, QUOTE, LIMIT, now)!.minutes).toBe(0);
    expect(callMinutesFit(grant({ contact: FIXED + PER_MINUTE }), A, QUOTE, LIMIT, now)!.minutes).toBe(1);
  });

  it('are unknown without a live approval, a known limit or a per-minute price', () => {
    const now = Date.now();
    expect(callMinutesFit(null, A, QUOTE, LIMIT, now)).toBeNull();
    expect(callMinutesFit({ ...grant({ contact: 100_000 }), expires_at_ms: now - 1 }, A, QUOTE, LIMIT, now)).toBeNull();
    expect(callMinutesFit(grant({ contact: 100_000 }), A, QUOTE, null, now)).toBeNull();
    expect(callMinutesFit(grant({ contact: 100_000 }), A, { ...QUOTE, block_msat: null }, LIMIT, now)).toBeNull();
  });

  it('are asked only of a node that lists the capability', () => {
    expect(callMinutesRequest(['call_minutes_request_v1'])).toBe(true);
    expect(callMinutesRequest(['call_continuity_v1'])).toBe(false);
    expect(callMinutesRequest(undefined)).toBe(false);
  });

  it('are said in plain words before Ring, in English and Danish', () => {
    expect(callMinutesFitText(9)).toBe('This call can last up to 9 minutes. Then it ends by itself, and nothing more is paid.');
    expect(callMinutesFitText(1)).toBe('This call can last up to 1 minute. Then it ends by itself, and nothing more is paid.');
    setLanguagePref('da');
    expect(callMinutesFitText(9)).toBe('Dette opkald kan vare op til 9 minutter. Så slutter det af sig selv, og der betales ikke mere.');
    expect(callMinutesFitText(1)).toBe('Dette opkald kan vare op til 1 minut. Så slutter det af sig selv, og der betales ikke mere.');
  });
});

describe('Ring under a small contact budget', () => {
  it('asks the node for the minutes that fit, with a hold consent of exactly those minutes and the closing', async () => {
    const e = engine({ grant: grant({ contact: 100_000 }), capable: true });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.signals).toEqual([400]);
    expect(e.offers[0]).toEqual({ block_msat: BLOCK, block_max_routing_fee_msat: FEE, max_hold_msat: 5 * PER_MINUTE + 6_000, max_call_minutes: 5 });
    await e.engine.hangup();
  });

  it('asks nothing when the budget holds the full limit: the node limit applies, as before', async () => {
    const e = engine({ grant: grant(), capable: true });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.offers[0]).toEqual({ block_msat: BLOCK, block_max_routing_fee_msat: FEE, max_hold_msat: 240 * PER_MINUTE });
    await e.engine.hangup();
  });

  it('a call with asked minutes ends at them: no renewal is agreed, even on a node that renews holds', async () => {
    const e = engine({ grant: grant({ contact: 100_000 }), capable: true, renew: true });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.offers[0]).toEqual({ block_msat: BLOCK, block_max_routing_fee_msat: FEE, max_hold_msat: 5 * PER_MINUTE + 6_000, max_call_minutes: 5 });
    expect(e.offers[0]?.renew_minutes).toBeUndefined();
    await e.engine.hangup();
  });

  it('a call at the full node limit still agrees renewals on a node that renews holds', async () => {
    const e = engine({ grant: grant(), capable: true, renew: true });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.offers[0]).toEqual({ block_msat: BLOCK, block_max_routing_fee_msat: FEE, max_hold_msat: 240 * PER_MINUTE, renew_minutes: LIMIT });
    await e.engine.hangup();
  });

  it('on an older node (no capability) nothing is asked: the offer is as before and the node decides', async () => {
    const e = engine({ grant: grant({ contact: 100_000 }), capable: false });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.signals).toEqual([400]);
    expect(e.offers[0]?.max_call_minutes).toBeUndefined();
    await e.engine.hangup();
  });

  it('with an unknown node limit nothing is asked', async () => {
    const e = engine({ grant: grant({ contact: 100_000 }), capable: true, limit: null });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.offers[0]?.max_call_minutes).toBeUndefined();
    await e.engine.hangup();
  });

  it('with no room for one minute, nothing is sent and the reason is plain, in English and Danish', async () => {
    const e = engine({ grant: grant({ contact: 30_000 }), capable: true });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.signals).toEqual([]);
    expect(e.last()).toMatchObject({ phase: 'ended', error: 'There is not enough left of this contact’s budget for even one minute of a call, so it was not placed. Nothing was paid.' });
    setLanguagePref('da');
    const d = engine({ grant: grant({ contact: 30_000 }), capable: true });
    await d.engine.place(A, 'audio', QUOTE);
    expect(d.signals).toEqual([]);
    expect(d.last().error).toBe('Der er ikke nok tilbage af budgettet til denne kontakt til bare ét minuts opkald, så der blev ikke ringet op. Der blev ikke betalt noget.');
  });
});
