/**
 * The Mac hides the window instead of closing it while the box runs on. When
 * the owner confirms closing during a call (`quitGuard.ts`), the call ends the
 * way End ends it: the peer is told, minutes stop, the mic and media close.
 * With no call, nothing is sent and nothing ends.
 */
import { describe, expect, it, vi } from 'vitest';
import { createCallEngine, type CallDeps } from '../src/control/call';
import type { MinutesDeps } from '../src/control/callMinutes';
import type { ActionError, CallQuote, CallStatus, Message, NodeGrantSummary } from '../src/control/types';

const A = 'a'.repeat(64);
const ID = '0123456789abcdef0123456789abcdef';
const QUOTE: CallQuote = {
  offer_msat: 10_000, offer_max_routing_fee_msat: 5_000, signal_msat: 1_000, signal_max_routing_fee_msat: 5_000, call_total_msat: 21_000,
  block_msat: 10_000, block_max_routing_fee_msat: 5_000, reservation_max_msat: 240 * 15_000, minutes_payable: true,
};
type Outcome<T> = { ok: true; value: T } | { ok: false; error: ActionError };
const ok = <T,>(value: T): Outcome<T> => ({ ok: true, value });
const ringing: CallStatus = { id: ID, state: 'ringing', direction: 'outgoing', paid_until_ms: null, next_block_seq: 0, next_block_due_ms: null, reservation: null };

function engine(over: Partial<CallDeps> = {}) {
  const signals: number[] = [];
  const captured = vi.fn();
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
    getUserMedia: async () => { captured(); return ({ getTracks: () => [mic], getAudioTracks: () => [mic], getVideoTracks: () => [], addTrack: () => {}, removeTrack: () => {} }) as unknown as MediaStream; },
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
    ...over,
  };
  const calls = createCallEngine(deps);
  return { calls, signals, mic, endCall, captured };
}

const OWN = 'f'.repeat(64);
const C = 'c'.repeat(64);
const offer = (sender = A, call_id = ID) => ({
  id: `m-${call_id}`, sender, kind: 400, plaintext: JSON.stringify({ v: 1, call_id, media: 'audio', sdp: 'offer' }),
}) as unknown as Message;
/** An answer the test gives later, once per ask. */
function later<T>() {
  const asks: { resolve: (value: T) => void; reject: (error: unknown) => void }[] = [];
  return { asks, ask: () => new Promise<T>((resolve, reject) => { asks.push({ resolve, reject }); }) };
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

describe('closing while an answer or a ring is still being set up', () => {
  it('answer: an approval given after the close opens no microphone and sends nothing', async () => {
    const approval = later<boolean>();
    const e = engine({ authorize: approval.ask });
    await e.calls.receive(offer(), OWN);
    const accepting = e.calls.accept(QUOTE);
    await e.calls.endForClose();
    expect(e.calls.view().phase).toBe('idle');
    approval.asks[0].resolve(true);
    await accepting;
    expect(e.captured).not.toHaveBeenCalled();
    expect(e.signals).toEqual([]);
    expect(e.calls.view().phase).toBe('idle');
  });

  it('answer, free replies: the caller gets the one free refusal, never the answer', async () => {
    const approval = later<boolean>();
    const free: string[] = [];
    const e = engine({ authorize: approval.ask, freeReply: () => true,
      sendFree: async (_peer, kind, body) => {
        free.push(`${kind} ${(JSON.parse(body) as { reason?: string }).reason}`);
        return ok({ operation_id: 'f', message_id: 'm', kind, amount_msat: 0, total_msat: 0, max_routing_fee_msat: 0, delivered: true, accepted: true, sent_at_ms: 0 });
      } });
    await e.calls.receive(offer(), OWN);
    const accepting = e.calls.accept(null);
    await e.calls.endForClose();
    approval.asks[0].resolve(true);
    await accepting;
    expect(free).toEqual(['403 declined']);
    expect(e.captured).not.toHaveBeenCalled();
    expect(e.signals).toEqual([]);
  });

  it('ring: an approval given after the close opens no microphone and sends nothing', async () => {
    const approval = later<boolean>();
    const e = engine({ authorize: approval.ask });
    const placing = e.calls.place(A, 'audio', QUOTE);
    await e.calls.endForClose();
    approval.asks[0].resolve(true);
    await placing;
    expect(e.captured).not.toHaveBeenCalled();
    expect(e.signals).toEqual([]);
    expect(e.calls.view().phase).toBe('idle');
  });

  it.each(['answer', 'ring'])('%s: a microphone allowed after the close is closed again, and nothing is sent', async (which) => {
    const permission = later<MediaStream>();
    const e = engine({ getUserMedia: permission.ask });
    let setup: Promise<void>;
    if (which === 'answer') {
      await e.calls.receive(offer(), OWN);
      setup = e.calls.accept(QUOTE);
    } else setup = e.calls.place(A, 'audio', QUOTE);
    await vi.waitFor(() => expect(permission.asks).toHaveLength(1));
    await e.calls.endForClose();
    await setup;
    const stop = vi.fn();
    const track = { kind: 'audio', enabled: true, stop };
    permission.asks[0].resolve({ getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] } as unknown as MediaStream);
    await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    expect(e.signals).toEqual([]);
    expect(e.endCall).not.toHaveBeenCalled();
    expect(['idle', 'ended']).toContain(e.calls.view().phase);
  });

  it('a second call still ringing after the first one is gone stops on close', async () => {
    const waiting: string[][] = [];
    const e = engine({ onWaiting: (views) => { waiting.push(views.map((v) => v.phase)); } });
    await e.calls.receive(offer(), OWN);
    await e.calls.receive(offer(C, 'c'.repeat(32)), OWN);
    e.calls.ignore();
    expect(e.calls.view().phase).toBe('idle');
    expect(waiting[waiting.length - 1]).toEqual(['incoming']);
    await e.calls.endForClose();
    expect(waiting[waiting.length - 1]).toEqual([]);
    expect(e.signals).toEqual([]);
  });
});

