// A picture is made ready for the box and the contact it was chosen for. Another contact, a room,
// there and back again, or another box while it is still being made ready (the encode, or the
// preview read after it): its late result lands nowhere, and nothing of it is sent anywhere.
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePictureEncoder } from '../src/control/photoFit';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ onCloseRequested: async () => () => {}, listen: async () => () => {}, setBadgeCount: async () => {}, requestUserAttention: async () => {}, isFocused: async () => true }) }));
vi.mock('@tauri-apps/api/event', async original => ({ ...await original<typeof import('@tauri-apps/api/event')>(), listen: async () => () => {} }));

const tick = async (n = 12) => { for (let i = 0; i < n; i++) { await Promise.resolve(); } await new Promise(r => setTimeout(r, 0)); };
let dispose: (() => void) | undefined;
let reader: typeof FileReader;

beforeEach(() => { reader = globalThis.FileReader; });
afterEach(() => { dispose?.(); dispose = undefined; document.body.replaceChildren(); usePictureEncoder(null); globalThis.FileReader = reader; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function shell() {
  const { ControlCenter } = await import('../src/control/Shell');
  const { sampleSource, SAMPLE_OWN_ID } = await import('../src/control/sample');
  const source = sampleSource({ firstLiveMs: 1e9, rooms: true });
  const { newRoom, rememberRoom } = await import('../src/control/room');
  rememberRoom(await newRoom(SAMPLE_OWN_ID, ['a'.repeat(64), 'b'.repeat(64)]));
  source.onLive = async () => () => {};
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 6e6, pending: null, window_ms: 6e6 }) as never;
  const sent: unknown[] = [];
  const file = source.fileSend?.bind(source);
  if (file) source.fileSend = ((...a: Parameters<typeof file>) => { sent.push(a); return file(...a); }) as never;
  const [own, setOwn] = createSignal(SAMPLE_OWN_ID);
  const mount = document.createElement('div'); document.body.append(mount);
  dispose = render(() => <ControlCenter source={source} remote active ready error={null} ownId={own()} boxStopped={false} firstRun={null} />, mount);
  await vi.waitFor(() => expect(mount.querySelectorAll('[data-track^="peer:"]').length).toBeGreaterThan(1));
  const people = [...mount.querySelectorAll<HTMLElement>('[data-track^="peer:"]')].map(b => b.dataset.track!);
  const $ = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s);
  const open = async (track: string) => { await vi.waitFor(() => expect($(`[data-track="${track}"]`)).not.toBeNull()); $(`[data-track="${track}"]`)!.click(); await tick(); };
  const choose = async () => {
    await vi.waitFor(() => expect($('[data-composer-mode="file"]')).not.toBeNull());
    $('[data-composer-mode="file"]')!.click(); await tick();
    const input = $<HTMLInputElement>('[data-file-input]')!;
    const photo = new File([new Uint8Array(readFileSync(resolve(__dirname, 'fixtures', 'photo-gps-turned.jpg')))], 'IMG_0100.JPG', { type: 'image/jpeg' });
    Object.defineProperty(photo, 'size', { value: 3_000_000 });
    Object.defineProperty(input, 'files', { configurable: true, value: [photo] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect($('[data-composer-note]')?.textContent).toBe('Making the picture ready to send.'));
  };
  /** Nothing of the picture anywhere in the composer, and nothing sent. */
  const nothing = async () => {
    // The file panel opened where we are now (a room has none): no picture waits in it.
    const mode = $('[data-composer-mode="file"]');
    if (mode) { mode.click(); await tick(); }
    expect($('[data-photo-chip]')).toBeNull();
    expect($('[data-file-chip] .file-name')).toBeNull();
    expect(mount.textContent).not.toContain('IMG_0100');
    expect(mount.textContent).not.toContain('Making the picture ready to send.');
    expect(sent).toHaveLength(0);
  };
  return { $, open, choose, nothing, people, setOwn, mount, room: async () => {
    const r = await vi.waitFor(() => { const el = $('[data-track^="bound:"]'); expect(el).not.toBeNull(); return el!.dataset.track!; }, { timeout: 5000 });
    await open(r);
  } };
}

