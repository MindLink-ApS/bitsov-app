/**
 * A picture chosen to send, made to fit and cleared of its hidden place data, in the page.
 *
 * The app sends files up to 1.4 MB (`FILE_MAX_BYTES`); an ordinary phone photo is 2 to 5 MB
 * and a Retina screenshot is often over it too. A picture over the limit is decoded and drawn
 * again as a JPEG (longest side at most 2048, the quality stepped down until it fits with a
 * margin): drawing again keeps only the pixels, so its place data is gone. A JPEG or PNG that
 * fits keeps its own bytes, without the blocks that can carry place data (EXIF, XMP, IPTC,
 * comments; PNG text and eXIf chunks); a JPEG keeps its turn as a minimal EXIF with only the
 * orientation. HEIC is always drawn again as JPEG: the other side shows a HEIC by name only.
 *
 * No server and no library: the browser decodes and the canvas encodes (`browserEncode`).
 * The original file on disk is never touched; what is sent is the new file this returns.
 */
import { FILE_MAX_BYTES } from './voice';

/** Longest side of a picture drawn again. */
export const PHOTO_MAX_EDGE = 2048;
/** Smaller sides tried when the quality steps alone do not fit. */
export const PHOTO_EDGES: readonly number[] = [PHOTO_MAX_EDGE, 1600, 1280];
export const PHOTO_QUALITIES: readonly number[] = [0.85, 0.75, 0.65, 0.55, 0.45];
/** What a picture drawn again must fit in: the file limit less a margin. */
export const PHOTO_TARGET_BYTES = Math.floor(FILE_MAX_BYTES * 0.9);
/** More pixels than this are not decoded here (a 48 MP phone photo is under it). */
export const PHOTO_MAX_PIXELS = 60_000_000;
/** A decode or an encode that takes longer is refused, never waited on. */
export const PHOTO_TIMEOUT_MS = 20_000;
/**
 * The most a picture the bitmap decoder cannot read is copied into a data: URL for the image
 * element (the app's pages load images from 'self' and data: only, never blob:). A data: URL is
 * a third larger than the file and held as one string; larger pictures are refused instead.
 */
export const PHOTO_DATA_URL_MAX_BYTES = 16 * 1024 * 1024;

/**
 * Draws a picture again as JPEG: its own turn applied, longest side at most `maxEdge`, a white
 * ground. It rejects with `Error('undecodable')` only when this window cannot read the picture,
 * `Error('too_many_pixels')` over `maxPixels`; any other failure is a failure to make it ready.
 */
export type Encode = (source: Blob, opts: { maxEdge: number; quality: number; maxPixels: number }) => Promise<Blob>;

export type FitResult =
  /** Not a picture: the old rules hold. */
  | { kind: 'not_picture' }
  /** `preview`: its size is known from its headers and under the pixel limit, so the page may
   * decode it for the small preview; never for a picture of unknown size. */
  /** Fits as it is; `clean` only when its place data was proven taken out (a JPEG or PNG walked
   * and stripped). Anything else (GIF, WebP, a HEIC this window cannot read, bytes that cannot
   * be walked) goes as the original, and its line says place data may be in it (`placeLine`). */
  | { kind: 'as_is'; file: File; clean: boolean; preview: boolean }
  /** Drawn again to fit (or HEIC turned into JPEG); never any place data. */
  | { kind: 'smaller'; file: File; clean: true; preview: true }
  /** `failed`: it could be read but not made ready (too slow, or the canvas gave nothing). */
  | { kind: 'refused'; why: 'undecodable' | 'too_many_pixels' | 'too_large' | 'failed' };

const PICTURE = /\.(jpe?g|png|heic|heif|gif|webp|bmp|tiff?)$/i;
const HEIC = /\.(heic|heif)$/i;

export function isPicture(file: Pick<File, 'name' | 'type'>): boolean {
  return /^image\//i.test(file.type) || PICTURE.test(file.name);
}
const isHeic = (f: Pick<File, 'name' | 'type'>) => /^image\/hei[cf]/i.test(f.type) || HEIC.test(f.name);

/** One JPEG piece: a block (its marker, where its 0xFF is, where it ends) or a run of picture data. */
type JpegPart = { marker: number; at: number; end: number } | { marker: null; at: number; end: number };