describe('the other calls that ring when the window closes', () => {
  const missedBy = () => { const missed: string[] = []; return { missed, onMissed: (c: { callId: string }) => { missed.push(c.callId); } }; };
  const D = 'd'.repeat(64);

  it('a call on the card is ended by the owner; every call waiting beside it is missed, once', async () => {
    const m = missedBy();
    const e = engine({ onMissed: m.onMissed });
    await e.calls.receive(offer(), OWN);
    await e.calls.receive(offer(C, 'c'.repeat(32)), OWN);
    await e.calls.receive(offer(D, 'd'.repeat(32)), OWN);
    await e.calls.endForClose();
    expect(m.missed).toEqual(['c'.repeat(32), 'd'.repeat(32)]);
    expect(e.signals).toEqual([]);
    await e.calls.endForClose();
    expect(m.missed).toHaveLength(2);
  });

  it('with no call on the card, the first one waiting is the one the question names; the rest are missed', async () => {
    const m = missedBy();
    const e = engine({ onMissed: m.onMissed });
    await e.calls.receive(offer(), OWN);
    await e.calls.receive(offer(C, 'c'.repeat(32)), OWN);
    await e.calls.receive(offer(D, 'd'.repeat(32)), OWN);
    e.calls.ignore();
    await e.calls.endForClose();
    expect(m.missed).toEqual(['d'.repeat(32)]);
    expect(e.signals).toEqual([]);
  });

  it('during a meeting the question names the meeting, so every call waiting is missed', async () => {
    const m = missedBy();
    const e = engine({ onMissed: m.onMissed, busy: () => true });
    await e.calls.receive(offer(C, 'c'.repeat(32)), OWN);
    await e.calls.receive(offer(D, 'd'.repeat(32)), OWN);
    await e.calls.endForClose(true);
    expect(m.missed).toEqual(['c'.repeat(32), 'd'.repeat(32)]);
    expect(e.signals).toEqual([]);
  });

  it('one the owner turned down already is not missed', async () => {
    const m = missedBy();
    const e = engine({ onMissed: m.onMissed });
    await e.calls.receive(offer(), OWN);
    await e.calls.receive(offer(C, 'c'.repeat(32)), OWN);
    e.calls.ignoreWaiting(`${C}:${'c'.repeat(32)}`);
    await e.calls.endForClose();
    expect(m.missed).toEqual([]);
  });
});

