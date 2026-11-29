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

describe('the first HELLO of a node-routed call', () => {
  it('goes out right after the host opens the session, with no one-second wait', async () => {
    // The host: the session opens only when the test says so; every send is kept.
    let openSession!: () => void;
    const opened = new Promise<void>((resolve) => { openSession = resolve; });
    const sends: Uint8Array[] = [];
    vi.stubGlobal('__TAURI_INTERNALS__', {
      transformCallback: () => 1,
      invoke: (cmd: string, args?: unknown) => {
        if (cmd === 'call_media_send') sends.push(args as Uint8Array);
        return cmd === 'call_media_open' ? opened.then(() => null) : Promise.resolve(null);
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
    // The audio graph is up and has said its HELLO, but the session is not open: the bridge dropped it.
    await audioReady;
    await tick();
    expect(sends).toEqual([]);
    const started = performance.now();
    openSession();
    await tick();
    expect(sends.filter(isHello)).toEqual([helloPayload(CAP_PCMU)]);
    expect(performance.now() - started).toBeLessThan(500);
    conn.close();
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

  it('says nothing before the graph is up, or once the peer has said its own HELLO', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { audio, hellos } = engine();
    audio.hello!();
    expect(hellos()).toBe(0);
    await audio.ready;
    expect(hellos()).toBe(1);
    // The peer's HELLO: answered once, as before, and hello() adds nothing.
    audio.feed(encodeFrame(0, helloPayload(CAP_PCMU)));
    expect(hellos()).toBe(2);
    audio.hello!();
    vi.advanceTimersByTime(5_000);
    expect(hellos()).toBe(2);
    await audio.close();
    audio.hello!();
    expect(hellos()).toBe(2);
  });
});
