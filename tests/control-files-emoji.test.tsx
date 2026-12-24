import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { BIG_EMOJI_MAX, EMOJIS, bigEmojiCount, insertEmoji } from '../src/control/emoji';
import { safeImageMime } from '../src/control/frontDoorMedia';
import type { SpendView } from '../src/control/types';
import { usePictureEncoder, type Encode } from '../src/control/photoFit';
import { readFileSync } from 'node:fs';
import { heicOf } from './helpers/pictureHeaders';
import { resolve } from 'node:path';

// A real JPEG stored turned, with a made-up GPS position in its EXIF (see photo-fit.test.ts).
const GPS_JPEG = new Uint8Array(readFileSync(resolve(__dirname, 'fixtures', 'photo-gps-turned.jpg')));
const hasGpsTag = (b: Uint8Array) => { for (let i = 0; i < b.length - 1; i++) if ((b[i] === 0x88 && b[i + 1] === 0x25) || (b[i] === 0x25 && b[i + 1] === 0x88)) return true; return false; };
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

const OWN = 'aa'.repeat(32);
const A = 'bb'.repeat(32);
const IN_ID = 'cc'.repeat(32);
const BIG_ID = 'dd'.repeat(32);
const IMG_ID = 'ee'.repeat(32);
const VOICE_ID = 'ff'.repeat(32);

type Reply = (args?: Record<string, unknown>) => unknown;
type Call = { cmd: string; args?: Record<string, unknown> };

const paired = {
  state: 'paired',
  short_code: null,
  paired_at_ms: Date.now(),
  scopes: ['read', 'receive', 'spend'],
  elevated: true,
  elevation_expires_at_ms: Date.now() + 86_400_000,
};

const openBudget = () => ({
  state: 'open' as const,
  basis: 'manual' as const,
  open_until_ms: Date.now() + 600_000,
  ceiling_msat: 100_000,
  spent_msat: 0,
  rows: [{ target: A, room: false, limit_msat: 50_000, spent_msat: 0 }],
  presets: [],
  window_ms: 600_000,
  max_daily_msat: 100_000_000,
  node_grant: null,
});