describe('what else cancels a setup that waits for approval', () => {
  it('Decline: it declines at once, and the late approval answers nothing', async () => {
    const approval = later<boolean>();
    const e = engine({ authorize: approval.ask });
    await e.calls.receive(offer(), OWN);
    const accepting = e.calls.accept(QUOTE);
    await e.calls.decline(QUOTE);
    expect(e.signals).toEqual([403]);
    approval.asks[0].resolve(true);
    await accepting;
    expect(e.captured).not.toHaveBeenCalled();
    expect(e.signals).toEqual([403]);
    expect(e.calls.view()).toMatchObject({ phase: 'ended', reason: 'declined' });
  });

  it('Decline while its price is read: a late failed approval neither ends nor words the call', async () => {
    const approval = later<boolean>();
    const price = later<Outcome<CallQuote>>();
    const e = engine({ authorize: approval.ask, quote: price.ask });
    await e.calls.receive(offer(), OWN);
    const accepting = e.calls.accept(QUOTE);
    const declining = e.calls.decline(QUOTE);
    await vi.waitFor(() => expect(price.asks).toHaveLength(1));
    approval.asks[0].reject(new Error('approval failed'));
    await accepting;
    expect(e.calls.view()).toMatchObject({ phase: 'incoming', error: null });
    price.asks[0].resolve(ok(QUOTE));
    await declining;
    expect(e.signals).toEqual([403]);
    expect(e.calls.view()).toMatchObject({ phase: 'ended', reason: 'declined', error: null });
  });

  it('a stopped box: an open Ring and an open Accept both stop', async () => {
    const approval = later<boolean>();
    const e = engine({ authorize: approval.ask });
    const placing = e.calls.place(A, 'audio', QUOTE);
    e.calls.cancelSetup();
    approval.asks[0].resolve(true);
    await placing;
    await e.calls.receive(offer(), OWN);
    const accepting = e.calls.accept(QUOTE);
    e.calls.cancelSetup();
    approval.asks[1].resolve(true);
    await accepting;
    expect(e.captured).not.toHaveBeenCalled();
    expect(e.signals).toEqual([]);
    expect(e.calls.view().phase).toBe('incoming');
  });

  it('a call coming in: it can be answered at once, and the late approval rings nobody', async () => {
    const approval = later<boolean>();
    const e = engine({ authorize: approval.ask });
    const placing = e.calls.place(C, 'audio', QUOTE);
    await e.calls.receive(offer(), OWN);
    const accepting = e.calls.accept(QUOTE);
    expect(approval.asks).toHaveLength(2);
    approval.asks[1].resolve(true);
    await accepting;
    approval.asks[0].resolve(true);
    await placing;
    expect(e.signals).toEqual([401]);
    expect(e.calls.view().peer).toBe(A);
    e.calls.endLocal();
  });

  it('answering a waiting call: the open Ring stops', async () => {
    const approval = later<boolean>();
    const e = engine({ authorize: approval.ask });
    await e.calls.receive(offer(), OWN);
    await e.calls.receive(offer(C, 'c'.repeat(32)), OWN);
    e.calls.ignore();
    const placing = e.calls.place(A, 'audio', QUOTE);
    const accepting = e.calls.acceptWaiting(`${C}:${'c'.repeat(32)}`, QUOTE);
    expect(approval.asks).toHaveLength(2);
    approval.asks[0].resolve(true);
    approval.asks[1].resolve(true);
    await Promise.all([placing, accepting]);
    expect(e.signals).toEqual([401]);
    expect(e.calls.view().peer).toBe(C);
    e.calls.endLocal();
  });

  it('one Ring set-up at a time: a second tap, to the same one or someone else, starts nothing; after its Cancel the next one rings', async () => {
    const approval = later<boolean>();
    const e = engine({ authorize: approval.ask });
    const first = e.calls.place(A, 'audio', QUOTE);
    await e.calls.place(A, 'audio', QUOTE);
    await e.calls.place(C, 'audio', QUOTE);
    expect(approval.asks).toHaveLength(1);
    expect(e.calls.ringSetup()?.peer).toBe(A);
    // Cancel ends that very set-up; its late approval sends nothing.
    e.calls.cancelPlacing(e.calls.ringSetup()!.id);
    expect(e.calls.ringSetup()).toBeNull();
    const second = e.calls.place(C, 'audio', QUOTE);
    expect(approval.asks).toHaveLength(2);
    approval.asks[0].resolve(true);
    await first;
    expect(e.signals).toEqual([]);
    approval.asks[1].resolve(true);
    await second;
    expect(e.signals).toEqual([400]);
    expect(e.calls.view().peer).toBe(C);
    e.calls.endLocal();
  });
});

