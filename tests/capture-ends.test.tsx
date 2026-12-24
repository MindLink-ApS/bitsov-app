// Whoever holds the microphone or the camera, and every way the person or the box can go away under
// it: the window closed (the Mac hides it and the box runs on), the page locked or gone, the box
// stopped, another box chosen. One table, through the real shell. A capture already open is stopped;
// one whose system dialog is still up is stopped the moment it opens; nothing is sent or paid after.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallQuote, Peer } from '../src/control/types';

const win = vi.hoisted(() => ({ onCloseRequested: vi.fn(), destroy: vi.fn(), show: vi.fn(), unminimize: vi.fn(), setFocus: vi.fn(), isFocused: vi.fn(), setBadgeCount: vi.fn(), requestUserAttention: vi.fn(), listen: vi.fn() }));
const invoked = vi.hoisted(() => [] as string[]);
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => win }));
vi.mock('@tauri-apps/api/event', async original => ({ ...await original<typeof import('@tauri-apps/api/event')>(), listen: async () => () => {} }));
vi.mock('@tauri-apps/api/core', async original => ({ ...await original<typeof import('@tauri-apps/api/core')>(), isTauri: () => true, invoke: async (cmd: string) => { invoked.push(cmd); return cmd === 'window_hide' ? true : undefined; } }));

const robin = 'a'.repeat(64), kim = 'b'.repeat(64), ID = 'e'.repeat(32);
const QUOTE: CallQuote = { offer_msat: 10_000, offer_max_routing_fee_msat: 5_000, signal_msat: 1_000, signal_max_routing_fee_msat: 5_000, call_total_msat: 21_000 };
type Mic = { give: () => void; stopped: () => boolean; asked: MediaStreamConstraints };
let mics: Mic[] = [];
let auto = true;
class Recorder {
  static isTypeSupported = (t: string) => t.startsWith('audio/webm');
  state = 'inactive'; mimeType = 'audio/webm';
  ondataavailable: ((e: { data: Blob }) => void) | null = null; onstop: (() => void) | null = null;
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['hi']) }); this.onstop?.(); }
}
class Pc {
  static made: Pc[] = [];
  iceGatheringState = 'complete'; iceConnectionState = 'new'; connectionState = 'new'; localDescription: unknown = null; closed = false;
  onconnectionstatechange: (() => void) | null = null;
  constructor() { Pc.made.push(this); }
  addTrack() { return { replaceTrack: async () => {} }; }
  async createOffer() { return { type: 'offer', sdp: 'x' }; } async createAnswer() { return { type: 'answer', sdp: 'x' }; }
  async setLocalDescription(d: unknown) { this.localDescription = d; } async setRemoteDescription() {} async addIceCandidate() {} async getStats() { return new Map(); }
  addEventListener() {} removeEventListener() {} restartIce() {} close() { this.closed = true; }
}
const tick = async (n = 12) => { for (let i = 0; i < n; i++) { await Promise.resolve(); } await new Promise(r => setTimeout(r, 0)); };
let dispose: (() => void) | undefined;

