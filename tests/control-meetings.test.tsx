import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import type { PairingView } from '../src/onboarding/pairing';
import type { BudgetView, CallQuote, CallReceipt, LiveEvent, Message, SpendView } from '../src/control/types';
import { createCallEngine, DISCONNECT_GRACE_MS, RING_MS, SIGNAL_TIMEOUT_MS } from '../src/control/call';
import { createMeetingEngine, inviteCost, joinCost, validRoster, type MeetingDeps, type MeetingView } from '../src/control/meeting';
import { resetContactsForTests, setPetname } from '../src/control/petnames';

const OWN = '1'.repeat(64);
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const C = 'c'.repeat(64);
const MID = 'f'.repeat(32);
const QUOTE: CallQuote = { offer_msat: 10_000, offer_max_routing_fee_msat: 5_000, signal_msat: 1_000, signal_max_routing_fee_msat: 5_000, call_total_msat: 21_000 };
/** The prices the owner was shown, per participant. */
const SHOWN = Object.fromEntries([A, B, C].map((id) => [id, QUOTE]));

class FakePc {
  static made: FakePc[] = [];
  iceGatheringState = 'complete';
  connectionState = 'new';
  localDescription: { type: string; sdp: string } | null = null;
  remote: { type: string; sdp: string } | null = null;
  tracks: MediaStreamTrack[] = [];
  closed = false;
  ontrack: ((e: unknown) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  constructor(public config: RTCConfiguration) { FakePc.made.push(this); }
  addTrack(t: MediaStreamTrack) { this.tracks.push(t); return { replaceTrack: async () => {} }; }
  async createOffer() { return { type: 'offer', sdp: 'v=0 offer' }; }
  async createAnswer() { return { type: 'answer', sdp: 'v=0 answer' }; }
  async setLocalDescription(d: { type: string; sdp: string }) { this.localDescription = d; }
  async setRemoteDescription(d: { type: string; sdp: string }) { this.remote = d; }
  async addIceCandidate() {}
  addEventListener() {}
  removeEventListener() {}
  close() { this.closed = true; }
  iceConnectionState = 'new';
  oniceconnectionstatechange: (() => void) | null = null;
  connect() { this.connectionState = 'connected'; this.onconnectionstatechange?.(); }
  state(s: string) { this.connectionState = s; this.onconnectionstatechange?.(); }
  /** What WKWebView may report first: ICE alone, before the aggregate state. */
  ice(s: string) { this.iceConnectionState = s; this.oniceconnectionstatechange?.(); }
}

function track(kind: 'audio' | 'video') {
  return { kind, enabled: true, stop: vi.fn() } as unknown as MediaStreamTrack;
}
function stream(video = false) {
  const tracks = [track('audio'), ...(video ? [track('video')] : [])];
  return {
    addTrack: (t: MediaStreamTrack) => { tracks.push(t); },
    removeTrack: (t: MediaStreamTrack) => { tracks.splice(tracks.indexOf(t), 1); },
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
  } as unknown as MediaStream;
}

type Sent = { peer: string; kind: number; body: Record<string, unknown>; max: number };

function engine(over: Partial<MeetingDeps> = {}) {
  const sent: Sent[] = [];
  const views: MeetingView[] = [];
  const captures: MediaStream[] = [];
  let n = 0;
  let ids = 0;
  const e = createMeetingEngine({
    quote: async () => ({ ok: true, value: QUOTE }),
    signal: async (peer, kind, plaintext, max) => {
      sent.push({ peer, kind, body: JSON.parse(plaintext), max });
      return { ok: true, value: { message_id: `m${++n}`, kind, amount_msat: kind === 400 ? 10_000 : 1_000, total_msat: kind === 400 ? 15_000 : 6_000, max_routing_fee_msat: 5_000, delivered: true, accepted: true, sent_at_ms: 0 } satisfies CallReceipt };
    },
    getUserMedia: async (c) => { const s = stream(!!c.video); captures.push(s); return s; },
    peerConnection: (config) => new FakePc(config) as unknown as RTCPeerConnection,
    ownId: () => OWN,
    canMeet: () => true,
    onView: (v) => views.push(v),
    onStreams: () => {},
    newCallId: () => (++ids).toString(16).padStart(32, '0'),
    newMeetingId: () => MID,
    ...over,
  });
  return { e, sent, views, captures, last: () => views[views.length - 1] };
}

const offer = (from: string, callId: string, roster: string[], id = MID): Message => ({
  id: `in-${Math.random()}`, kind: 400, sender: from, recipient: OWN, timestamp: 0, payment_amount_msat: 10_000,
  plaintext: JSON.stringify({ v: 1, call_id: callId, media: 'audio', sdp: 'v=0 offer', meeting: { id, roster } }),
});
const sig = (kind: number, from: string, callId: string, body: Record<string, unknown> = {}): Message => ({
  id: `in-${Math.random()}`, kind, sender: from, recipient: OWN, timestamp: 0, payment_amount_msat: 1_000,
  plaintext: JSON.stringify({ v: 1, call_id: callId, ...body }),
});
const cid = (n: number) => n.toString(16).padStart(32, '0');
const legOf = (v: MeetingView, peer: string) => v.legs.find((l) => l.peer === peer)!;

describe('meeting rules', () => {
  it('rosters are 2-4 distinct node ids; prices are shown before acting', () => {
    expect(validRoster([OWN, A])).toBe(true);
    expect(validRoster([OWN, A, B, C])).toBe(true);
    expect(validRoster([OWN, A, B, C, '2'.repeat(64)])).toBe(false);
    expect(validRoster([OWN])).toBe(false);
    expect(validRoster([OWN, A, A])).toBe(false);
    expect(validRoster([OWN, A.toUpperCase()])).toBe(false);
    expect(inviteCost([QUOTE, QUOTE])).toBe(42_000);
    expect(inviteCost([QUOTE, { ...QUOTE, offer_msat: null, call_total_msat: null }])).toBeNull();
    // Second of four: answer + hangup to the host, a call to each later one.
    expect(joinCost([A, OWN, B, C], OWN, { [A]: QUOTE, [B]: QUOTE, [C]: QUOTE })).toBe(12_000 + 42_000);
    expect(joinCost([A, B, OWN], OWN, { [A]: QUOTE, [B]: null })).toBeNull();
  });
});

describe('meeting engine', () => {
  beforeEach(() => { FakePc.made = []; });
  afterEach(() => { vi.useRealTimers(); });

  it('the host rings each invitee once, one paid offer at a time, with the roster; leaving pays one hangup per known leg', async () => {
    const { e, sent, captures, last } = engine();
    await Promise.all([e.invite([A, B], 'audio', SHOWN), e.invite([A, B], 'audio', SHOWN)]);
    expect(captures).toHaveLength(1);
    expect(FakePc.made).toHaveLength(2);
    expect(FakePc.made.map((p) => p.config.iceServers)).toEqual([[], []]);
    expect(sent.map((s) => [s.peer, s.kind, s.max])).toEqual([[A, 400, 15_000], [B, 400, 15_000]]);
    expect(sent[0].body).toMatchObject({ call_id: cid(1), media: 'audio', meeting: { id: MID, roster: [OWN, A, B] } });
    expect(sent[1].body).toMatchObject({ call_id: cid(2), meeting: { id: MID, roster: [OWN, A, B] } });
    expect(last()).toMatchObject({ phase: 'active', paidMsat: 30_000 });
    expect(last().legs.map((l) => l.state)).toEqual(['ringing', 'ringing']);
    // A answers and connects; B has not answered yet.
    await e.receive(sig(401, A, cid(1), { sdp: 'v=0 answer' }), OWN);
    FakePc.made[0].connect();
    expect(legOf(last(), A).state).toBe('live');
    await Promise.all([e.leave(), e.leave()]);
    // A (live) and B (rung, paid offer) each get one hangup.
    expect(sent.slice(2).map((s) => [s.peer, s.kind, s.body.reason, s.max])).toEqual([[A, 403, 'hangup', 6_000], [B, 403, 'hangup', 6_000]]);
    expect(last()).toMatchObject({ phase: 'ended', paidMsat: 42_000 });
    expect(FakePc.made.every((p) => p.closed)).toBe(true);
    expect(captures[0].getTracks()[0].stop).toHaveBeenCalled();
  });

  it('one failing leg does not stop the others: no call price, or a refused payment, is "no link" and pays nothing', async () => {
    const { e, sent, last } = engine({
      quote: async (peer) => ({ ok: true, value: peer === B ? { ...QUOTE, offer_msat: null, call_total_msat: null } : QUOTE }),
      signal: async (peer, kind, plaintext, max) => {
        sent.push({ peer, kind, body: JSON.parse(plaintext), max });
        return peer === C
          ? { ok: false, error: { code: 'node', message: 'Calls go to contacts you have already paid. Nothing was paid.' } }
          : { ok: true, value: { message_id: 'm', kind, amount_msat: 10_000, total_msat: 15_000, max_routing_fee_msat: 5_000, delivered: true, accepted: true, sent_at_ms: 0 } };
      },
    });
    await e.invite([A, B, C], 'audio', SHOWN);
    expect(sent.map((s) => s.peer)).toEqual([A, C]);
    expect(last().legs.map((l) => l.state)).toEqual(['ringing', 'nolink', 'nolink']);
    expect(legOf(last(), B).error).toMatch(/does not take calls/);
    expect(legOf(last(), C).error).toMatch(/contacts you have already paid/);
    expect(last()).toMatchObject({ phase: 'active', paidMsat: 15_000 });
  });

  it('nobody reachable ends the meeting with nothing paid', async () => {
    const { e, sent, last } = engine({ quote: async () => ({ ok: true, value: { ...QUOTE, offer_msat: null, call_total_msat: null } }) });
    await e.invite([A], 'audio', SHOWN);
    expect(sent).toHaveLength(0);
    expect(last()).toMatchObject({ phase: 'ended', paidMsat: 0 });
    const alone = engine();
    await alone.e.invite([OWN], 'audio', SHOWN);
    expect(alone.last()).toMatchObject({ phase: 'ended', error: expect.stringMatching(/1 to 3 contacts/) });
    expect(alone.sent).toHaveLength(0);
  });

  it('an invite rings without paying; joining answers the host and rings the later participant', async () => {
    const { e, sent, last } = engine();
    const roster = [A, OWN, B];
    await e.receive(offer(A, cid(0xa1), roster), OWN);
    expect(last()).toMatchObject({ phase: 'invited', id: MID, roster });
    expect(legOf(last(), A)).toMatchObject({ state: 'incoming', outgoing: false });
    expect(legOf(last(), B)).toMatchObject({ state: 'waiting', outgoing: true });
    expect(sent).toHaveLength(0);
    await e.join(SHOWN);
    expect(sent.map((s) => [s.peer, s.kind, s.max])).toEqual([[A, 401, 6_000], [B, 400, 15_000]]);
    expect(sent[0].body).toEqual({ v: 1, call_id: cid(0xa1), sdp: 'v=0 answer' });
    expect(sent[1].body).toMatchObject({ meeting: { id: MID, roster } });
    expect(last().phase).toBe('active');
  });

  it('after joining, a leg from an earlier participant who joins later is answered without a click', async () => {
    const { e, sent, last } = engine();
    const roster = [A, B, OWN];
    await e.receive(offer(A, cid(0xa1), roster), OWN);
    await e.join(SHOWN);
    expect(sent.map((s) => [s.peer, s.kind])).toEqual([[A, 401]]);
    expect(legOf(last(), B).state).toBe('waiting');
    await e.receive(offer(B, cid(0xb1), roster), OWN);
    await vi.waitFor(() => expect(sent.map((s) => [s.peer, s.kind])).toEqual([[A, 401], [B, 401]]));
    expect(sent[1].body).toMatchObject({ call_id: cid(0xb1) });
  });

  it('ignores legs out of roster order, bad rosters, another meeting, a second leg per peer, and meetings while on a call', async () => {
    const { e, sent, views } = engine();
    await e.receive(offer(B, cid(1), [OWN, B]), OWN); // we are first: they may not ring us
    await e.receive(offer(A, cid(2), [A, OWN, B, C, '2'.repeat(64)]), OWN);
    await e.receive(offer(A, cid(3), [A, A, OWN]), OWN);
    await e.receive(offer(A, cid(4), [B, OWN]), OWN); // sender not in the roster
    await e.receive(sig(400, A, cid(5), { media: 'audio', sdp: 'v=0' }), OWN); // a plain 1:1 offer
    expect(views).toHaveLength(0);
    await e.receive(offer(A, cid(6), [A, OWN, B]), OWN);
    await e.receive(offer(A, cid(7), [A, OWN, B], 'e'.repeat(32)), OWN);
    await e.receive(offer(A, cid(8), [A, OWN, B]), OWN);
    expect(e.view().legs.find((l) => l.peer === A)).toMatchObject({ state: 'incoming' });
    expect(e.view().id).toBe(MID);
    expect(sent).toHaveLength(0);
    const onCall = engine({ busy: () => true });
    await onCall.e.receive(offer(A, cid(9), [A, OWN]), OWN);
    expect(onCall.views).toHaveLength(0);
  });

  it('the 1:1 engine never rings for a meeting leg, and stays quiet while a meeting holds the mic', async () => {
    const views: unknown[] = [];
    let busyNow = false;
    const calls = createCallEngine({
      quote: async () => ({ ok: true, value: QUOTE }),
      signal: async () => { throw new Error('no payment expected'); },
      getUserMedia: async () => stream(),
      peerConnection: (c) => new FakePc(c) as unknown as RTCPeerConnection,
      now: () => 0,
      onView: (v) => views.push(v),
      onStreams: () => {},
      busy: () => busyNow,
    });
    await calls.receive(offer(A, cid(1), [A, OWN]), OWN);
    expect(views).toHaveLength(0);
    busyNow = true;
    await calls.receive(sig(400, A, cid(2), { media: 'audio', sdp: 'v=0' }), OWN);
    await calls.place(A, 'audio', QUOTE);
    expect(views).toHaveLength(0);
  });

  it('declining pays one hangup per ringing leg; not joining in time pays nothing', async () => {
    const { e, sent, last } = engine();
    const roster = [A, B, OWN];
    await e.receive(offer(A, cid(0xa1), roster), OWN);
    await e.receive(offer(B, cid(0xb1), roster), OWN);
    await e.decline(SHOWN);
    expect(sent.map((s) => [s.peer, s.kind, s.body.reason])).toEqual([[A, 403, 'declined'], [B, 403, 'declined']]);
    expect(last()).toMatchObject({ phase: 'ended', error: 'Declined' });

    vi.useFakeTimers();
    const late = engine();
    await late.e.receive(offer(A, cid(0xa2), [A, OWN]), OWN);
    vi.advanceTimersByTime(RING_MS + 1);
    expect(late.last().phase).toBe('ended');
    expect(late.sent).toHaveLength(0);
  });

  it('their hangup ends only that leg; the last leg ending ends the meeting; closing the window pays nothing', async () => {
    const { e, sent, last } = engine();
    await e.invite([A, B], 'audio', SHOWN);
    await e.receive(sig(401, A, cid(1), { sdp: 'v=0 answer' }), OWN);
    await e.receive(sig(401, B, cid(2), { sdp: 'v=0 answer' }), OWN);
    FakePc.made.forEach((p) => p.connect());
    await e.receive(sig(403, A, cid(1), { reason: 'hangup' }), OWN);
    expect(last().phase).toBe('active');
    expect(last().legs.map((l) => l.state)).toEqual(['ended', 'live']);
    // A hangup for a call id that is not this leg's changes nothing.
    await e.receive(sig(403, B, cid(9), { reason: 'hangup' }), OWN);
    expect(legOf(last(), B).state).toBe('live');
    FakePc.made[1].state('failed');
    expect(last().phase).toBe('ended');
    expect(sent.filter((s) => s.kind === 403)).toHaveLength(0);

    const closing = engine();
    await closing.e.invite([A], 'audio', SHOWN);
    closing.e.endLocal();
    expect(closing.last().phase).toBe('ended');
    expect(closing.sent.map((s) => s.kind)).toEqual([400]);
  });

  it('leaving while a leg is still being placed cancels it: nothing more is sent', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { e, sent, last } = engine({ quote: async (peer) => { if (peer === B) await gate; return { ok: true, value: QUOTE }; } });
    const inviting = e.invite([A, B], 'audio', SHOWN);
    await vi.waitFor(() => expect(sent.map((s) => s.peer)).toEqual([A]));
    expect(legOf(last(), B).state).toBe('placing');
    // Media stops at once; the hangups queue behind the in-flight step.
    const leaving = e.leave();
    expect(last().phase).toBe('ended');
    release();
    await Promise.all([leaving, inviting]);
    // A's paid offer gets its hangup; B was never rung and costs nothing.
    expect(sent.map((s) => [s.peer, s.kind])).toEqual([[A, 400], [A, 403]]);
    expect(last().phase).toBe('ended');
  });
});