describe('the one Ring set-up the engine owns', () => {
  const ended = () => ok({ op_id: 'end', kind: 'call_hangup', peer: A, call_id: ID, state: 'settled', cap_msat: 6_000, paid_msat: 6_000, message_id: 'h' } as never);

  it('the previous call settling late while the next Ring waits for its approval changes nothing of that Ring', async () => {
    const approval = later<boolean>();
    const closing = later<ReturnType<typeof ended>>();
    const setups: unknown[] = [];
    let ids = 0;
    const views: unknown[] = [];
    let first = true;
    const e = engine({
      authorize: (...args: unknown[]) => (first ? Promise.resolve(true) : approval.ask()) as Promise<boolean>,
      endCall: () => closing.ask(),
      onSetup: (s) => setups.push(s),
      onView: (v) => views.push(v),
      newCallId: () => `${ID.slice(0, 31)}${ids++}`,
    } as Partial<CallDeps>);
    // A first call rings, and is hung up: its close at the box is still settling.
    await e.calls.place(A, 'audio', QUOTE);
    expect(e.signals).toEqual([400]);
    void e.calls.hangup();
    await vi.waitFor(() => expect(closing.asks).toHaveLength(1));
    first = false;
    // The next Ring waits for its approval.
    setups.length = 0;
    const next = e.calls.place(C, 'audio', QUOTE);
    expect(approval.asks).toHaveLength(1);
    const setup = e.calls.ringSetup();
    expect(setup).toMatchObject({ peer: C, media: 'audio' });
    expect(setups).toEqual([setup]);
    // The first call's close settles now: new views of THAT call, nothing about this set-up.
    const seen = views.length;
    closing.asks[0].resolve(ended());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(views.length).toBeGreaterThan(seen);
    expect(e.calls.ringSetup()).toBe(setup);
    expect(setups).toEqual([setup]);
    // A press now still starts nothing; Cancel ends this very set-up, and its late approval sends nothing.
    await e.calls.place(C, 'audio', QUOTE);
    expect(approval.asks).toHaveLength(1);
    e.calls.cancelPlacing(setup!.id);
    expect(e.calls.ringSetup()).toBeNull();
    expect(setups).toEqual([setup, null]);
    approval.asks[0].resolve(true);
    await next;
    expect(e.signals).toEqual([400]);
  });

  it('Cancel, then the approval answers late: nothing rings or pays, and the next Ring is its own set-up', async () => {
    const approval = later<boolean>();
    const e = engine({ authorize: approval.ask });
    const first = e.calls.place(A, 'audio', QUOTE);
    const one = e.calls.ringSetup()!;
    e.calls.cancelPlacing(one.id);
    const second = e.calls.place(A, 'video', QUOTE);
    const two = e.calls.ringSetup()!;
    expect(two.id).not.toBe(one.id);
    // A stale Cancel for the first set-up leaves the second alone.
    e.calls.cancelPlacing(one.id);
    expect(e.calls.ringSetup()).toBe(two);
    approval.asks[0].resolve(true);
    await first;
    expect(e.signals).toEqual([]);
    expect(e.calls.ringSetup()).toBe(two);
    approval.asks[1].resolve(true);
    await second;
    expect(e.signals).toEqual([400]);
    expect(e.calls.ringSetup()).toBeNull();
    e.calls.endLocal();
  });

  it('two presses in the same tick: one set-up, one ring', async () => {
    const approval = later<boolean>();
    const setups: unknown[] = [];
    const e = engine({ authorize: approval.ask, onSetup: (s) => setups.push(s) });
    const presses = [e.calls.place(A, 'audio', QUOTE), e.calls.place(A, 'video', QUOTE), e.calls.place(C, 'audio', QUOTE)];
    expect(approval.asks).toHaveLength(1);
    expect(setups).toHaveLength(1);
    expect(e.calls.ringSetup()).toMatchObject({ peer: A, media: 'audio' });
    approval.asks[0].resolve(true);
    await Promise.all(presses);
    expect(e.signals).toEqual([400]);
    // Its own card is up: the set-up is over, by the engine alone.
    expect(e.calls.ringSetup()).toBeNull();
    expect(setups).toHaveLength(2);
    e.calls.endLocal();
  });
});

