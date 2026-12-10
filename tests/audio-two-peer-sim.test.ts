// Two simulated peers on one call, in one process and fully deterministic:
// the real capture worklet, the real call audio engine on both sides (HELLOs,
// codec choice, mu-law resampling, decode), a model of the sender host
// (`seq` taken when the socket writes, HELLOs included), a seeded network
// model (jitter, loss, reordering) and a sender clock running off the
// receiver's by a set ppm, then the real playout worklet with its jitter
// buffer. The output is checked sample by sample for steps a steady tone
// cannot make.
//
// Node has no WebCodecs, so the "opus" rows use a stand-in codec that carries
// the PCM unchanged and echoes the chunk timestamp, as the WebCodecs spec
// says a decoder does. They test everything around the codec, not Opus.
//
// `AUDIO_SIM_TABLE=<file>` appends the full table of conditions to that file.
import { appendFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCallAudio, type CallAudio } from '../src/control/callAudio';
import {
  CAPTURE_PROCESSOR,
  PLAYOUT_PROCESSOR,
  type CaptureMessage,
  type PlayoutMessage,
  type PlayoutReport,
} from '../src/control/callAudioShared';
import { PAYLOAD_HELLO, encodeFrame } from '../src/control/mediaFrame';
import type { JitterStats } from '../src/control/jitterBuffer';

const RATE = 48_000;
const QUANTUM = 128;
const AMPLITUDE = 0.5;
// Not a multiple of 50 Hz: a splice of two frames cannot land in phase.
const TONE = 437.3;
const CLEAN_STEP = (AMPLITUDE * 2 * Math.PI * TONE) / RATE;
/** A click: a step between samples over three times the clean tone's largest. */
const CLICK = 3 * CLEAN_STEP;
/** One way, host socket to host socket. */
const BASE_LATENCY_MS = 40;

type Port<In, Out> = { onmessage: ((event: { data: In }) => void) | null; postMessage: (message: Out, transfer?: Transferable[]) => void };
type Processor<In, Out> = { port: Port<In, Out>; process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean };
type Capture = Processor<never, CaptureMessage>;
type Playout = Processor<PlayoutMessage, PlayoutReport>;

let CaptureProcessor: new () => Capture;
let PlayoutProcessor: new () => Playout;

// ---- A stand-in for WebCodecs: PCM in, the same PCM out, timestamps echoed.
class FakeAudioData {
  readonly format: string;
  readonly sampleRate: number;
  readonly numberOfFrames: number;
  readonly numberOfChannels: number;
  readonly timestamp: number;
  readonly data: Float32Array;
  constructor(init: { format: string; sampleRate: number; numberOfFrames: number; numberOfChannels: number; timestamp: number; data: Float32Array }) {
    this.format = init.format;
    this.sampleRate = init.sampleRate;
    this.numberOfFrames = init.numberOfFrames;
    this.numberOfChannels = init.numberOfChannels;
    this.timestamp = init.timestamp;
    this.data = new Float32Array(init.data);
  }
  copyTo(dest: Float32Array) { dest.set(this.data.subarray(0, dest.length)); }
  close() {}
}
class FakeEncodedAudioChunk {
  readonly type: string;
  readonly timestamp: number;
  readonly data: Uint8Array;
  constructor(init: { type: string; timestamp: number; data: Uint8Array }) {
    this.type = init.type;
    this.timestamp = init.timestamp;
    this.data = new Uint8Array(init.data);
  }
}
class FakeAudioEncoder {
  state = 'unconfigured';
  constructor(private readonly init: { output: (chunk: { byteLength: number; copyTo: (b: Uint8Array) => void }) => void }) {}
  static async isConfigSupported() { return { supported: true }; }
  configure() { this.state = 'configured'; }
  encode(data: FakeAudioData) {
    const bytes = new Uint8Array(data.data.buffer.slice(0));
    this.init.output({ byteLength: bytes.length, copyTo: (b) => b.set(bytes) });
  }
  close() { this.state = 'closed'; }
}
class FakeAudioDecoder {
  state = 'unconfigured';
  constructor(private readonly init: { output: (audio: FakeAudioData) => void }) {}
  static async isConfigSupported() { return { supported: true }; }
  configure() { this.state = 'configured'; }
  decode(chunk: FakeEncodedAudioChunk) {
    const pcm = new Float32Array(chunk.data.buffer.slice(chunk.data.byteOffset, chunk.data.byteOffset + chunk.data.byteLength));
    this.init.output(new FakeAudioData({ format: 'f32', sampleRate: RATE, numberOfFrames: pcm.length, numberOfChannels: 1, timestamp: chunk.timestamp, data: pcm }));
  }
  close() { this.state = 'closed'; }
}

