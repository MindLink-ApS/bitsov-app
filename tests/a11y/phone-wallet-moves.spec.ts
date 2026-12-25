import { expect, test } from '@playwright/test';
import { HANDSET, handsets, insideWidth, start } from './phoneApp';

// What moved and what is not finished, over the host in memory.
test.use({ userAgent: HANDSET, isMobile: true, hasTouch: true });

for (const h of handsets) for (const text of [17, 40, 53]) {
  test(`${h.width}x${h.height} at ${text}px: no word is cut in what moved, and an unknown payment is said before it`, async ({ page }) => {
    await start(page, h, { text, query: '&thread=1&moves=1&open=1' });
    await page.locator('[data-phone-tab="wallet"]').tap(); await page.clock.runFor(1500);
    await expect(page.locator('[data-wallet-recent] li')).toHaveCount(4);
    // Each word of a row stands on one line, whatever the text size: the money goes under it instead.
    const cut = await page.locator('.phone-recent-what > span, .phone-recent-money > *').evaluateAll((els) => els.flatMap((el) => {
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), out: string[] = [];
      for (let n = walk.nextNode(); n; n = walk.nextNode()) for (const m of n.textContent!.matchAll(/\S+/g)) {
        const r = document.createRange(); r.setStart(n, m.index!); r.setEnd(n, m.index! + m[0].length);
        if (new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size > 1) out.push(m[0]);
      }
      return out;
    }));
    expect(cut).toEqual([]);
    const card = page.locator('[data-not-done="p:open"]');
    await expect(card).toContainText('Måske betalt'); await expect(card).toContainText('Betal den ikke igen.');
    expect((await page.locator('[data-wallet-not-done]').boundingBox())!.y).toBeLessThan((await page.locator('[data-wallet-recent]').boundingBox())!.y);
    expect(await insideWidth(page)).toEqual([]);

    // A bill whose result never came: the figure from before it, and how much of it may be gone.
    await page.locator('[data-wallet-go="send"]').tap(); await page.clock.runFor(400);
    await page.locator('[data-send-to]').fill('lnbcrt5u1p5kabcdefgh0123456789acdefghjklmnpqrstuvwxyz'); await page.clock.runFor(500);
    await page.locator('[data-send-review]').tap(); await page.clock.runFor(400);
    await page.locator('[data-wallet-confirm]').tap(); await page.clock.runFor(1500);
    await page.locator('[data-ios-back="wallet"]').tap(); await page.clock.runFor(2500);
    await expect(page.locator('[data-wallet-may-be-gone]')).toHaveText(/^Op til 505.sats af dem kan være væk$/);
    await expect(page.locator('[data-wallet-go="send"]')).toBeDisabled();
    const check = page.locator('[data-wallet-not-done] button');
    await expect(check).toHaveText('Tjek nu');
    expect((await check.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await insideWidth(page)).toEqual([]);
  });
}
