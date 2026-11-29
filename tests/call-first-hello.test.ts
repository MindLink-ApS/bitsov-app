// The first HELLO of a node-routed call: the audio says it as soon as its graph is up, which can be
// before the host has opened the media session, and the host bridge drops a send made before then.
// The audio says it again once the session is open, so the peer learns the codecs without waiting
// for the one-second repeat.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCallAudio } from '../src/control/callAudio';
import { hostMediaBridge } from '../src/control/mediaBridge';
import { createNodeRoutedConnection, nodeRoutedSdp } from '../src/control/nodeRoutedConnection';
import { CAP_PCMU, encodeFrame, helloPayload, parsePayload } from '../src/control/mediaFrame';

const ID = '0123456789abcdef0123456789abcdef';
const PEER = 'a'.repeat(64);
const RATE = 48_000;

class FakeNode {
  port = { postMessage: () => {}, onmessage: null as unknown };
  gain = { value: 1 };
  onprocessorerror: (() => void) | null = null;
  connect<T>(next: T) { return next; }
  disconnect() {}
}
const context = () => ({
  sampleRate: RATE, currentTime: 0, destination: new FakeNode(), audioWorklet: { addModule: async () => {} },
  resume: async () => {}, close: async () => {}, createMediaStreamSource: () => new FakeNode(), createGain: () => new FakeNode(),
}) as unknown as AudioContext;
const stream = () => ({ getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] }) as unknown as MediaStream;
const isHello = (payload: Uint8Array) => parsePayload(payload)?.type === 'hello';
/** Let everything already queued run: resolved promises and zero-delay timers. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeAll(() => { vi.stubGlobal('AudioWorkletNode', FakeNode); });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.stubGlobal('AudioWorkletNode', FakeNode);
});

/**
 * A caller's node-routed connection on the real host bridge and audio engine. The host opens the
 * session only when the test says so, keeps every send, and can deliver frames on the session's
 * channel before it has opened (as the host may).
 */
async function call() {
  let openSession!: () => void;
  const opened = new Promise<void>((resolve) => { openSession = resolve; });
  const sends: Uint8Array[] = [];
  const callbacks = new Map<number, (message: unknown) => void>();
  let frameChannel: { id: number } | null = null;
  let index = 0;
  vi.stubGlobal('__TAURI_INTERNALS__', {
    transformCallback: (cb: (message: unknown) => void) => { const id = callbacks.size + 1; callbacks.set(id, cb); return id; },
    invoke: (cmd: string, args?: unknown) => {
      if (cmd === 'call_media_send') sends.push(args as Uint8Array);
      if (cmd === 'call_media_open') { frameChannel = (args as { on_frame: { id: number } }).on_frame; return opened.then(() => null); }
      return Promise.resolve(null);
    },
  });
  let audioReady: Promise<void> | null = null;
  const conn = createNodeRoutedConnection({
    callId: () => ID, peer: () => PEER, bridge: hostMediaBridge(),
    audio: (s, transport, onFatal) => {
      const audio = createCallAudio({ stream: s, transport, onError: onFatal, audioContext: context, workletUrl: 'worklet.js', opus: false });
      audioReady = audio.ready;
      return audio;
    },
  });
  conn.addTrack({ kind: 'audio' } as MediaStreamTrack, stream());
  await conn.setLocalDescription(await conn.createOffer());
  await conn.setRemoteDescription({ type: 'answer', sdp: nodeRoutedSdp('answer', ID) });
  return {
    conn, sends, openSession,
    ready: () => audioReady!,
    /** The peer's HELLO, delivered on the session's channel. */
    peerHello: () => {
      const bytes = encodeFrame(0, helloPayload(CAP_PCMU));
      callbacks.get(frameChannel!.id)!({ message: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), index: index++ });
    },
  };
}

describe('the first HELLO of a node-routed call', () => {
  it('goes out right after the host opens the session, with no one-second wait', async () => {
    const c = await call();
    // The audio graph is up and has said its HELLO, but the session is not open: the bridge dropped it.
    await c.ready();
    await tick();
    expect(c.sends).toEqual([]);
    const started = performance.now();
    c.openSession();
    await tick();
    expect(c.sends.filter(isHello)).toEqual([helloPayload(CAP_PCMU)]);
    expect(performance.now() - started).toBeLessThan(500);
    c.conn.close();
  });

  it('when the peer said HELLO before our audio was up, our HELLO goes out once the session opens, exactly once', async () => {
    const c = await call();
    // The peer's HELLO arrives first; our answer and the graph's first HELLO both come before the open and are dropped.
    c.peerHello();
    await c.ready();
    await tick();
    expect(c.sends).toEqual([]);
    c.openSession();
    await tick();
    expect(c.sends.filter(isHello)).toEqual([helloPayload(CAP_PCMU)]);
    c.conn.close();
  });

  it('when the peer said HELLO after our audio was up but before the open, our answer goes out once the session opens, exactly once', async () => {
    const c = await call();
    await c.ready();
    await tick();
    c.peerHello();
    expect(c.sends).toEqual([]);
    c.openSession();
    await tick();
    expect(c.sends.filter(isHello)).toEqual([helloPayload(CAP_PCMU)]);
    c.conn.close();
  });
});

describe('the audio engine’s hello()', () => {
  function engine() {
    const sent: Uint8Array[] = [];
    const audio = createCallAudio({ stream: stream(), transport: { send: (payload) => sent.push(payload) }, audioContext: context, workletUrl: 'worklet.js', opus: false });
    return { audio, hellos: () => sent.filter(isHello).length };
  }

  it('says HELLO once, and the one-second repeat then counts from it, so the two never land together', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { audio, hellos } = engine();
    await audio.ready;
    expect(hellos()).toBe(1);
    vi.advanceTimersByTime(900);
    audio.hello!();
    expect(hellos()).toBe(2);
    // The old repeat was due 100 ms from here: it no longer comes.
    vi.advanceTimersByTime(999);
    expect(hellos()).toBe(2);
    vi.advanceTimersByTime(1);
    expect(hellos()).toBe(3);
    await audio.close();
  });

  it('says nothing before the graph is up or after close; after the peer’s HELLO it says one, with no repeat', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { audio, hellos } = engine();
    audio.hello!();
    expect(hellos()).toBe(0);
    await audio.ready;
    expect(hellos()).toBe(1);
    // The peer's HELLO: answered once, as before, and the repeat stops.
    audio.feed(encodeFrame(0, helloPayload(CAP_PCMU)));
    expect(hellos()).toBe(2);
    // Opened after that answer was sent: one more HELLO (the answer may have been dropped), and still no repeat.
    audio.hello!();
    expect(hellos()).toBe(3);
    vi.advanceTimersByTime(5_000);
    expect(hellos()).toBe(3);
    await audio.close();
    audio.hello!();
    expect(hellos()).toBe(3);
  });
});