// ---- Graph nodes for the engine: only the worklet ports matter here.
class FakeNode {
  port: { postMessage: (message: PlayoutMessage) => void; onmessage: ((event: { data: CaptureMessage }) => void) | null } = { postMessage: () => {}, onmessage: null };
  gain = { value: 1 };
  onprocessorerror: (() => void) | null = null;
  connect<T>(next: T) { return next; }
  disconnect() {}
}
let made: { name: string; node: FakeNode }[] = [];
class FakeWorkletNode extends FakeNode {
  constructor(_ctx: unknown, name: string) { super(); made.push({ name, node: this }); }
}
const context = (rate = RATE) => ({
  sampleRate: rate,
  currentTime: 0,
  destination: new FakeNode(),
  audioWorklet: { addModule: async () => {} },
  resume: async () => {},
  close: async () => {},
  createMediaStreamSource: () => new FakeNode(),
  createGain: () => new FakeNode(),
}) as unknown as AudioContext;
const stream = () => ({ getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] }) as unknown as MediaStream;

beforeAll(async () => {
  const registered = new Map<string, new () => unknown>();
  vi.stubGlobal('sampleRate', RATE);
  vi.stubGlobal('AudioWorkletProcessor', class { port = { onmessage: null, postMessage() {} }; });
  vi.stubGlobal('registerProcessor', (name: string, processor: new () => unknown) => registered.set(name, processor));
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
  await import('../src/control/callAudioWorklet');
  CaptureProcessor = registered.get(CAPTURE_PROCESSOR) as new () => Capture;
  PlayoutProcessor = registered.get(PLAYOUT_PROCESSOR) as new () => Playout;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.stubGlobal('sampleRate', RATE);
  vi.stubGlobal('AudioWorkletProcessor', class { port = { onmessage: null, postMessage() {} }; });
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
});
afterAll(() => vi.unstubAllGlobals());

/** Seeded PRNG (mulberry32): the same condition always gives the same run. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Condition = {
  name: string;
  codec: 'opus' | 'mulaw';
  seconds: number;
  /** Mean of an exponential extra delay per frame, in ms. */
  jitterMs?: number;
  /** Share of frames lost after they took a `seq` (a node drop). */
  loss?: number;
  /** false: frames may overtake each other (not TCP); default true keeps order. */
  ordered?: boolean;
  /** Sender clock against the receiver's, in ppm. */
  driftPpm?: number;
  /** The peer's HELLOs never reach the sender, so it keeps repeating its own every second. */
  peerHelloLost?: boolean;
  /** The sender's media session reopens every this many ms (it says HELLO again each time). */
  reopenEveryMs?: number;
  seed?: number;
  /** Judge the output from this many ms in (default 500: after the first prebuffer). */
  settleMs?: number;
  /** The sender's audio context rate (default 48 kHz): a device that would not run at 48 kHz. */
  senderRate?: number;
  /** The receiver's audio context rate (default 48 kHz). */
  receiverRate?: number;
  /** Share of sends the sender host loses before its queue (a send given up as out of order). */
  hostSkip?: number;
  /** The sender host's socket write blocks for this many ms... */
  stallMs?: number;
  /** ...once every this many ms, while its queue (`HOST_QUEUE` frames) drops the oldest. */
  stallEveryMs?: number;
};

