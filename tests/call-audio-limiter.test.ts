// The call audio limiter: nothing past -1 dBFS reaches the speakers or the
// encoder, and audio below that passes bit for bit.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCallAudio } from '../src/control/callAudio';
import {
  CAPTURE_PROCESSOR,
  LIMIT_CEILING,
  PLAYOUT_PROCESSOR,
  PeakLimiter,
  type CaptureMessage,
  type PlayoutMessage,
  type PlayoutReport,
} from '../src/control/callAudioShared';
import { decodeMuLaw, encodeMuLaw } from '../src/control/g711';
import { CAP_OPUS, CAP_PCMU, audioPayload, encodeFrame, helloPayload, parsePayload } from '../src/control/mediaFrame';

const RATE = 48_000;
const QUANTUM = 128;
const TONE = 437.3;
const tone = (amplitude: number, from: number, length: number) =>
  Float32Array.from({ length }, (_, i) => amplitude * Math.sin((2 * Math.PI * TONE * (from + i)) / RATE));
const peak = (pcm: Float32Array) => pcm.reduce((max, v) => Math.max(max, Math.abs(v)), 0);

type Port<In, Out> = { onmessage: ((event: { data: In }) => void) | null; postMessage: (message: Out, transfer?: Transferable[]) => void };
type Processor<In, Out> = { port: Port<In, Out>; process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean };
let PlayoutProcessor: new () => Processor<PlayoutMessage, PlayoutReport>;

class FakeNode {
  port: { postMessage: (message: PlayoutMessage) => void; onmessage: ((event: { data: CaptureMessage }) => void) | null } = { postMessage: () => {}, onmessage: null };
  gain = { value: 1 };
  onprocessorerror: (() => void) | null = null;
  connect<T>(next: T) { return next; }
  disconnect() {}
}
const made: { name: string; node: FakeNode }[] = [];
class FakeWorkletNode extends FakeNode {
  constructor(_ctx: unknown, name: string) { super(); made.push({ name, node: this }); }
}

beforeAll(async () => {
  const registered = new Map<string, new () => unknown>();
  vi.stubGlobal('sampleRate', RATE);
  vi.stubGlobal('AudioWorkletProcessor', class { port = { onmessage: null, postMessage() {} }; });
  vi.stubGlobal('registerProcessor', (name: string, processor: new () => unknown) => registered.set(name, processor));
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
  await import('../src/control/callAudioWorklet');
  PlayoutProcessor = registered.get(PLAYOUT_PROCESSOR) as new () => Processor<PlayoutMessage, PlayoutReport>;
});
afterAll(() => vi.unstubAllGlobals());

describe('the peak limiter', () => {
  it('leaves audio below -1 dBFS bit for bit as it was', () => {
    const input = tone(0.5, 0, RATE);
    const output = new PeakLimiter(RATE).process(Float32Array.from(input));
    expect(output).toEqual(input);
  });

  it('brings a tone past full scale down to the ceiling as a tone, not a clipped one', () => {
    const limiter = new PeakLimiter(RATE);
    const input = tone(1.4, 0, RATE);
    const output = limiter.process(Float32Array.from(input));
    expect(peak(output)).toBeLessThanOrEqual(LIMIT_CEILING + 1e-6);
    // After the first cycle the shape is the input's, scaled: no flat tops, no edges.
    const gain = LIMIT_CEILING / 1.4;
    for (let i = RATE / 100; i < input.length; i++) expect(Math.abs(output[i] - input[i] * gain)).toBeLessThan(0.01);
    // Once it is quiet again the level comes back within about half a second.
    const quiet = limiter.process(tone(0.3, RATE, RATE));
    const settled = quiet.subarray(RATE / 2);
    const reference = tone(0.3, RATE + RATE / 2, RATE / 2);
    expect(peak(settled) / peak(reference)).toBeGreaterThan(0.99);
  });

  it('turns a sample that is not a finite number into silence', () => {
    expect([...new PeakLimiter(RATE).process(new Float32Array([0.2, Number.NaN, Number.POSITIVE_INFINITY, -0.2]))]).toEqual([expect.closeTo(0.2, 6), 0, 0, expect.closeTo(-0.2, 6)]);
  });

  it('eases back over samples that are not finite numbers as it does over silence', () => {
    const after = (gap: number) => {
      const limiter = new PeakLimiter(RATE);
      limiter.process(tone(1.4, 0, RATE / 10));
      limiter.process(new Float32Array(RATE / 10).fill(gap));
      return limiter.process(tone(0.5, 0, 480));
    };
    // 100 ms of NaN after a loud stretch: the next voice comes out as after 100 ms of silence.
    expect(after(Number.NaN)).toEqual(after(0));
    expect(peak(after(Number.NaN))).toBeGreaterThan(0.45);
  });
});

