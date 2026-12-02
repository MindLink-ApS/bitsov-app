import { test, expect } from '@playwright/test';
import { PHONE_SHELL_PREVIEW } from './phoneShellPreview';

// A debug `regtest-test` build shows a note above every screen. On the fixed,
// clipping iOS root it must take its own row, not push the screen's bottom
// controls out of the viewport.
const HEIGHT = 852;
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

  test(`${lang}: without the note the layout is unchanged`, async ({ page }) => {
    await page.goto(`${PHONE_SHELL_PREVIEW}?scene=list&lang=${lang}`);
    await expect(page.locator('[data-phone-tabs]')).toBeVisible();
    await expect(page.locator('[data-regtest-test-build]')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.dataset.regtestNote)).toBeUndefined();
    const cc = (await page.locator('.cc').boundingBox())!;
    expect(cc.y).toBe(0);
  });
}