/** The host's uplink queue: drop-oldest past this many frames. */
const HOST_QUEUE = 50;
/**
 * Whether the sender host's `seq` counts frames it dropped before the write
 * (the host's behaviour under test; the simulation models the host).
 */
let hostSeqCountsDrops = true;
export const setHostSeqCountsDrops = (on: boolean) => { hostSeqCountsDrops = on; };

export type Outcome = {
  name: string;
  clicksPerMin: number;
  dropoutsPerMin: number;
  maxStep: number;
  helloSent: number;
  stats: JitterStats;
  minutes: number;
  hostDropped: number;
};

async function engine(codec: 'opus' | 'mulaw', send: (payload: Uint8Array) => void, rate = RATE) {
  const before = made.length;
  const audio: CallAudio = createCallAudio({ stream: stream(), transport: { send }, audioContext: () => context(rate), workletUrl: 'worklet.js', opus: codec === 'opus' });
  await audio.ready;
  const nodes = made.slice(before);
  return { audio, capture: nodes.find((m) => m.name === CAPTURE_PROCESSOR)!.node, playout: nodes.find((m) => m.name === PLAYOUT_PROCESSOR)!.node };
}

export async function runCall(c: Condition): Promise<Outcome> {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  if (c.codec === 'opus') {
    vi.stubGlobal('AudioEncoder', FakeAudioEncoder);
    vi.stubGlobal('AudioDecoder', FakeAudioDecoder);
    vi.stubGlobal('AudioData', FakeAudioData);
    vi.stubGlobal('EncodedAudioChunk', FakeEncodedAudioChunk);
  }
  const random = prng(c.seed ?? 1);
  const jitter = () => (c.jitterMs ? -Math.log(1 - random()) * c.jitterMs : 0);
  const txRate = c.senderRate ?? RATE;
  const rxRate = c.receiverRate ?? RATE;
  // The worklets read the global `sampleRate` of their own context when built.
  vi.stubGlobal('sampleRate', txRate);
  const capture = new CaptureProcessor();
  vi.stubGlobal('sampleRate', rxRate);
  const playout = new PlayoutProcessor();
  const cleanStep = (AMPLITUDE * 2 * Math.PI * TONE) / rxRate;
  const click = 3 * cleanStep;
  let stats: JitterStats | undefined;
  playout.port.postMessage = (report) => { stats = report.stats; };

  let now = 0;
  // A -> B: the sender host numbers every payload at the socket write, HELLOs too.
  let seqA = 0;
  let lastArrival = 0;
  let helloSent = 0;
  const toB: { at: number; bytes: Uint8Array }[] = [];
  const toA: { at: number; bytes: Uint8Array }[] = [];
  // The sender host: sends wait in a drop-oldest queue; each carries how many
  // frames went missing right before it (lost before the queue, or dropped from it).
  const hostQueue: { payload: Uint8Array; gap: number }[] = [];
  let pendingGap = 0;
  let hostDropped = 0;
  const stalled = () => !!c.stallMs && !!c.stallEveryMs && now % c.stallEveryMs >= c.stallEveryMs - c.stallMs;
  const write = () => {
    if (stalled()) return;
    while (hostQueue.length) {
      const { payload, gap } = hostQueue.shift()!;
      if (hostSeqCountsDrops) seqA += gap;
      const seq = seqA++;
      if (random() < (c.loss ?? 0)) continue;
      let at = now + BASE_LATENCY_MS + jitter();
      if (c.ordered !== false) at = Math.max(at, lastArrival);
      lastArrival = Math.max(lastArrival, at);
      toB.push({ at, bytes: encodeFrame(seq, payload) });
    }
  };
  const a = await engine(c.codec, (payload) => {
    if (payload[0] === PAYLOAD_HELLO) helloSent++;
    if (c.hostSkip && random() < c.hostSkip) { pendingGap++; hostDropped++; return; }
    hostQueue.push({ payload, gap: pendingGap });
    pendingGap = 0;
    if (hostQueue.length > HOST_QUEUE) { const old = hostQueue.shift()!; hostQueue[0].gap += old.gap + 1; hostDropped++; }
    write();
  }, txRate);
  // B -> A: only HELLOs (B's microphone is not fed), on an ideal path.
  let seqB = 0;
  const b = await engine(c.codec, (payload) => {
    const seq = seqB++;
    if (!c.peerHelloLost) toA.push({ at: now + BASE_LATENCY_MS, bytes: encodeFrame(seq, payload) });
  }, rxRate);
  b.playout.port.postMessage = (message) => playout.port.onmessage!({ data: message });
  capture.port.postMessage = (message) => a.capture.port.onmessage!({ data: message });

  const senderRate = txRate * (1 + (c.driftPpm ?? 0) / 1e6);
  let senderSample = 0;
  let timerMs = 0;
  let nextReopen = c.reopenEveryMs ?? Infinity;
  const output = new Float32Array(QUANTUM);
  const total = c.seconds * rxRate;
  const settle = Math.round(((c.settleMs ?? 500) * rxRate) / 1000 / QUANTUM) * QUANTUM;
  let previous = 0;
  let clicks = 0;
  let lastClick = -Infinity;
  let maxStep = 0;
  let quiet = 0;
  let dropouts = 0;
  let sounding = false;
  for (let k = 0; k < total; k += QUANTUM) {
    now = (k * 1000) / rxRate;
    // The sender's microphone, on the sender's clock.
    while ((senderSample * 1000) / senderRate <= now) {
      const input = new Float32Array(QUANTUM);
      for (let i = 0; i < QUANTUM; i++) input[i] = AMPLITUDE * Math.sin((2 * Math.PI * TONE * (senderSample + i)) / txRate);
      capture.process([[input]], [[new Float32Array(QUANTUM)]]);
      senderSample += QUANTUM;
    }
    if (now >= nextReopen) { a.audio.hello?.(); nextReopen += c.reopenEveryMs!; }
    write();
    // Deliveries due by now, in arrival order.
    toB.sort((x, y) => x.at - y.at);
    while (toB.length && toB[0].at <= now) b.audio.feed(toB.shift()!.bytes);
    while (toA.length && toA[0].at <= now) a.audio.feed(toA.shift()!.bytes);
    // Engine timers (HELLO repeats) run on the same clock.
    const due = Math.floor(now);
    if (due > timerMs) { vi.advanceTimersByTime(due - timerMs); timerMs = due; }
    playout.process([], [[output]]);
    if (k < settle) { previous = output[QUANTUM - 1]; continue; }
    let energy = 0;
    for (let i = 0; i < QUANTUM; i++) {
      const step = Math.abs(output[i] - previous);
      if (step > maxStep) maxStep = step;
      // Steps closer than 5 ms count as one click.
      if (step > click) { if (k + i - lastClick > rxRate * 0.005) clicks++; lastClick = k + i; }
      previous = output[i];
      energy += output[i] * output[i];
    }
    // A dropout: two or more quiet quanta, then sound again.
    if (Math.sqrt(energy / QUANTUM) > 0.2) { if (sounding && quiet >= 2) dropouts++; sounding = true; quiet = 0; } else if (sounding) quiet++;
  }
  playout.port.onmessage!({ data: { type: 'stats' } });
  await a.audio.close();
  await b.audio.close();
  vi.stubGlobal('sampleRate', RATE);
  const minutes = (total - settle) / rxRate / 60;
  return { name: c.name, clicksPerMin: clicks / minutes, dropoutsPerMin: dropouts / minutes, maxStep, helloSent, stats: stats!, minutes, hostDropped };
}