/**
 * The one walk over a JPEG, for reading and for stripping alike. Fill bytes (any run of 0xFF
 * before a marker) are skipped. Without `toEnd` it stops at the first picture data (enough for
 * the size and the turn); with it, it walks the picture data too (stuffed 0xFF 0x00 bytes,
 * restart markers, the blocks between the scans of a progressive picture) to the end marker.
 * `end` is just after that end marker, or -1 when the bytes end or break first. Null: not a JPEG.
 */
function walkJpeg(b: Uint8Array, toEnd = false): { parts: JpegPart[]; end: number } | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  const parts: JpegPart[] = [];
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) return { parts, end: -1 };
    let m = i + 1;
    while (m < b.length && b[m] === 0xff) m++;
    if (m >= b.length) break;
    const marker = b[m];
    if (marker === 0xd9) { parts.push({ marker, at: m - 1, end: m + 1 }); return { parts, end: m + 1 }; }
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) break;
    if (marker === 0x01) { parts.push({ marker, at: m - 1, end: m + 1 }); i = m + 1; continue; }
    if (m + 2 >= b.length) break;
    const len = (b[m + 1] << 8) | b[m + 2];
    const end = m + 1 + len;
    if (len < 2 || end > b.length) break;
    parts.push({ marker, at: m - 1, end });
    i = end;
    if (marker !== 0xda) continue;
    if (!toEnd) return { parts, end: -1 };
    // Picture data: runs to the next marker that is not stuffing (FF 00) or a restart (FF D0-D7).
    let k = i;
    for (;;) {
      while (k < b.length && b[k] !== 0xff) k++;
      if (k >= b.length) return { parts, end: -1 };
      let n = k + 1;
      while (n < b.length && b[n] === 0xff) n++;
      if (n >= b.length) return { parts, end: -1 };
      if (b[n] === 0x00 || (b[n] >= 0xd0 && b[n] <= 0xd7)) { k = n + 1; continue; }
      break;
    }
    parts.push({ marker: null, at: i, end: k });
    i = k;
  }
  return { parts, end: -1 };
}

const isSof = (marker: number) => marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

/** A JPEG's size and turn read from its own bytes (the start is enough); null when it is not a JPEG. */
export function jpegInfo(b: Uint8Array): { width: number; height: number; orientation: number } | null {
  const walk = walkJpeg(b);
  if (!walk) return null;
  let orientation = 1;
  for (const { marker, at, end } of walk.parts) {
    if (marker === 0xe1) orientation = exifOrientation(b.subarray(at + 4, end)) ?? orientation;
    if (marker !== null && isSof(marker) && end - at >= 9) {
      return { width: (b[at + 7] << 8) | b[at + 8], height: (b[at + 5] << 8) | b[at + 6], orientation };
    }
  }
  return null;
}

/** The turn in an EXIF APP1 body ("Exif\0\0" and a TIFF block). */
function exifOrientation(seg: Uint8Array): number | null {
  if (seg.length < 14 || String.fromCharCode(...seg.subarray(0, 4)) !== 'Exif') return null;
  return tiffOrientation(seg.subarray(6));
}

/** The turn in a TIFF block (as in EXIF, and in a PNG's eXIf chunk). */
function tiffOrientation(t: Uint8Array): number | null {
  if (t.length < 8) return null;
  const le = t[0] === 0x49;
  const u16 = (o: number) => (le ? t[o] | (t[o + 1] << 8) : (t[o] << 8) | t[o + 1]);
  const u32 = (o: number) => (le ? (t[o] | (t[o + 1] << 8) | (t[o + 2] << 16)) + t[o + 3] * 2 ** 24 : t[o] * 2 ** 24 + ((t[o + 1] << 16) | (t[o + 2] << 8) | t[o + 3]));
  const ifd = u32(4);
  if (ifd + 2 > t.length) return null;
  const n = u16(ifd);
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > t.length) return null;
    if (u16(e) === 0x0112) { const v = u16(e + 8); return v >= 1 && v <= 8 ? v : null; }
  }
  return null;
}

/** A TIFF block holding only the orientation (big-endian, one entry). */
const tiffTurn = (orientation: number) => [
  0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, // "MM", 42, IFD at 8
  0, 1, // one entry
  0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, // Orientation, SHORT, 1, value
  0, 0, 0, 0, // no next IFD
];

