import { test, expect, type Locator, type Page } from '@playwright/test';
import { PHONE_SHELL_PREVIEW } from './phoneShellPreview';

// A debug `regtest-test` build shows a note above every screen. On the fixed,
// clipping iOS root it must take its own row, not push the screen's bottom
// controls out of the viewport.
const HEIGHT = 852;

/** The note is the topmost element at sample points across its own box. */
async function expectUncovered(page: Page, note: Locator) {
  const box = (await note.boundingBox())!;
  for (const fx of [0.1, 0.5, 0.9]) {
    const x = box.x + box.width * fx;
    const y = box.y + box.height / 2;
    const covered = await page.evaluate(([px, py]) => {
      const hit = document.elementFromPoint(px, py);
      return !hit || !hit.closest('[data-regtest-test-build]');
    }, [x, y] as const);
    expect(covered, `note covered at ${Math.round(x)},${Math.round(y)}`).toBe(false);
  }
}
for (const lang of ['en', 'da']) {
  test(`${lang}: regtest test-build note keeps the phone tabs on screen`, async ({ page }) => {
    await page.goto(`${PHONE_SHELL_PREVIEW}?scene=list&lang=${lang}&regtest=1`);
    const note = page.locator('[data-regtest-test-build]');
    const tabs = page.locator('[data-phone-tabs]');
    await expect(note).toBeVisible();
    await expect(tabs).toBeVisible();
    const n = (await note.boundingBox())!;
    const t = (await tabs.boundingBox())!;
    const cc = (await page.locator('.cc').boundingBox())!;
    expect(n.y).toBeGreaterThanOrEqual(0);
    expect(cc.y).toBeGreaterThanOrEqual(n.y + n.height - 0.5);
    expect(cc.y + cc.height).toBeLessThanOrEqual(HEIGHT + 0.5);
    expect(t.y + t.height).toBeLessThanOrEqual(HEIGHT + 0.5);
    await page.locator('[data-phone-tab="wallet"]').click();
    await expect(page.locator('[data-wallet-page]')).toBeVisible();
  });

  test(`${lang}: regtest test-build note keeps phone onboarding controls on screen`, async ({ page }) => {
    await page.goto(`${PHONE_SHELL_PREVIEW}?scene=phone-onboarding&lang=${lang}&regtest=1`);
    const note = page.locator('[data-regtest-test-build]');
    await expect(note).toBeVisible();
    const n = (await note.boundingBox())!;
    const host = (await page.locator('.phone-flow-host').boundingBox())!;
    expect(host.y).toBeGreaterThanOrEqual(n.y + n.height - 0.5);
    expect(host.y + host.height).toBeLessThanOrEqual(HEIGHT + 0.5);
    const buttons = page.locator('.phone-onboarding button:visible');
    expect(await buttons.count()).toBeGreaterThan(0);
    for (const box of await buttons.evaluateAll(els => els.map(el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; }))) {
      expect(box.bottom).toBeLessThanOrEqual(HEIGHT + 0.5);
    }
  });

  test(`${lang}: regtest test-build note stays visible over the phone Starter`, async ({ page }) => {
    await page.goto(`${PHONE_SHELL_PREVIEW}?scene=starter&lang=${lang}&regtest=1`);
    const note = page.locator('[data-regtest-test-build]');
    await expect(note).toBeVisible();
    const starter = page.locator('.wallet-page[data-wallet-overlay="true"]');
    await expect(starter).toBeVisible();
    await expect(page.locator('[data-starter-balance]')).toBeVisible();
    expect(await starter.evaluate(el => getComputedStyle(el).position)).toBe('fixed');
    await expectUncovered(page, note);
    const n = (await note.boundingBox())!;
    const s = (await starter.boundingBox())!;
    expect(s.y).toBeGreaterThanOrEqual(n.y + n.height - 0.5);
    expect(s.y + s.height).toBeLessThanOrEqual(HEIGHT + 0.5);
    await expect(page.locator('[data-wallet-close]')).toBeInViewport();
  });

  test(`${lang}: without the note the layout is unchanged`, async ({ page }) => {
    await page.goto(`${PHONE_SHELL_PREVIEW}?scene=list&lang=${lang}`);
    await expect(page.locator('[data-phone-tabs]')).toBeVisible();
    await expect(page.locator('[data-regtest-test-build]')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.dataset.regtestNote)).toBeUndefined();
    const cc = (await page.locator('.cc').boundingBox())!;
    expect(cc.y).toBe(0);
  });
}

// The desktop app: a Mac webview, no touch, a window-sized viewport.
test.describe('desktop', () => {
  test.use({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
    isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 },
  });
  for (const lang of ['en', 'da']) {
    test(`${lang}: regtest test-build note stays visible over the desktop Wallet`, async ({ page }) => {
      await page.goto(`${PHONE_SHELL_PREVIEW}?scene=list&platform=desktop&lang=${lang}&regtest=1`);
      const note = page.locator('[data-regtest-test-build]');
      await expect(note).toBeVisible();
      await page.locator('[data-profile]').click();
      await page.locator('[data-open-wallet]').click();
      const wallet = page.locator('.wallet-page');
      await expect(wallet).toBeVisible();
      expect(await wallet.evaluate(el => getComputedStyle(el).position)).toBe('fixed');
      await expectUncovered(page, note);
      const n = (await note.boundingBox())!;
      const w = (await wallet.boundingBox())!;
      expect(w.y).toBeGreaterThanOrEqual(n.y + n.height - 0.5);
      expect(w.y + w.height).toBeLessThanOrEqual(800 + 0.5);
      await expect(page.locator('[data-wallet-close]')).toBeInViewport();
    });
  }
});