beforeEach(() => {
  mics = []; auto = true; Pc.made = []; invoked.length = 0; vi.clearAllMocks();
  localStorage.setItem('bitsov.mic.offered', '1');
  win.onCloseRequested.mockResolvedValue(() => {}); win.listen.mockResolvedValue(() => {}); win.setBadgeCount.mockResolvedValue(undefined); win.requestUserAttention.mockResolvedValue(undefined); win.isFocused.mockResolvedValue(true);
  vi.stubGlobal('__TAURI_INTERNALS__', {}); vi.stubGlobal('MediaRecorder', Recorder); vi.stubGlobal('RTCPeerConnection', Pc);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(); vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { configurable: true, writable: true, value: null });
  URL.createObjectURL = () => 'blob:x'; URL.revokeObjectURL = () => {};
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: (c: MediaStreamConstraints) => new Promise<MediaStream>((resolve) => {
    const tracks = (['audio', 'video'] as const).filter((k) => c[k]).map((kind) => ({ kind, enabled: true, readyState: 'live', stop() { this.readyState = 'ended'; }, addEventListener() {}, removeEventListener() {} }));
    const stream = { getTracks: () => tracks, getAudioTracks: () => tracks.filter(t => t.kind === 'audio'), getVideoTracks: () => tracks.filter(t => t.kind === 'video'), addTrack() {}, removeTrack() {} } as unknown as MediaStream;
    let given = false;
    const mic: Mic = { asked: c, give: () => { given = true; resolve(stream); }, stopped: () => !given || tracks.every(t => t.readyState === 'ended') };
    mics.push(mic); if (auto) mic.give();
  }) } });
});
afterEach(() => { dispose?.(); dispose = undefined; document.body.replaceChildren(); delete (navigator as { mediaDevices?: unknown }).mediaDevices; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function shell() {
  const { ControlCenter } = await import('../src/control/Shell');
  const { sampleSource, SAMPLE_OWN_ID } = await import('../src/control/sample');
  const source = sampleSource({ firstLiveMs: 1e9 });
  const signals: number[] = [], neverAnswer: number[] = [];
  let live!: Parameters<typeof source.onLive>[0];
  source.onLive = async callback => { live = callback; return () => {}; };
  source.callQuote = async () => QUOTE as never;
  source.callSignal = (async (_peer: string, kind: number) => { signals.push(kind); if (neverAnswer.includes(kind)) return new Promise(() => {}); return { operation_id: `op${signals.length}`, message_id: 'm', kind, amount_msat: 1, total_msat: 1, max_routing_fee_msat: 0, delivered: true, accepted: true, sent_at_ms: 0 }; }) as never;
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 6e6, pending: null, window_ms: 6e6 }) as never;
  source.pairingStatus = async () => ({ state: 'paired', scopes: ['read', 'receive', 'spend'], short_code: 'ABCD-EFGH', code_from_node: true, reason: null, remote: false, bootstrap: null }) as never;
  const overview = source.nodeOverview;
  source.nodeOverview = async () => { const o = await overview(); return { ...o, capabilities: [...(o.capabilities ?? []), 'call_meeting_v1'] } as never; };
  const list = source.peers;
  source.peers = async () => (await list()).map((p: Peer) => ({ ...p, connected: true, meetings: true })) as never;
  const [own, setOwn] = createSignal(SAMPLE_OWN_ID), [stopped, setStopped] = createSignal(false);
  const mount = document.createElement('div'); document.body.append(mount);
  dispose = render(() => <ControlCenter source={source} remote active ready error={null} ownId={own()} boxStopped={stopped()} firstRun={null} />, mount);
  await vi.waitFor(() => expect(live).toBeTypeOf('function'));
  await vi.waitFor(() => expect(win.onCloseRequested).toHaveBeenCalled());
  await vi.waitFor(() => expect(mount.querySelector('[data-track^="peer:"]')).not.toBeNull());
  const people = [...mount.querySelectorAll<HTMLElement>('[data-track^="peer:"]')].map(b => b.dataset.track!.slice(5));
  const send = (kind: number, sender: string, body: Record<string, unknown>) => live({ type: 'message', room_id: null, message: { id: `${kind}-${sender}-${Math.random()}`, kind, sender, recipient: SAMPLE_OWN_ID, timestamp: Date.now(), plaintext: JSON.stringify({ v: 1, ...body }), payment_amount_msat: 2000 } as never });
  const $ = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s) ?? document.querySelector<T>(s);
  const press = async (s: string) => { await vi.waitFor(() => { const b = $<HTMLButtonElement>(s); expect(b, s).not.toBeNull(); expect(b!.disabled, s).toBeFalsy(); }); $(s)!.click(); await tick(); };
  return { $, press, send, signals, neverAnswer, people, own: SAMPLE_OWN_ID, setOwn, setStopped, async close() {
    await win.onCloseRequested.mock.calls[0][0]({ preventDefault: () => {} }); await tick();
    if ($('[data-quit-yes]')) await press('[data-quit-yes]');
    await vi.waitFor(() => expect(invoked).toContain('window_hide'));
  } };
}
type Shell = Awaited<ReturnType<typeof shell>>;