describe('a microphone dialog left open for most of the ring', () => {
  const stream = (stop: () => void) => {
    const track = { kind: 'audio', enabled: true, stop };
    return { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] } as unknown as MediaStream;
  };
  const refusal = () => Object.assign(new Error('no'), { name: 'NotAllowedError' });

  // Nothing was answered yet, so End is free too: no paid hangup, and the answer itself never goes.
  it.each([
    ['close', [], (e: ReturnType<typeof engine>) => e.calls.endForClose()],
    ['End', [], (e: ReturnType<typeof engine>) => e.calls.hangup()],
    ['the shell going away', [], async (e: ReturnType<typeof engine>) => e.calls.endLocal()],
    ['the caller hanging up', [], (e: ReturnType<typeof engine>) => e.calls.receive({ ...offer(), id: 'h', kind: 403, plaintext: JSON.stringify({ v: 1, call_id: ID, reason: 'hangup' }) } as never, OWN)],
    ['the ring running out', [], async () => { await vi.advanceTimersByTimeAsync(120_000); }],
  ] as const)('%s: the late microphone is closed, no answer is sent', async (_name, sent, stopIt) => {
    vi.useFakeTimers();
    try {
      const mic = later<MediaStream>();
      const e = engine({ getUserMedia: mic.ask });
      await e.calls.receive(offer(), OWN);
      const accepting = e.calls.accept(QUOTE);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(e.calls.view()).toMatchObject({ phase: 'connecting', micWait: true });
      await stopIt(e);
      await accepting;
      const stop = vi.fn();
      mic.asks[0].resolve(stream(stop));
      await vi.advanceTimersByTimeAsync(0);
      expect(stop).toHaveBeenCalledTimes(1);
      expect(e.signals).toEqual(sent);
      expect(['idle', 'ended']).toContain(e.calls.view().phase);
    } finally { vi.useRealTimers(); }
  });

  it.each(['close', 'Decline'])('refused, Answer pressed again, then %s while its approval is open: nothing opens', async (how) => {
    const mic = later<MediaStream>();
    const approval = later<boolean>();
    const e = engine({ getUserMedia: mic.ask, authorize: approval.ask });
    await e.calls.receive(offer(), OWN);
    const first = e.calls.accept(QUOTE);
    approval.asks[0].resolve(true);
    await vi.waitFor(() => expect(mic.asks).toHaveLength(1));
    mic.asks[0].reject(refusal());
    await first;
    expect(e.calls.view()).toMatchObject({ phase: 'incoming', mediaDenied: true });
    const second = e.calls.accept(QUOTE);
    if (how === 'close') await e.calls.endForClose(); else await e.calls.decline(QUOTE);
    approval.asks[1].resolve(true);
    await second;
    expect(mic.asks).toHaveLength(1);
    expect(e.signals).toEqual(how === 'close' ? [] : [403]);
  });

  it('refused, Answer pressed again and allowed: one answer goes out', async () => {
    const mic = later<MediaStream>();
    const e = engine({ getUserMedia: mic.ask });
    await e.calls.receive(offer(), OWN);
    const first = e.calls.accept(QUOTE);
    await vi.waitFor(() => expect(mic.asks).toHaveLength(1));
    mic.asks[0].reject(refusal());
    await first;
    const second = e.calls.accept(QUOTE);
    await vi.waitFor(() => expect(mic.asks).toHaveLength(2));
    const s = stream(vi.fn());
    mic.asks[1].resolve(s);
    await second;
    expect(e.signals).toEqual([401]);
    e.calls.endLocal();
  });
});

