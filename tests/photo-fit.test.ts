import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  browserEncode, fitPicture, isPicture, jpegInfo, megabytes, pngInfo, PHOTO_DATA_URL_MAX_BYTES, PHOTO_EDGES, PHOTO_MAX_EDGE, PHOTO_MAX_PIXELS,
  PHOTO_QUALITIES, PHOTO_TARGET_BYTES, pictureSize, placeLine, stripJpeg, stripPng, type Encode, type FitResult, type PlaceLine,
} from '../src/control/photoFit';
import { FILE_MAX_BYTES } from '../src/control/voice';
import { heicOf, webpOf } from './helpers/pictureHeaders';
import { crc32 } from 'node:zlib';

const HEIC = heicOf(4032, 3024);

/*
 * Real bytes: a 64×32 JPEG (left red, right blue) stored turned (EXIF Orientation 6) with a
 * made-up GPS position and a camera name in its EXIF, and a 16×16 PNG, half see-through, with a
 * text chunk holding a made-up position. Both were written by an ordinary image library.
 */
const fixture = (name: string) => new Uint8Array(readFileSync(resolve(__dirname, 'fixtures', name)));
const JPEG = fixture('photo-gps-turned.jpg');
const PNG = fixture('picture-see-through.png');
const ascii = (b: Uint8Array) => Array.from(b, (c) => (c >= 32 && c < 127 ? String.fromCharCode(c) : '.')).join('');
const bytes = async (f: Blob) => new Uint8Array(await f.arrayBuffer());
/** Everything from the start of scan (the picture itself). */
const scan = (b: Uint8Array) => { for (let i = 2; i < b.length - 1; i++) if (b[i] === 0xff && b[i + 1] === 0xda) return b.subarray(i); return null; };
/** EXIF GPS pointer tag 0x8825 in either byte order. */
const hasGpsTag = (b: Uint8Array) => { for (let i = 0; i < b.length - 1; i++) if ((b[i] === 0x88 && b[i + 1] === 0x25) || (b[i] === 0x25 && b[i + 1] === 0x88)) return true; return false; };