/** The encode waits until `finish`; a fake JPEG comes out. */
function slowEncode() {
  let finish!: () => void;
  usePictureEncoder(() => new Promise<Blob>((r) => { finish = () => r(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' })); }));
  // The picture's size is read from its headers first; the encode starts after that.
  return async () => { await vi.waitFor(() => expect(finish).toBeTypeOf('function')); finish(); };
}
/** The preview read waits until `finish`. */
function slowPreview() {
  let finish: (() => void) | null = null;
  class Slow extends reader {
    override readAsDataURL(b: Blob) { finish = () => super.readAsDataURL(b); }
  }
  globalThis.FileReader = Slow as typeof FileReader;
  return () => finish?.();
}

type Move = (s: Awaited<ReturnType<typeof shell>>) => Promise<void>;
const moves: Record<string, Move> = {
  'another contact': async (s) => { await s.open(s.people[1]); },
  'a room': async (s) => { await s.room(); },
  'there and back again': async (s) => { await s.open(s.people[1]); await s.open(s.people[0]); },
  'another box': async (s) => { s.setOwn('9'.repeat(64)); await tick(); },
  'another box and back': async (s) => { s.setOwn('9'.repeat(64)); await tick(); s.setOwn((await import('../src/control/sample')).SAMPLE_OWN_ID); await tick(); },
};

describe('a picture lands only where it was chosen', () => {
  for (const [name, move] of Object.entries(moves)) {
    it(`${name} during the encode: the late picture lands nowhere`, async () => {
      const done = slowEncode();
      const s = await shell();
      await s.open(s.people[0]);
      await s.choose();
      await move(s);
      await done();
      await tick(30);
      await s.nothing();
    });

    it(`${name} during the preview read: the late picture lands nowhere`, async () => {
      const done = slowEncode();
      const s = await shell();
      await s.open(s.people[0]);
      const preview = slowPreview();
      await s.choose();
      await done();
      await tick(30);
      // Encoded, the preview still being read: nothing is chosen yet.
      expect(s.$('[data-photo-chip]')).toBeNull();
      await move(s);
      preview();
      await tick(30);
      await s.nothing();
    });
  }

  it('left alone, the same picture lands where it was chosen (the guard drops nothing it should keep)', async () => {
    const done = slowEncode();
    const s = await shell();
    await s.open(s.people[0]);
    await s.choose();
    await done();
    await vi.waitFor(() => expect(s.$('[data-photo-chip]')).not.toBeNull());
    expect(s.mount.textContent).toContain('IMG_0100.jpg');
  });

  it('"Making the picture ready" is a calm line while it works, not an error', async () => {
    slowEncode();
    const s = await shell();
    await s.open(s.people[0]);
    await s.choose();
    const note = s.$('[data-composer-note]')!;
    expect(note.hasAttribute('data-note-calm')).toBe(true);
    expect(note.classList.contains('err-note')).toBe(false);
  });

  it('the picture and its file are one: removed, the picture is gone too, and a later voice note survives a box change', async () => {
    class Recorder {
      static isTypeSupported = (t: string) => t.startsWith('audio/webm');
      state = 'inactive'; mimeType = 'audio/webm';
      ondataavailable: ((e: { data: Blob }) => void) | null = null; onstop: (() => void) | null = null;
      start() { this.state = 'recording'; }
      stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['hi']) }); this.onstop?.(); }
    }
    vi.stubGlobal('MediaRecorder', Recorder);
    localStorage.setItem('bitsov.mic.offered', '1');
    const track = { kind: 'audio', enabled: true, readyState: 'live', stop() { this.readyState = 'ended'; }, addEventListener() {}, removeEventListener() {} };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] }) } });
    const objectUrl = URL.createObjectURL;
    URL.createObjectURL = () => 'blob:voice'; const revoke = URL.revokeObjectURL; URL.revokeObjectURL = () => {};
    try {
      const done = slowEncode();
      const s = await shell();
      await s.open(s.people[0]);
      await s.choose();
      await done();
      await vi.waitFor(() => expect(s.$('[data-photo-chip]')).not.toBeNull());
      [...s.mount.querySelectorAll<HTMLButtonElement>('[data-file-chip] button')].find((b) => b.textContent === 'Remove')!.click();
      await tick();
      expect(s.$('[data-photo-chip]')).toBeNull();
      if (!s.$('[data-voice-record]')) { s.$('[data-composer-mode="file"]')!.click(); await tick(); }
      s.$('[data-voice-record="start"]')!.click();
      await vi.waitFor(() => expect(s.$('[data-voice-record="stop"]')).not.toBeNull());
      s.$('[data-voice-record="stop"]')!.click();
      await vi.waitFor(() => expect(s.$('[data-voice-preview]')).not.toBeNull());
      s.setOwn('9'.repeat(64)); await tick();
      expect(s.$('[data-voice-preview]')).not.toBeNull();
    } finally {
      URL.createObjectURL = objectUrl; URL.revokeObjectURL = revoke;
      delete (navigator as { mediaDevices?: unknown }).mediaDevices;
    }
  });

  it('a prepared picture goes away when the box changes, and the send checks its place once more', async () => {
    const done = slowEncode();
    const s = await shell();
    await s.open(s.people[0]);
    await s.choose();
    await done();
    await vi.waitFor(() => expect(s.$('[data-photo-chip]')).not.toBeNull());
    s.setOwn('9'.repeat(64)); await tick();
    await s.nothing();
    const src = (await import('node:fs')).readFileSync((await import('node:path')).resolve(__dirname, '../src/control/Shell.tsx'), 'utf8');
    const fileCase = src.slice(src.indexOf("case 'file':\n        {"), src.indexOf('props.actions.file(t, frozenFile, frozenCap)'));
    expect(fileCase).toContain('if (!photoHere(frozenFile))');
  });
});
