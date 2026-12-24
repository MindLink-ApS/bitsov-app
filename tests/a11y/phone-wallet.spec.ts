import { expect, test } from '@playwright/test';
import { HANDSET, handsets, insideWidth, leave, start } from './phoneApp';

// The wallet of a phone: one figure, two buttons, what moved, and the pages behind them.
test.use({ userAgent: HANDSET, isMobile: true, hasTouch: true });

for (const h of handsets) for (const text of [17, 40]) for (const theme of ['dark', 'light']) {
  test(`${h.width}x${h.height} at ${text}px, ${theme}: the wallet and its pages stay inside the screen, each begins at its top`, async ({ page }) => {
    await start(page, h, { text, theme, query: '&thread=1' });
    await page.locator('[data-phone-tab="wallet"]').tap();
    await page.clock.runFor(1200);
    const figure = page.locator('[data-wallet-spend-now] .phone-figure');
    await expect(figure).toContainText('12.345');
    // The figure stands on one line whatever the text size.
    expect(await figure.locator('> span').evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return new Set([...r.getClientRects()].map((b) => Math.round(b.top))).size; })).toBe(1);
    expect(await insideWidth(page)).toEqual([]);
    // The line above is the mark: the word stands once.
    await expect(page.locator('[data-test-money]')).toHaveCount(0);
    for (const sel of ['[data-wallet-go="send"]', '[data-wallet-go="receive"]', '[data-wallet-all]', '[data-you-row="wallet-limits"]', '[data-you-row="wallet-broken"]']) {
      const box = (await page.locator(sel).boundingBox())!;
      expect(box.height, sel).toBeGreaterThanOrEqual(44); expect(box.width, sel).toBeGreaterThanOrEqual(44);
    }
    for (const sel of ['[data-wallet-go="send"]', '[data-wallet-go="receive"]', '[data-wallet-all]', '[data-you-row="wallet-broken"]']) {
      await page.locator(sel).scrollIntoViewIfNeeded();
      await page.locator(sel).tap();
      await page.clock.runFor(400);
      expect(await page.locator('.wallet-body').evaluate((el) => el.scrollTop), sel).toBe(0);
      expect(await insideWidth(page), sel).toEqual([]);
      await page.locator('[data-ios-back="wallet"]').tap();
    }
    await leave(page, 40_000);
    await expect(page.locator('[data-wallet-spend-stored]')).toContainText('12.345');
    await expect(page.locator('[data-wallet-go="send"]')).toBeDisabled();
    expect(await insideWidth(page)).toEqual([]);
  });
}