/** A fake encoder: answers a JPEG of the size a quality and an edge would give, and records each call. */
function fakeEncoder(sizeFor: (edge: number, quality: number) => number) {
  const calls: { maxEdge: number; quality: number }[] = [];
  const encode: Encode = async (_source, { maxEdge, quality }) => {
    calls.push({ maxEdge, quality });
    const out = new Uint8Array(sizeFor(maxEdge, quality));
    out.set([0xff, 0xd8, 0xff, 0xd9]);
    return new Blob([out], { type: 'image/jpeg' });
  };
  return { encode, calls };
}
const big = (b: Uint8Array, name: string, type: string, size: number) => {
  const f = new File([new Uint8Array(b)], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
};

describe('the bytes as they are', () => {
  it('reads the JPEG\'s size and turn, and its hidden place data is there to begin with', () => {
    expect(jpegInfo(JPEG)).toEqual({ width: 64, height: 32, orientation: 6 });
    expect(hasGpsTag(JPEG)).toBe(true);
    expect(ascii(JPEG)).toContain('TestCam');
    expect(pngInfo(PNG)).toEqual({ width: 16, height: 16, alpha: true });
    expect(ascii(PNG)).toContain('GPS 55.676100');
  });
});

describe('a picture that fits goes as it is, without its place data', () => {
  it('a JPEG with GPS: the EXIF goes, the turn stays, the picture itself is byte for byte the same', async () => {
    const r = await fitPicture(new File([new Uint8Array(JPEG)], 'IMG_0001.JPG', { type: 'image/jpeg' }));
    expect(r.kind).toBe('as_is');
    if (r.kind !== 'as_is') return;
    expect(r.clean).toBe(true);
    expect(r.file.name).toBe('IMG_0001.JPG');
    expect(r.file.type).toBe('image/jpeg');
    const out = await bytes(r.file);
    expect(hasGpsTag(out)).toBe(false);
    expect(ascii(out)).not.toContain('TestCam');
    expect(jpegInfo(out)).toEqual({ width: 64, height: 32, orientation: 6 });
    expect(Array.from(scan(out)!)).toEqual(Array.from(scan(JPEG)!));
    expect(out.length).toBeLessThan(JPEG.length);
  });

  it('an upright JPEG keeps no EXIF at all', async () => {
    const upright = stripJpeg(JPEG)!;
    // Turn the kept orientation to 1 (upright), then strip again: nothing EXIF is left.
    const at = ascii(upright).indexOf('Exif');
    const copy = new Uint8Array(upright);
    const ori = copy.findIndex((v, i) => i > at && copy[i - 1] === 0x01 && v === 0x12) + 7;
    copy[ori] = 1;
    expect(jpegInfo(copy)!.orientation).toBe(1);
    expect(ascii(stripJpeg(copy)!)).not.toContain('Exif');
  });

  it('a PNG: its text chunks go; the see-through pixels and every other chunk stay', async () => {
    const r = await fitPicture(new File([new Uint8Array(PNG)], 'Screenshot.png', { type: 'image/png' }));
    expect(r.kind).toBe('as_is');
    if (r.kind !== 'as_is') return;
    expect(r.clean).toBe(true);
    const out = await bytes(r.file);
    expect(ascii(out)).not.toContain('GPS');
    expect(ascii(out)).not.toContain('tEXt');
    expect(pngInfo(out)).toEqual({ width: 16, height: 16, alpha: true });
    expect(ascii(out)).toContain('IDAT');
    expect(ascii(out).endsWith('IEND.B`.')).toBe(true);
  });

  it('a GIF or WebP that fits goes untouched, and is not said to be clean', async () => {
    const gif = new File(['GIF89a'], 'wave.gif', { type: 'image/gif' });
    const r = await fitPicture(gif, { encode: () => { throw new Error('no encode'); } });
    expect(r).toEqual({ kind: 'as_is', file: gif, clean: false, preview: false });
  });

  it('not a picture: the old rules hold', async () => {
    for (const f of [new File(['x'], 'clip.mov', { type: 'video/quicktime' }), new File(['x'], 'brief.pdf', { type: 'application/pdf' }), new File(['x'], 'note.txt', { type: 'text/plain' })]) {
      expect(isPicture(f)).toBe(false);
      expect(await fitPicture(f)).toEqual({ kind: 'not_picture' });
    }
    expect(isPicture(new File(['x'], 'IMG_0002.HEIC', { type: '' }))).toBe(true);
  });
});

describe('a picture over the limit is drawn again as JPEG until it fits with a margin', () => {
  it('a 3 MB phone photo: longest side 2048 first, quality stepped down, a .jpg that fits', async () => {
    const { encode, calls } = fakeEncoder((_edge, q) => (q >= 0.7 ? 1_500_000 : 800_000));
    const r = await fitPicture(big(JPEG, 'IMG_0003.jpeg', 'image/jpeg', 3_000_000), { encode });
    expect(r.kind).toBe('smaller');
    if (r.kind !== 'smaller') return;
    expect(calls).toEqual([{ maxEdge: PHOTO_MAX_EDGE, quality: 0.85 }, { maxEdge: 2048, quality: 0.75 }, { maxEdge: 2048, quality: 0.65 }]);
    expect(r.file.name).toBe('IMG_0003.jpg');
    expect(r.file.type).toBe('image/jpeg');
    expect(r.file.size).toBe(800_000);
    expect(r.file.size).toBeLessThanOrEqual(PHOTO_TARGET_BYTES);
    expect(PHOTO_TARGET_BYTES).toBeLessThan(FILE_MAX_BYTES);
  });

  it('a size just under the limit but over the margin is not enough', async () => {
    const { encode, calls } = fakeEncoder((_e, q) => (q > 0.6 ? FILE_MAX_BYTES - 10 : 900_000));
    const r = await fitPicture(big(PNG, 'Screenshot 2026.png', 'image/png', 4_000_000), { encode });
    expect(r.kind).toBe('smaller');
    expect(calls.length).toBe(4);
    if (r.kind === 'smaller') expect(r.file.name).toBe('Screenshot 2026.jpg');
  });

  it('smaller sides are tried when the qualities alone do not fit; nothing that never fits is sent', async () => {
    const { encode, calls } = fakeEncoder((edge) => (edge <= 1280 ? 700_000 : 2_000_000));
    const r = await fitPicture(big(JPEG, 'pano.jpg', 'image/jpeg', 9_000_000), { encode });
    expect(r.kind).toBe('smaller');
    expect(calls[calls.length - 1]).toEqual({ maxEdge: 1280, quality: 0.85 });
    const never = fakeEncoder(() => 2_000_000);
    expect(await fitPicture(big(JPEG, 'pano.jpg', 'image/jpeg', 9_000_000), { encode: never.encode })).toEqual({ kind: 'refused', why: 'too_large' });
    expect(never.calls.length).toBe(PHOTO_EDGES.length * PHOTO_QUALITIES.length);
  });

  it('a picture with too many pixels is refused before anything is drawn', async () => {
    // A JPEG header that says 10000 × 10000.
    const head = new Uint8Array(JPEG);
    const sof = head.findIndex((v, i) => head[i - 1] === 0xff && v === 0xc0);
    head.set([10000 >> 8, 10000 & 0xff, 10000 >> 8, 10000 & 0xff], sof + 4);
    expect(jpegInfo(head)!.width).toBe(10000);
    const { encode, calls } = fakeEncoder(() => 1);
    expect(await fitPicture(big(head, 'huge.jpg', 'image/jpeg', 30_000_000), { encode })).toEqual({ kind: 'refused', why: 'too_many_pixels' });
    expect(calls).toHaveLength(0);
    // A HEIC that names a size over the limit in its own header: refused, nothing decodes it.
    expect(await fitPicture(big(heicOf(12_000, 6_000), 'huge.heic', 'image/heic', 30_000_000), { encode })).toEqual({ kind: 'refused', why: 'too_many_pixels' });
    expect(calls).toHaveLength(0);
    // The encoder's own check holds too, where a header under-states the size.
    const tooMany: Encode = async () => { throw new Error('too_many_pixels'); };
    expect(await fitPicture(big(HEIC, 'odd.heic', 'image/heic', 30_000_000), { encode: tooMany })).toEqual({ kind: 'refused', why: 'too_many_pixels' });
  });

  it('a picture that cannot be read, or takes too long, is refused, never waited on', async () => {
    const broken: Encode = async () => { throw new Error('undecodable'); };
    expect(await fitPicture(big(JPEG, 'odd.jpg', 'image/jpeg', 3_000_000), { encode: broken })).toEqual({ kind: 'refused', why: 'undecodable' });
    vi.useFakeTimers();
    try {
      const hang: Encode = () => new Promise(() => {});
      const r = fitPicture(big(JPEG, 'slow.jpg', 'image/jpeg', 3_000_000), { encode: hang, timeoutMs: 1000 });
      await vi.advanceTimersByTimeAsync(1001);
      expect(await r).toEqual({ kind: 'refused', why: 'failed' });
    } finally { vi.useRealTimers(); }
  });
});

describe('HEIC', () => {
  it('always goes as JPEG (the other side shows a HEIC by its name only), even when it fits', async () => {
    const { encode, calls } = fakeEncoder(() => 300_000);
    const r = await fitPicture(new File([new Uint8Array(HEIC)], 'IMG_0004.HEIC', { type: 'image/heic' }), { encode });
    expect(r.kind).toBe('smaller');
    if (r.kind === 'smaller') { expect(r.file.name).toBe('IMG_0004.jpg'); expect(r.file.type).toBe('image/jpeg'); }
    expect(calls).toHaveLength(1);
  });

  it('a HEIC this window cannot read: one that fits goes as before; one over the limit is refused', async () => {
    const cannot: Encode = async () => { throw new Error('undecodable'); };
    const small = new File([new Uint8Array(HEIC)], 'IMG_0005.heic', { type: 'image/heic' });
    expect(await fitPicture(small, { encode: cannot })).toEqual({ kind: 'as_is', file: small, clean: false, preview: false });
    expect(await fitPicture(big(HEIC, 'IMG_0006.heic', 'image/heic', 3_000_000), { encode: cannot })).toEqual({ kind: 'refused', why: 'undecodable' });
  });

  it('a HEIC that fits but has too many pixels, takes too long or is not encoded is refused, never sent as the original', async () => {
    const small = () => new File([new Uint8Array(HEIC)], 'IMG_0007.heic', { type: 'image/heic' });
    const tooMany: Encode = async () => { throw new Error('too_many_pixels'); };
    expect(await fitPicture(small(), { encode: tooMany })).toEqual({ kind: 'refused', why: 'too_many_pixels' });
    const notEncoded: Encode = async () => { throw new Error('not_encoded'); };
    expect(await fitPicture(small(), { encode: notEncoded })).toEqual({ kind: 'refused', why: 'failed' });
    vi.useFakeTimers();
    try {
      const hang: Encode = () => new Promise(() => {});
      const r = fitPicture(small(), { encode: hang, timeoutMs: 1000 });
      await vi.advanceTimersByTimeAsync(1001);
      expect(await r).toEqual({ kind: 'refused', why: 'failed' });
    } finally { vi.useRealTimers(); }
  });
});

describe('the image element fallback (the app shows images from data: only, never blob:)', () => {
  it('a picture the bitmap decoder cannot read goes to the image element as a data: URL; no blob: URL is ever made', async () => {
    const srcs: string[] = [];
    const desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!;
    const created = vi.spyOn(URL, 'createObjectURL');
    const bitmap = vi.fn(async () => { throw new Error('no'); });
    vi.stubGlobal('createImageBitmap', bitmap);
    Object.defineProperty(HTMLImageElement.prototype, 'src', { configurable: true, get() { return desc.get!.call(this); }, set(v: string) { if (v) srcs.push(v); desc.set!.call(this, v); } });
    const decode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockRejectedValue(new Error('no'));
    try {
      const heic = new File([new Uint8Array([1, 2, 3])], 'IMG_0008.heic', { type: 'image/heic' });
      await expect(browserEncode(heic, { maxEdge: 2048, quality: 0.8, maxPixels: PHOTO_MAX_PIXELS })).rejects.toThrow('undecodable');
      expect(bitmap).toHaveBeenCalledTimes(1);
      expect(decode).toHaveBeenCalledTimes(1);
      expect(srcs).toHaveLength(1);
      expect(srcs[0].startsWith('data:image/heic;base64,')).toBe(true);
      expect(srcs.some((s) => s.startsWith('blob:'))).toBe(false);
      expect(created).not.toHaveBeenCalled();
      // Bounded: a picture over the data: URL limit is refused before any copy is made.
      const huge = big(new Uint8Array(8), 'IMG_0009.heic', 'image/heic', PHOTO_DATA_URL_MAX_BYTES + 1);
      await expect(browserEncode(huge, { maxEdge: 2048, quality: 0.8, maxPixels: PHOTO_MAX_PIXELS })).rejects.toThrow('undecodable');
      expect(srcs).toHaveLength(1);
      expect(decode).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(HTMLImageElement.prototype, 'src', desc);
      decode.mockRestore(); created.mockRestore(); vi.unstubAllGlobals();
    }
  });

  it('the source says no blob: anywhere it gives an image', () => {
    const src = readFileSync(resolve(__dirname, '../src/control/photoFit.ts'), 'utf8');
    expect(src).not.toMatch(/createObjectURL/);
  });
});

/** The fixture with fill bytes (extra 0xFF) before every marker after the start, the picture data's too. */
function withFill(b: Uint8Array): Uint8Array {
  const out: number[] = [0xff, 0xd8];
  let i = 2;
  while (i < b.length) {
    const marker = b[i + 1];
    out.push(0xff, 0xff, 0xff);
    if (marker === 0xda) { out.push(...b.subarray(i)); break; }
    const len = (b[i + 2] << 8) | b[i + 3];
    out.push(...b.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  return Uint8Array.from(out);
}

describe('fill bytes between JPEG blocks', () => {
  it('are read and stripped by the same walk: the EXIF with GPS goes, the picture data stays', async () => {
    const filled = withFill(JPEG);
    expect(filled.length).toBeGreaterThan(JPEG.length);
    expect(hasGpsTag(filled)).toBe(true);
    expect(jpegInfo(filled)).toEqual(jpegInfo(JPEG));
    const out = stripJpeg(filled)!;
    expect(out).not.toBeNull();
    expect(hasGpsTag(out)).toBe(false);
    expect(jpegInfo(out)!.orientation).toBe(6);
    expect(Array.from(scan(out)!)).toEqual(Array.from(scan(JPEG)!));
    const r = await fitPicture(new File([new Uint8Array(filled)], 'filled.jpg', { type: 'image/jpeg' }));
    expect(r.kind === 'as_is' && r.clean).toBe(true);
    if (r.kind === 'as_is') expect(hasGpsTag(await bytes(r.file))).toBe(false);
  });
});

describe('every kind of picture, what comes out, and the one line about place data', () => {
  const drawn = () => fakeEncoder(() => 400_000).encode;
  const cannot: Encode = async () => { throw new Error('undecodable'); };
  const slow: Encode = async () => { throw new Error('timeout'); };
  const brokenJpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x40, 0x45, 0x78]);
  const brokenPng = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  type Row = [string, () => File, Encode, FitResult['kind'], PlaceLine | null];
  const rows: Row[] = [
    ['JPEG with GPS that fits', () => new File([new Uint8Array(JPEG)], 'a.jpg', { type: 'image/jpeg' }), cannot, 'as_is', 'photoNoPlace'],
    ['JPEG with fill bytes that fits', () => new File([new Uint8Array(withFill(JPEG))], 'b.jpg', { type: 'image/jpeg' }), cannot, 'as_is', 'photoNoPlace'],
    ['JPEG that cannot be walked, fits', () => new File([new Uint8Array(brokenJpeg)], 'c.jpg', { type: 'image/jpeg' }), cannot, 'as_is', 'photoPlaceMayBeIn'],
    ['JPEG over the limit', () => big(JPEG, 'd.jpg', 'image/jpeg', 3_000_000), drawn(), 'smaller', 'photoNoPlace'],
    ['PNG with a text chunk that fits', () => new File([new Uint8Array(PNG)], 'e.png', { type: 'image/png' }), cannot, 'as_is', 'photoNoPlace'],
    ['PNG that cannot be walked, fits', () => new File([new Uint8Array(brokenPng)], 'f.png', { type: 'image/png' }), cannot, 'as_is', 'photoPlaceMayBeIn'],
    ['GIF that fits', () => new File(['GIF89a'], 'g.gif', { type: 'image/gif' }), cannot, 'as_is', 'photoPlaceMayBeIn'],
    ['WebP that fits', () => new File(['RIFF....WEBP'], 'h.webp', { type: 'image/webp' }), cannot, 'as_is', 'photoPlaceMayBeIn'],
    ['WebP over the limit', () => big(webpOf(4000, 3000), 'i.webp', 'image/webp', 3_000_000), drawn(), 'smaller', 'photoNoPlace'],
    ['HEIC this window reads', () => new File([new Uint8Array(HEIC)], 'j.heic', { type: 'image/heic' }), drawn(), 'smaller', 'photoNoPlace'],
    ['HEIC this window cannot read, fits', () => new File([new Uint8Array(HEIC)], 'k.heic', { type: 'image/heic' }), cannot, 'as_is', 'photoPlaceMayBeIn'],
    ['HEIC that fails otherwise, fits', () => new File([new Uint8Array(HEIC)], 'l.heic', { type: 'image/heic' }), slow, 'refused', null],
    ['HEIC this window cannot read, over the limit', () => big(HEIC, 'm.heic', 'image/heic', 3_000_000), cannot, 'refused', null],
  ];
  it.each(rows)('%s → %s, line %s', async (_name, make, encode, kind, line) => {
    const r = await fitPicture(make(), { encode });
    expect(r.kind).toBe(kind);
    expect(r.kind === 'as_is' || r.kind === 'smaller' ? placeLine(r) : null).toBe(line);
    // Said clean only when what goes has no GPS tag left.
    if ((r.kind === 'as_is' || r.kind === 'smaller') && r.clean) expect(hasGpsTag(await bytes(r.file))).toBe(false);
  });
});

const MPF = fixture('photo-mpf-gps.jpg');
const PROGRESSIVE = fixture('photo-progressive-gps.jpg');
const at = (b: Uint8Array, bytes: number[]) => { for (let i = 0; i + bytes.length <= b.length; i++) if (bytes.every((v, k) => b[i + k] === v)) return i; return -1; };
const count = (b: Uint8Array, bytes: number[]) => { let n = 0; for (let i = 0; i + bytes.length <= b.length; i++) if (bytes.every((v, k) => b[i + k] === v)) n++; return n; };
const ascii8 = (s: string) => [...s].map((c) => c.charCodeAt(0));
/** One APP block of `marker` with this body. */
const app = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body];
/** `blocks` put right after the start marker of a JPEG. */
const withBlocks = (b: Uint8Array, blocks: number[]) => Uint8Array.from([0xff, 0xd8, ...blocks, ...b.subarray(2)]);
const never: Encode = async () => { throw new Error('never drawn'); };