const conditions = (codec: 'opus' | 'mulaw'): Condition[] => [
  { name: 'ideal', codec, seconds: 60 },
  { name: 'ideal, judged from the first sample (codec switch)', codec, seconds: 10, settleMs: 0 },
  { name: 'jitter 20 ms (TCP order)', codec, seconds: 60, jitterMs: 20 },
  { name: 'jitter 60 ms (TCP order)', codec, seconds: 60, jitterMs: 60 },
  { name: 'loss 1%', codec, seconds: 60, loss: 0.01 },
  { name: 'loss 5%', codec, seconds: 60, loss: 0.05 },
  { name: 'reorder: jitter 20 ms, no order', codec, seconds: 60, jitterMs: 20, ordered: false },
  { name: 'drift +100 ppm, 10 min', codec, seconds: 600, driftPpm: 100 },
  { name: 'drift -100 ppm, 10 min', codec, seconds: 600, driftPpm: -100 },
  { name: 'peer HELLO lost (repeat 1/s)', codec, seconds: 60, peerHelloLost: true },
  { name: 'session reopens every 10 s', codec, seconds: 60, reopenEveryMs: 10_000 },
  { name: 'all: jitter 20, loss 1%, +100 ppm, HELLO 1/s', codec, seconds: 120, jitterMs: 20, loss: 0.01, driftPpm: 100, peerHelloLost: true },
];

