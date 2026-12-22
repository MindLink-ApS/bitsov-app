import { expect, test } from '@playwright/test';

// WebKit's own decoder and canvas on a real JPEG: 64×32 stored, left red and right blue, turned
// by EXIF Orientation 6 (shown 32×64, red on top), with a made-up GPS position in its EXIF; and a
// half see-through PNG. Nothing here is faked: this is the encoder the app uses.
test.describe('pictures made to fit, in WebKit', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/tests/fixtures/photo-fit.html');
    await expect(page.locator('body[data-ready="1"]')).toHaveCount(1);
  });

  test('a JPEG drawn again keeps its turn and loses its GPS; one that fits keeps both bytes and turn, not the GPS', async ({ page }) => {
    const r = await page.evaluate(async () => {
      const m = (window as unknown as { photoFit: typeof import('../../src/control/photoFit') }).photoFit;
      const raw = new Uint8Array(await (await fetch('/tests/fixtures/photo-gps-turned.jpg')).arrayBuffer());
      const gps = (b: Uint8Array) => { for (let i = 0; i < b.length - 1; i++) if ((b[i] === 0x88 && b[i + 1] === 0x25) || (b[i] === 0x25 && b[i + 1] === 0x88)) return true; return false; };
      const file = new File([raw], 'IMG_0009.JPG', { type: 'image/jpeg' });
      const look = async (blob: Blob) => {
        const bmp = await createImageBitmap(blob);
        const c = document.createElement('canvas');
        c.width = bmp.width; c.height = bmp.height;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(bmp, 0, 0);
        const at = (x: number, y: number) => Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3));
        return { w: bmp.width, h: bmp.height, top: at(Math.floor(bmp.width / 2), 4), bottom: at(Math.floor(bmp.width / 2), bmp.height - 5), left: at(1, Math.floor(bmp.height / 2)), right: at(bmp.width - 2, Math.floor(bmp.height / 2)) };
      };
      // Over a (tiny) limit: drawn again by the browser's own encoder.
      const drawn = await m.fitPicture(file, { limit: 100, target: 1_000_000 });
      const drawnBytes = drawn.kind === 'smaller' ? new Uint8Array(await drawn.file.arrayBuffer()) : new Uint8Array();
      // Fits: its own bytes without the EXIF, the turn kept.
      const kept = await m.fitPicture(file);
      const keptBytes = kept.kind === 'as_is' ? new Uint8Array(await kept.file.arrayBuffer()) : new Uint8Array();
      const png = new File([new Uint8Array(await (await fetch('/tests/fixtures/picture-see-through.png')).arrayBuffer())], 'shot.png', { type: 'image/png' });
      const flat = await m.fitPicture(png, { limit: 10, target: 1_000_000 });
      const flatLook = flat.kind === 'smaller' ? await look(flat.file) : null;
      return {
        rawGps: gps(raw),
        drawnKind: drawn.kind, drawnName: drawn.kind === 'smaller' ? drawn.file.name : '', drawnType: drawn.kind === 'smaller' ? drawn.file.type : '',
        drawnInfo: m.jpegInfo(drawnBytes), drawnGps: gps(drawnBytes), drawnLook: drawn.kind === 'smaller' ? await look(drawn.file) : null,
        keptKind: kept.kind, keptInfo: m.jpegInfo(keptBytes), keptGps: gps(keptBytes), keptLook: kept.kind === 'as_is' ? await look(kept.file) : null,
        flatKind: flat.kind, flatLook,
      };
    });
    expect(r.rawGps).toBe(true);
    expect(r.drawnKind).toBe('smaller');
    expect(r.drawnName).toBe('IMG_0009.jpg');
    expect(r.drawnType).toBe('image/jpeg');
    expect(r.drawnGps).toBe(false);
    // The turn is in the pixels now: 32 wide, 64 high, upright, red on top.
    expect(r.drawnInfo).toEqual({ width: 32, height: 64, orientation: 1 });
    const red = (p: number[]) => p[0] > 150 && p[2] < 100;
    const blue = (p: number[]) => p[2] > 150 && p[0] < 100;
    expect(red(r.drawnLook!.top) && blue(r.drawnLook!.bottom)).toBe(true);
    // Fits: same pixels, the turn still said, shown upright by the browser.
    expect(r.keptKind).toBe('as_is');
    expect(r.keptGps).toBe(false);
    expect(r.keptInfo).toEqual({ width: 64, height: 32, orientation: 6 });
    expect(r.keptLook!.w).toBe(32);
    expect(r.keptLook!.h).toBe(64);
    expect(red(r.keptLook!.top) && blue(r.keptLook!.bottom)).toBe(true);
    // A see-through PNG that must become a JPEG gets a white ground.
    expect(r.flatKind).toBe('smaller');
    const white = (p: number[]) => p.every((v) => v > 230);
    expect(r.flatLook!.w).toBe(16);
    expect(white(r.flatLook!.right)).toBe(true);
    expect(r.flatLook!.left[1] > 90 && r.flatLook!.left[0] < 60).toBe(true);
  });
});