describe('a JPEG is cut at its end marker, and only blocks that cannot hold place data stay', () => {
  it('an MPF extra picture with GPS after the end marker goes, and so does the MPF block; the chip may say clean', async () => {
    const firstEnd = at(MPF, [0xff, 0xd9]) + 2;
    expect(hasGpsTag(MPF.subarray(0, firstEnd))).toBe(false);
    expect(hasGpsTag(MPF)).toBe(true);
    expect(at(MPF, ascii8('MPF\0'))).toBeGreaterThan(0);
    const out = stripJpeg(MPF)!;
    expect(hasGpsTag(out)).toBe(false);
    expect(at(out, ascii8('MPF\0'))).toBe(-1);
    expect(count(out, [0xff, 0xd8])).toBe(1);
    expect(Array.from(out.subarray(-2))).toEqual([0xff, 0xd9]);
    expect(out.length).toBeLessThanOrEqual(firstEnd);
    const r = await fitPicture(new File([new Uint8Array(MPF)], 'IMG_0200.JPG', { type: 'image/jpeg' }), { encode: never });
    expect(r.kind === 'as_is' && r.clean).toBe(true);
    if (r.kind === 'as_is') { expect(hasGpsTag(await bytes(r.file))).toBe(false); expect(placeLine(r)).toBe('photoNoPlace'); }
  });

  it('a second JPEG with GPS glued after the end goes', () => {
    const glued = Uint8Array.from([...stripJpeg(JPEG)!, ...JPEG]);
    expect(hasGpsTag(glued)).toBe(true);
    const out = stripJpeg(glued)!;
    expect(hasGpsTag(out)).toBe(false);
    expect(out.length).toBe(stripJpeg(JPEG)!.length);
  });

  it('a progressive JPEG: every scan, the tables between them and the turn stay; the GPS goes', () => {
    expect(hasGpsTag(PROGRESSIVE)).toBe(true);
    const scans = count(PROGRESSIVE, [0xff, 0xda]);
    expect(scans).toBeGreaterThan(1);
    const out = stripJpeg(PROGRESSIVE)!;
    expect(out).not.toBeNull();
    expect(hasGpsTag(out)).toBe(false);
    expect(count(out, [0xff, 0xda])).toBe(scans);
    expect(jpegInfo(out)).toEqual({ width: 64, height: 32, orientation: 3 });
    // From the first scan to the end, byte for byte the same.
    expect(Array.from(scan(out)!)).toEqual(Array.from(scan(PROGRESSIVE)!));
  });

  it('the colour profile stays; MPF, other APP blocks and comments go', () => {
    const icc = app(0xe2, [...ascii8('ICC_PROFILE\0'), 1, 1, 9, 9, 9]);
    const mpf = app(0xe2, [...ascii8('MPF\0'), 0x4d, 0x4d, 0, 0x2a]);
    const other = app(0xe4, ascii8('hidden 55.6761 12.5683'));
    const note = app(0xfe, ascii8('taken at 55.6761 12.5683'));
    const out = stripJpeg(withBlocks(JPEG, [...icc, ...mpf, ...other, ...note]))!;
    expect(at(out, icc)).toBeGreaterThan(0);
    expect(at(out, ascii8('MPF\0'))).toBe(-1);
    expect(at(out, ascii8('55.6761'))).toBe(-1);
  });

  it('a JPEG whose picture data never reaches its end is not said clean: it is drawn again, or goes with the honest line', async () => {
    const cut = JPEG.subarray(0, JPEG.length - 2);
    expect(stripJpeg(cut)).toBeNull();
    const { encode, calls } = fakeEncoder(() => 300_000);
    const drawn = await fitPicture(new File([new Uint8Array(cut)], 'cut.jpg', { type: 'image/jpeg' }), { encode });
    expect(drawn.kind).toBe('smaller');
    expect(calls).toHaveLength(1);
    const cannot: Encode = async () => { throw new Error('undecodable'); };
    const kept = await fitPicture(new File([new Uint8Array(cut)], 'cut.jpg', { type: 'image/jpeg' }), { encode: cannot });
    expect(kept.kind === 'as_is' && !kept.clean && placeLine(kept)).toBe('photoPlaceMayBeIn');
  });
});

