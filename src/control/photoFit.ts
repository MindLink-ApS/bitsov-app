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
  /** Fits as it is; `clean` only when its place data was proven taken out (a JPEG or PNG walked
   * and stripped). Anything else (GIF, WebP, a HEIC this window cannot read, bytes that cannot
   * be walked) goes as the original, and its line says place data may be in it (`placeLine`). */
  | { kind: 'as_is'; file: File; clean: boolean }
  /** Drawn again to fit (or HEIC turned into JPEG); never any place data. */
  | { kind: 'smaller'; file: File; clean: true }
  /** `failed`: it could be read but not made ready (too slow, or the canvas gave nothing). */
  | { kind: 'refused'; why: 'undecodable' | 'too_many_pixels' | 'too_large' | 'failed' };

const PICTURE = /\.(jpe?g|png|heic|heif|gif|webp|bmp|tiff?)$/i;
const HEIC = /\.(heic|heif)$/i;

export function isPicture(file: Pick<File, 'name' | 'type'>): boolean {
  return /^image\//i.test(file.type) || PICTURE.test(file.name);
}
const isHeic = (f: Pick<File, 'name' | 'type'>) => /^image\/hei[cf]/i.test(f.type) || HEIC.test(f.name);

/** One JPEG block: its marker, where its 0xFF is, and where it ends (exclusive). */
type JpegBlock = { marker: number; at: number; end: number };

/**
 * The one walk over a JPEG's blocks, for reading and for stripping alike. Fill bytes (any run of
 * 0xFF before a marker) are skipped. `scan` is where the picture data starts (its FF DA), or -1
 * when the bytes end or break first (`blocks` then holds what came before). Null: not a JPEG.
 */
function walkJpeg(b: Uint8Array): { blocks: JpegBlock[]; scan: number } | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  const blocks: JpegBlock[] = [];
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) return { blocks, scan: -1 };
    let m = i + 1;
    while (m < b.length && b[m] === 0xff) m++;
    if (m >= b.length) break;
    const marker = b[m];
    if (marker === 0xda) return { blocks, scan: m - 1 };
    if (marker === 0xd9 || marker === 0x00) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { blocks.push({ marker, at: m - 1, end: m + 1 }); i = m + 1; continue; }
    if (m + 2 >= b.length) break;
    const len = (b[m + 1] << 8) | b[m + 2];
    const end = m + 1 + len;
    if (len < 2 || end > b.length) break;
    blocks.push({ marker, at: m - 1, end });
    i = end;
  }
  return { blocks, scan: -1 };
}

/** A JPEG's size and turn read from its own bytes (the start is enough); null when it is not a JPEG. */
export function jpegInfo(b: Uint8Array): { width: number; height: number; orientation: number } | null {
  const walk = walkJpeg(b);
  if (!walk) return null;
  let orientation = 1;
  for (const { marker, at, end } of walk.blocks) {
    if (marker === 0xe1) orientation = exifOrientation(b.subarray(at + 4, end)) ?? orientation;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc && end - at >= 9) {
      return { width: (b[at + 7] << 8) | b[at + 8], height: (b[at + 5] << 8) | b[at + 6], orientation };
    }
  }
  return null;
}

function exifOrientation(seg: Uint8Array): number | null {
  if (seg.length < 14 || String.fromCharCode(...seg.subarray(0, 4)) !== 'Exif') return null;
  const t = seg.subarray(6);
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

/** A minimal EXIF block holding only the orientation (big-endian TIFF, one entry). */
function orientationOnly(orientation: number): Uint8Array {
  const body = [
    0x45, 0x78, 0x69, 0x66, 0, 0, // "Exif\0\0"
    0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, // "MM", 42, IFD at 8
    0, 1, // one entry
    0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, // Orientation, SHORT, 1, value
    0, 0, 0, 0, // no next IFD
  ];
  const len = body.length + 2;
  return Uint8Array.from([0xff, 0xe1, len >> 8, len & 0xff, ...body]);
}

/**
 * A JPEG without the blocks that can carry place data: EXIF and XMP (APP1), IPTC (APP13) and
 * comments. JFIF, Adobe and the colour profile stay; the picture data is copied as it is. A
 * turn other than upright is written back as an EXIF block holding only that.
 */
export function stripJpeg(b: Uint8Array): Uint8Array | null {
  const info = jpegInfo(b);
  const walk = walkJpeg(b);
  if (!info || !walk || walk.scan < 0) return null;
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  // The turn goes right after JFIF's own block when it comes first, else first.
  let turn = info.orientation !== 1 ? orientationOnly(info.orientation) : null;
  if (turn && walk.blocks[0]?.marker !== 0xe0) { parts.push(turn); turn = null; }
  for (const { marker, at, end } of walk.blocks) {
    if (marker !== 0xe1 && marker !== 0xed && marker !== 0xfe) parts.push(b.subarray(at, end));
    if (turn && marker === 0xe0) { parts.push(turn); turn = null; }
  }
  parts.push(b.subarray(walk.scan));
  return concat(parts);
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_DROP = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt', 'tIME']);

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

/** A PNG without its text and EXIF chunks (where place data can sit); every other chunk as it is. */
export function stripPng(b: Uint8Array): Uint8Array | null {
  if (!pngInfo(b)) return null;
  const u32 = (o: number) => b[o] * 2 ** 24 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  for (let i = 8; i + 12 <= b.length;) {
    const len = u32(i);
    const end = i + 12 + len;
    if (end > b.length) return null;
    const type = String.fromCharCode(...b.subarray(i + 4, i + 8));
    if (!PNG_DROP.has(type)) parts.push(b.subarray(i, end));
    i = end;
    if (type === 'IEND') break;
  }
  return concat(parts);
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

/** Pixels known from the bytes before any decode (JPEG, PNG), else null. */
function pixelsOf(b: Uint8Array): number | null {
  const i = jpegInfo(b) ?? pngInfo(b);
  return i ? i.width * i.height : null;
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
  if (file.size <= limit && !heic) {
    const b = await bytesOf(file);
    const jpeg = stripJpeg(b);
    if (jpeg) return { kind: 'as_is', file: fileOf(jpeg, file.name, 'image/jpeg'), clean: true };
    const png = stripPng(b);
    if (png) return { kind: 'as_is', file: fileOf(png, file.name, 'image/png'), clean: true };
    // GIF, WebP, and JPEG or PNG bytes that cannot be walked go as they are: their line says
    // place data may be in them.
    return { kind: 'as_is', file, clean: false };
  }
  const head = await bytesOf(file.slice(0, 256 * 1024));
  const known = pixelsOf(head);
  if (known !== null && known > PHOTO_MAX_PIXELS) return { kind: 'refused', why: 'too_many_pixels' };
  const timeout = opts.timeoutMs ?? PHOTO_TIMEOUT_MS;
  for (const maxEdge of PHOTO_EDGES) {
    for (const quality of PHOTO_QUALITIES) {
      let out: Blob;
      try { out = await withTimeout(encode(file, { maxEdge, quality, maxPixels: PHOTO_MAX_PIXELS }), timeout); }
      catch (e) {
        const why = e instanceof Error ? e.message : '';
        // Only "this window cannot read it" lets a fitting HEIC go as the original (said so).
        if (why === 'undecodable') return heic && file.size <= limit ? { kind: 'as_is', file, clean: false } : { kind: 'refused', why: 'undecodable' };
        return { kind: 'refused', why: why === 'too_many_pixels' ? 'too_many_pixels' : 'failed' };
      }
      if (out.size <= target) return { kind: 'smaller', file: fileOf(out, jpegName(file.name), 'image/jpeg'), clean: true };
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