/** A minimal EXIF block holding only the orientation. */
function orientationOnly(orientation: number): Uint8Array {
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiffTurn(orientation)]; // "Exif\0\0"
  const len = body.length + 2;
  return Uint8Array.from([0xff, 0xe1, len >> 8, len & 0xff, ...body]);
}

const startsWith = (b: Uint8Array, at: number, text: string) => [...text].every((c, k) => b[at + k] === c.charCodeAt(0));

/** Blocks a stripped JPEG keeps: the picture's own tables and frames, JFIF, Adobe, the colour profile. */
function keptBlock(b: Uint8Array, marker: number, at: number): boolean {
  if (isSof(marker) || marker === 0xc4 || marker === 0xcc) return true; // frames, Huffman, arithmetic tables
  if (marker === 0xdb || marker === 0xdd || marker === 0xda || marker === 0xdc || marker === 0xd9 || marker === 0x01) return true;
  if (marker === 0xe0) return startsWith(b, at + 4, 'JFIF\0');
  if (marker === 0xe2) return startsWith(b, at + 4, 'ICC_PROFILE\0');
  if (marker === 0xee) return startsWith(b, at + 4, 'Adobe');
  // EXIF and XMP (APP1), MPF and its extra pictures (APP2), IPTC (APP13), comments, the rest.
  return false;
}

/**
 * A JPEG without the blocks that can carry place data, or null when that cannot be proven. Only
 * the picture's own tables, JFIF, Adobe and the colour profile stay; EXIF, XMP, MPF, IPTC, other
 * APP blocks and comments go, and so does everything after the end marker (an MPF extra picture
 * or a second JPEG sits there). The walk must reach the end marker through all the picture data,
 * or nothing is claimed. A turn other than upright is written back as an EXIF block holding only that.
 */