describe('a PNG is cut at its end chunk, keeps only the chunks that draw it, and keeps its turn', () => {
  const chunk = (type: string, data: number[]) => {
    const body = Uint8Array.from([...ascii8(type), ...data]);
    const crc = crc32(body);
    return [data.length >>> 24, (data.length >> 16) & 0xff, (data.length >> 8) & 0xff, data.length & 0xff, ...body, crc >>> 24, (crc >> 16) & 0xff, (crc >> 8) & 0xff, crc & 0xff];
  };
  const tiff = (o: number) => [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, o, 0, 0, 0, 0, 0, 0, 0];
  /** The fixture with an eXIf chunk right after its header. */
  const turned = (o: number) => Uint8Array.from([...PNG.subarray(0, 33), ...chunk('eXIf', tiff(o)), ...PNG.subarray(33)]);

  it('anything after the end chunk goes; a PNG with no end chunk is not said clean; unknown chunks go', () => {
    const tail = Uint8Array.from([...PNG, ...JPEG]);
    expect(hasGpsTag(tail)).toBe(true);
    const out = stripPng(tail)!;
    expect(hasGpsTag(out)).toBe(false);
    expect(ascii(out).endsWith('IEND.B`.')).toBe(true);
    expect(stripPng(PNG.subarray(0, PNG.length - 12))).toBeNull();
    const odd = Uint8Array.from([...PNG.subarray(0, 33), ...chunk('prVt', ascii8('55.6761 12.5683')), ...PNG.subarray(33)]);
    expect(ascii(stripPng(odd)!)).not.toContain('55.6761');
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8])('a PNG turned %i keeps exactly that turn, in an eXIf chunk with a right CRC', (o) => {
    const out = stripPng(turned(o))!;
    const i = at(out, ascii8('eXIf'));
    if (o === 1) { expect(i).toBe(-1); return; }
    expect(i).toBeGreaterThan(0);
    const len = ((out[i - 4] << 24) | (out[i - 3] << 16) | (out[i - 2] << 8) | out[i - 1]) >>> 0;
    const data = out.subarray(i + 4, i + 4 + len);
    const crc = out.subarray(i + 4 + len, i + 8 + len);
    expect(((crc[0] << 24) | (crc[1] << 16) | (crc[2] << 8) | crc[3]) >>> 0).toBe(crc32(out.subarray(i, i + 4 + len)));
    // Big-endian TIFF, one entry: tag 0x0112, SHORT, the value.
    expect(Array.from(data.subarray(10, 12))).toEqual([0x01, 0x12]);
    expect(data[19]).toBe(o);
    expect(at(out, ascii8('IDAT'))).toBeGreaterThan(i);
  });
});