/** Leaves the shell with one capture asked for; `mics.at(-1)` is it. */
const holders: Record<string, (s: Shell) => Promise<void>> = {
  'an answer': async (s) => { s.send(400, robin, { call_id: ID, media: 'audio', sdp: 'o' }); await s.press('[data-call-accept]'); },
  'a ring': async (s) => { await s.press(`[data-track="peer:${s.people[0]}"]`); await s.press('[data-call="audio"]'); await s.press('[data-call-confirm]'); },
  'a meeting': async (s) => { s.send(400, robin, { call_id: ID, media: 'video', sdp: 'o', meeting: { id: 'f'.repeat(32), roster: [robin, s.own, kim] } }); await s.press('[data-meeting-join]'); },
  'a voice note': async (s) => { await s.press(`[data-track="peer:${s.people[0]}"]`); await s.press('[data-voice-record="start"]'); },
  'the offer to ask for the microphone': async () => {
    const { createMicOffer } = await import('../src/control/MicOffer');
    const { openCapture } = await import('../src/capture');
    void createMicOffer({ enabled: true, getUserMedia: openCapture }).ask();
  },
  'the camera that reads a link': async () => {
    const { scanPairingLinkWithCamera } = await import('../src/cameraQrScanner');
    scanPairingLinkWithCamera().catch(() => {});
  },
};
const ways: Record<string, (s: Shell) => Promise<void>> = {
  'the window is closed': (s) => s.close(),
  'the page is locked or gone': async () => { dispose!(); dispose = undefined; },
  'the box stops': async (s) => { s.setStopped(true); },
  'another box is chosen': async (s) => { s.setOwn('9'.repeat(64)); },
  // No box is known for a moment in between, as while the app signs in to the new one.
  'another box is chosen, by way of none': async (s) => { s.setOwn(''); await tick(); s.setOwn('9'.repeat(64)); },
};
const PERSONAL = ['a voice note', 'the offer to ask for the microphone', 'the camera that reads a link'];
/** What stays open, and why: nothing of it leaves the box, it is in front of the person, and they end it there. */
const stays: Record<string, string[]> = {
  'the box stops': PERSONAL,
  'another box is chosen': PERSONAL,
  'another box is chosen, by way of none': PERSONAL,
};

describe.each(Object.keys(ways))('%s', (way) => {
  describe.each(Object.keys(holders))('during %s', (holder) => {
    const open = stays[way]?.includes(holder) ?? false;

    it(`with the microphone's or camera's dialog still up: ${open ? 'it stays with the person' : 'a late yes opens nothing, sends nothing, pays nothing'}`, async () => {
      auto = false;
      const s = await shell();
      await holders[holder](s);
      await vi.waitFor(() => expect(mics).toHaveLength(1));
      const sent = s.signals.length;
      await ways[way](s); await tick();
      mics[0].give(); await tick(40);
      if (!open) expect(mics[0].stopped()).toBe(true);
      expect(mics).toHaveLength(1);
      expect(s.signals.slice(sent).filter((k) => k !== 403)).toEqual([]);
      if (!open) expect(s.signals).toHaveLength(sent);
    });

    it(`with it open: ${open ? 'it stays with the person' : 'it is stopped'}`, async () => {
      const s = await shell();
      await holders[holder](s);
      await vi.waitFor(() => expect(mics.length).toBeGreaterThan(0));
      await tick(40);
      const asked = mics.length;
      // The offer only wants the answer: it closes the microphone itself, at once.
      expect(mics.some((m) => !m.stopped())).toBe(holder !== 'the offer to ask for the microphone');
      await ways[way](s); await tick(40);
      expect(mics.every((m) => m.stopped())).toBe(!open || holder === 'the offer to ask for the microphone');
      expect(mics).toHaveLength(asked);
      expect(s.signals.filter((k) => k === 400 || k === 401).length).toBeLessThanOrEqual(2);
    });
  });
});