/** Plays `frames` 20 ms frames of a tone through the real playout worklet; returns the output. */
function playout(amplitude: number, frames: number) {
  const processor = new PlayoutProcessor();
  const out: number[] = [];
  const quantum = new Float32Array(QUANTUM);
  let fed = 0;
  for (let k = 0; k < frames * 960; k += QUANTUM) {
    while (fed * 960 <= k + 960 && fed < frames) {
      processor.port.onmessage!({ data: { type: 'frame', seq: fed, pcm: tone(amplitude, fed * 960, 960) } });
      fed++;
    }
    processor.process([], [[quantum]]);
    out.push(...quantum);
  }
  return Float32Array.from(out);
}

describe('playout', () => {
  it('sends nothing past -1 dBFS to the speakers', () => {
    expect(peak(playout(1.4, 100))).toBeLessThanOrEqual(LIMIT_CEILING + 1e-6);
  });

  it('plays a normal level as it came', () => {
    const level = peak(playout(0.5, 100));
    expect(level).toBeGreaterThan(0.49);
    expect(level).toBeLessThanOrEqual(0.5);
  });
});

/** Mu-law frames the real engine sends for `frames` 20 ms frames of `wave`, decoded. */
async function muLawSent(wave: (from: number, length: number) => Float32Array, frames = 50) {
  const sent: Uint8Array[] = [];
  const audio = createCallAudio({
    stream: { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream,
    transport: { send: (payload) => sent.push(payload) },
    audioContext: () => ({
      sampleRate: RATE, currentTime: 0, destination: new FakeNode(), audioWorklet: { addModule: async () => {} },
      resume: async () => {}, close: async () => {}, createMediaStreamSource: () => new FakeNode(), createGain: () => new FakeNode(),
    }) as unknown as AudioContext,
    workletUrl: 'worklet.js',
    opus: false,
  });
  await audio.ready;
  const capture = [...made].reverse().find((m) => m.name === CAPTURE_PROCESSOR)!.node;
  for (let f = 0; f < frames; f++) capture.port.onmessage!({ data: { type: 'frame', pcm: wave(f * 960, 960) } });
  await audio.close();
  return sent.map((p) => parsePayload(p)).filter((p) => p?.type === 'audio' && p.codec === 'pcmu').map((p) => decodeMuLaw((p as { data: Uint8Array }).data));
}

/** A square wave: the fastest edges the 48 -> 8 kHz filter can be asked to pass. */
const square = (amplitude: number) => (from: number, length: number) =>
  Float32Array.from({ length }, (_, i) => (Math.sin((2 * Math.PI * 400 * (from + i)) / RATE) >= 0 ? amplitude : -amplitude));

describe('capture', () => {
  it('limits again after the 48 -> 8 kHz filter, whose ringing would pass full scale', async () => {
    // The capture limiter holds the square at the ceiling; the filter's ringing at
    // each edge (Gibbs) would carry it past full scale into mu-law's own clipping.
    const decoded = await muLawSent(square(1.4));
    expect(decoded.length).toBeGreaterThan(40);
    for (const pcm of decoded.slice(1)) expect(peak(pcm)).toBeLessThan(0.95);
  });

  it('limits a microphone past full scale before it is encoded', async () => {
    const sent: Uint8Array[] = [];
    const audio = createCallAudio({
      stream: { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream,
      transport: { send: (payload) => sent.push(payload) },
      audioContext: () => ({
        sampleRate: RATE, currentTime: 0, destination: new FakeNode(), audioWorklet: { addModule: async () => {} },
        resume: async () => {}, close: async () => {}, createMediaStreamSource: () => new FakeNode(), createGain: () => new FakeNode(),
      }) as unknown as AudioContext,
      workletUrl: 'worklet.js',
      opus: false,
    });
    await audio.ready;
    const capture = [...made].reverse().find((m) => m.name === CAPTURE_PROCESSOR)!.node;
    for (let f = 0; f < 50; f++) capture.port.onmessage!({ data: { type: 'frame', pcm: tone(1.4, f * 960, 960) } });
    const decoded = sent.map((p) => parsePayload(p)).filter((p) => p?.type === 'audio' && p.codec === 'pcmu').map((p) => decodeMuLaw((p as { data: Uint8Array }).data));
    expect(decoded.length).toBeGreaterThan(40);
    // Past the first frame (the limiter's first cycle), nothing reaches full scale:
    // mu-law's own clipping is never used.
    for (const pcm of decoded.slice(1)) expect(peak(pcm)).toBeLessThan(0.95);
    await audio.close();
  });
});

describe('capture with Opus', () => {
  it('limits a microphone past full scale before the Opus encoder', async () => {
    const encoded: Float32Array[] = [];
    class Encoder {
      static isConfigSupported = async () => ({ supported: true });
      state = 'configured';
      constructor(private init: { output: (chunk: { byteLength: number; copyTo: (b: Uint8Array) => void }) => void }) {}
      configure() {}
      encode(data: { pcm: Float32Array }) { encoded.push(Float32Array.from(data.pcm)); this.init.output({ byteLength: 4, copyTo: () => {} }); }
      close() { this.state = 'closed'; }
    }
    class Decoder {
      static isConfigSupported = async () => ({ supported: true });
      state = 'configured';
      configure() {}
      decode() {}
      close() { this.state = 'closed'; }
    }
    vi.stubGlobal('AudioEncoder', Encoder);
    vi.stubGlobal('AudioDecoder', Decoder);
    // Keeps the PCM handed to the encoder, so the test sees what Opus would encode.
    vi.stubGlobal('AudioData', class { pcm: Float32Array; constructor(init: { data: Float32Array }) { this.pcm = init.data; } close() {} });
    vi.stubGlobal('EncodedAudioChunk', class {});
    try {
      const sent: Uint8Array[] = [];
      const audio = createCallAudio({
        stream: { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream,
        transport: { send: (payload) => sent.push(payload) },
        audioContext: () => ({
          sampleRate: RATE, currentTime: 0, destination: new FakeNode(), audioWorklet: { addModule: async () => {} },
          resume: async () => {}, close: async () => {}, createMediaStreamSource: () => new FakeNode(), createGain: () => new FakeNode(),
        }) as unknown as AudioContext,
        workletUrl: 'worklet.js',
      });
      await audio.ready;
      audio.feed(encodeFrame(0, helloPayload(CAP_OPUS | CAP_PCMU)));
      const capture = [...made].reverse().find((m) => m.name === CAPTURE_PROCESSOR)!.node;
      for (let f = 0; f < 50; f++) capture.port.onmessage!({ data: { type: 'frame', pcm: tone(1.4, f * 960, 960) } });
      await audio.close();
      expect(encoded).toHaveLength(50);
      // The limiter's attack is instant: not even the first frame passes the ceiling.
      for (const pcm of encoded) expect(peak(pcm)).toBeLessThanOrEqual(LIMIT_CEILING + 1e-6);
      // Limited, not silenced.
      expect(peak(encoded[49])).toBeGreaterThan(0.85);
    } finally {
      vi.unstubAllGlobals();
      vi.stubGlobal('sampleRate', RATE);
      vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
    }
  });
});

describe('the limiter after quiet time', () => {
  it('lets a voice through at full level right after unmuting a loud microphone', async () => {
    const sent: Uint8Array[] = [];
    const audio = createCallAudio({
      stream: { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream,
      transport: { send: (payload) => sent.push(payload) },
      audioContext: () => ({
        sampleRate: RATE, currentTime: 0, destination: new FakeNode(), audioWorklet: { addModule: async () => {} },
        resume: async () => {}, close: async () => {}, createMediaStreamSource: () => new FakeNode(), createGain: () => new FakeNode(),
      }) as unknown as AudioContext,
      workletUrl: 'worklet.js',
      opus: false,
    });
    await audio.ready;
    const capture = [...made].reverse().find((m) => m.name === CAPTURE_PROCESSOR)!.node;
    const frameAt = (f: number, amplitude: number) => capture.port.onmessage!({ data: { type: 'frame', pcm: tone(amplitude, f * 960, 960) } });
    // Loud (the limiter's level at 1.4), then 200 ms muted (twice its release), then a normal voice.
    for (let f = 0; f < 20; f++) frameAt(f, 1.4);
    audio.setMuted(true);
    for (let f = 20; f < 30; f++) frameAt(f, 1.4);
    audio.setMuted(false);
    for (let f = 30; f < 35; f++) frameAt(f, 0.5);
    await audio.close();
    const decoded = sent.map((p) => parsePayload(p)).filter((p) => p?.type === 'audio' && p.codec === 'pcmu').map((p) => decodeMuLaw((p as { data: Uint8Array }).data));
    expect(decoded).toHaveLength(35);
    // The first frame after unmuting is not turned down for the peak before the mute.
    expect(peak(decoded[30])).toBeGreaterThan(0.47);
  });

  it('sends mu-law at full level after a stretch of Opus that followed a loud mu-law start', async () => {
    // Stand-in WebCodecs: Opus encodes (to a dummy packet) until told to fail.
    let failEncode = false;
    class Encoder {
      static isConfigSupported = async () => ({ supported: true });
      state = 'configured';
      constructor(private init: { output: (chunk: { byteLength: number; copyTo: (b: Uint8Array) => void }) => void }) {}
      configure() {}
      encode() { if (failEncode) throw new Error('encoder broke'); this.init.output({ byteLength: 4, copyTo: () => {} }); }
      close() { this.state = 'closed'; }
    }
    class Decoder {
      static isConfigSupported = async () => ({ supported: true });
      state = 'configured';
      configure() {}
      decode() {}
      close() { this.state = 'closed'; }
    }
    vi.stubGlobal('AudioEncoder', Encoder);
    vi.stubGlobal('AudioDecoder', Decoder);
    vi.stubGlobal('AudioData', class { close() {} });
    vi.stubGlobal('EncodedAudioChunk', class {});
    try {
      const sent: Uint8Array[] = [];
      const audio = createCallAudio({
        stream: { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream,
        transport: { send: (payload) => sent.push(payload) },
        audioContext: () => ({
          sampleRate: RATE, currentTime: 0, destination: new FakeNode(), audioWorklet: { addModule: async () => {} },
          resume: async () => {}, close: async () => {}, createMediaStreamSource: () => new FakeNode(), createGain: () => new FakeNode(),
        }) as unknown as AudioContext,
        workletUrl: 'worklet.js',
      });
      await audio.ready;
      const capture = [...made].reverse().find((m) => m.name === CAPTURE_PROCESSOR)!.node;
      const frameAt = (f: number, wave: (from: number, length: number) => Float32Array) => capture.port.onmessage!({ data: { type: 'frame', pcm: wave(f * 960, 960) } });
      const pcmu = () => sent.map((p) => parsePayload(p)).filter((p) => p?.type === 'audio' && p.codec === 'pcmu');
      // Before the peer's HELLO: mu-law, loud (the 8 kHz filter's ringing sets that limiter's level).
      for (let f = 0; f < 20; f++) frameAt(f, square(1.4));
      expect(pcmu()).toHaveLength(20);
      // The peer decodes Opus: one second of Opus at a normal level.
      audio.feed(encodeFrame(0, helloPayload(CAP_OPUS | CAP_PCMU)));
      for (let f = 20; f < 70; f++) frameAt(f, (from, length) => tone(0.5, from, length));
      expect(pcmu()).toHaveLength(20);
      // The encoder breaks: mu-law again, and its first frame is not turned down.
      failEncode = true;
      for (let f = 70; f < 73; f++) frameAt(f, (from, length) => tone(0.5, from, length));
      await audio.close();
      const after = pcmu().slice(20).map((p) => decodeMuLaw((p as { data: Uint8Array }).data));
      expect(after.length).toBeGreaterThan(1);
      // Its first 5 ms (before the limiter eases back on its own within the frame).
      // Eased back over the Opus stretch: 0.51; held at the old peak: 0.44.
      expect(peak(after[0].subarray(0, 40))).toBeGreaterThan(0.48);
    } finally {
      vi.unstubAllGlobals();
      vi.stubGlobal('sampleRate', RATE);
      vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
    }
  });

  describe('on webviews without AudioWorklet', () => {
    afterEach(() => { vi.useRealTimers(); });

    /** A call on a fake context without AudioWorklet; `scheduled` is every buffer it plays. */
    async function fallbackCall() {
      vi.useFakeTimers();
      const scheduled: { at: number; pcm: Float32Array }[] = [];
      const ctx = {
        sampleRate: RATE, currentTime: 0, destination: new FakeNode(),
        resume: async () => {}, close: async () => {},
        createMediaStreamSource: () => new FakeNode(), createGain: () => new FakeNode(),
        createScriptProcessor: () => Object.assign(new FakeNode(), { onaudioprocess: null }),
        createBuffer: (_channels: number, length: number) => { const data = new Float32Array(length); return { getChannelData: () => data }; },
        createBufferSource: () => ({ buffer: null as null | { getChannelData: () => Float32Array }, connect() {}, start(at: number) { scheduled.push({ at, pcm: Float32Array.from(this.buffer!.getChannelData()) }); } }),
      };
      const audio = createCallAudio({
        stream: { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream,
        transport: { send: () => {} },
        audioContext: () => ctx as unknown as AudioContext,
        opus: false,
      });
      await audio.ready;
      let seq = 0;
      // One 20 ms mu-law frame at 8 kHz of a tone at `amplitude`.
      const feed = (amplitude: number) => {
        const pcm = Float32Array.from({ length: 160 }, (_, i) => amplitude * Math.sin((2 * Math.PI * TONE * (seq * 160 + i)) / 8000));
        audio.feed(encodeFrame(seq++, audioPayload('pcmu', encodeMuLaw(pcm))));
      };
      const step = async (frames: number, amplitude: number | null) => {
        for (let i = 0; i < frames; i++) {
          if (amplitude !== null) feed(amplitude);
          ctx.currentTime += 0.02;
          await vi.advanceTimersByTimeAsync(20);
        }
      };
      return { audio, scheduled, step, skip: (n: number) => { seq += n; } };
    }

    it('sends nothing past -1 dBFS to the speakers', async () => {
      const { audio, scheduled, step } = await fallbackCall();
      // One second at mu-law's top, past the ceiling, through the 8 -> 48 kHz filter.
      await step(50, 1);
      await audio.close();
      expect(scheduled.length).toBeGreaterThan(40);
      for (const s of scheduled) expect(peak(s.pcm)).toBeLessThanOrEqual(LIMIT_CEILING + 1e-6);
      // Limited, not silenced.
      expect(peak(scheduled[scheduled.length - 1].pcm)).toBeGreaterThan(0.85);
    });

    it('plays at full level after an underrun that followed a loud stretch', async () => {
      const { audio, scheduled, step, skip } = await fallbackCall();
      await step(50, 1); // loud: mu-law's top, past the ceiling
      await step(50, null); // one second with nothing to play
      // The voice comes back on a new stretch of sequence numbers (as after the
      // link reopened), so the buffer starts over and nothing loud is left in it.
      skip(1000);
      const from = scheduled.length;
      await step(30, 0.6); // a normal voice
      // The first 4 ms of the new voice (before the limiter could ease back on its
      // own) play at its level, not turned down for the loud stretch a second ago.
      const voice = scheduled.slice(from).filter((s) => peak(s.pcm) < 0.8);
      expect(voice.length).toBeGreaterThan(10);
      // With the limiter eased back over the gap: 0.61; held at the old peak: 0.57.
      expect(peak(voice[0].pcm.subarray(0, 192))).toBeGreaterThan(0.59);
      await audio.close();
    });
  });
});