describe('a JPEG keeps each of the eight turns', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('turned %i: the stripped JPEG says the same turn, and nothing else of the EXIF stays', (o) => {
    const b = new Uint8Array(JPEG);
    const tag = at(b, [0x01, 0x12, 0x00, 0x03]);
    b[tag + 9] = o;
    expect(jpegInfo(b)!.orientation).toBe(o);
    const out = stripJpeg(b)!;
    expect(jpegInfo(out)!.orientation).toBe(o);
    expect(hasGpsTag(out)).toBe(false);
    expect(at(out, ascii8('Exif')) === -1).toBe(o === 1);
  });
});

describe('one place decides size, before anything decodes the picture', () => {
  it('a JPEG whose frame block comes after 300 KiB of APP blocks: the size is found by walking the file', async () => {
    const pad = Array.from({ length: 5 }, () => app(0xe4, new Array(65_000).fill(0x20))).flat();
    const padded = withBlocks(JPEG, pad);
    const sof = at(padded, [0xff, 0xc0]);
    expect(sof).toBeGreaterThan(300 * 1024);
    expect(await pictureSize(new Blob([padded]))).toEqual({ width: 64, height: 32 });
    padded.set([10000 >> 8, 10000 & 0xff, 10000 >> 8, 10000 & 0xff], sof + 5);
    const { encode, calls } = fakeEncoder(() => 1);
    expect(await fitPicture(big(padded, 'padded.jpg', 'image/jpeg', 3_000_000), { encode })).toEqual({ kind: 'refused', why: 'too_many_pixels' });
    expect(calls).toHaveLength(0);
  });

  it('a tiny, highly compressed picture over the pixel limit is refused, though it fits: no strip, no draw, no preview', async () => {
    const huge = new Uint8Array(PNG);
    huge.set([0, 0, 0x27, 0x10, 0, 0, 0x27, 0x10], 16); // 10000 × 10000 in its header
    expect(huge.length).toBeLessThan(2000);
    const { encode, calls } = fakeEncoder(() => 1);
    expect(await fitPicture(new File([huge], 'dots.png', { type: 'image/png' }), { encode })).toEqual({ kind: 'refused', why: 'too_many_pixels' });
    const tall = new Uint8Array(JPEG);
    const sof = at(tall, [0xff, 0xc0]);
    tall.set([10000 >> 8, 10000 & 0xff, 10000 >> 8, 10000 & 0xff], sof + 5);
    expect(await fitPicture(new File([tall], 'dots.jpg', { type: 'image/jpeg' }), { encode })).toEqual({ kind: 'refused', why: 'too_many_pixels' });
    expect(await fitPicture(new File([webpOf(12_000, 9_000)], 'dots.webp', { type: 'image/webp' }), { encode })).toEqual({ kind: 'refused', why: 'too_many_pixels' });
    expect(await fitPicture(new File([heicOf(12_000, 9_000)], 'dots.heic', { type: 'image/heic' }), { encode })).toEqual({ kind: 'refused', why: 'too_many_pixels' });
    expect(calls).toHaveLength(0);
  });

  it('reads the size of WebP (VP8, VP8L, VP8X), GIF, BMP, PNG and HEIC', async () => {
    const riff = (chunk: number[]) => new Blob([Uint8Array.from([...ascii8('RIFF'), 0, 0, 0, 0, ...ascii8('WEBP'), ...chunk])]);
    const vp8 = riff([...ascii8('VP8 '), 0, 0, 0, 0, 0, 0, 0, 0x9d, 0x01, 0x2a, 4000 & 0xff, 4000 >> 8, 3000 & 0xff, 3000 >> 8]);
    const w = 4000 - 1, h = 3000 - 1;
    const vp8l = riff([...ascii8('VP8L'), 0, 0, 0, 0, 0x2f, w & 0xff, ((w >> 8) & 0x3f) | ((h & 0x03) << 6), (h >> 2) & 0xff, (h >> 10) & 0x0f]);
    expect(await pictureSize(vp8)).toEqual({ width: 4000, height: 3000 });
    expect(await pictureSize(vp8l)).toEqual({ width: 4000, height: 3000 });
    expect(await pictureSize(new Blob([webpOf(9000, 7000)]))).toEqual({ width: 9000, height: 7000 });
    expect(await pictureSize(new Blob([Uint8Array.from([...ascii8('GIF89a'), 0x40, 0x01, 0xf0, 0x00])]))).toEqual({ width: 320, height: 240 });
    const bmp = new Uint8Array(32); bmp.set(ascii8('BM')); new DataView(bmp.buffer).setInt32(18, 800, true); new DataView(bmp.buffer).setInt32(22, -600, true);
    expect(await pictureSize(new Blob([bmp]))).toEqual({ width: 800, height: 600 });
    expect(await pictureSize(new Blob([new Uint8Array(PNG)]))).toEqual({ width: 16, height: 16 });
    // The largest `ispe`: the whole picture, not its thumbnail.
    expect(await pictureSize(new Blob([heicOf(4032, 3024)]))).toEqual({ width: 4032, height: 3024 });
  });

  it('size not known: one over the limit is refused with the plain line, one that fits goes with the honest line and no preview; neither is decoded', async () => {
    const { encode, calls } = fakeEncoder(() => 1);
    const unknown = Uint8Array.from([...ascii8('II*\0'), 0, 0, 0, 0]);
    expect(await fitPicture(big(unknown, 'scan.tiff', 'image/tiff', 3_000_000), { encode })).toEqual({ kind: 'refused', why: 'undecodable' });
    const noIspe = heicOf(1, 1).subarray(0, 24);
    expect(await pictureSize(new Blob([noIspe]))).toBeNull();
    const small = new File([noIspe], 'odd.heic', { type: 'image/heic' });
    expect(await fitPicture(small, { encode })).toEqual({ kind: 'as_is', file: small, clean: false, preview: false });
    expect(calls).toHaveLength(0);
  });
});