const row = (o: Outcome) => [o.name, o.clicksPerMin.toFixed(1), o.dropoutsPerMin.toFixed(1), o.maxStep.toFixed(3), o.helloSent, o.stats.underruns, o.stats.lost, o.stats.late, o.stats.skipped, o.stats.target].join(' | ');

// Harsher conditions, each alone and then together. Opus needs a 48 kHz
// context, so a 44.1 kHz side makes both directions mu-law.
const harsh = (codec: 'opus' | 'mulaw'): Condition[] => [
  { name: 'ideal', codec, seconds: 60 },
  { name: 'jitter 20 ms', codec, seconds: 120, jitterMs: 20 },
  { name: 'jitter 40 ms', codec, seconds: 120, jitterMs: 40 },
  { name: 'jitter 80 ms', codec, seconds: 120, jitterMs: 80 },
  { name: 'loss 1%', codec, seconds: 120, loss: 0.01 },
  { name: 'loss 3%', codec, seconds: 120, loss: 0.03 },
  { name: 'loss 5%', codec, seconds: 120, loss: 0.05 },
  { name: 'drift +200 ppm, 10 min', codec, seconds: 600, driftPpm: 200 },
  { name: 'drift -200 ppm, 10 min', codec, seconds: 600, driftPpm: -200 },
  { name: 'rates 48 -> 44.1 kHz', codec, seconds: 60, receiverRate: 44_100 },
  { name: 'rates 44.1 -> 48 kHz', codec, seconds: 60, senderRate: 44_100 },
  { name: 'rates 44.1 -> 44.1 kHz', codec, seconds: 60, senderRate: 44_100, receiverRate: 44_100 },
  { name: 'reorder: jitter 20 ms, no order', codec, seconds: 120, jitterMs: 20, ordered: false },
  { name: 'reorder: jitter 80 ms, no order', codec, seconds: 120, jitterMs: 80, ordered: false },
  { name: 'sender host skips 1% of sends', codec, seconds: 120, hostSkip: 0.01 },
  { name: 'sender socket stalls 1.5 s every 30 s', codec, seconds: 300, stallMs: 1_500, stallEveryMs: 30_000 },
  { name: 'mix: jitter 40, loss 3%, -200 ppm, 48 -> 44.1', codec, seconds: 300, jitterMs: 40, loss: 0.03, driftPpm: -200, receiverRate: 44_100 },
  { name: 'mix: jitter 80, loss 5%, +200 ppm', codec, seconds: 300, jitterMs: 80, loss: 0.05, driftPpm: 200 },
];

const perMin = (n: number, o: Outcome) => (n / o.minutes).toFixed(1);
const harshRow = (o: Outcome) => [o.name, o.clicksPerMin.toFixed(1), o.dropoutsPerMin.toFixed(1), perMin(o.stats.underruns, o), perMin(o.stats.skipped, o), perMin(o.stats.lost, o), perMin(o.stats.late, o), perMin(o.hostDropped, o), o.maxStep.toFixed(3), o.stats.target].join(' | ');