describe('the box stops, or another one is chosen, under a call', () => {
  const stream = (stop: () => void) => {
    const track = { kind: 'audio', enabled: true, stop };
    return { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] } as unknown as MediaStream;
  };

  it('an answer waiting for the microphone ends at once: the late one is closed, nothing is sent, and the call is missed', async () => {
    const mic = later<MediaStream>();
    const missed: string[] = [];
    const e = engine({ getUserMedia: mic.ask, onMissed: (c) => { missed.push(c.callId); } });
    await e.calls.receive(offer(), OWN);
    const accepting = e.calls.accept(QUOTE);
    await vi.waitFor(() => expect(mic.asks).toHaveLength(1));
    e.calls.cancelSetup();
    expect(e.calls.view()).toMatchObject({ phase: 'ended', error: 'The connection to your box ended before the call began. Nothing was paid.' });
    const stop = vi.fn();
    mic.asks[0].resolve(stream(stop));
    await accepting;
    await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    expect(e.signals).toEqual([]);
    expect(e.endCall).not.toHaveBeenCalled();
    expect(missed).toEqual([ID]);
  });

  it('a ring that already went out is closed too, and does not say that nothing was paid', async () => {
    const e = engine();
    await e.calls.place(A, 'audio', QUOTE);
    expect(e.calls.view().phase).toBe('ringing');
    e.calls.cancelSetup();
    expect(e.calls.view()).toMatchObject({ phase: 'ended', error: 'The connection to your box ended, so the call did too.' });
    expect(e.mic.stop).toHaveBeenCalled();
    expect(e.signals).toEqual([400]);
  });

  it('a call that still rings here keeps ringing', async () => {
    const e = engine();
    await e.calls.receive(offer(), OWN);
    e.calls.cancelSetup();
    expect(e.calls.view().phase).toBe('incoming');
  });

  it('a call that runs goes on: its own End ends it', async () => {
    const made: (RTCPeerConnection & { connectionState: string })[] = [];
    const e = engine({ peerConnection: () => { const c = Object.assign({ connectionState: 'new', iceConnectionState: 'connected', iceGatheringState: 'complete', onconnectionstatechange: null, localDescription: { sdp: 'x' },
      addTrack: () => ({}), createOffer: async () => ({ type: 'offer', sdp: 'x' }), createAnswer: async () => ({ type: 'answer', sdp: 'x' }), setLocalDescription: async () => {}, setRemoteDescription: async () => {}, addIceCandidate: async () => {}, getStats: async () => new Map(), close: () => {}, restartIce: () => {}, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as (typeof made)[number]; made.push(c); return c; } });
    await e.calls.receive(offer(), OWN);
    await e.calls.accept(QUOTE);
    Object.assign(made[0], { connectionState: 'connected' });
    made[0].onconnectionstatechange?.(new Event('x'));
    expect(e.calls.view().phase).toBe('live');
    e.calls.cancelSetup();
    expect(e.calls.view().phase).toBe('live');
    e.calls.endLocal();
  });
});
