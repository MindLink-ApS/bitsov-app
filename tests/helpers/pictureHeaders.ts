// Picture headers as the formats write them, for tests that need a size known before decoding.
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const be32 = (v: number) => [v >>> 24, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
const le24 = (v: number) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff];
const box = (type: string, body: number[]) => [...be32(8 + body.length), ...ascii(type), ...body];

/** The start of a HEIC: `ftyp`, then `meta` > `iprp` > `ipco` > `ispe` naming its size. */
export const heicOf = (width: number, height: number) => new Uint8Array([
  ...box('ftyp', [...ascii('heic'), 0, 0, 0, 0, ...ascii('mif1heic')]),
  ...box('meta', [0, 0, 0, 0, ...box('hdlr', [0, 0, 0, 0, 0, 0, 0, 0, ...ascii('pict'), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    ...box('iprp', box('ipco', [...box('ispe', [0, 0, 0, 0, ...be32(320), ...be32(240)]), ...box('ispe', [0, 0, 0, 0, ...be32(width), ...be32(height)])]))]),
  ...box('mdat', [1, 2, 3, 4]),
]);

/** The start of an extended WebP (VP8X) of this canvas size. */
export const webpOf = (width: number, height: number) => {
  const vp8x = [...ascii('VP8X'), 10, 0, 0, 0, 0, 0, 0, 0, ...le24(width - 1), ...le24(height - 1)];
  return new Uint8Array([...ascii('RIFF'), ...[vp8x.length + 4, 0, 0, 0], ...ascii('WEBP'), ...vp8x]);
};