// Each case runs 20–60 s of audio through two real call engines and both worklets under fake timers:
// up to a quarter second alone, past the 5 s default on a loaded machine. Nothing reads the wall clock.
describe('two-peer call audio simulation', { timeout: 30_000 }, () => {
  it.each(['opus', 'mulaw'] as const)('prints the harsh table for %s when asked', async (codec) => {
    const out = process.env.AUDIO_SIM_HARSH;
    if (!out) return;
    setHostSeqCountsDrops(process.env.AUDIO_SIM_HOST_GAP !== '0');
    const lines = ['condition | clicks/min | dropouts/min | underrun pulls/min | overrun skips/min | lost/min | late/min | host drops/min | max step | target'];
    for (const c of harsh(codec)) lines.push(harshRow(await runCall(c)));
    appendFileSync(out, `\n[${codec}] host seq counts its drops: ${hostSeqCountsDrops ? 'yes' : 'no'}; click > 3x clean step (0.086 at 48 kHz, 0.093 at 44.1 kHz)\n${lines.join('\n')}\n`);
  }, 1_800_000);

  it.each(['opus', 'mulaw'] as const)('prints the table for %s when asked', async (codec) => {
    const out = process.env.AUDIO_SIM_TABLE;
    if (!out) return;
    const lines = ['condition | clicks/min | dropouts/min | max step | HELLOs sent | underruns | lost | late | skipped | target'];
    for (const c of conditions(codec)) lines.push(row(await runCall(c)));
    appendFileSync(out, `\n[${codec}] clean step ${CLEAN_STEP.toFixed(3)}, click > ${CLICK.toFixed(3)}\n${lines.join('\n')}\n`);
  }, 600_000);

  it.each(['opus', 'mulaw'] as const)('plays a steady %s tone without clicks on an ideal path', async (codec) => {
    const o = await runCall({ name: 'ideal', codec, seconds: 20 });
    expect(o.clicksPerMin).toBe(0);
    expect(o.dropoutsPerMin).toBe(0);
  });

  it.each(['opus', 'mulaw'] as const)('keeps a %s tone free of clicks while the sender repeats its HELLO every second', async (codec) => {
    const o = await runCall({ name: 'hello', codec, seconds: 30, peerHelloLost: true });
    expect(o.helloSent).toBeGreaterThanOrEqual(29);
    expect(o.clicksPerMin).toBe(0);
    expect(o.stats.lost).toBe(0);
  });

  // The host leaves a `seq` unused for each frame it lost before the write
  // (media.rs `FrameQueue`, `SendOrder`). Without that the far side joins the
  // audio either side of the lost frame with no crossfade.
  it.each(['opus', 'mulaw'] as const)('conceals a %s frame the sender host lost before the write', async (codec) => {
    setHostSeqCountsDrops(true);
    const o = await runCall({ name: 'host skip', codec, seconds: 60, hostSkip: 0.01 });
    expect(o.hostDropped).toBeGreaterThan(10);
    expect(o.clicksPerMin).toBe(0);
    expect(o.stats.lost).toBeGreaterThanOrEqual(o.hostDropped);
  });

  it('clicks when a lost frame takes no seq (the old host)', async () => {
    setHostSeqCountsDrops(false);
    const o = await runCall({ name: 'host skip, no gap', codec: 'opus', seconds: 60, hostSkip: 0.01 });
    setHostSeqCountsDrops(true);
    expect(o.clicksPerMin).toBeGreaterThan(5);
  });

  it.each(['opus', 'mulaw'] as const)('keeps a %s tone free of clicks when the session reopens', async (codec) => {
    const o = await runCall({ name: 'reopen', codec, seconds: 30, reopenEveryMs: 5_000 });
    expect(o.clicksPerMin).toBe(0);
  });
});
