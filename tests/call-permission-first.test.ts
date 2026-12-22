/**
 * The microphone (and the camera for video) is asked for on the tap of Call
 * or Accept, before anything goes out: no ring, no reservation, no paid
 * signal, no paid minute. A denied permission ends the attempt with nothing
 * sent or paid and says so, so the card can show how to give access.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCallEngine, type CallDeps, type CallView } from '../src/control/call';
import type { MinutesDeps } from '../src/control/callMinutes';
import { nodeRoutedSdp } from '../src/control/nodeRoutedConnection';
import type { ActionError, CallQuote, CallReceipt } from '../src/control/types';

const OWN = '1'.repeat(64);
const A = 'a'.repeat(64);
const ID = '0123456789abcdef0123456789abcdef';
const QUOTE: CallQuote = {
  offer_msat: 10_000, offer_max_routing_fee_msat: 5_000, signal_msat: 1_000, signal_max_routing_fee_msat: 5_000, call_total_msat: 21_000,
  block_msat: 10_000, block_max_routing_fee_msat: 5_000, reservation_max_msat: 240 * 15_000, minutes_payable: true,
};
type Outcome<T> = { ok: true; value: T } | { ok: false; error: ActionError };
const ok = <T,>(value: T): Outcome<T> => ({ ok: true, value });
const no = (): Outcome<never> => ({ ok: false, error: { code: 'node', message: 'none' } as ActionError });

const stream = () => {
  const tracks = [{ kind: 'audio', enabled: true, stop: vi.fn() }];
  return { getTracks: () => tracks, getAudioTracks: () => tracks, getVideoTracks: () => [], addTrack: () => {}, removeTrack: () => {} } as unknown as MediaStream;
};
const denied = () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));

function routed(getUserMedia: CallDeps['getUserMedia'], extra: Partial<CallDeps> = {}) {
  const log: string[] = [];
  const missed: string[] = [];
  const views: CallView[] = [];
  const minutes: MinutesDeps = {
    status: vi.fn(async () => { log.push('call_status'); return no(); }),
    hold: vi.fn(async () => { log.push('call_hold'); return no(); }),
    pay: vi.fn(async () => { log.push('call_block'); return no(); }),
  };
  const deps: CallDeps = {
    routed: true,
    minutes,
    quote: async () => ok(QUOTE),
    signal: async (_peer, kind) => {
      log.push(`call_signal ${kind}`);
      return ok({ operation_id: `op-${kind}`, message_id: 'm', kind, amount_msat: 1, total_msat: 1, max_routing_fee_msat: 0, delivered: true, accepted: true, sent_at_ms: 0 } as CallReceipt);
    },
    getUserMedia: (c) => { log.push(`getUserMedia ${c.video ? 'video' : 'audio'}`); return getUserMedia(c); },
    peerConnection: () => {
      log.push('media_open');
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
    onMissed: (c) => missed.push(c.callId),
    onStreams: () => {},
    newCallId: () => ID,
    endCall: async () => { log.push('op_end_call'); return ok({ op_id: 'end', kind: 'call_hangup', peer: A, call_id: ID, state: 'settled', cap_msat: 0, paid_msat: 0, message_id: null } as never); },
    ...extra,
  };
  return { engine: createCallEngine(deps), log, minutes, missed, last: () => views[views.length - 1] };
}
const offer = { id: 'off', kind: 400, sender: A, recipient: OWN, timestamp: 0, plaintext: JSON.stringify({ v: 1, call_id: ID, media: 'audio', sdp: nodeRoutedSdp('offer', ID) }), payment_amount_msat: 1 };

describe('microphone permission before anything is sent or paid', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_790_000_000_000); });
  afterEach(() => { vi.useRealTimers(); });

  it('Ring: a denied microphone sends 0 call_signal, pays 0 call_block, and reserves nothing', async () => {
    const e = routed(denied);
    await e.engine.place(A, 'audio', QUOTE);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(e.log).toEqual(['getUserMedia audio']);
    expect(e.log.filter((x) => x.startsWith('call_signal'))).toHaveLength(0);
    expect(e.log.filter((x) => x === 'call_block')).toHaveLength(0);
    expect(e.last()).toMatchObject({ phase: 'ended', mediaDenied: true, paidMsat: 0, pendingCount: 0, unknownCount: 0, minutes: null });
  });

  it('Accept: a denied microphone sends 0 call_signal and pays 0 call_block, and the call rings on', async () => {
    const e = routed(denied);
    await e.engine.receive(offer, OWN);
    expect(e.last().phase).toBe('incoming');
    await e.engine.accept(QUOTE);
    // Still ringing at their end: the card rings again with the reason, so Answer (or Decline) is still there.
    expect(e.last()).toMatchObject({ phase: 'incoming', mediaDenied: true, micWait: false, paidMsat: 0 });
    expect(e.last().error).toBeTruthy();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(e.log).toEqual(['getUserMedia audio']);
    expect(e.last()).toMatchObject({ phase: 'ended', reason: 'timeout', paidMsat: 0, pendingCount: 0, unknownCount: 0 });
  });

  it('Accept: a slow system dialog is waited for (the card says so), then the answer goes out', async () => {
    let give: (s: MediaStream) => void = () => {};
    const e = routed(() => new Promise<MediaStream>((resolve) => { give = resolve; }));
    await e.engine.receive(offer, OWN);
    await vi.advanceTimersByTimeAsync(5_000);
    void e.engine.accept(QUOTE);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(e.last()).toMatchObject({ phase: 'connecting', micWait: true });
    // Well past the old 15 s and the 30 s connect wait, still inside the 60 s ring.
    await vi.advanceTimersByTimeAsync(40_000);
    expect(e.last()).toMatchObject({ phase: 'connecting', micWait: true });
    expect(e.log).toEqual(['getUserMedia audio']);
    give(stream());
    await vi.advanceTimersByTimeAsync(10);
    expect(e.last().micWait).toBe(false);
    expect(e.log.slice(0, 3)).toEqual(['getUserMedia audio', 'media_open', 'call_signal 401']);
  });

  it('Accept: a dialog that is never answered ends with the ring, nothing sent or paid', async () => {
    const e = routed(() => new Promise<MediaStream>(() => {}));
    await e.engine.receive(offer, OWN);
    void e.engine.accept(QUOTE);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(e.log).toEqual(['getUserMedia audio']);
    expect(e.last()).toMatchObject({ phase: 'ended', paidMsat: 0, micWait: false });
  });

  it('Accept again after allowing the microphone: the second Answer goes through', async () => {
    let allowed = false;
    const e = routed(() => (allowed ? Promise.resolve(stream()) : denied()));
    await e.engine.receive(offer, OWN);
    await e.engine.accept(QUOTE);
    expect(e.last()).toMatchObject({ phase: 'incoming', mediaDenied: true });
    allowed = true;
    await e.engine.accept(QUOTE);
    expect(e.last().mediaDenied).toBe(false);
    expect(e.log.slice(0, 4)).toEqual(['getUserMedia audio', 'getUserMedia audio', 'media_open', 'call_signal 401']);
  });

  it('a microphone that is there but busy is not a permission screen', async () => {
    const e = routed(() => Promise.reject(Object.assign(new Error('busy'), { name: 'NotReadableError' })));
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.last()).toMatchObject({ phase: 'ended', mediaDenied: false });
  });

  it('Ring and Accept with permission: the microphone comes first, then the paid signal', async () => {
    const ring = routed(async () => stream());
    await ring.engine.place(A, 'audio', QUOTE);
    expect(ring.log.slice(0, 3)).toEqual(['getUserMedia audio', 'media_open', 'call_signal 400']);
    const answer = routed(async () => stream());
    await answer.engine.receive(offer, OWN);
    await answer.engine.accept(QUOTE);
    expect(answer.log.slice(0, 3)).toEqual(['getUserMedia audio', 'media_open', 'call_signal 401']);
  });
});

describe('an incoming call is missed when its answer never went out, whatever phase it ended in', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_790_000_000_000); });
  afterEach(() => { vi.useRealTimers(); });
  const never = () => new Promise<MediaStream>(() => {});
  const cancel = { id: 'end', kind: 403, sender: A, recipient: OWN, timestamp: 0, plaintext: JSON.stringify({ v: 1, call_id: ID, reason: 'hangup' }), payment_amount_msat: 1 };
  type Engine = ReturnType<typeof routed>['engine'];
  const cases: [string, CallDeps['getUserMedia'], (e: Engine) => Promise<unknown>, boolean][] = [
    ['left ringing until the ring ends', never, async () => {}, true],
    ['the caller gives up while it rings', never, (e) => e.receive(cancel, OWN), true],
    ['Answer pressed, the microphone dialog left open until the ring ends', never, async (e) => { void e.accept(QUOTE); }, true],
    ['Answer pressed, the microphone refused, then the ring ends', denied, (e) => e.accept(QUOTE), true],
    ['Answer pressed, the caller gives up while the dialog is open', never, async (e) => { void e.accept(QUOTE); await vi.advanceTimersByTimeAsync(5_000); await e.receive(cancel, OWN); }, true],
    ['declined', never, (e) => e.decline(QUOTE), false],
    ['Answer pressed, then the owner hangs up while the dialog is open', never, async (e) => { void e.accept(QUOTE); await vi.advanceTimersByTimeAsync(5_000); await e.hangup(); }, false],
    ['answered: the answer went out, then the caller hangs up', async () => stream(), async (e) => { await e.accept(QUOTE); await e.receive(cancel, OWN); }, false],
  ];
  it.each(cases)('%s', async (_how, getUserMedia, act, isMissed) => {
    const e = routed(getUserMedia);
    await e.engine.receive(offer, OWN);
    await act(e.engine);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(e.last().phase).toBe('ended');
    expect(e.missed).toEqual(isMissed ? [ID] : []);
  });
});

describe('a missed call is told apart per person and per call', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_790_000_000_000); });
  afterEach(() => { vi.useRealTimers(); });
  const B = 'b'.repeat(64);
  const from = (who: string) => ({ ...offer, id: `off-${who}`, sender: who });
  const hangupFrom = (who: string) => ({ id: `end-${who}`, kind: 403, sender: who, recipient: OWN, timestamp: 0, plaintext: JSON.stringify({ v: 1, call_id: ID, reason: 'hangup' }), payment_amount_msat: 1 });

  it('another caller with the same call id still gets their missed call, after one answered or ended by the owner', async () => {
    for (const first of ['answered', 'owner ended', 'refused on the card'] as const) {
      const e = routed(first === 'refused on the card' ? denied : async () => stream());
      await e.engine.receive(from(A), OWN);
      if (first === 'answered') { await e.engine.accept(QUOTE); await e.engine.receive(hangupFrom(A), OWN); }
      if (first === 'owner ended') { await e.engine.accept(QUOTE); await e.engine.hangup(); }
      if (first === 'refused on the card') { await e.engine.accept(QUOTE); await vi.advanceTimersByTimeAsync(61_000); }
      await vi.advanceTimersByTimeAsync(120_000);
      expect(e.last().phase, first).toBe('ended');
      e.missed.length = 0;
      // Someone else, by chance the same id: left ringing, it is missed.
      await e.engine.receive(from(B), OWN);
      expect(e.last(), first).toMatchObject({ phase: 'incoming', peer: B });
      await vi.advanceTimersByTimeAsync(120_000);
      expect(e.missed, first).toEqual([ID]);
    }
  });
});

describe('while Answer waits for the microphone there is one free way out', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_790_000_000_000); });
  afterEach(() => { vi.useRealTimers(); });
  const paidSignals = (log: string[]) => log.filter((x) => x.startsWith('call_signal'));

  for (const way of ['hangup', 'refuse', 'decline'] as const) {
    it(`${way}: nothing is answered, nothing is paid, and a later grant answers nothing`, async () => {
      let give: (s: MediaStream) => void = () => {};
      const e = routed(() => new Promise<MediaStream>((resolve) => { give = resolve; }));
      await e.engine.receive(offer, OWN);
      void e.engine.accept(QUOTE);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(e.last()).toMatchObject({ phase: 'connecting', micWait: true });
      if (way === 'decline') await e.engine.decline(QUOTE); else await e.engine[way]();
      expect(e.last().phase).toBe('ended');
      give(stream());
      await vi.advanceTimersByTimeAsync(120_000);
      expect(paidSignals(e.log)).toEqual([]);
      expect(e.log.filter((x) => x === 'call_block')).toEqual([]);
      // The owner ended it: not a missed call.
      expect(e.missed).toEqual([]);
    });
  }

  it('where both nodes take free replies: one free declined hangup, nothing paid', async () => {
    const free: string[] = [];
    const e = routed(() => new Promise<MediaStream>(() => {}), {
      freeReply: () => true,
      sendFree: async (_peer, kind, plaintext) => {
        free.push(`${kind} ${JSON.parse(plaintext).reason ?? ''}`);
        return ok({ operation_id: 'f', message_id: 'm', kind, amount_msat: 0, total_msat: 0, max_routing_fee_msat: 0, delivered: true, accepted: true, sent_at_ms: 0 } as CallReceipt);
      },
    });
    await e.engine.receive(offer, OWN);
    void e.engine.accept(null);
    await vi.advanceTimersByTimeAsync(1_000);
    await e.engine.hangup();
    expect(free).toEqual(['403 declined']);
    expect(paidSignals(e.log)).toEqual([]);
  });

  it('a microphone given after their ring ran out answers nothing: a missed call, nothing paid', async () => {
    let give: (s: MediaStream) => void = () => {};
    const e = routed(() => new Promise<MediaStream>((resolve) => { give = resolve; }));
    await e.engine.receive(offer, OWN);
    await vi.advanceTimersByTimeAsync(50_000);
    void e.engine.accept(QUOTE);
    // The ring ends at 60 s; the wait for the dialog runs on to 65 s. Given at 62 s.
    await vi.advanceTimersByTimeAsync(12_000);
    give(stream());
    await vi.advanceTimersByTimeAsync(120_000);
    expect(paidSignals(e.log)).toEqual([]);
    expect(e.last().phase).toBe('ended');
    expect(e.missed).toEqual([ID]);
  });
});
