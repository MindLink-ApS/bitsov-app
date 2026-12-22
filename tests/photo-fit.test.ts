import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  browserEncode, fitPicture, isPicture, jpegInfo, megabytes, pngInfo, PHOTO_DATA_URL_MAX_BYTES, PHOTO_EDGES, PHOTO_MAX_EDGE, PHOTO_MAX_PIXELS,
  PHOTO_QUALITIES, PHOTO_TARGET_BYTES, placeLine, stripJpeg, stripPng, type Encode, type FitResult, type PlaceLine,
} from '../src/control/photoFit';
import { FILE_MAX_BYTES } from '../src/control/voice';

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
    expect(r).toEqual({ kind: 'as_is', file: gif, clean: false });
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
    // A format whose size only the decoder knows: the encoder's own refusal is said the same way.
    const tooMany: Encode = async () => { throw new Error('too_many_pixels'); };
    expect(await fitPicture(big(new Uint8Array(8), 'huge.heic', 'image/heic', 30_000_000), { encode: tooMany })).toEqual({ kind: 'refused', why: 'too_many_pixels' });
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
    const r = await fitPicture(new File([new Uint8Array(64)], 'IMG_0004.HEIC', { type: 'image/heic' }), { encode });
    expect(r.kind).toBe('smaller');
    if (r.kind === 'smaller') { expect(r.file.name).toBe('IMG_0004.jpg'); expect(r.file.type).toBe('image/jpeg'); }
    expect(calls).toHaveLength(1);
  });

  it('a HEIC this window cannot read: one that fits goes as before; one over the limit is refused', async () => {
    const cannot: Encode = async () => { throw new Error('undecodable'); };
    const small = new File([new Uint8Array(64)], 'IMG_0005.heic', { type: 'image/heic' });
    expect(await fitPicture(small, { encode: cannot })).toEqual({ kind: 'as_is', file: small, clean: false });
    expect(await fitPicture(big(new Uint8Array(64), 'IMG_0006.heic', 'image/heic', 3_000_000), { encode: cannot })).toEqual({ kind: 'refused', why: 'undecodable' });
  });

  it('a HEIC that fits but has too many pixels, takes too long or is not encoded is refused, never sent as the original', async () => {
    const small = () => new File([new Uint8Array(64)], 'IMG_0007.heic', { type: 'image/heic' });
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
    ['WebP over the limit', () => big(new Uint8Array(16), 'i.webp', 'image/webp', 3_000_000), drawn(), 'smaller', 'photoNoPlace'],
    ['HEIC this window reads', () => new File([new Uint8Array(64)], 'j.heic', { type: 'image/heic' }), drawn(), 'smaller', 'photoNoPlace'],
    ['HEIC this window cannot read, fits', () => new File([new Uint8Array(64)], 'k.heic', { type: 'image/heic' }), cannot, 'as_is', 'photoPlaceMayBeIn'],
    ['HEIC that fails otherwise, fits', () => new File([new Uint8Array(64)], 'l.heic', { type: 'image/heic' }), slow, 'refused', null],
    ['HEIC this window cannot read, over the limit', () => big(new Uint8Array(64), 'm.heic', 'image/heic', 3_000_000), cannot, 'refused', null],
  ];
  it.each(rows)('%s → %s, line %s', async (_name, make, encode, kind, line) => {
    const r = await fitPicture(make(), { encode });
    expect(r.kind).toBe(kind);
    expect(r.kind === 'as_is' || r.kind === 'smaller' ? placeLine(r) : null).toBe(line);
    // Said clean only when what goes has no GPS tag left.
    if ((r.kind === 'as_is' || r.kind === 'smaller') && r.clean) expect(hasGpsTag(await bytes(r.file))).toBe(false);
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