function stubHost(overrides: Record<string, Reply> = {}) {
  const calls: Call[] = [];
  const callbacks = new Map<number, (e: unknown) => void>();
  const spend: SpendView = { state: 'locked', basis: null, open_until_ms: null, pending: null, window_ms: 600_000 };
  const REPLIES: Record<string, Reply> = {
    node_status: () => ({ ready: true, node_id: OWN, error: null }),
    trust_acknowledge: () => true,
    pairing_status: () => paired,
    node_overview: () => ({
      node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 1, pending_deliveries: 0,
      lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(),
    }),
    peers_list: () => [{ node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null }],
    rooms_list: () => [],
    messages_list: () => [],
    price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
    payments_overview: () => ({ balance_msat: 1_000_000, lightning_outbound_msat: 500_000, channels: [] }),
    fund_state: () => null,
    file_price: () => ({ principal_msat: 3000, max_routing_fee_msat: 5000, total_msat: 8000 }),
    spend_status: () => spend,
    budget_status: () => openBudget(),
    file_fetch: () => ({ filename: 'brief.txt', mime_type: 'text/plain', size_bytes: 2, data_b64: 'aGk=' }),
    file_save: () => ({ saved: true, filename: 'brief.txt', mime_type: 'text/plain', size_bytes: 2 }),
    voice_note_fetch: () => ({ filename: 'voice-note-1.webm', mime_type: 'audio/webm', size_bytes: 2, data_b64: 'aGk=' }),
    live_link: () => null,
    'plugin:event|listen': () => 1,
    'plugin:event|unlisten': () => null,
    ...overrides,
  };
  vi.stubGlobal('__TAURI_INTERNALS__', {
    transformCallback: (cb: (e: unknown) => void) => {
      const id = callbacks.size + 1;
      callbacks.set(id, cb);
      return id;
    },
    invoke: (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      const reply = REPLIES[cmd];
      if (!reply) return Promise.reject(new Error(`unexpected ${cmd}`));
      try { return Promise.resolve(reply(args)); } catch (e) { return Promise.reject(e); }
    },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  return { used: (cmd: string) => calls.filter((c) => c.cmd === cmd) };
}

describe('emoji helpers', () => {
  it('inserts at the caret and replaces a selection', () => {
    expect(insertEmoji('hi', '👍', 2, 2)).toEqual({ next: 'hi👍', caret: 2 + '👍'.length });
    expect(insertEmoji('hello', '🔥', 1, 4)).toEqual({ next: 'h🔥o', caret: 1 + '🔥'.length });
    expect(EMOJIS.length).toBeGreaterThan(8);
  });
});

describe('big emoji', () => {
  it.each([
    ['👍', 1], ['❤️', 1], ['😂😂', 2], ['🎉 🎉 🎉', 3], ['👍🏽', 1], ['👨‍👩‍👧', 1], ['🇩🇰', 1], ['1️⃣', 1], ['\n🙏\n', 1],
  ] as const)('%s is shown large as %i', (text, n) => {
    expect(bigEmojiCount(text)).toBe(n);
  });

  it.each([
    ['', 'empty'], ['   ', 'blank'], ['hi 👍', 'words and emoji'], ['👍.', 'punctuation'], ['😀😀😀😀', 'four emoji'],
    ['1', 'a plain digit'], ['#', 'a plain hash'], ['→', 'an arrow that is not a pictograph'], ['[file: a.png]', 'a file line'],
  ])('%j stays normal (%s)', (text) => {
    expect(bigEmojiCount(text)).toBe(0);
  });

  it('allows at most three', () => {
    expect(BIG_EMOJI_MAX).toBe(3);
    expect(bigEmojiCount(null)).toBe(0);
    expect(bigEmojiCount(undefined)).toBe(0);
  });
});

describe('received files and emoji in the thread', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });
  afterEach(() => {
    dispose?.();
    dispose = undefined;
    mount?.remove();
    vi.unstubAllGlobals();
    usePictureEncoder(null);
  });

  const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
  const text = (sel: string) => $(sel)?.textContent?.trim() ?? '';

  async function openShell() {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect([...mount.querySelectorAll('button')].some((b) => b.textContent?.includes('I understand'))).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('I understand'))!.click();
    await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
  }

  it('names an oversized response without claiming the file is over the cap', async () => {
    stubHost({
      messages_list: () => [
        { id: BIG_ID, kind: 200, sender: A, recipient: OWN, timestamp: Date.now() - 500, plaintext: '[file: long-name.bin]', payment_amount_msat: 3000 },
      ],
      file_save: () => { throw 'response too large to load safely'; },
    });
    await openShell();
    await vi.waitFor(() => expect($(`[data-received-file="${BIG_ID}"] [data-file-save]`)).not.toBeNull());
    $<HTMLButtonElement>(`[data-received-file="${BIG_ID}"] [data-file-save]`)!.click();
    await vi.waitFor(() => expect(text(`[data-received-file="${BIG_ID}"] [data-file-meta]`)).toBe('Too large to load safely · not saved'));
    expect(text(`[data-received-file="${BIG_ID}"] [data-file-meta]`)).not.toMatch(/1\.4 MB/);
    expect($(`[data-received-file="${BIG_ID}"] [data-file-save]`)).toBeNull();
  });

  it.each([
    ['an iPad', 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1', true],
    ['a computer', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', false],
  ] as const)('on %s, a saved file says where it went only when there was no save dialog', async (_device, userAgent, says) => {
    const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
    try {
    stubHost({
      messages_list: () => [
        { id: IN_ID, kind: 200, sender: A, recipient: OWN, timestamp: Date.now() - 500, plaintext: '[file: brief.txt]', payment_amount_msat: 3000 },
      ],
      file_save: () => ({ saved: true, filename: 'brief.txt', mime_type: 'text/plain', size_bytes: 2 }),
    });
    await openShell();
    await vi.waitFor(() => expect($(`[data-received-file="${IN_ID}"] [data-file-save]`)).not.toBeNull());
    expect($(`[data-received-file="${IN_ID}"] [data-file-saved-where]`)).toBeNull();
    $<HTMLButtonElement>(`[data-received-file="${IN_ID}"] [data-file-save]`)!.click();
    await vi.waitFor(() => expect(text(`[data-received-file="${IN_ID}"] [data-file-save]`)).toBe('Saved'));
    const where = $(`[data-received-file="${IN_ID}"] [data-file-saved-where]`);
    if (says) expect(where?.textContent).toBe('In the Files app, under BitSov.');
    else expect(where).toBeNull();
    } finally { ua.mockRestore(); }
  });

  it('shows size and type, saves via the host, and previews only safe image mimes as data URLs', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const host = stubHost({
      messages_list: () => [
        { id: IN_ID, kind: 200, sender: A, recipient: OWN, timestamp: Date.now() - 2000, plaintext: '[file: brief.txt]', payment_amount_msat: 3000 },
        { id: IMG_ID, kind: 200, sender: A, recipient: OWN, timestamp: Date.now() - 1000, plaintext: '[file: shot.png]', payment_amount_msat: 3000 },
        { id: BIG_ID, kind: 200, sender: A, recipient: OWN, timestamp: Date.now() - 500, plaintext: '[file: huge.bin]', payment_amount_msat: 3000 },
      ],
      file_fetch: (args) => {
        const id = String(args!.message_id);
        if (id === BIG_ID) throw 'file over 1.4 MB';
        if (id === IMG_ID) return { filename: 'shot.png', mime_type: 'image/png', size_bytes: 68, data_b64: png };
        if (id === IN_ID) return { filename: 'brief.txt', mime_type: 'text/plain', size_bytes: 2, data_b64: 'aGk=' };
        throw 'file not stored on this box';
      },
      file_save: (args) => {
        const id = String(args!.message_id);
        if (id === BIG_ID) throw 'file over 1.4 MB';
        if (id === IN_ID) return { saved: true, filename: 'brief.txt', mime_type: 'text/plain', size_bytes: 2 };
        return { saved: true, filename: 'shot.png', mime_type: 'image/png', size_bytes: 68 };
      },
    });
    await openShell();
    await vi.waitFor(() => expect($(`[data-received-file="${IN_ID}"]`)).not.toBeNull());

    // N1: text/bin are not fetched on mount — only the image preview path fetches.
    await vi.waitFor(() => expect(host.used('file_fetch').some((c) => c.args?.message_id === IMG_ID)).toBe(true));
    expect(host.used('file_fetch').every((c) => c.args?.message_id === IMG_ID)).toBe(true);

    expect($(`[data-received-file="${IN_ID}"] [data-file-preview]`)).toBeNull();
    $<HTMLButtonElement>(`[data-received-file="${IN_ID}"] [data-file-save]`)!.click();
    await vi.waitFor(() => expect(host.used('file_save')).toHaveLength(1));
    expect(host.used('file_save')[0].args).toEqual({ message_id: IN_ID });
    await vi.waitFor(() => expect(text(`[data-received-file="${IN_ID}"] [data-file-save]`)).toBe('Saved'));
    expect(text(`[data-received-file="${IN_ID}"] [data-file-meta]`)).toMatch(/2 B · plain/);

    await vi.waitFor(() => expect($(`[data-received-file="${IMG_ID}"] [data-file-preview]`)).not.toBeNull());
    const previewSrc = $<HTMLImageElement>(`[data-received-file="${IMG_ID}"] [data-file-preview]`)!.getAttribute('src') ?? '';
    expect(previewSrc.startsWith('data:image/')).toBe(true);
    expect(previewSrc).toContain(png);
    expect(safeImageMime('image/png')).toBe('image/png');
    expect(safeImageMime('image/svg+xml')).toBeNull();
    expect(safeImageMime('text/html')).toBeNull();

    $<HTMLButtonElement>(`[data-received-file="${BIG_ID}"] [data-file-save]`)!.click();
    await vi.waitFor(() => expect(text(`[data-received-file="${BIG_ID}"] [data-file-meta]`)).toMatch(/Over 1\.4 MB/));
    expect($(`[data-received-file="${BIG_ID}"] [data-file-save]`)).toBeNull();
  });

  it('does not file_fetch voice notes on mount (voice_note_fetch only on play)', async () => {
    const host = stubHost({
      messages_list: () => [
        { id: VOICE_ID, kind: 200, sender: A, recipient: OWN, timestamp: Date.now() - 1000, plaintext: '[file: voice-note-abc.webm]', payment_amount_msat: 3000 },
      ],
    });
    await openShell();
    await vi.waitFor(() => expect($(`[data-received-file="${VOICE_ID}"]`)).not.toBeNull());
    await vi.waitFor(() => expect($(`[data-voice-note="${VOICE_ID}"]`)).not.toBeNull());
    expect(host.used('file_fetch')).toHaveLength(0);
    $<HTMLButtonElement>(`[data-voice-play]`)!.click();
    await vi.waitFor(() => expect(host.used('voice_note_fetch').length).toBeGreaterThan(0));
    expect(host.used('file_fetch')).toHaveLength(0);
  });

  it('labels save I/O errors as could not save and keeps Save', async () => {
    const host = stubHost({
      messages_list: () => [
        { id: IN_ID, kind: 200, sender: A, recipient: OWN, timestamp: Date.now() - 1000, plaintext: '[file: brief.txt]', payment_amount_msat: 3000 },
      ],
      file_save: () => { throw 'could not save: disk full'; },
    });
    await openShell();
    await vi.waitFor(() => expect($(`[data-received-file="${IN_ID}"] [data-file-save]`)).not.toBeNull());
    $<HTMLButtonElement>(`[data-received-file="${IN_ID}"] [data-file-save]`)!.click();
    await vi.waitFor(() => expect(text(`[data-received-file="${IN_ID}"] [data-file-meta]`)).toMatch(/could not save/));
    expect($(`[data-received-file="${IN_ID}"] [data-file-save]`)).not.toBeNull();
    expect(host.used('file_fetch')).toHaveLength(0);
  });

  it('says an oversize picture this window cannot read is too large, with one tip, without pricing or sending it', async () => {
    usePictureEncoder(async () => { throw new Error('undecodable'); });
    const host = stubHost();
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    const input = $<HTMLInputElement>('[data-file-input]')!;
    const big = new File(['x'], 'holiday.heic', { type: 'image/heic' });
    Object.defineProperty(big, 'size', { value: 2_000_000 });
    Object.defineProperty(input, 'files', { configurable: true, value: [big] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(text('[data-composer-note]')).toMatch(/holiday\.heic is over 1\.4 MB.*Nothing was sent or paid.*Tip: save it as a JPEG, then choose it again\.$/));
    expect($('[data-file-chip] .file-name')).toBeNull();
    expect($<HTMLButtonElement>('[data-file-chip] ~ [data-send]')?.disabled ?? true).toBe(true);
    expect(host.used('file_send')).toHaveLength(0);
    // The panel stays open: a smaller file goes straight on, and the note clears.
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['hi'], 'brief.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(text('[data-file-chip] .file-name')).toBe('brief.txt'));
    expect($('[data-composer-note]')).toBeNull();
  });

  describe('a picture chosen to send', () => {
    const sent = (host: ReturnType<typeof stubHost>) => host.used('file_send')[0]?.args as { filename: string; mime_type: string; data_b64: string } | undefined;
    // Spending already approved for ten minutes (as the node grants it), so Send goes straight on.
    const open = () => ({ spend_status: () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000, granted_op: 'cd34', armed_by_request: 'ab12' }) });
    const fileSend = (args?: Record<string, unknown>) => ({ message_id: 'file-1', recipient: A, filename: args!.filename, size_bytes: 1, delivered: true, amount_msat: 3000, fee_paid_msat: 0, total_msat: 8000, max_routing_fee_msat: 5000, sent_at_ms: Date.now() });
    const choose = (f: File) => {
      const input = $<HTMLInputElement>('[data-file-input]')!;
      Object.defineProperty(input, 'files', { configurable: true, value: [f] });
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const phonePhoto = () => {
      const f = new File([new Uint8Array(GPS_JPEG)], 'IMG_0007.JPG', { type: 'image/jpeg' });
      Object.defineProperty(f, 'size', { value: 3_200_000 });
      return f;
    };

    it('a 3 MB phone photo is made smaller, shown, said, and exactly those bytes are sent', async () => {
      vi.useRealTimers();
      const out = new Uint8Array(812_345);
      out.set([0xff, 0xd8, 0xff, 0xd9]);
      const encode = vi.fn<Encode>(async () => new Blob([out], { type: 'image/jpeg' }));
      usePictureEncoder(encode);
      const host = stubHost({ file_send: fileSend, ...open() });
      await openShell();
      $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
      choose(phonePhoto());
      await vi.waitFor(() => expect($('[data-photo-chip]')).not.toBeNull());
      expect($<HTMLImageElement>('[data-photo-preview]')!.getAttribute('src')).toMatch(/^data:image\/jpeg;base64,/);
      expect(text('[data-photo-chip] .file-name')).toBe('IMG_0007.jpg');
      expect(text('[data-photo-smaller]')).toBe('The picture was made smaller so it can be sent (0.8 MB).');
      expect(text('[data-photo-place="photoNoPlace"]')).toBe('Will be sent without location data.');
      expect($('[data-composer-note]')).toBeNull();
      expect(encode).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      $<HTMLButtonElement>('[data-send]')!.click();
      await vi.waitFor(() => expect(host.used('file_send')).toHaveLength(1));
      expect(sent(host)!.filename).toBe('IMG_0007.jpg');
      expect(sent(host)!.mime_type).toBe('image/jpeg');
      const got = unb64(sent(host)!.data_b64);
      expect(got.length).toBe(out.length);
      expect(got.every((v, i) => v === out[i])).toBe(true);
    });

    it('a photo that fits goes as it is, without its GPS (a real JPEG); the Danish line says so', async () => {
      vi.useRealTimers();
      const { setLanguagePref } = await import('../src/i18n');
      try {
        usePictureEncoder(async () => { throw new Error('a fitting JPEG is never drawn again'); });
        const host = stubHost({ file_send: fileSend, ...open() });
        await openShell();
        setLanguagePref('da');
        $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
        choose(new File([new Uint8Array(GPS_JPEG)], 'IMG_0008.jpg', { type: 'image/jpeg' }));
        await vi.waitFor(() => expect($('[data-photo-chip]')).not.toBeNull());
        expect($('[data-photo-smaller]')).toBeNull();
        expect(text('[data-photo-place="photoNoPlace"]')).toBe('Sendes uden stedoplysninger.');
        await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
        $<HTMLButtonElement>('[data-send]')!.click();
        await vi.waitFor(() => expect(host.used('file_send')).toHaveLength(1));
        const bytes = unb64(sent(host)!.data_b64);
        expect(hasGpsTag(GPS_JPEG)).toBe(true);
        expect(hasGpsTag(bytes)).toBe(false);
        expect(sent(host)!.filename).toBe('IMG_0008.jpg');
        expect(bytes.length).toBeLessThan(GPS_JPEG.length);
      } finally { setLanguagePref('en'); }
    });

    it('choosing another file while a picture is made ready starts over: the late picture never lands', async () => {
      vi.useRealTimers();
      let finish!: (b: Blob) => void;
      usePictureEncoder(() => new Promise<Blob>((r) => { finish = r; }));
      const host = stubHost({ file_send: fileSend, ...open() });
      await openShell();
      $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
      choose(phonePhoto());
      await vi.waitFor(() => expect(text('[data-composer-note]')).toBe('Making the picture ready to send.'));
      expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
      choose(new File(['hi'], 'brief.txt', { type: 'text/plain' }));
      await vi.waitFor(() => expect(text('[data-file-chip] .file-name')).toBe('brief.txt'));
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
      finish(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }));
      await new Promise((r) => setTimeout(r, 30));
      expect(text('[data-file-chip] .file-name')).toBe('brief.txt');
      expect($('[data-photo-chip]')).toBeNull();
      expect(host.used('file_send')).toHaveLength(0);
    });

    it('a HEIC this window cannot read goes as it is and says the place may be in it; one that fails otherwise is refused', async () => {
      vi.useRealTimers();
      usePictureEncoder(async () => { throw new Error('undecodable'); });
      stubHost();
      await openShell();
      $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
      choose(new File([heicOf(4032, 3024)], 'IMG_0010.heic', { type: 'image/heic' }));
      await vi.waitFor(() => expect($('[data-photo-chip]')).not.toBeNull());
      expect(text('[data-photo-place="photoPlaceMayBeIn"]')).toBe('Will be sent as it is: location data may be in it.');
      expect($('[data-photo-place="photoNoPlace"]')).toBeNull();
      expect(text('[data-photo-chip] .file-name')).toBe('IMG_0010.heic');
      usePictureEncoder(async () => { throw new Error('not_encoded'); });
      choose(new File([heicOf(4032, 3024)], 'IMG_0011.heic', { type: 'image/heic' }));
      await vi.waitFor(() => expect(text('[data-composer-note]')).toBe('IMG_0011.heic could not be made ready here. Nothing was sent or paid. Tip: save it as a JPEG, then choose it again.'));
      expect($('[data-photo-chip]')).toBeNull();
      expect($('[data-file-chip] .file-name')).toBeNull();
    });

    it('a picture with too many pixels is refused at once with the tip; videos and other files keep their words', async () => {
      vi.useRealTimers();
      usePictureEncoder(async () => { throw new Error('too_many_pixels'); });
      stubHost();
      await openShell();
      $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
      const pano = new File([heicOf(12_000, 6_000)], 'pano.heic', { type: 'image/heic' });
      Object.defineProperty(pano, 'size', { value: 40_000_000 });
      choose(pano);
      await vi.waitFor(() => expect(text('[data-composer-note]')).toBe('pano.heic has too many pixels to make smaller here. Nothing was sent or paid. Tip: save it as a JPEG, then choose it again.'));
      // A tiny PNG (it fits) whose header says 10000 × 10000: refused the same way, never decoded or previewed.
      const dots = new Uint8Array(readFileSync(resolve(__dirname, 'fixtures', 'picture-see-through.png')));
      dots.set([0, 0, 0x27, 0x10, 0, 0, 0x27, 0x10], 16);
      choose(new File([dots], 'dots.png', { type: 'image/png' }));
      await vi.waitFor(() => expect(text('[data-composer-note]')).toBe('dots.png has too many pixels to make smaller here. Nothing was sent or paid. Tip: save it as a JPEG, then choose it again.'));
      expect($('[data-photo-chip]')).toBeNull();
      const video = new File(['x'], 'clip.mov', { type: 'video/quicktime' });
      Object.defineProperty(video, 'size', { value: 9_000_000 });
      choose(video);
      await vi.waitFor(() => expect(text('[data-composer-note]')).toBe('clip.mov is over 1.4 MB, too large to send. Nothing was sent or paid. Choose a smaller file.'));
    });
  });

  it('shows a message of only emoji large and leaves text, mixed text and files as bubbles', async () => {
    const E1 = '11'.repeat(32), E2 = '12'.repeat(32), T1 = '13'.repeat(32), M1 = '14'.repeat(32);
    stubHost({
      messages_list: () => [
        { id: E1, kind: 0, sender: A, recipient: OWN, timestamp: Date.now() - 4000, plaintext: '👍', payment_amount_msat: 3000 },
        { id: E2, kind: 0, sender: A, recipient: OWN, timestamp: Date.now() - 3000, plaintext: '🎉🎉', payment_amount_msat: 3000 },
        { id: T1, kind: 0, sender: A, recipient: OWN, timestamp: Date.now() - 2000, plaintext: 'hello', payment_amount_msat: 3000 },
        { id: M1, kind: 0, sender: A, recipient: OWN, timestamp: Date.now() - 1000, plaintext: 'ok 👍', payment_amount_msat: 3000 },
        { id: IN_ID, kind: 200, sender: A, recipient: OWN, timestamp: Date.now() - 500, plaintext: '[file: brief.txt]', payment_amount_msat: 3000 },
      ],
    });
    await openShell();
    const bubble = (id: string) => $(`[data-message="${id}"] .bubble`);
    await vi.waitFor(() => expect(bubble(E1)).not.toBeNull());
    expect(bubble(E1)!.classList.contains('big-emoji')).toBe(true);
    expect(bubble(E1)!.getAttribute('data-big-emoji')).toBe('1');
    expect(bubble(E1)!.textContent).toBe('👍');
    expect(bubble(E2)!.getAttribute('data-big-emoji')).toBe('2');
    for (const id of [T1, M1]) {
      expect(bubble(id)!.classList.contains('big-emoji')).toBe(false);
      expect(bubble(id)!.hasAttribute('data-big-emoji')).toBe(false);
    }
    expect(bubble(M1)!.textContent).toBe('ok 👍');
    expect(bubble(IN_ID)!.classList.contains('big-emoji')).toBe(false);
  });

  it('a draft of only emoji says it sends a message, with no second figure; text does not', async () => {
    stubHost();
    await openShell();
    await vi.waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('2000'));
    const ta = $<HTMLTextAreaElement>('[data-composer] textarea')!;
    const draft = (v: string) => { ta.value = v; ta.dispatchEvent(new Event('input', { bubbles: true })); };
    draft('👍');
    await vi.waitFor(() => expect($('[data-emoji-price]')).not.toBeNull());
    expect(text('[data-emoji-price]')).toBe('Sent as a message.');
    expect(text('[data-emoji-price]')).not.toMatch(/\d/);
    // The price is the one figure shown for it.
    expect($('[data-cost-msat]')!.textContent!.replace(/\s+/g, '')).toBe('2sats');
    draft('🎉 🎉 🎉');
    await vi.waitFor(() => expect($('[data-emoji-price]')).not.toBeNull());
    for (const v of ['ok 👍', '👍👍👍👍', '', 'hello']) {
      draft(v);
      await vi.waitFor(() => expect($('[data-emoji-price]')).toBeNull());
    }
  });

  it('opens the emoji picker inside the message bar, beside its button', async () => {
    stubHost();
    await openShell();
    $<HTMLButtonElement>('[data-emoji]')!.click();
    await vi.waitFor(() => expect($('[data-emoji-picker]')).not.toBeNull());
    expect($('[data-emoji-picker]')!.parentElement).toBe($('[data-emoji]')!.parentElement);
    expect($('[data-emoji-picker]')!.closest('[data-composer-bar]')).not.toBeNull();
  });

  it('inserts a built-in emoji at the cursor in the composer', async () => {
    stubHost();
    await openShell();
    const ta = $<HTMLTextAreaElement>('[data-composer] textarea')!;
    ta.focus();
    ta.value = 'hi';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.setSelectionRange(2, 2);
    $<HTMLButtonElement>('[data-emoji]')!.click();
    await vi.waitFor(() => expect($('[data-emoji-picker]')).not.toBeNull());
    expect($('[data-emoji-picker]')!.getAttribute('role')).toBe('group');
    expect($('[data-emoji-picker]')!.querySelectorAll('[data-emoji-pick]').length).toBe(EMOJIS.length);
    $<HTMLButtonElement>('[data-emoji-pick="👍"]')!.click();
    await vi.waitFor(() => expect(ta.value).toBe('hi👍'));
    // The picker stays open for the next pick, which lands after the first.
    expect($('[data-emoji-picker]')).not.toBeNull();
    $<HTMLButtonElement>('[data-emoji-pick="🎉"]')!.click();
    await vi.waitFor(() => expect(ta.value).toBe('hi👍🎉'));
    // Recent: newest first, kept only in this device's storage.
    expect([...document.querySelectorAll('[data-emoji-recent]')].map((b) => b.textContent)).toEqual(['🎉', '👍']);
    expect(JSON.parse(localStorage.getItem('bitsov.emoji.recent')!)).toEqual(['🎉', '👍']);
    expect($('[data-emoji-picker]')!.querySelectorAll('[data-emoji-pick]').length).toBe(EMOJIS.length);
    // A tap outside (the draft) closes it.
    ta.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect($('[data-emoji-picker]')).toBeNull();
  });
  it('keeps focus in the picker when a recent pick reorders the row, and leaves the draft caret until it has focus', async () => {
    stubHost();
    await openShell();
    const ta = $<HTMLTextAreaElement>('[data-composer] textarea')!;
    ta.focus();
    ta.value = 'hi';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.setSelectionRange(2, 2);
    $<HTMLButtonElement>('[data-emoji]')!.click();
    await vi.waitFor(() => expect($('[data-emoji-picker]')!.contains(document.activeElement)).toBe(true));
    // WebKit moves focus into a textarea on setSelectionRange: no call may reach the draft while picking.
    const select = vi.spyOn(ta, 'setSelectionRange');
    $<HTMLButtonElement>('[data-emoji-pick="👍"]')!.click();
    $<HTMLButtonElement>('[data-emoji-pick="🎉"]')!.click();
    await vi.waitFor(() => expect([...document.querySelectorAll('[data-emoji-recent]')].map((b) => b.textContent)).toEqual(['🎉', '👍']));
    // Pressing the older recent one moves it to the front; focus follows it there.
    const older = $<HTMLButtonElement>('[data-emoji-recent="👍"]')!;
    older.focus();
    // As WebKit does when a focused node is moved: the pressed button loses focus.
    older.addEventListener('click', () => older.blur(), { once: true });
    older.click();
    await vi.waitFor(() => expect([...document.querySelectorAll('[data-emoji-recent]')].map((b) => b.textContent)).toEqual(['👍', '🎉']));
    await Promise.resolve();
    expect(document.activeElement).toBe($('[data-emoji-recent="👍"]'));
    expect(ta.value).toBe('hi👍🎉👍');
    expect(select).not.toHaveBeenCalled();
    // Back in the draft, the caret is after the last pick.
    ta.focus();
    expect(select).toHaveBeenCalledTimes(1);
    expect(ta.selectionStart).toBe(ta.value.length);
  });

  it('arrow keys move between emoji, Up and Down by a row, Home and End to the ends; Enter picks', async () => {
    stubHost();
    await openShell();
    $<HTMLButtonElement>('[data-emoji]')!.click();
    await vi.waitFor(() => expect($('[data-emoji-picker]')!.contains(document.activeElement)).toBe(true));
    // On a computer the picker opens in its search; the emoji grid is its one tab stop.
    $<HTMLButtonElement>('[data-emoji-pick][tabindex="0"]')!.focus();
    const key = (k: string) => (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    const at = () => (document.activeElement as HTMLElement).getAttribute('data-emoji-pick');
    expect(at()).toBe(EMOJIS[0]);
    key('ArrowRight'); expect(at()).toBe(EMOJIS[1]);
    key('ArrowDown'); expect(at()).toBe(EMOJIS[9]);
    key('ArrowLeft'); expect(at()).toBe(EMOJIS[8]);
    key('ArrowUp'); expect(at()).toBe(EMOJIS[0]);
    // The ends stop there: no wrap, no focus lost.
    key('ArrowLeft'); expect(at()).toBe(EMOJIS[0]);
    key('ArrowUp'); expect(at()).toBe(EMOJIS[0]);
    key('End'); expect(at()).toBe(EMOJIS[EMOJIS.length - 1]);
    key('ArrowDown'); expect(at()).toBe(EMOJIS[EMOJIS.length - 1]);
    key('Home'); expect(at()).toBe(EMOJIS[0]);
    // The key was handled: the page does not scroll.
    const ev = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    // Enter on a button picks it (native button behaviour, shown here as its click).
    (document.activeElement as HTMLButtonElement).click();
    await vi.waitFor(() => expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe(EMOJIS[8]));
  });

  it('with recent emoji, the arrows go from the recent row into the grid', async () => {
    stubHost();
    await openShell();
    $<HTMLButtonElement>('[data-emoji]')!.click();
    await vi.waitFor(() => expect($('[data-emoji-picker]')).not.toBeNull());
    $<HTMLButtonElement>('[data-emoji-pick="🔥"]')!.click();
    await vi.waitFor(() => expect($('[data-emoji-recent="🔥"]')).not.toBeNull());
    $<HTMLButtonElement>('[data-emoji-recent="🔥"]')!.focus();
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    expect((document.activeElement as HTMLElement).getAttribute('data-emoji-pick')).toBe(EMOJIS[0]);
  });

  it('Down from a single recent emoji goes to the emoji drawn under it, not eight further on; Up comes back', async () => {
    stubHost();
    await openShell();
    $<HTMLButtonElement>('[data-emoji]')!.click();
    await vi.waitFor(() => expect($('[data-emoji-picker]')).not.toBeNull());
    $<HTMLButtonElement>('[data-emoji-pick="🔥"]')!.click();
    await vi.waitFor(() => expect(document.querySelectorAll('[data-emoji-recent]').length).toBe(1));
    const key = (k: string) => (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    const at = () => document.activeElement as HTMLElement;
    $<HTMLButtonElement>('[data-emoji-recent="🔥"]')!.focus();
    // The recent row holds one emoji: the grid's first row starts right under it.
    key('ArrowDown'); expect(at().getAttribute('data-emoji-pick')).toBe(EMOJIS[0]);
    key('ArrowDown'); expect(at().getAttribute('data-emoji-pick')).toBe(EMOJIS[8]);
    key('ArrowUp'); key('ArrowUp'); expect(at().getAttribute('data-emoji-recent')).toBe('🔥');
    // From further along the grid's first row, Up still lands on the one recent emoji.
    $<HTMLButtonElement>(`[data-emoji-pick="${EMOJIS[5]}"]`)!.focus();
    key('ArrowUp'); expect(at().getAttribute('data-emoji-recent')).toBe('🔥');
    // The top row stops there.
    key('ArrowUp'); expect(at().getAttribute('data-emoji-recent')).toBe('🔥');
  });

  it('Up and Down follow the rows as drawn: padding and the gaps between emoji do not shift the column', async () => {
    stubHost();
    await openShell();
    $<HTMLButtonElement>('[data-emoji]')!.click();
    await vi.waitFor(() => expect($('[data-emoji-picker]')!.contains(document.activeElement)).toBe(true));
    // On a computer the picker opens in its search; the emoji grid is its one tab stop.
    $<HTMLButtonElement>('[data-emoji-pick][tabindex="0"]')!.focus();
    // A 240px picker with 8px padding and 2px gaps holds eight 26px buttons a row
    // (8 × 26 + 7 × 2 = 222 of the 224 inside), though 240 / 26 rounds down to nine.
    const picker = $<HTMLElement>('[data-emoji-picker]')!;
    const buttons = [...picker.querySelectorAll<HTMLButtonElement>('[data-emoji-pick]')];
    Object.defineProperty(picker, 'clientWidth', { configurable: true, value: 240 });
    buttons.forEach((b, i) => {
      const left = 8 + (i % 8) * 28;
      const top = 8 + Math.floor(i / 8) * 30;
      Object.defineProperty(b, 'offsetWidth', { configurable: true, value: 26 });
      b.getBoundingClientRect = () => ({ left, top, width: 26, height: 28, right: left + 26, bottom: top + 28, x: left, y: top, toJSON: () => ({}) });
    });
    const key = (k: string) => (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    const at = () => (document.activeElement as HTMLElement).getAttribute('data-emoji-pick');
    expect(at()).toBe(EMOJIS[0]);
    key('ArrowDown'); expect(at()).toBe(EMOJIS[8]);
    key('ArrowDown'); expect(at()).toBe(EMOJIS[16]);
    key('ArrowUp'); expect(at()).toBe(EMOJIS[8]);
    buttons[7].focus();
    key('ArrowDown'); expect(at()).toBe(EMOJIS[15]);
  });

  it('search in the picker finds Danish and English words; a flag and a ZWJ family insert as one character', async () => {
    stubHost();
    await openShell();
    const ta = $<HTMLTextAreaElement>('[data-composer] textarea')!;
    ta.focus();
    ta.value = 'hi';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.setSelectionRange(2, 2);
    $<HTMLButtonElement>('[data-emoji]')!.click();
    await vi.waitFor(() => expect($('[data-emoji-picker]')).not.toBeNull());
    const search = $<HTMLInputElement>('[data-emoji-search]')!;
    expect(search.getAttribute('aria-label')).toBeTruthy();
    const find = (q: string) => { search.value = q; search.dispatchEvent(new Event('input', { bubbles: true })); };
    find('hjerte');
    await vi.waitFor(() => expect($('[data-emoji-pick="❤️"]')).not.toBeNull());
    find('heart');
    await vi.waitFor(() => expect($('[data-emoji-pick="❤️"]')).not.toBeNull());
    expect($('[data-emoji-pick="🦩"]')).toBeNull();
    find('danmark');
    await vi.waitFor(() => expect($('[data-emoji-pick="🇩🇰"]')).not.toBeNull());
    $<HTMLButtonElement>('[data-emoji-pick="🇩🇰"]')!.click();
    await vi.waitFor(() => expect(ta.value).toBe('hi🇩🇰'));
    find('family');
    await vi.waitFor(() => expect($('[data-emoji-pick="👨‍👩‍👧‍👦"]')).not.toBeNull());
    $<HTMLButtonElement>('[data-emoji-pick="👨‍👩‍👧‍👦"]')!.click();
    await vi.waitFor(() => expect(ta.value).toBe('hi🇩🇰👨‍👩‍👧‍👦'));
    const parts = [...new ((Intl as unknown as { Segmenter: new (l?: string, o?: { granularity: 'grapheme' }) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter)(undefined, { granularity: 'grapheme' }).segment(ta.value)].map((g) => g.segment);
    expect(parts).toEqual(['h', 'i', '🇩🇰', '👨‍👩‍👧‍👦']);
    // Both are recent now, newest first, and come back after a restart.
    expect(JSON.parse(localStorage.getItem('bitsov.emoji.recent')!)).toEqual(['👨‍👩‍👧‍👦', '🇩🇰']);
  });

  it('Enter in the emoji search never submits the composer or sends: blank, unmatched or matched', async () => {
    const host = stubHost();
    await openShell();
    const form = $<HTMLFormElement>('[data-composer]')!;
    let submits = 0;
    form.addEventListener('submit', () => { submits += 1; });
    const ta = $<HTMLTextAreaElement>('[data-composer] textarea')!;
    ta.focus();
    ta.value = 'hello';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    $<HTMLButtonElement>('[data-emoji]')!.click();
    await vi.waitFor(() => expect($('[data-emoji-search]')).not.toBeNull());
    const search = $<HTMLInputElement>('[data-emoji-search]')!;
    search.focus();
    const find = (q: string) => { search.value = q; search.dispatchEvent(new Event('input', { bubbles: true })); };
    // A browser submits a form on Enter in a text field unless the keydown is cancelled.
    const enter = () => {
      const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      search.dispatchEvent(e);
      return e.defaultPrevented;
    };
    find('');
    expect(enter(), 'blank').toBe(true);
    find('zzqqxxnothing');
    await vi.waitFor(() => expect($('.emoji-empty')).not.toBeNull());
    expect(enter(), 'unmatched').toBe(true);
    find('heart');
    await vi.waitFor(() => expect($('[data-emoji-pick="❤️"]')).not.toBeNull());
    // Enter that confirms a character being composed is the input method's: not cancelled, nothing picked.
    const composing = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    Object.defineProperty(composing, 'keyCode', { value: 229 });
    search.dispatchEvent(composing);
    expect(composing.defaultPrevented, 'composing').toBe(false);
    expect(ta.value).toBe('hello');
    expect(enter(), 'matched').toBe(true);
    await vi.waitFor(() => expect(ta.value.startsWith('hello')).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    expect(submits).toBe(0);
    expect(host.used('message_send')).toEqual([]);
    expect(host.used('spend_request')).toEqual([]);
  });

  it.each([
    ['isComposing', { isComposing: true }],
    ['keyCode 229 with isComposing false', { keyCode: 229 }],
  ] as const)('a composing Enter in the emoji search confirms the character, and the browser\'s submit from it never sends (%s)', async (_name, how) => {
    const host = stubHost();
    await openShell();
    const form = $<HTMLFormElement>('[data-composer]')!;
    const ta = $<HTMLTextAreaElement>('[data-composer] textarea')!;
    ta.focus();
    ta.value = 'a paid draft';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    const send = $<HTMLButtonElement>('[data-composer] [data-send]')!;
    $<HTMLButtonElement>('[data-emoji]')!.click();
    await vi.waitFor(() => expect($('[data-emoji-search]')).not.toBeNull());
    const search = $<HTMLInputElement>('[data-emoji-search]')!;
    // The search field is in the composer's form: a browser may submit the form from it.
    expect(form.contains(search)).toBe(true);
    search.focus();
    // An input method is composing a character in the search; Enter confirms it.
    search.value = 'ハート';
    const down = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: 'isComposing' in how });
    if ('keyCode' in how) Object.defineProperty(down, 'keyCode', { value: how.keyCode });
    expect(down.isComposing).toBe('isComposing' in how);
    search.dispatchEvent(down);
    // The input method's own: not cancelled (the character is confirmed), nothing picked.
    expect(down.defaultPrevented).toBe(false);
    expect(search.value).toBe('ハート');
    expect(ta.value).toBe('a paid draft');
    // What a browser then does with an Enter it was left: submit the form, by its default button.
    let submitted = 0;
    form.addEventListener('submit', () => { submitted += 1; });
    form.requestSubmit(send);
    expect(submitted).toBe(1);
    search.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
    await new Promise((r) => setTimeout(r, 50));
    expect(host.used('message_send')).toEqual([]);
    expect(host.used('spend_request')).toEqual([]);
    expect(ta.value).toBe('a paid draft');
    // The Send button itself still sends from the same form.
    send.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    send.click();
    await vi.waitFor(() => expect(host.used('message_send').length + host.used('spend_request').length).toBeGreaterThan(0));
  });

  it('Enter in a payment field of the same form never sends: only the Send button does', async () => {
    const host = stubHost();
    await openShell();
    const form = $<HTMLFormElement>('[data-composer]')!;
    const fields = [...form.querySelectorAll<HTMLElement>('input:not([type="file"]), select, textarea')].filter((f) => f !== $('[data-composer] textarea'));
    // Every field the form holds besides the message box is listed here (none unknown).
    for (const f of fields) expect(f.matches('[data-emoji-search], [data-pay-pubkey], [data-pay-note], [data-pay-invoice], [data-pay-amount], [data-request-note], [data-contact-owner-command]'), f.outerHTML.slice(0, 80)).toBe(true);
    const ta = $<HTMLTextAreaElement>('[data-composer] textarea')!;
    ta.value = 'a paid draft';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    const send = $<HTMLButtonElement>('[data-composer] [data-send]')!;
    // A field of the form (built here as any other field there is): Enter, then the browser's submit.
    const field = document.createElement('input');
    form.appendChild(field);
    field.focus();
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    form.requestSubmit(send);
    await new Promise((r) => setTimeout(r, 200));
    expect(host.used('message_send')).toEqual([]);
    expect(host.used('spend_request')).toEqual([]);
    expect(ta.value).toBe('a paid draft');
    field.remove();
  });

  it('Down from the search lands on the first result, not a row further', async () => {
    stubHost();
    await openShell();
    $<HTMLButtonElement>('[data-emoji]')!.click();
    await vi.waitFor(() => expect($('[data-emoji-search]')).not.toBeNull());
    const search = $<HTMLInputElement>('[data-emoji-search]')!;
    search.focus();
    search.value = 'face';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect(document.querySelectorAll('[data-emoji-pick]').length).toBeGreaterThan(16));
    const first = $<HTMLButtonElement>('[data-emoji-pick]')!;
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(first);
  });

  it('Down from an empty search lands on the first recent emoji, not past the recents row', async () => {
    localStorage.setItem('bitsov.emoji.recent', JSON.stringify(['🦩', '👍']));
    stubHost();
    await openShell();
    $<HTMLButtonElement>('[data-emoji]')!.click();
    await vi.waitFor(() => expect($('[data-emoji-search]')).not.toBeNull());
    const search = $<HTMLInputElement>('[data-emoji-search]')!;
    search.focus();
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe($('[data-emoji-recent="🦩"]'));
  });

  it('clearing the search marks the first tab again, as the list is back at its top', async () => {
    localStorage.setItem('bitsov.emoji.recent', JSON.stringify(['🦩']));
    stubHost();
    await openShell();
    $<HTMLButtonElement>('[data-emoji]')!.click();
    await vi.waitFor(() => expect($('[data-emoji-tab="flags"]')).not.toBeNull());
    $<HTMLButtonElement>('[data-emoji-tab="flags"]')!.click();
    expect($('[data-emoji-tab="flags"]')!.getAttribute('aria-current')).toBe('true');
    const search = $<HTMLInputElement>('[data-emoji-search]')!;
    const find = (q: string) => { search.value = q; search.dispatchEvent(new Event('input', { bubbles: true })); };
    find('heart');
    await vi.waitFor(() => expect($('[data-emoji-tab]')).toBeNull());
    find('');
    await vi.waitFor(() => expect($('[data-emoji-tab]')).not.toBeNull());
    expect($('[data-emoji-tab="recent"]')!.getAttribute('aria-current')).toBe('true');
    expect($('[data-emoji-tab="flags"]')!.getAttribute('aria-current')).toBeNull();
  });

  it('category tabs are labelled buttons, one per category, and a recent non-legacy emoji shows first', async () => {
    localStorage.setItem('bitsov.emoji.recent', JSON.stringify(['🦩']));
    stubHost();
    await openShell();
    $<HTMLButtonElement>('[data-emoji]')!.click();
    await vi.waitFor(() => expect($('[data-emoji-picker]')).not.toBeNull());
    const tabs = [...document.querySelectorAll<HTMLButtonElement>('[data-emoji-tab]')];
    expect(tabs.map((t) => t.getAttribute('data-emoji-tab'))).toEqual(['recent', 'people', 'nature', 'food', 'activities', 'travel', 'objects', 'symbols', 'flags']);
    for (const t of tabs) expect(t.getAttribute('aria-label')).toBeTruthy();
    expect([...document.querySelectorAll('[data-emoji-recent]')].map((b) => b.textContent)).toEqual(['🦩']);
  });

  it('a mouse or touch press into the draft keeps the place it pressed; only a keyboard return moves the caret', async () => {
    stubHost();
    await openShell();
    const ta = $<HTMLTextAreaElement>('[data-composer] textarea')!;
    ta.focus();
    ta.value = 'hello';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.setSelectionRange(5, 5);
    $<HTMLButtonElement>('[data-emoji]')!.click();
    await vi.waitFor(() => expect($('[data-emoji-picker]')!.contains(document.activeElement)).toBe(true));
    $<HTMLButtonElement>('[data-emoji-pick="👍"]')!.click();
    await vi.waitFor(() => expect(ta.value).toBe('hello👍'));
    const select = vi.spyOn(ta, 'setSelectionRange');
    // A press into the text: pointerdown comes first, then focus. The press picks its own place.
    ta.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    ta.focus();
    expect(select).not.toHaveBeenCalled();
  });

  describe('the emoji picker by keyboard', () => {
    const openPicker = async () => {
      $<HTMLButtonElement>('[data-emoji]')!.click();
      await vi.waitFor(() => expect($('[data-emoji-picker]')!.contains(document.activeElement)).toBe(true));
      return $<HTMLElement>('[data-emoji-picker]')!;
    };
    const stops = (picker: HTMLElement) => [...picker.querySelectorAll<HTMLElement>('button, input')].filter((b) => b.tabIndex >= 0);
    const emojiStops = (picker: HTMLElement) => stops(picker).filter((b) => b.matches('[data-emoji-pick], [data-emoji-recent]'));
    const key = (k: string, at = document.activeElement as HTMLElement) => at.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    const escape = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    it('the emoji are one tab stop that the arrows move; a new search starts it at the first result', async () => {
      stubHost();
      await openShell();
      const picker = await openPicker();
      // Search, tone, the category tabs and one emoji, not 1,900 emoji.
      expect(stops(picker).length).toBeLessThanOrEqual(2 + 8 + 1);
      expect(emojiStops(picker).map((b) => b.getAttribute('data-emoji-pick'))).toEqual([EMOJIS[0]]);
      emojiStops(picker)[0].focus();
      key('ArrowRight');
      expect(emojiStops(picker).map((b) => b.getAttribute('data-emoji-pick'))).toEqual([EMOJIS[1]]);
      expect(document.activeElement).toBe(emojiStops(picker)[0]);
      const search = $<HTMLInputElement>('[data-emoji-search]')!;
      search.focus();
      search.value = 'hjerte';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.waitFor(() => expect(emojiStops(picker).map((b) => b.getAttribute('data-emoji-pick'))).toEqual(['❤️']));
      // Labels for a screen reader stay on every emoji.
      for (const b of picker.querySelectorAll('[data-emoji-pick]')) expect(b.getAttribute('aria-label')).toBeTruthy();
    });

    it('opens in the search on a computer, and on the emoji on a touch screen (no keyboard pops up)', async () => {
      stubHost();
      await openShell();
      await openPicker();
      expect(document.activeElement).toBe($('[data-emoji-search]'));
      escape();
      const real = window.matchMedia.bind(window);
      vi.stubGlobal('matchMedia', (q: string) => (/pointer|hover/.test(q) ? { ...real(q), matches: false, media: q } : real(q)));
      await openPicker();
      expect(document.activeElement).toBe($(`[data-emoji-pick="${EMOJIS[0]}"]`));
      expect(document.activeElement).not.toBe($('[data-emoji-search]'));
    });

    it('Enter in the search takes the first result: "hjerte" puts ❤️ in the draft', async () => {
      stubHost();
      await openShell();
      await openPicker();
      const search = $<HTMLInputElement>('[data-emoji-search]')!;
      search.value = 'hjerte';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      key('Enter', search);
      await vi.waitFor(() => expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('❤️'));
    });

    it('after a skin tone is chosen, focus is on the tone button, not the page', async () => {
      stubHost();
      await openShell();
      const picker = await openPicker();
      const toggle = $<HTMLButtonElement>('[data-emoji-tone-toggle]')!;
      toggle.click();
      await vi.waitFor(() => expect($('[data-emoji-tone="3"]')).not.toBeNull());
      $<HTMLButtonElement>('[data-emoji-tone="3"]')!.focus();
      $<HTMLButtonElement>('[data-emoji-tone="3"]')!.click();
      await vi.waitFor(() => expect($('[data-emoji-tone="3"]')).toBeNull());
      expect(document.activeElement).toBe(toggle);
      expect(picker.contains(document.activeElement)).toBe(true);
      expect(toggle.getAttribute('aria-label')).toMatch(/: /);
    });

    it('Escape goes back to the draft with its text and caret as they were', async () => {
      stubHost();
      await openShell();
      const ta = $<HTMLTextAreaElement>('[data-composer] textarea')!;
      ta.focus();
      ta.value = 'Hej verden';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.setSelectionRange(4, 4);
      await openPicker();
      escape();
      expect($('[data-emoji-picker]')).toBeNull();
      expect(document.activeElement).toBe(ta);
      expect([ta.value, ta.selectionStart, ta.selectionEnd]).toEqual(['Hej verden', 4, 4]);
      // After a pick, the caret is after the emoji.
      await openPicker();
      $<HTMLButtonElement>('[data-emoji-pick="👍"]')!.click();
      await vi.waitFor(() => expect(ta.value).toBe('Hej 👍verden'));
      escape();
      expect(document.activeElement).toBe(ta);
      expect([ta.selectionStart, ta.selectionEnd]).toEqual([4 + '👍'.length, 4 + '👍'.length]);
    });
  });
});