export function stripJpeg(b: Uint8Array): Uint8Array | null {
  const info = jpegInfo(b);
  const walk = walkJpeg(b, true);
  if (!info || !walk || walk.end < 0) return null;
  const out: Uint8Array[] = [b.subarray(0, 2)];
  // The turn goes right after JFIF's own block when it comes first, else first.
  let turn = info.orientation !== 1 ? orientationOnly(info.orientation) : null;
  const first = walk.parts[0];
  const jfixFirst = first?.marker === 0xe0 && keptBlock(b, 0xe0, first.at);
  if (turn && !jfixFirst) { out.push(turn); turn = null; }
  for (const part of walk.parts) {
    if (part.marker === null || keptBlock(b, part.marker, part.at)) out.push(b.subarray(part.at, part.end));
    if (turn && part === first) { out.push(turn); turn = null; }
  }
  return concat(out);
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A PNG's size, and whether it can be see-through. Null when it is not a PNG. */
export function pngInfo(b: Uint8Array): { width: number; height: number; alpha: boolean } | null {
  if (b.length < 33 || PNG_SIG.some((x, k) => b[k] !== x)) return null;
  const u32 = (o: number) => b[o] * 2 ** 24 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
  const width = u32(16);
  const height = u32(20);
  let alpha = b[25] === 4 || b[25] === 6;
  for (let i = 8; i + 8 <= b.length;) {
    const len = u32(i);
    const type = String.fromCharCode(...b.subarray(i + 4, i + 8));
    if (type === 'tRNS') alpha = true;
    if (type === 'IEND') break;
    i += 12 + len;
  }
  return { width, height, alpha };
}

/** Chunks a stripped PNG keeps: the picture, its colour and timing for display, nothing that holds words. */
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD', 'pHYs', 'hIST', 'cICP', 'mDCv', 'cLLi', 'acTL', 'fcTL', 'fdAT', 'iDOT']);

/** The turn a PNG's eXIf chunk holds, wherever it sits up to the end chunk (before or after the picture data); 1 when none. */
function pngOrientation(b: Uint8Array): number {
  const u32 = (o: number) => b[o] * 2 ** 24 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
  for (let i = 8; i + 12 <= b.length;) {
    const len = u32(i);
    const type = String.fromCharCode(...b.subarray(i + 4, i + 8));
    if (type === 'eXIf' && i + 8 + len <= b.length) return tiffOrientation(b.subarray(i + 8, i + 8 + len)) ?? 1;
    if (type === 'IEND') break;
    i += 12 + len;
  }
  return 1;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
/** A PNG chunk's CRC: over its type and data. */
export function pngCrc(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const v of bytes) c = CRC_TABLE[(c ^ v) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: number[]): Uint8Array {
  const body = Uint8Array.from([...type].map((c) => c.charCodeAt(0)).concat(data));
  const crc = pngCrc(body);
  const len = data.length;
  return concat([Uint8Array.from([len >>> 24, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]), body, Uint8Array.from([crc >>> 24, (crc >> 16) & 0xff, (crc >> 8) & 0xff, crc & 0xff])]);
}

/**
 * A PNG with only the chunks that draw it (`PNG_KEEP`), cut at its end chunk (anything after it
 * goes), or null when the chunks cannot be walked to that end. A turn other than upright is
 * written back as an eXIf chunk holding only that, right after the header.
 */
export function stripPng(b: Uint8Array): Uint8Array | null {
  if (!pngInfo(b)) return null;
  const u32 = (o: number) => b[o] * 2 ** 24 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
  const orientation = pngOrientation(b);
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  for (let i = 8; i + 12 <= b.length;) {
    const len = u32(i);
    const end = i + 12 + len;
    if (end > b.length) return null;
    const type = String.fromCharCode(...b.subarray(i + 4, i + 8));
    if (PNG_KEEP.has(type)) parts.push(b.subarray(i, end));
    if (type === 'IHDR' && orientation !== 1) parts.push(pngChunk('eXIf', tiffTurn(orientation)));
    i = end;
    if (type === 'IEND') return concat(parts);
  }
  return null;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
const jpegName = (name: string) => `${name.replace(/\.[^./\\]*$/, '') || 'picture'}.jpg`;
const fileOf = (bytes: Uint8Array | Blob, name: string, type: string) =>
  new File([bytes instanceof Uint8Array ? new Uint8Array(bytes) : bytes], name, { type, lastModified: Date.now() });

/** Reads `n` bytes of `file` from `at` (bounded: never the whole file). */
const read = async (file: Blob, at: number, n: number) => bytesOf(file.slice(at, Math.min(file.size, at + n)));

/** A JPEG's size: its blocks walked over the file in small reads, to the frame block. */
async function jpegSizeOf(file: Blob): Promise<{ width: number; height: number } | null> {
  let p = 2;
  for (let reads = 0; reads < 65_536 && p < file.size; reads++) {
    const h = await read(file, p, 64);
    let m = 0;
    if (h[0] !== 0xff) return null;
    while (m < h.length && h[m] === 0xff) m++;
    // Fill bytes up to the end of this window: read on from the last of them.
    if (m >= h.length) { if (h.length < 64) return null; p += m - 1; continue; }
    const marker = h[m];
    if (marker === 0xda || marker === 0xd9 || marker === 0x00) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { p += m + 1; continue; }
    // The block's head runs past this window: read again from its 0xFF.
    if (m + 8 > h.length) { if (h.length < 64) return null; p += m - 1; continue; }
    const len = (h[m + 1] << 8) | h[m + 2];
    if (len < 2) return null;
    if (isSof(marker)) return len >= 7 ? { height: (h[m + 4] << 8) | h[m + 5], width: (h[m + 6] << 8) | h[m + 7] } : null;
    p += m + 1 + len;
  }
  return null;
}

/** The largest image size (`ispe`) a HEIC or other ISO media file names in its `meta` box. */
async function heicSizeOf(file: Blob): Promise<{ width: number; height: number } | null> {
  const u32 = (b: Uint8Array, o: number) => b[o] * 2 ** 24 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
  const type = (b: Uint8Array, o: number) => String.fromCharCode(...b.subarray(o + 4, o + 8));
  // The top-level boxes, by their headers only, to `meta`; then `meta` itself, at most 4 MB.
  let p = 0;
  let meta: Uint8Array | null = null;
  for (let boxes = 0; boxes < 64 && p + 8 <= file.size; boxes++) {
    const h = await read(file, p, 16);
    if (h.length < 8) return null;
    let size = u32(h, 0);
    let head = 8;
    if (size === 1) { if (h.length < 16) return null; size = u32(h, 8) * 2 ** 32 + u32(h, 12); head = 16; }
    if (size === 0) size = file.size - p;
    if (size < head) return null;
    if (type(h, 0) === 'meta') { if (size > 4_000_000) return null; meta = await read(file, p, size); break; }
    p += size;
  }
  if (!meta) return null;
  let best: { width: number; height: number } | null = null;
  // meta (full box) > iprp > ipco > ispe; any depth is walked, sizes stay inside `meta`.
  const walk = (from: number, to: number, depth: number) => {
    for (let o = from; o + 8 <= to && depth < 6;) {
      const size = u32(meta!, o);
      const t = type(meta!, o);
      if (size < 8 || o + size > to) return;
      if (t === 'ispe' && size >= 20) {
        const s = { width: u32(meta!, o + 12), height: u32(meta!, o + 16) };
        if (!best || s.width * s.height > best.width * best.height) best = s;
      }
      if (t === 'meta') walk(o + 12, o + size, depth + 1);
      else if (t === 'iprp' || t === 'ipco') walk(o + 8, o + size, depth + 1);
      o += size;
    }
  };
  walk(0, meta.length, 0);
  return best;
}

/**
 * A picture's size from its own headers, before anything decodes it: JPEG (its blocks walked over
 * the file), PNG, GIF, BMP, WebP (VP8, VP8L, VP8X) and HEIC (`ispe`). Null: not known, and then
 * nothing decodes it.
 */
export async function pictureSize(file: Blob): Promise<{ width: number; height: number } | null> {
  const b = await read(file, 0, 32);
  const le16 = (o: number) => b[o] | (b[o + 1] << 8);
  const le24 = (o: number) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
  if (b[0] === 0xff && b[1] === 0xd8) return jpegSizeOf(file);
  if (PNG_SIG.every((x, k) => b[k] === x)) { const i = pngInfo(await read(file, 0, 33)); return i && { width: i.width, height: i.height }; }
  if (startsWith(b, 0, 'GIF8')) return b.length < 10 ? null : { width: le16(6), height: le16(8) };
  if (startsWith(b, 0, 'BM')) {
    if (b.length < 26) return null; const w = new DataView(b.buffer, b.byteOffset).getInt32(18, true); const h = new DataView(b.buffer, b.byteOffset).getInt32(22, true); return { width: Math.abs(w), height: Math.abs(h) }; }
  if (startsWith(b, 0, 'RIFF') && startsWith(b, 8, 'WEBP')) {
    if (startsWith(b, 12, 'VP8 ') && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return { width: le16(26) & 0x3fff, height: le16(28) & 0x3fff };
    if (startsWith(b, 12, 'VP8L') && b.length >= 25 && b[20] === 0x2f) return { width: 1 + (b[21] | ((b[22] & 0x3f) << 8)), height: 1 + ((b[22] >> 6) | (b[23] << 2) | ((b[24] & 0x0f) << 10)) };
    if (startsWith(b, 12, 'VP8X') && b.length >= 30) return { width: 1 + le24(24), height: 1 + le24(27) };
    return null;
  }
  if (startsWith(b, 4, 'ftyp')) return heicSizeOf(file);
  return null;
}

/**
 * Make `file` fit and clear it of place data, or say why it cannot. `encode` draws a picture
 * again as JPEG (the browser's by default; tests give a fake). `limit` is the file limit.
 */
export async function fitPicture(file: File, opts: { encode?: Encode; limit?: number; target?: number; timeoutMs?: number } = {}): Promise<FitResult> {
  if (!isPicture(file)) return { kind: 'not_picture' };
  const limit = opts.limit ?? FILE_MAX_BYTES;
  const target = opts.target ?? Math.min(PHOTO_TARGET_BYTES, Math.floor(limit * 0.9));
  const encode = opts.encode ?? encoder;
  const heic = isHeic(file);
  const fits = file.size <= limit;
  // The one place size is decided, for every kind and every path: from the picture's own
  // headers, before anything (the encoder, or the preview) decodes it.
  const size = await pictureSize(file);
  const known = !!size && size.width > 0 && size.height > 0;
  if (known && size.width * size.height > PHOTO_MAX_PIXELS) return { kind: 'refused', why: 'too_many_pixels' };
  if (fits && !heic) {
    const b = await bytesOf(file);
    const jpeg = stripJpeg(b);
    // A stripped result is always what goes; an unknown size only means no preview.
    if (jpeg) return { kind: 'as_is', file: fileOf(jpeg, file.name, 'image/jpeg'), clean: true, preview: known };
    const png = stripPng(b);
    if (png) return { kind: 'as_is', file: fileOf(png, file.name, 'image/png'), clean: true, preview: known };
    // GIF and WebP go as they are (an animation would not survive drawing): their line says
    // place data may be in them. A JPEG or PNG that cannot be walked to its end is drawn again.
    if (!(b[0] === 0xff && b[1] === 0xd8) && !pngInfo(b)) return { kind: 'as_is', file, clean: false, preview: known };
  }
  // Size not known: nothing decodes it. One that fits goes as it is, with the honest line and no preview.
  if (!known) return fits ? { kind: 'as_is', file, clean: false, preview: false } : { kind: 'refused', why: 'undecodable' };
  const timeout = opts.timeoutMs ?? PHOTO_TIMEOUT_MS;
  for (const maxEdge of PHOTO_EDGES) {
    for (const quality of PHOTO_QUALITIES) {
      let out: Blob;
      try { out = await withTimeout(encode(file, { maxEdge, quality, maxPixels: PHOTO_MAX_PIXELS }), timeout); }
      catch (e) {
        const why = e instanceof Error ? e.message : '';
        // Only "this window cannot read it" lets a picture that fits go as the original (said so).
        if (why === 'undecodable') return fits ? { kind: 'as_is', file, clean: false, preview: false } : { kind: 'refused', why: 'undecodable' };
        return { kind: 'refused', why: why === 'too_many_pixels' ? 'too_many_pixels' : 'failed' };
      }
      if (out.size <= target) return { kind: 'smaller', file: fileOf(out, jpegName(file.name), 'image/jpeg'), clean: true, preview: true };
    }
  }
  return { kind: 'refused', why: 'too_large' };
}

export type PlaceLine = 'photoNoPlace' | 'photoPlaceMayBeIn';
/**
 * The one rule for what a picture that goes says about place data: "without location data" only
 * when it was stripped or drawn again; every other picture says it may be in it.
 */
export const placeLine = (fit: { clean: boolean }): PlaceLine => (fit.clean ? 'photoNoPlace' : 'photoPlaceMayBeIn');

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/**
 * The browser's own decode and the canvas's JPEG. `createImageBitmap` decodes off the page's
 * thread and applies the picture's turn; where it cannot read the file (HEIC in some WebKits)
 * an image element decodes it. Too many pixels are refused before anything is drawn.
 */
export const browserEncode: Encode = async (source, { maxEdge, quality, maxPixels }) => {
  let image: ImageBitmap | HTMLImageElement;
  let width: number;
  let height: number;
  try {
    image = await createImageBitmap(source, { imageOrientation: 'from-image' });
    width = image.width; height = image.height;
  } catch {
    // A data: URL, never blob: (the app's pages do not load images from blob:), and bounded.
    if (source.size > PHOTO_DATA_URL_MAX_BYTES) throw new Error('undecodable');
    const img = new Image();
    try {
      img.src = await dataUrlOf(source);
      await img.decode();
    } catch { img.src = ''; throw new Error('undecodable'); }
    image = img; width = img.naturalWidth; height = img.naturalHeight;
  }
  try {
    if (!width || !height) throw new Error('undecodable');
    if (width * height > maxPixels) throw new Error('too_many_pixels');
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('not_encoded');
    // A see-through picture turned into JPEG needs a ground: white, as on paper.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    canvas.width = 0; canvas.height = 0;
    if (!blob) throw new Error('not_encoded');
    return blob;
  } finally {
    if ('close' in image) image.close();
    else image.src = '';
  }
};

let encoder: Encode = (source, opts) => browserEncode(source, opts);
/** The one place the encoder can be swapped (tests give a fake); null puts the browser's back. */
export const usePictureEncoder = (next: Encode | null) => { encoder = next ?? ((source, opts) => browserEncode(source, opts)); };

/** "0,8 MB" / "0.8 MB": one decimal, the language's own mark. */
export const megabytes = (bytes: number, lang: string) => {
  const mb = Math.max(0.1, Math.round(bytes / 100_000) / 10).toFixed(1);
  return `${lang === 'da' ? mb.replace('.', ',') : mb} MB`;
};

/** The picture as a data: URL for its preview (the app's pages show images from data: only). */
export function dataUrlOf(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('unreadable')));
    reader.onerror = () => reject(new Error('unreadable'));
    reader.readAsDataURL(file);
  });
}