it.each(['an answer', 'a ring'])('the same box, unknown for a moment: %s waiting for the microphone is still its own and goes on', async (holder) => {
  auto = false;
  const s = await shell();
  await holders[holder](s);
  await vi.waitFor(() => expect(mics).toHaveLength(1));
  s.setOwn(''); await tick();
  s.setOwn(s.own); await tick();
  mics[0].give(); await tick(40);
  expect(mics[0].stopped()).toBe(false);
  expect(s.signals).toEqual([holder === 'an answer' ? 401 : 400]);
});

it.each(['an answer', 'a ring', 'a meeting'])('a yes to %s while no box is known sends and pays nothing: it could reach another one', async (holder) => {
  auto = false;
  const s = await shell();
  await holders[holder](s);
  await vi.waitFor(() => expect(mics).toHaveLength(1));
  s.setOwn(''); await tick();
  mics[0].give(); await tick(40);
  expect(s.signals).toEqual([]);
  expect(mics[0].stopped()).toBe(true);
});

it('a meeting asks before the window hides, as a call does, and names who is in it', async () => {
  const s = await shell();
  await holders['a meeting'](s);
  await win.onCloseRequested.mock.calls[0][0]({ preventDefault: () => {} }); await tick();
  expect(s.$('#quit-confirm-text')?.textContent).toMatch(/^This ends the call with .+ and hides the window\./);
  expect(invoked).not.toContain('window_hide');
  await s.press('[data-quit-stay]');
  expect(mics.some((m) => !m.stopped())).toBe(true);
  expect(invoked).not.toContain('window_hide');
});

it('closing the window in a meeting tells the others, and hides without waiting for a hangup that never answers', async () => {
  const s = await shell();
  await holders['a meeting'](s);
  await vi.waitFor(() => expect(s.signals).toContain(401));
  await tick(40);
  s.neverAnswer.push(403);
  const known = s.signals.length;
  await s.close();
  expect(mics.every((m) => m.stopped())).toBe(true);
  expect(s.signals.slice(known)).toEqual([403]);
});

it.each(['an answer', 'a ring', 'a meeting'])('the box stops with the question about %s on the screen: the question goes, and the next close hides at once, sending nothing', async (holder) => {
  const s = await shell();
  await holders[holder](s);
  await vi.waitFor(() => expect(mics.length).toBeGreaterThan(0)); await tick(40);
  await win.onCloseRequested.mock.calls[0][0]({ preventDefault: () => {} }); await tick();
  expect(s.$('[data-quit-confirm]')).not.toBeNull();
  const sent = s.signals.length;
  s.setStopped(true); await tick(40);
  expect(s.$('[data-quit-confirm]')).toBeNull();
  expect(mics.every((m) => m.stopped())).toBe(true);
  expect(invoked, 'the person had not said yes').not.toContain('window_hide');
  await win.onCloseRequested.mock.calls[0][0]({ preventDefault: () => {} }); await tick();
  expect(s.$('[data-quit-confirm]')).toBeNull();
  await vi.waitFor(() => expect(invoked).toContain('window_hide'));
  await tick(40);
  expect(s.signals).toHaveLength(sent);
});

it('a ring ends with its box, and one that comes once the box is up again rings and can be answered', async () => {
  const s = await shell();
  s.send(400, robin, { call_id: ID, media: 'audio', sdp: 'o' });
  await vi.waitFor(() => expect(s.$('[data-call-accept]')).not.toBeNull());
  s.setStopped(true); await tick(40);
  expect(s.$('[data-call-accept]')).toBeNull();
  expect(s.signals).toEqual([]);
  s.setStopped(false); await tick();
  s.send(400, robin, { call_id: 'c'.repeat(32), media: 'audio', sdp: 'o' });
  await s.press('[data-call-accept]');
  await vi.waitFor(() => expect(s.signals).toEqual([401]));
});

it('every microphone, camera and screen capture opens through the one door that these ways close', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(p) ? [p] : []; });
  const direct = files('src').filter((f) => /mediaDevices|getDisplayMedia|webkitGetUserMedia/.test(readFileSync(f, 'utf8')));
  expect(direct).toEqual(['src/capture.ts']);
});