describe('fill bytes and late chunks do not lose the size or the turn', () => {
  /** The fixture with `n` fill bytes before every marker after the start. */
  const filled = (n: number) => {
    const out: number[] = [0xff, 0xd8];
    let i = 2;
    while (i < JPEG.length) {
      const marker = JPEG[i + 1];
      out.push(...new Array(n).fill(0xff));
      if (marker === 0xda) { out.push(...JPEG.subarray(i)); break; }
      const len = (JPEG[i + 2] << 8) | JPEG[i + 3];
      out.push(...JPEG.subarray(i, i + 2 + len));
      i += 2 + len;
    }
    return Uint8Array.from(out);
  };
  it.each([1, 55, 56, 57, 60, 61, 62, 63, 64, 65, 127, 128, 200, 1000])('%i fill bytes before each block: the size is still read, and the stripped picture goes', async (n) => {
    const b = filled(n);
    expect(await pictureSize(new Blob([b]))).toEqual({ width: 64, height: 32 });
    const r = await fitPicture(new File([b], 'filled.jpg', { type: 'image/jpeg' }), { encode: never });
    expect(r.kind === 'as_is' && r.clean && r.preview).toBe(true);
    if (r.kind === 'as_is') expect(hasGpsTag(await bytes(r.file))).toBe(false);
  });

  it('an eXIf chunk after the picture data: its turn is read and written back before the picture data', () => {
    const tiff = [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0];
    const body = Uint8Array.from([...ascii8('eXIf'), ...tiff]);
    const crc = crc32(body);
    const chunk = [0, 0, 0, tiff.length, ...body, crc >>> 24, (crc >> 16) & 0xff, (crc >> 8) & 0xff, crc & 0xff];
    const iend = PNG.length - 12;
    const late = Uint8Array.from([...PNG.subarray(0, iend), ...chunk, ...PNG.subarray(iend)]);
    expect(at(late, ascii8('eXIf'))).toBeGreaterThan(at(late, ascii8('IDAT')));
    const out = stripPng(late)!;
    const i = at(out, ascii8('eXIf'));
    expect(i).toBeGreaterThan(0);
    expect(out[i + 4 + 19]).toBe(6);
    expect(i).toBeLessThan(at(out, ascii8('IDAT')));
    expect(count(out, ascii8('eXIf'))).toBe(1);
  });
});

