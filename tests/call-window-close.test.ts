/**
 * The Mac hides the window instead of closing it while the box runs on. When
 * the owner confirms closing during a call (`quitGuard.ts`), the call ends the
 * way End ends it: the peer is told, minutes stop, the mic and media close.
 * With no call, nothing is sent and nothing ends.
 */
import { describe, expect, it, vi } from 'vitest';
import { createCallEngine, type CallDeps } from '../src/control/call';
import type { MinutesDeps } from '../src/control/callMinutes';
import type { ActionError, CallQuote, CallStatus, NodeGrantSummary } from '../src/control/types';

const A = 'a'.repeat(64);
const ID = '0123456789abcdef0123456789abcdef';
const QUOTE: CallQuote = {
  offer_msat: 10_000, offer_max_routing_fee_msat: 5_000, signal_msat: 1_000, signal_max_routing_fee_msat: 5_000, call_total_msat: 21_000,
  block_msat: 10_000, block_max_routing_fee_msat: 5_000, reservation_max_msat: 240 * 15_000, minutes_payable: true,
};
type Outcome<T> = { ok: true; value: T } | { ok: false; error: ActionError };
const ok = <T,>(value: T): Outcome<T> => ({ ok: true, value });
const ringing: CallStatus = { id: ID, state: 'ringing', direction: 'outgoing', paid_until_ms: null, next_block_seq: 0, next_block_due_ms: null, reservation: null };

function engine() {
  const signals: number[] = [];
  const mic = { kind: 'audio', enabled: true, stop: vi.fn() };
  const endCall = vi.fn(async () => ok({ op_id: 'end', kind: 'call_hangup', peer: A, call_id: ID, state: 'settled', cap_msat: 6_000, paid_msat: 0, message_id: 'h' } as never));
  const minutes: MinutesDeps = { status: vi.fn(async () => ok(ringing)), hold: vi.fn(async () => ok(ringing)), pay: vi.fn() };
  const deps: CallDeps = {
    routed: true,
    minutes,
    grant: () => ({ budget_msat: 500_000, remaining_msat: 500_000, per_call_max_msat: 500_000, expires_at_ms: Date.now() + 86_400_000, envelopes: null } as NodeGrantSummary),
    callLimitMinutes: () => null,
    directChannel: () => null,
    onBudgetNeeded: () => {},
    quote: async () => ok(QUOTE),
    signal: async (_peer, kind) => {
      signals.push(kind);
      return ok({ operation_id: `op-${kind}`, message_id: 'm', kind, amount_msat: 1, total_msat: 1, max_routing_fee_msat: 0, delivered: true, accepted: true, sent_at_ms: 0 });
    },
    getUserMedia: async () => ({ getTracks: () => [mic], getAudioTracks: () => [mic], getVideoTracks: () => [], addTrack: () => {}, removeTrack: () => {} }) as unknown as MediaStream,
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
    onView: () => {},
    onStreams: () => {},
    newCallId: () => ID,
    endCall,
  };
  const calls = createCallEngine(deps);
  return { calls, signals, mic, endCall };
}

describe('the End path the Mac close confirmation runs', () => {
  it('a call under way: the End path runs once, the mic stops, the card ends', async () => {
    const e = engine();
    await e.calls.place(A, 'audio', QUOTE);
    expect(e.signals).toEqual([400]);
    const hangup = vi.spyOn(e.calls, 'hangup');

    await e.calls.endForClose();

    expect(hangup).toHaveBeenCalledTimes(1);
    expect(e.endCall).toHaveBeenCalledTimes(1);
    expect(e.mic.stop).toHaveBeenCalled();
    expect(['ended', 'idle']).toContain(e.calls.view().phase);

    await e.calls.endForClose();
    expect(e.endCall).toHaveBeenCalledTimes(1);
  });

  it('no call: nothing is sent, nothing is ended', async () => {
    const e = engine();
    const hangup = vi.spyOn(e.calls, 'hangup');

    await e.calls.endForClose();

    expect(hangup).not.toHaveBeenCalled();
    expect(e.endCall).not.toHaveBeenCalled();
    expect(e.signals).toEqual([]);
    expect(e.calls.view().phase).toBe('idle');
  });
});