describe('a signal the box answers after the 30 s wait', () => {
  type Outcome = Awaited<ReturnType<MeetingDeps['signal']>>;
  const receipt = (kind: number, total: number): Outcome => ({ ok: true, value: { message_id: `m${kind}`, kind, amount_msat: total - 5_000, total_msat: total, max_routing_fee_msat: 5_000, delivered: true, accepted: true, sent_at_ms: 0 } });
  /** `slow` signals wait for the test; every other one answers at once. */
  function slowEngine(slow: (peer: string, kind: number) => boolean) {
    const waits: { peer: string; kind: number; land: (r: Outcome) => void; fail: (e: unknown) => void }[] = [];
    const sent: [string, number][] = [];
    const it = engine({ provenUnpaid: (code) => code === 'spend_refused', signal: (peer, kind) => {
      sent.push([peer, kind]);
      return slow(peer, kind) ? new Promise((land, fail) => { waits.push({ peer, kind, land, fail }); }) : Promise.resolve(receipt(kind, kind === 400 ? 15_000 : 6_000));
    } });
    return { ...it, waits, sent };
  }
  const flush = () => vi.advanceTimersByTimeAsync(0);
  const wait = () => vi.advanceTimersByTimeAsync(SIGNAL_TIMEOUT_MS + 10);
  beforeEach(() => { FakePc.made = []; vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('an offer: not known meanwhile, the next person is rung, and once it lands it is paid and the call to them goes on', async () => {
    const { e, waits, sent, last } = slowEngine((peer, kind) => peer === A && kind === 400);
    void e.invite([A, B], 'audio', SHOWN);
    await wait();
    expect(last()).toMatchObject({ phase: 'active', pendingCount: 0, unknownCount: 1, unknownMsat: 15_000, paidMsat: 15_000 });
    expect(last().legs.map((l) => l.state)).toEqual(['placing', 'ringing']);
    waits[0].land(receipt(400, 15_000)); await flush();
    expect(last()).toMatchObject({ unknownCount: 0, unknownMsat: 0, paidMsat: 30_000 });
    expect(legOf(last(), A)).toMatchObject({ state: 'ringing', error: null });
    await e.receive(sig(401, A, cid(1), { sdp: 'v=0 answer' }), OWN);
    FakePc.made[0].connect();
    expect(legOf(last(), A).state).toBe('live');
    expect(sent).toEqual([[A, 400], [B, 400]]);
    e.endLocal();
  });

  it('they answered before the box said the offer went out: they come in, and the late receipt only counts', async () => {
    const { e, waits, last } = slowEngine((peer, kind) => kind === 400);
    void e.invite([A], 'audio', SHOWN);
    await wait();
    await e.receive(sig(401, A, cid(1), { sdp: 'v=0 answer' }), OWN);
    FakePc.made[0].connect();
    expect(legOf(last(), A).state).toBe('live');
    waits[0].land(receipt(400, 15_000)); await flush();
    expect(legOf(last(), A).state).toBe('live');
    expect(last()).toMatchObject({ unknownCount: 0, paidMsat: 15_000 });
    e.endLocal();
  });

  it('an answer: they connect as usual, before or after it lands', async () => {
    const { e, waits, last } = slowEngine((_peer, kind) => kind === 401);
    await e.receive(offer(A, cid(0xa1), [A, OWN]), OWN);
    void e.join(SHOWN);
    await wait();
    expect(legOf(last(), A)).toMatchObject({ state: 'connecting', error: null });
    expect(last().unknownCount).toBe(1);
    waits[0].land(receipt(401, 6_000)); await flush();
    expect(last()).toMatchObject({ unknownCount: 0, paidMsat: 6_000 });
    FakePc.made[0].connect();
    expect(legOf(last(), A).state).toBe('live');
    e.endLocal();
  });

  it.each(['offer', 'answer'] as const)('an %s that lands after Leave is followed by its one hangup', async (which) => {
    const kind = which === 'offer' ? 400 : 401;
    const { e, waits, sent, last } = slowEngine((_peer, k) => k === kind);
    if (which === 'offer') void e.invite([A], 'audio', SHOWN);
    else { await e.receive(offer(A, cid(0xa1), [A, OWN]), OWN); void e.join(SHOWN); }
    await wait();
    await e.leave();
    expect(sent).toEqual([[A, kind]]);
    const first = which === 'offer' ? 15_000 : 6_000;
    waits[0].land(receipt(kind, first)); await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toEqual([[A, kind], [A, 403]]);
    expect(last()).toMatchObject({ phase: 'ended', pendingCount: 0, unknownCount: 0, paidMsat: first + 6_000 });
  });

  it('a late refusal that proves nothing was paid takes the count away, and the person is not there; nobody is hung up on', async () => {
    const { e, waits, sent, last } = slowEngine((peer, kind) => peer === A && kind === 400);
    void e.invite([A, B], 'audio', SHOWN);
    await wait();
    waits[0].land({ ok: false, error: { code: 'spend_refused', message: 'refused' } }); await flush();
    expect(last()).toMatchObject({ phase: 'active', unknownCount: 0, paidMsat: 15_000 });
    expect(legOf(last(), A)).toMatchObject({ state: 'nolink', error: 'refused' });
    expect(sent).toEqual([[A, 400], [B, 400]]);
    e.endLocal();
  });

  it('a late failure is caught and stays not known', async () => {
    const { e, waits, sent, last } = slowEngine((_peer, kind) => kind === 400);
    void e.invite([A], 'audio', SHOWN);
    await wait();
    await e.leave();
    waits[0].fail(new Error('gone')); await flush();
    expect(last()).toMatchObject({ unknownCount: 1, paidMsat: 0 });
    expect(sent).toEqual([[A, 400]]);
  });

  it('a hangup that lands late moves from not known to paid', async () => {
    const { e, waits, last } = slowEngine((_peer, kind) => kind === 403);
    await e.invite([A], 'audio', SHOWN);
    void e.leave();
    await wait();
    expect(last()).toMatchObject({ unknownCount: 1, unknownMsat: 6_000, paidMsat: 15_000 });
    waits[0].land(receipt(403, 6_000)); await flush();
    expect(last()).toMatchObject({ unknownCount: 0, unknownMsat: 0, paidMsat: 21_000 });
  });

  it('one that never lands holds nobody: that person ends after a ring; landing after that, they are hung up on', async () => {
    const { e, waits, sent, captures, last } = slowEngine((_peer, kind) => kind === 400);
    void e.invite([A], 'audio', SHOWN);
    await wait();
    await vi.advanceTimersByTimeAsync(RING_MS);
    expect(legOf(last(), A).state).toBe('nolink');
    expect(last().phase).toBe('ended');
    expect(captures[0].getTracks()[0].stop).toHaveBeenCalled();
    waits[0].land(receipt(400, 15_000)); await flush();
    expect(sent).toEqual([[A, 400], [A, 403]]);
  });

  it('a box that stopped, or a locked page, sends nothing after it either', async () => {
    for (const end of ['cancelSetup', 'endLocal'] as const) {
      const { e, waits, sent } = slowEngine((_peer, kind) => kind === 400);
      void e.invite([A], 'audio', SHOWN);
      await wait();
      e[end]();
      waits[0].land(receipt(400, 15_000)); await flush();
      expect(sent).toEqual([[A, 400]]);
    }
  });
});

describe('the window is closed during a meeting of three', () => {
  beforeEach(() => { FakePc.made = []; vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('ends it as Leave does: capture off at once, then one hangup to each, and nothing opens again', async () => {
    const { e, sent, captures, last } = engine();
    await e.invite([A, B], 'video', SHOWN);
    await e.receive(sig(401, A, cid(1), { sdp: 'v=0 answer' }), OWN);
    FakePc.made[0].connect();
    e.endForClose();
    // Before anything was sent or answered.
    expect(last().phase).toBe('ended');
    expect(captures[0].getTracks().every((t) => vi.mocked(t.stop).mock.calls.length > 0)).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent.filter((s) => s.kind === 403).map((s) => [s.peer, s.body.reason, s.max])).toEqual([[A, 'hangup', 6_000], [B, 'hangup', 6_000]]);
    expect(captures).toHaveLength(1);
    expect(FakePc.made).toHaveLength(2);
    e.endForClose();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent.filter((s) => s.kind === 403)).toHaveLength(2);
  });

  it('a hangup that never answers holds nothing: the microphone is off, and the other one is still told in time', async () => {
    const kinds: [string, number][] = [];
    const { e, captures, last } = engine({
      signal: async (peer, kind) => {
        kinds.push([peer, kind]);
        if (kind === 403 && peer === A) return new Promise(() => {});
        return { ok: true, value: { message_id: 'm', kind, amount_msat: 1_000, total_msat: 6_000, max_routing_fee_msat: 5_000, delivered: true, accepted: true, sent_at_ms: 0 } };
      },
    });
    await e.invite([A, B], 'audio', SHOWN);
    e.endForClose();
    expect(captures[0].getTracks()[0].stop).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SIGNAL_TIMEOUT_MS + 100);
    expect(kinds.filter(([, k]) => k === 403)).toEqual([[A, 403], [B, 403]]);
    // What did not answer is not known, never called unpaid.
    expect(last()).toMatchObject({ phase: 'ended', pendingCount: 0, unknownCount: 1 });
  });

  it('an invite that only rings is left without paying, like Ignore', async () => {
    const { e, sent, last } = engine();
    await e.receive(offer(A, cid(9), [A, OWN, B]), OWN);
    e.endForClose();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(last().phase).toBe('ended');
    expect(sent).toEqual([]);
  });
});

describe('the box stops, or another one is chosen, under a meeting', () => {
  beforeEach(() => { FakePc.made = []; });

  it('with nobody through yet it ends: capture off, nothing more sent', async () => {
    const { e, sent, captures, last } = engine();
    await e.invite([A, B], 'video', SHOWN);
    e.cancelSetup();
    expect(last().phase).toBe('ended');
    expect(captures[0].getTracks().every((t) => vi.mocked(t.stop).mock.calls.length > 0)).toBe(true);
    expect(sent.map((s) => s.kind)).toEqual([400, 400]);
  });

  it('a leg that runs goes on; one still being set up ends', async () => {
    const { e, sent, captures, last } = engine();
    await e.invite([A, B], 'audio', SHOWN);
    await e.receive(sig(401, A, cid(1), { sdp: 'v=0 answer' }), OWN);
    FakePc.made[0].connect();
    e.cancelSetup();
    expect(last().phase).toBe('active');
    expect(last().legs.map((l) => l.state)).toEqual(['live', 'nolink']);
    expect(captures[0].getTracks()[0].stop).not.toHaveBeenCalled();
    expect(sent).toHaveLength(2);
    e.endLocal();
  });

  it('an invite that still rings keeps ringing', async () => {
    const { e, last } = engine();
    await e.receive(offer(A, cid(9), [A, OWN, B]), OWN);
    e.cancelSetup();
    expect(last().phase).toBe('invited');
    e.endLocal();
  });
});

describe('meeting legs through a drop', () => {
  beforeEach(() => { FakePc.made = []; vi.useFakeTimers(); });
  afterEach(() => vi.useRealTimers());
  /** One live leg to A (offer paid, answer in, connected). */
  async function liveLeg() {
    const m = engine();
    await m.e.invite([A], 'audio', SHOWN);
    await m.e.receive(sig(401, A, cid(1), { sdp: 'v=0 answer' }), OWN);
    const pc = FakePc.made[FakePc.made.length - 1];
    pc.connect();
    expect(legOf(m.last(), A).state).toBe('live');
    return { ...m, pc };
  }

  it('a dropped leg says Reconnecting while its grace runs, is live again when it comes back, and ends after the grace when it does not', async () => {
    const { last, pc } = await liveLeg();
    pc.state('disconnected');
    expect(legOf(last(), A).state).toBe('reconnecting');
    pc.connect();
    expect(legOf(last(), A).state).toBe('live');
    pc.state('disconnected');
    await vi.advanceTimersByTimeAsync(DISCONNECT_GRACE_MS - 1);
    expect(legOf(last(), A).state).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(1);
    expect(legOf(last(), A)).toMatchObject({ state: 'ended', error: 'The connection was lost.' });
  });

  it('ICE failure ends a leg through the very same path as the aggregate failure: same leg end, reason and tally', async () => {
    const aggregate = await liveLeg();
    aggregate.pc.state('failed');
    FakePc.made = [];
    const ice = await liveLeg();
    ice.pc.ice('failed');
    const strip = (v: MeetingView) => ({ phase: v.phase, error: v.error, paidMsat: v.paidMsat, leg: legOf(v, A) });
    expect(strip(ice.last())).toEqual(strip(aggregate.last()));
    expect(legOf(ice.last(), A)).toMatchObject({ state: 'ended', error: 'The direct connection failed.' });
  });

  it('ICE and the aggregate state both reporting one drop arm the one grace once: it ends 10 s after the first', async () => {
    const { last, pc } = await liveLeg();
    pc.ice('disconnected');
    await vi.advanceTimersByTimeAsync(5000);
    pc.state('disconnected');
    await vi.advanceTimersByTimeAsync(DISCONNECT_GRACE_MS - 5000);
    expect(legOf(last(), A)).toMatchObject({ state: 'ended', error: 'The connection was lost.' });
  });
});

describe('meeting engine: the tally (pending, unknown, paid)', () => {
  beforeEach(() => { FakePc.made = []; });
  type Outcome = Awaited<ReturnType<MeetingDeps['signal']>>;
  const receipt = (kind: number, total: number): Outcome => ({ ok: true, value: { message_id: `m${kind}`, kind, amount_msat: total - 5_000, total_msat: total, max_routing_fee_msat: 5_000, delivered: true, accepted: true, sent_at_ms: 0 } });

  it('leaving while the offer is in flight ends with it pending, then counts its receipt and hangs up', async () => {
    let land!: (r: Outcome) => void;
    const kinds: number[] = [];
    const { e, last } = engine({ signal: async (_peer, kind) => { kinds.push(kind); return kind === 400 ? new Promise((resolve) => { land = resolve; }) : receipt(kind, 6_000); } });
    const inviting = e.invite([A], 'audio', SHOWN);
    await vi.waitFor(() => expect(land).toBeDefined());
    expect(last()).toMatchObject({ phase: 'active', paidMsat: 0, pendingCount: 1, pendingMsat: 15_000 });
    await e.leave();
    expect(last()).toMatchObject({ phase: 'ended', paidMsat: 0, unknownCount: 0, pendingCount: 1, pendingMsat: 15_000 });
    land(receipt(400, 15_000));
    await inviting;
    // It rings at their end now, for nobody: they are told, once.
    await vi.waitFor(() => expect(last()).toMatchObject({ phase: 'ended', paidMsat: 21_000, unknownCount: 0, pendingCount: 0, pendingMsat: 0 }));
    expect(kinds).toEqual([400, 403]);
  });

  it('leaving while the answer is in flight keeps it pending; it lands, then its hangup is paid', async () => {
    let land!: (r: Outcome) => void;
    const { e, sent, last } = engine({ signal: async (peer, kind, plaintext, max) => {
      sent.push({ peer, kind, body: JSON.parse(plaintext), max });
      if (kind === 401) return new Promise((resolve) => { land = resolve; });
      return receipt(kind, 6_000);
    } });
    await e.receive(offer(A, cid(0xa1), [A, OWN]), OWN);
    const joining = e.join(SHOWN);
    await vi.waitFor(() => expect(land).toBeDefined());
    const leaving = e.leave();
    expect(last()).toMatchObject({ phase: 'ended', paidMsat: 0, pendingCount: 1, pendingMsat: 6_000 });
    land(receipt(401, 6_000));
    await Promise.all([joining, leaving]);
    expect(sent.map((x) => x.kind)).toEqual([401, 403]);
    expect(last()).toMatchObject({ phase: 'ended', paidMsat: 12_000, pendingCount: 0, pendingMsat: 0 });
  });

  it('declining with its hangup in flight is pending, and a proven-unpaid refusal then leaves nothing paid', async () => {
    let land!: (r: Outcome) => void;
    const { e, last } = engine({ signal: () => new Promise((resolve) => { land = resolve; }), provenUnpaid: (code) => code === 'spend_refused' });
    await e.receive(offer(A, cid(0xa1), [A, OWN]), OWN);
    const declining = e.decline(SHOWN);
    await vi.waitFor(() => expect(land).toBeDefined());
    expect(last()).toMatchObject({ phase: 'ended', error: 'Declined', pendingCount: 1, pendingMsat: 6_000 });
    land({ ok: false, error: { code: 'spend_refused', message: 'refused' } });
    await declining;
    expect(last()).toMatchObject({ phase: 'ended', paidMsat: 0, unknownCount: 0, pendingCount: 0, pendingMsat: 0 });
  });

  const zeroEnded = (v: MeetingView) => v.phase === 'ended' && v.pendingCount === 0 && v.unknownCount === 0 && v.paidMsat === 0;

  it('declining: while the hangup quote never resolves, it is pending at the shown cap and never "paid nothing"', async () => {
    let quoting = false;
    const { e, views, sent, last } = engine({ quote: () => { quoting = true; return new Promise(() => {}); } });
    await e.receive(offer(A, cid(0xa1), [A, OWN]), OWN);
    void e.decline(SHOWN);
    await vi.waitFor(() => expect(quoting).toBe(true));
    expect(views.filter((v) => v.phase === 'ended').some(zeroEnded)).toBe(false);
    expect(last()).toMatchObject({ phase: 'ended', error: 'Declined', pendingCount: 1, pendingMsat: 6_000 });
    expect(sent).toHaveLength(0);
    // Close waits while it is owed.
    e.dismiss();
    expect(last().phase).toBe('ended');
  });

  it('declining: a failed hangup quote sends nothing, and the owed hangup drops to "nothing"', async () => {
    const { e, sent, last } = engine({ quote: async () => ({ ok: false, error: { code: 'node', message: 'unreachable' } }) });
    await e.receive(offer(A, cid(0xa1), [A, OWN]), OWN);
    await e.decline(SHOWN);
    expect(sent).toHaveLength(0);
    expect(last()).toMatchObject({ phase: 'ended', paidMsat: 0, unknownCount: 0, pendingCount: 0, pendingMsat: 0 });
    e.dismiss();
    expect(last().phase).toBe('idle');
  });

  it('leaving: each owed hangup is pending in the first ended view, before it is sent', async () => {
    let hangups = 0;
    const { e, views } = engine({ signal: async (_peer, kind) => {
      if (kind === 403) { hangups += 1; return new Promise(() => {}); }
      return receipt(kind, 15_000);
    } });
    await e.invite([A, B], 'audio', SHOWN);
    void e.leave();
    expect(hangups).toBe(0);
    expect(views.find((v) => v.phase === 'ended')).toMatchObject({ paidMsat: 30_000, pendingCount: 2, pendingMsat: 12_000 });
  });

  const neverNegative = (views: MeetingView[]) => views.every((v) => v.pendingCount >= 0 && v.pendingMsat >= 0);

  it('declining two legs: the first hangup quote rejects, and the second reservation is released, not stranded', async () => {
    const { e, views, sent, last } = engine({ quote: async () => { throw new Error('quote failed'); } });
    await e.receive(offer(A, cid(0xa1), [A, B, OWN]), OWN);
    await e.receive(offer(B, cid(0xb1), [A, B, OWN]), OWN);
    expect(last().legs.filter((l) => l.state === 'incoming')).toHaveLength(2);
    await expect(e.decline(SHOWN)).rejects.toThrow('quote failed');
    expect(sent).toHaveLength(0);
    expect(views.find((v) => v.phase === 'ended')).toMatchObject({ pendingCount: 2, pendingMsat: 12_000 });
    expect(last()).toMatchObject({ phase: 'ended', paidMsat: 0, unknownCount: 0, pendingCount: 0, pendingMsat: 0 });
    expect(neverNegative(views)).toBe(true);
    e.dismiss();
    expect(last().phase).toBe('idle');
  });

  it('leaving two paid legs: the first hangup rejects, it counts as unknown, and the second reservation is released', async () => {
    const { e, views, sent, last } = engine({ signal: async (peer, kind, plaintext, max) => {
      sent.push({ peer, kind, body: JSON.parse(plaintext), max });
      if (kind === 403) throw new Error('connection lost');
      return receipt(kind, 15_000);
    } });
    await e.invite([A, B], 'audio', SHOWN);
    await expect(e.leave()).rejects.toThrow('connection lost');
    // Only the first hangup was ever sent; the second never started.
    expect(sent.map((x) => [x.peer, x.kind])).toEqual([[A, 400], [B, 400], [A, 403]]);
    expect(last()).toMatchObject({ phase: 'ended', paidMsat: 30_000, unknownCount: 1, unknownMsat: 6_000, pendingCount: 0, pendingMsat: 0 });
    expect(neverNegative(views)).toBe(true);
    e.dismiss();
    expect(last().phase).toBe('idle');
  });

  it('a hangup that rejects after dispatch is unknown at its cap, and the leave still finishes', async () => {
    const { e, last } = engine({ signal: async (_peer, kind) => {
      if (kind === 403) throw new Error('connection lost');
      return receipt(kind, 15_000);
    } });
    await e.invite([A], 'audio', SHOWN);
    await e.leave().catch(() => undefined);
    expect(last()).toMatchObject({ phase: 'ended', paidMsat: 15_000, unknownCount: 1, unknownMsat: 6_000, pendingCount: 0 });
  });

  it.each([
    ['proven unpaid', { code: 'budget_exhausted' as const, message: 'used up' }, { paidMsat: 0, unknownCount: 0 }],
    ['not proven unpaid', { code: 'node' as const, message: 'connection lost' }, { paidMsat: 0, unknownCount: 1, unknownMsat: 15_000 }],
    ['paid without a receipt', { code: 'payment_settled_undelivered' as const, message: 'paid, not delivered' }, { paidMsat: 15_000, unknownCount: 0 }],
  ])('with the shell classification, a %s offer failure is counted that way', async (_name, error, tally) => {
    const { e, last } = engine({ signal: async () => ({ ok: false, error }), provenUnpaid: (code) => code === 'budget_exhausted' });
    await e.invite([A], 'audio', SHOWN);
    expect(last()).toMatchObject({ phase: 'ended', pendingCount: 0, ...tally });
  });
});

describe('meeting engine: review #81 fixes', () => {
  beforeEach(() => { FakePc.made = []; });

  it('B1: leaving while the microphone is still opening stops the stream the moment it arrives, and never keeps it', async () => {
    let give!: (s: MediaStream) => void;
    const pending = new Promise<MediaStream>((r) => { give = r; });
    const published: (MediaStream | null)[] = [];
    const { e, sent, last } = engine({ getUserMedia: () => pending, onStreams: (local) => published.push(local) });
    const inviting = e.invite([A], 'audio', SHOWN);
    await vi.waitFor(() => expect(legOf(last(), A).state).toBe('placing'));
    await e.leave();
    const s = stream();
    give(s);
    await inviting;
    expect(s.getTracks().every((t) => (t.stop as ReturnType<typeof vi.fn>).mock.calls.length === 1)).toBe(true);
    expect(published).not.toContain(s);
    expect(sent).toHaveLength(0);
    e.dismiss();
    expect(last().phase).toBe('idle');
  });

  it('B1: the same holds when joining and the window closes during capture', async () => {
    let give!: (s: MediaStream) => void;
    const { e, sent } = engine({ getUserMedia: () => new Promise<MediaStream>((r) => { give = r; }) });
    await e.receive(offer(A, cid(0xa1), [A, OWN]), OWN);
    const joining = e.join(SHOWN);
    await vi.waitFor(() => expect(give).toBeTypeOf('function'));
    e.endLocal();
    const s = stream(true);
    give(s);
    await joining;
    expect(s.getTracks().map((t) => (t.stop as ReturnType<typeof vi.fn>).mock.calls.length)).toEqual([1, 1]);
    expect(sent).toHaveLength(0);
  });

  it('B1: dismiss releases whatever capture is still held', async () => {
    const { e, captures } = engine();
    await e.invite([A], 'audio', SHOWN);
    await e.receive(sig(403, A, cid(1), { reason: 'declined' }), OWN);
    e.dismiss();
    expect(captures[0].getTracks().every((t) => (t.stop as ReturnType<typeof vi.fn>).mock.calls.length >= 1)).toBe(true);
  });

  it('B2: a leg never pays above the shown quote; a live price above it is refused with nothing paid', async () => {
    const live: Record<string, CallQuote> = {
      [A]: { ...QUOTE, offer_msat: 12_000, call_total_msat: 23_000 }, // raised since shown
      [B]: { ...QUOTE, offer_msat: 8_000, call_total_msat: 19_000 }, // lowered: pay at most the live all-in
      [C]: { ...QUOTE, offer_max_routing_fee_msat: 9_000 }, // same price, higher fee cap: the shown cap binds
    };
    const { e, sent, last } = engine({ quote: async (peer) => ({ ok: true, value: live[peer] }) });
    await e.invite([A, B, C], 'audio', SHOWN);
    expect(sent.map((s) => [s.peer, s.kind, s.max])).toEqual([[B, 400, 13_000], [C, 400, 15_000]]);
    expect(legOf(last(), A)).toMatchObject({ state: 'nolink', error: expect.stringMatching(/went up since it was shown\. Nothing was paid/) });
    // No quote shown for someone: refused too.
    const unshown = engine();
    await unshown.e.invite([A], 'audio', {});
    expect(unshown.sent).toHaveLength(0);
  });

  it('B2: join and later auto-answers pay at most the shown price; decline pays nothing above it', async () => {
    let raised = false;
    const { e, sent, last } = engine({ quote: async () => ({ ok: true, value: raised ? { ...QUOTE, signal_msat: 2_000 } : QUOTE }) });
    const roster = [A, B, OWN];
    await e.receive(offer(A, cid(0xa1), roster), OWN);
    await e.join({ [A]: QUOTE, [B]: QUOTE });
    expect(sent.map((s) => [s.peer, s.kind, s.max])).toEqual([[A, 401, 6_000]]);
    raised = true;
    await e.receive(offer(B, cid(0xb1), roster), OWN);
    await vi.waitFor(() => expect(legOf(last(), B).state).toBe('nolink'));
    expect(sent).toHaveLength(1);

    const d = engine({ quote: async () => ({ ok: true, value: { ...QUOTE, signal_msat: 2_000 } }) });
    await d.e.receive(offer(A, cid(0xa2), [A, OWN]), OWN);
    await d.e.decline({ [A]: QUOTE });
    expect(d.sent).toHaveLength(0);
    expect(d.last().phase).toBe('ended');
  });
});

describe('meeting engine: node capability gate (#138 review N1)', () => {
  beforeEach(() => { FakePc.made = []; });

  it('never rings a peer whose node does not advertise meetings: no quote, no payment, "needs update"', async () => {
    const asked: string[] = [];
    const { e, sent, last } = engine({
      canMeet: (peer) => peer !== B,
      quote: async (peer) => { asked.push(peer); return { ok: true, value: QUOTE }; },
    });
    await e.invite([A, B], 'audio', SHOWN);
    expect(sent.map((s) => [s.peer, s.kind])).toEqual([[A, 400]]);
    expect(asked).toEqual([A]);
    expect(legOf(last(), B)).toMatchObject({ state: 'nolink', error: expect.stringMatching(/needs an update for meetings\. Nothing was paid/) });
  });

  it('on join, a later participant without the advert gets no leg; the earlier legs are still answered', async () => {
    const { e, sent, last } = engine({ canMeet: (peer) => peer !== C });
    await e.receive(offer(A, cid(0xa1), [A, OWN, C]), OWN);
    await e.join(SHOWN);
    expect(sent.map((s) => [s.peer, s.kind])).toEqual([[A, 401]]);
    expect(legOf(last(), C).state).toBe('nolink');
  });
});

// ---- the shell: planner price, invite, incoming invite with a join price ----

const paired: PairingView = { state: 'paired', scopes: ['read', 'receive'], short_code: 'ABCD-EFGH', code_from_node: true, reason: null, remote: false, bootstrap: null };
const openBudget = (): BudgetView => ({
  paused: false, waiting_for_owner: false, ceiling_msat: 500_000, max_daily_msat: 100_000_000, spent_msat: 0, unsettled_msat: 0,
  preset: 'careful', presets: [{ id: 'careful', contact_msat: 50_000, room_msat: 100_000, ceiling_msat: 500_000 }],
  rows: [{ target: A, room: false, limit_msat: 50_000, spent_msat: 0 }],
  autopay: { state: 'open', open_until_ms: Date.now() + 86_400_000, ceiling_msat: 500_000, basis: 'node_grant' },
  window_ms: 600_000, node_grant: null,
});

type Reply = (args?: Record<string, unknown>) => unknown;
function stubHost(overrides: Record<string, Reply> = {}) {
  const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
  const callbacks = new Map<number, (e: unknown) => void>();
  const spend: SpendView = { state: 'locked', basis: null, open_until_ms: null, pending: null, window_ms: 600_000 };
  const REPLIES: Record<string, Reply> = {
    node_status: () => ({ ready: true, node_id: OWN, error: null }),
    trust_acknowledge: () => true,
    pairing_status: () => paired,
    node_overview: () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 2, e2ee_sessions: 2, pending_deliveries: 0,
      lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(),
      capabilities: ['call_meeting_v1'] }),
    peers_list: () => [
      { node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null, meetings: true },
      { node_id: B, addr: null, label: 'Jon', connected: true, fingerprint: null, meetings: true },
    ],
    rooms_list: () => [],
    messages_list: () => [],
    price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
    payments_overview: () => ({ balance_msat: 1_000_000, lightning_outbound_msat: 500_000, channels: [] }),
    fund_state: () => null,
    file_price: () => ({ principal_msat: 3000, max_routing_fee_msat: 5000, total_msat: 8000 }),
    spend_status: () => spend,
    budget_status: () => openBudget(),
    call_quote: () => QUOTE,
    call_signal: (args) => ({ message_id: 'sig', kind: args!.kind, amount_msat: 10_000, total_msat: 15_000, max_routing_fee_msat: 5000, delivered: true, accepted: true, sent_at_ms: Date.now() }),
    live_link: () => null,
    'plugin:event|listen': () => 1,
    'plugin:event|unlisten': () => null,
    ...overrides,
  };
  vi.stubGlobal('__TAURI_INTERNALS__', {
    transformCallback: (cb: (e: unknown) => void) => { const id = callbacks.size + 1; callbacks.set(id, cb); return id; },
    invoke: (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      const reply = REPLIES[cmd];
      if (!reply) return Promise.reject(new Error(`unexpected ${cmd}`));
      try { return Promise.resolve(reply(args)); } catch (e) { return Promise.reject(e); }
    },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  return {
    used: (cmd: string) => calls.filter((c) => c.cmd === cmd),
    emitLive: (payload: LiveEvent) => {
      const listen = calls.find((c) => c.cmd === 'plugin:event|listen');
      callbacks.get(listen!.args!.handler as number)!({ event: 'node-live', id: 1, payload });
    },
  };
}

describe('meetings in the shell', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;
  beforeEach(() => {
    FakePc.made = [];
    vi.stubGlobal('RTCPeerConnection', FakePc);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async (c: MediaStreamConstraints) => stream(!!c.video) } });
    resetContactsForTests();
    setPetname(A, 'Robin');
    setPetname(B, 'Jon');
  });
  afterEach(() => {
    dispose?.();
    dispose = undefined;
    mount?.remove();
    vi.unstubAllGlobals();
    resetContactsForTests();
  });
  const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
  const text = (sel: string) => $(sel)?.textContent ?? '';
  async function openShell() {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect([...mount.querySelectorAll('button')].some((b) => b.textContent?.includes('I understand'))).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('I understand'))!.click();
    await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
  }

  it('toggling a participant keeps keyboard focus on that checkbox (autofocus runs only when the planner opens)', async () => {
    stubHost();
    await openShell();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="meeting"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call="meeting"]')!.click();
    await vi.waitFor(() => expect($<HTMLInputElement>(`[data-meeting-pick="${B}"]`)?.disabled).toBe(false));
    await new Promise((r) => setTimeout(r, 0));
    // Opening moved focus into the planner once.
    expect(mount.querySelector('[data-meeting-panel="planning"]')!.contains(document.activeElement)).toBe(true);
    const pick = $<HTMLInputElement>(`[data-meeting-pick="${B}"]`)!;
    pick.focus();
    pick.click();
    await vi.waitFor(() => expect(text('[data-meeting-invite]')).toBe('Invite · 42 sats'));
    await new Promise((r) => setTimeout(r, 0));
    expect(document.activeElement).toBe(pick);
    pick.click();
    await vi.waitFor(() => expect(text('[data-meeting-invite]')).toBe('Invite · 21 sats'));
    await new Promise((r) => setTimeout(r, 0));
    expect(document.activeElement).toBe(pick);
    expect(document.activeElement).not.toBe($('[data-meeting-cancel]'));
  });

  it('Escape in Settings opened over the meeting planner closes Settings only; the plan and its picks stay', async () => {
    stubHost();
    await openShell();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="meeting"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call="meeting"]')!.click();
    await vi.waitFor(() => expect($<HTMLInputElement>(`[data-meeting-pick="${B}"]`)?.disabled).toBe(false));
    $<HTMLInputElement>(`[data-meeting-pick="${B}"]`)!.click();
    await vi.waitFor(() => expect(text('[data-meeting-invite]')).toBe('Invite · 42 sats'));
    // Settings on top of the planner.
    $<HTMLButtonElement>('.node-pill')!.click();
    await vi.waitFor(() => expect($('[data-settings-open]')?.getAttribute('data-settings-open')).toBe('true'));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    await vi.waitFor(() => expect($('[data-settings-open]')?.getAttribute('data-settings-open')).toBe('false'));
    expect($('[data-meeting-panel="planning"]')).not.toBeNull();
    expect($<HTMLInputElement>(`[data-meeting-pick="${B}"]`)!.checked).toBe(true);
    expect(text('[data-meeting-invite]')).toBe('Invite · 42 sats');
    // Now the planner is on top: Escape cancels it.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    await vi.waitFor(() => expect($('[data-meeting-panel="planning"]')).toBeNull());
  });

  it('plans a meeting with the price for everyone picked, then rings each invitee once with the roster', async () => {
    const host = stubHost();
    await openShell();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="meeting"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call="meeting"]')!.click();
    await vi.waitFor(() => expect(text('[data-meeting-invite]')).toBe('Invite · 21 sats'));
    expect(host.used('call_signal')).toHaveLength(0);
    $<HTMLInputElement>(`[data-meeting-pick="${B}"]`)!.click();
    await vi.waitFor(() => expect(text('[data-meeting-invite]')).toBe('Invite · 42 sats'));
    expect($('[data-meeting-invite]')!.getAttribute('aria-label')).toMatch(/up to 42 sats/);
    expect(text('[data-meeting-note]')).toMatch(/not each other’s contacts will not hear each other/);
    $<HTMLButtonElement>('[data-meeting-invite]')!.click();
    await vi.waitFor(() => expect(host.used('call_signal')).toHaveLength(2));
    const legs = host.used('call_signal').map((c) => [c.args!.peer, c.args!.kind, c.args!.max_msat, JSON.parse(c.args!.plaintext as string).meeting.roster]);
    expect(legs).toEqual([[A, 400, 15_000, [OWN, A, B]], [B, 400, 15_000, [OWN, A, B]]]);
    await vi.waitFor(() => expect($('[data-meeting-panel="active"]')).not.toBeNull());
    expect($(`[data-meeting-leg="${A}"]`)!.getAttribute('data-leg-state')).toBe('ringing');
    // Receipts carry each signal's ceiling, so the total is an upper bound; media is never claimed to be direct.
    await vi.waitFor(() => expect(text('[data-meeting-paid]')).toBe('Paid up to 30 sats for this meeting’s signals (each signal’s price plus its routing-fee cap). Media is not billed.'));
    // While in a meeting, 1:1 calls are off.
    expect($<HTMLButtonElement>('[data-call="audio"]')!.disabled).toBe(true);
    $<HTMLButtonElement>('[data-meeting-leave]')!.click();
    await vi.waitFor(() => expect($('[data-meeting-panel="ended"]')).not.toBeNull());
    await vi.waitFor(() => expect(host.used('call_signal').map((c) => c.args!.kind)).toEqual([400, 400, 403, 403]));
  });

  async function inviteRobin() {
    await openShell();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="meeting"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call="meeting"]')!.click();
    await vi.waitFor(() => expect(text('[data-meeting-invite]')).toBe('Invite · 21 sats'));
    $<HTMLButtonElement>('[data-meeting-invite]')!.click();
  }

  it('leaving while the offer is in flight says it is settling, never "paid nothing", then shows what it paid, with the hangup that tells them', async () => {
    let land!: (r: unknown) => void;
    const host = stubHost({ call_signal: (args) => ((args as { kind: number }).kind === 403
      ? { message_id: 'end', kind: 403, amount_msat: 1_000, total_msat: 6_000, max_routing_fee_msat: 5000, delivered: true, accepted: true, sent_at_ms: Date.now() }
      : new Promise((resolve) => { land = resolve; })) });
    await inviteRobin();
    await vi.waitFor(() => expect(land).toBeDefined());
    await vi.waitFor(() => expect($('[data-meeting-paid]')?.getAttribute('data-meeting-paid')).toBe('pending'));
    $<HTMLButtonElement>('[data-meeting-leave]')!.click();
    await vi.waitFor(() => expect($('[data-meeting-panel="ended"]')).not.toBeNull());
    expect(text('[data-meeting-paid]')).toBe('A payment for this meeting is still settling: up to 15 sats. The total updates when it finishes. Media is not billed.');
    expect($('[data-meeting-paid="nothing"]')).toBeNull();
    land({ message_id: 'sig', kind: 400, amount_msat: 10_000, total_msat: 15_000, max_routing_fee_msat: 5000, delivered: true, accepted: true, sent_at_ms: Date.now() });
    await vi.waitFor(() => expect($('[data-meeting-paid]')?.getAttribute('data-meeting-paid')).toBe('settled'));
    expect(text('[data-meeting-paid]')).toMatch(/^Paid up to 21 sats for this meeting’s signals/);
    expect(host.used('call_signal').map((c) => (c.args as { kind: number }).kind)).toEqual([400, 403]);
  });

  it('declining never shows "paid nothing", even for a moment, while its hangup is owed; Close waits for it', async () => {
    let hang = false;
    let land!: (r: unknown) => void;
    const host = stubHost({
      // The panel's price reads answer; from the Decline press on, the engine's hangup quote never does.
      call_quote: () => (hang ? new Promise(() => {}) : QUOTE),
      call_signal: () => new Promise((resolve) => { land = resolve; }),
    });
    await openShell();
    const seen: string[] = [];
    const watch = new MutationObserver((records) => records.forEach((r) => r.addedNodes.forEach((n) => {
      if (!(n instanceof Element)) return;
      [n, ...n.querySelectorAll('[data-meeting-paid]')].forEach((el) => { if (el.hasAttribute('data-meeting-paid')) seen.push(el.getAttribute('data-meeting-paid')!); });
    })));
    watch.observe(mount, { subtree: true, childList: true, attributes: true, characterData: true });
    host.emitLive({ type: 'message', room_id: null, message: offer(A, cid(0xa1), [A, OWN]) });
    await vi.waitFor(() => expect(text('[data-meeting-decline]')).toBe('Decline · up to 6 sats'));
    hang = true;
    $<HTMLButtonElement>('[data-meeting-decline]')!.click();
    await vi.waitFor(() => expect($('[data-meeting-panel="ended"]')).not.toBeNull());
    expect(text('[data-meeting-paid]')).toBe('A payment for this meeting is still settling: up to 6 sats. The total updates when it finishes. Media is not billed.');
    expect($<HTMLButtonElement>('[data-meeting-dismiss]')!.disabled).toBe(true);
    expect(land).toBeUndefined();
    watch.disconnect();
    expect(seen).toContain('pending');
    expect(seen).not.toContain('nothing');
  });

  it('a refused offer ends the meeting with "This meeting paid nothing."; a lost one is "not known yet"', async () => {
    stubHost({ call_signal: () => { throw { code: 'spend_refused', message: 'token lacks required scope: spend' }; } });
    await inviteRobin();
    await vi.waitFor(() => expect($('[data-meeting-panel="ended"]')).not.toBeNull());
    expect($('[data-meeting-paid]')!.getAttribute('data-meeting-paid')).toBe('nothing');
    expect(text('[data-meeting-paid]')).toBe('This meeting paid nothing.');
    dispose?.(); dispose = undefined; mount.remove();

    stubHost({ call_signal: () => { throw 'connection lost'; } });
    await inviteRobin();
    await vi.waitFor(() => expect($('[data-meeting-paid]')?.getAttribute('data-meeting-paid')).toBe('unknown'));
    expect(text('[data-meeting-paid]')).toBe('No payment for this meeting is confirmed. One signal’s result is not known yet (up to 15 sats in all if it went through): check pending result. Media is not billed.');
  });

  it('a dropped leg reads "Reconnecting…" on its tile, and "Live" again when it comes back', async () => {
    const host = stubHost();
    await openShell();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="meeting"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call="meeting"]')!.click();
    await vi.waitFor(() => expect(text('[data-meeting-invite]')).toBe('Invite · 21 sats'));
    $<HTMLButtonElement>('[data-meeting-invite]')!.click();
    await vi.waitFor(() => expect(host.used('call_signal')).toHaveLength(1));
    const callId = JSON.parse(host.used('call_signal')[0].args!.plaintext as string).call_id as string;
    host.emitLive({ type: 'message', room_id: null, message: sig(401, A, callId, { sdp: 'v=0 answer' }) });
    await vi.waitFor(() => expect($(`[data-meeting-leg="${A}"]`)?.getAttribute('data-leg-state')).toBe('connecting'));
    const pc = FakePc.made[0];
    pc.connect();
    await vi.waitFor(() => expect($(`[data-meeting-leg="${A}"]`)?.getAttribute('data-leg-state')).toBe('live'));
    pc.state('disconnected');
    await vi.waitFor(() => expect($(`[data-meeting-leg="${A}"]`)?.getAttribute('data-leg-state')).toBe('reconnecting'));
    expect(text(`[data-meeting-leg="${A}"] .hint`)).toBe('Reconnecting…');
    pc.connect();
    await vi.waitFor(() => expect(text(`[data-meeting-leg="${A}"] .hint`)).toBe('Live'));
    $<HTMLButtonElement>('[data-meeting-leave]')!.click();
  });

  it('meeting legs use the same STUN as 1:1 calls: your own node by default', async () => {
    const own = 'stun:mynode.example.org:3478';
    stubHost({ node_overview: () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 2, e2ee_sessions: 2, pending_deliveries: 0,
      lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(),
      capabilities: ['call_meeting_v1'], stun_source: 'own', stun_port: 3478, stun_url: own }) });
    await openShell();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="meeting"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call="meeting"]')!.click();
    await vi.waitFor(() => expect(text('[data-meeting-invite]')).toBe('Invite · 21 sats'));
    $<HTMLInputElement>(`[data-meeting-pick="${B}"]`)!.click();
    await vi.waitFor(() => expect(text('[data-meeting-invite]')).toBe('Invite · 42 sats'));
    $<HTMLButtonElement>('[data-meeting-invite]')!.click();
    await vi.waitFor(() => expect(FakePc.made).toHaveLength(2));
    expect(FakePc.made.map((p) => p.config.iceServers)).toEqual([[{ urls: own }], [{ urls: own }]]);
  });

  it('disables a priced incoming meeting during a connection cooldown', async () => {
    let retry: number | null = null;
    const host = stubHost({ node_status: () => ({ ready: true, node_id: OWN, error: null, retry_after_secs: retry }) });
    await openShell();
    host.emitLive({ type: 'message', room_id: null, message: offer(A, cid(0xa1), [A, OWN, B]) });
    await vi.waitFor(() => expect(text('[data-meeting-join]')).toBe('Join · 33 sats'));
    retry = 42;
    await vi.waitFor(() => expect(text('.node-pill')).toContain('Not connected'), { timeout: 2500 });
    expect(text('.node-pill')).not.toMatch(/\d/);
    expect($<HTMLButtonElement>('[data-meeting-join]')!.disabled).toBe(true);
    expect($<HTMLButtonElement>('[data-meeting-decline]')!.disabled).toBe(true);
    expect(host.used('call_signal')).toHaveLength(0);
  });

  it('an invite shows who is in it and the join price; joining answers the host and rings the later one', async () => {
    const host = stubHost();
    await openShell();
    host.emitLive({ type: 'message', room_id: null, message: offer(A, cid(0xa1), [A, OWN, B]) });
    await vi.waitFor(() => expect($('[data-meeting-panel="invited"]')).not.toBeNull());
    // No 1:1 ring card for a meeting leg.
    expect($('[data-call-panel]')).toBeNull();
    expect(text('[data-meeting-panel="invited"] .who')).toBe('Robin invites you, with Jon');
    // Answer + hangup to Robin (2 x 6), a call to Jon (21).
    await vi.waitFor(() => expect(text('[data-meeting-join]')).toBe('Join · 33 sats'));
    expect(host.used('call_signal')).toHaveLength(0);
    $<HTMLButtonElement>('[data-meeting-join]')!.click();
    await vi.waitFor(() => expect(host.used('call_signal')).toHaveLength(2));
    expect(host.used('call_signal').map((c) => [c.args!.peer, c.args!.kind])).toEqual([[A, 401], [B, 400]]);
    expect(host.used('call_signal')[0].args!.max_msat).toBe(6_000);
  });
  it('B2: prices are read afresh when the planner opens, and a price raised after it was shown is refused with nothing paid', async () => {
    let offerMsat = 10_000;
    const host = stubHost({ call_quote: () => ({ ...QUOTE, offer_msat: offerMsat, call_total_msat: offerMsat + 11_000 }) });
    await openShell();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="meeting"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call="meeting"]')!.click();
    await vi.waitFor(() => expect(text('[data-meeting-invite]')).toBe('Invite · 21 sats'));
    $<HTMLButtonElement>('[data-meeting-cancel]')!.click();
    offerMsat = 20_000;
    $<HTMLButtonElement>('[data-call="meeting"]')!.click();
    await vi.waitFor(() => expect(text('[data-meeting-invite]')).toBe('Invite · 31 sats'));
    // Raised again after it was shown: the leg is refused before paying.
    offerMsat = 30_000;
    $<HTMLButtonElement>('[data-meeting-invite]')!.click();
    await vi.waitFor(() => expect($(`[data-meeting-leg="${A}"]`)?.textContent ?? '').toMatch(/went up since it was shown/));
    expect(host.used('call_signal')).toHaveLength(0);
  });

  it('N2/N3: video invite is labelled with its price; contacts without a call price are greyed out up front', async () => {
    stubHost({ call_quote: (args) => (args!.peer === B ? { ...QUOTE, offer_msat: null, offer_max_routing_fee_msat: 0, call_total_msat: null } : QUOTE) });
    await openShell();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="meeting"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call="meeting"]')!.click();
    await vi.waitFor(() => expect(text(`[data-meeting-pick-note="${B}"]`)).toMatch(/does not take calls/));
    expect($<HTMLInputElement>(`[data-meeting-pick="${B}"]`)!.disabled).toBe(true);
    expect($<HTMLInputElement>(`[data-meeting-pick="${A}"]`)!.disabled).toBe(false);
    expect(text('[data-meeting-invite-video]')).toBe('Video invite · 21 sats');
    expect($('[data-meeting-invite-video]')!.getAttribute('aria-label')).toBe('Video invite, up to 21 sats');
  });

  it('N1: Decline shows what it costs, and says ignoring is free', async () => {
    const host = stubHost();
    await openShell();
    host.emitLive({ type: 'message', room_id: null, message: offer(A, cid(0xa1), [A, OWN, B]) });
    await vi.waitFor(() => expect(text('[data-meeting-decline]')).toBe('Decline · up to 6 sats'));
    expect($('[data-meeting-decline]')!.getAttribute('aria-label')).toBe('Decline, up to 6 sats');
    expect(text('[data-meeting-ignore]')).toMatch(/nothing is paid/);
    $<HTMLButtonElement>('[data-meeting-decline]')!.click();
    await vi.waitFor(() => expect(host.used('call_signal')).toHaveLength(1));
    expect(host.used('call_signal')[0].args).toMatchObject({ peer: A, kind: 403, max_msat: 6_000 });
  });
  it('#138 N1: contacts whose node lacks the meeting advert show "needs update" (or "not connected") and are never rung', async () => {
    const C_ID = 'c'.repeat(64);
    const host = stubHost({
      peers_list: () => [
        { node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null, meetings: true },
        { node_id: B, addr: null, label: 'Jon', connected: true, fingerprint: null, meetings: false },
        { node_id: C_ID, addr: null, label: 'Lee', connected: false, fingerprint: null, meetings: false },
      ],
    });
    await openShell();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="meeting"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call="meeting"]')!.click();
    await vi.waitFor(() => expect(text('[data-meeting-invite]')).toBe('Invite · 21 sats'));
    expect(text(`[data-meeting-pick-note="${B}"]`)).toMatch(/needs update/);
    expect(text(`[data-meeting-pick-note="${C_ID}"]`)).toMatch(/not connected/);
    expect($<HTMLInputElement>(`[data-meeting-pick="${B}"]`)!.disabled).toBe(true);
    expect($<HTMLInputElement>(`[data-meeting-pick="${C_ID}"]`)!.disabled).toBe(true);
    $<HTMLButtonElement>('[data-meeting-invite]')!.click();
    await vi.waitFor(() => expect(host.used('call_signal')).toHaveLength(1));
    expect(host.used('call_signal').map((c) => c.args!.peer)).toEqual([A]);
  });

  it('#138 N1: a contact without the advert is not pre-picked, and nothing can be invited', async () => {
    const host = stubHost({ peers_list: () => [{ node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null, meetings: false }] });
    await openShell();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="meeting"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call="meeting"]')!.click();
    await vi.waitFor(() => expect(text(`[data-meeting-pick-note="${A}"]`)).toMatch(/needs update/));
    expect($<HTMLInputElement>(`[data-meeting-pick="${A}"]`)!.checked).toBe(false);
    expect($<HTMLButtonElement>('[data-meeting-invite]')!.disabled).toBe(true);
    expect(host.used('call_signal')).toHaveLength(0);
  });

  it('#138 N1: our own node without the advert cannot hold meetings', async () => {
    const host = stubHost({
      node_overview: () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 2, e2ee_sessions: 2, pending_deliveries: 0,
        lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), capabilities: [] }),
    });
    await openShell();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call="meeting"]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-call="meeting"]')!.click();
    await vi.waitFor(() => expect($('[data-meeting-node-update]')).not.toBeNull());
    expect($<HTMLInputElement>(`[data-meeting-pick="${A}"]`)!.disabled).toBe(true);
    expect($<HTMLButtonElement>('[data-meeting-invite]')!.disabled).toBe(true);
    expect(host.used('call_signal')).toHaveLength(0);
  });

  it('#138 N1: joining never rings a later participant whose node lacks the advert', async () => {
    const host = stubHost({
      peers_list: () => [
        { node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null, meetings: true },
        { node_id: B, addr: null, label: 'Jon', connected: true, fingerprint: null, meetings: false },
      ],
    });
    await openShell();
    host.emitLive({ type: 'message', room_id: null, message: offer(A, cid(0xa1), [A, OWN, B]) });
    await vi.waitFor(() => expect(text('[data-meeting-join]')).toMatch(/^Join · /));
    $<HTMLButtonElement>('[data-meeting-join]')!.click();
    await vi.waitFor(() => expect($(`[data-meeting-leg="${B}"]`)?.getAttribute('data-leg-state')).toBe('nolink'));
    expect(host.used('call_signal').map((c) => [c.args!.peer, c.args!.kind])).toEqual([[A, 401]]);
  });
});