describe('the one promise, for any file: if the original bytes go out, the line says the place may be in them', () => {
  // A small generator with a fixed start: the same files every run.
  let state = 0x5e1f;
  const rand = (n: number) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return (state >>> 8) % n; };
  const pick = <T,>(xs: T[]) => xs[rand(xs.length)];
  const bases: [string, string, () => Uint8Array][] = [
    ['jpg', 'image/jpeg', () => new Uint8Array(JPEG)],
    ['jpg', 'image/jpeg', () => new Uint8Array(MPF)],
    ['jpg', 'image/jpeg', () => new Uint8Array(PROGRESSIVE)],
    ['jpg', 'image/jpeg', () => withFill(JPEG)],
    ['png', 'image/png', () => new Uint8Array(PNG)],
    ['gif', 'image/gif', () => Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x10, 0, 0x10, 0, 0, 0, 0, 0x3b])],
    ['webp', 'image/webp', () => webpOf(640, 480)],
    ['heic', 'image/heic', () => heicOf(4032, 3024)],
    ['bmp', 'image/bmp', () => { const b = new Uint8Array(64); b.set([0x42, 0x4d]); b[18] = 8; b[22] = 8; return b; }],
    ['tiff', 'image/tiff', () => Uint8Array.from([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0])],
  ];
  const mutations: ((b: Uint8Array) => Uint8Array)[] = [
    (b) => b,
    (b) => b.subarray(0, Math.max(2, rand(b.length))), // cut short
    (b) => Uint8Array.from([...b, ...JPEG]), // something glued after
    (b) => { const c = new Uint8Array(b); for (let k = 0; k < 3; k++) c[2 + rand(Math.max(1, c.length - 2))] = rand(256); return c; }, // bytes changed
    (b) => { const c = Array.from(b); c.splice(2 + rand(Math.max(1, c.length - 2)), 0, ...new Array(rand(90)).fill(0xff)); return Uint8Array.from(c); }, // fill bytes somewhere
  ];
  const encoders: Encode[] = [
    fakeEncoder(() => 300_000).encode,
    async () => { throw new Error('undecodable'); },
    async () => { throw new Error('too_many_pixels'); },
    async () => { throw new Error('timeout'); },
  ];
  it('holds for 600 generated files, over or under the byte limit, with every encoder outcome', async () => {
    let originals = 0;
    let cleaned = 0;
    for (let n = 0; n < 600; n++) {
      const [ext, type, make] = pick(bases);
      const b = pick(mutations)(make());
      const file = rand(4) === 0 ? big(b, `p${n}.${ext}`, type, 3_000_000) : new File([new Uint8Array(b)], `p${n}.${ext}`, { type });
      const r = await fitPicture(file, { encode: pick(encoders) });
      if (r.kind !== 'as_is' && r.kind !== 'smaller') continue;
      const out = await bytes(r.file);
      const same = r.file === file || (out.length === b.length && out.every((v, k) => v === b[k]));
      if (same) { originals++; expect(placeLine(r), `${ext} #${n}`).toBe('photoPlaceMayBeIn'); }
      // What is said clean as a JPEG is one picture only: nothing glued after its end.
      if (r.clean && r.kind === 'as_is' && ext === 'jpg') { cleaned++; expect(count(out, [0xff, 0xd8]), `${ext} #${n}`).toBe(1); }
    }
    expect(originals).toBeGreaterThan(20);
    expect(cleaned).toBeGreaterThan(20);
  });
});

describe('the size said', () => {
  it('one decimal, in the language\'s own mark', () => {
    expect(megabytes(812_345, 'da')).toBe('0,8 MB');
    expect(megabytes(812_345, 'en')).toBe('0.8 MB');
    expect(megabytes(1_260_000, 'da')).toBe('1,3 MB');
    expect(megabytes(20_000, 'en')).toBe('0.1 MB');
  });
});

describe('the strip functions refuse what they cannot read', () => {
  it('returns null for bytes that are not the format', () => {
    expect(stripJpeg(PNG)).toBeNull();
    expect(stripPng(JPEG)).toBeNull();
    expect(stripJpeg(JPEG.subarray(0, 40))).toBeNull();
  });
});
