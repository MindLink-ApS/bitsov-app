import { expect, test, type Page } from '@playwright/test';
import { HANDSET, handsets, insideWidth, start } from './phoneApp';

// Sending and getting money on a phone, over the host in memory: what stands there can all be read and pressed.
test.use({ userAgent: HANDSET, isMobile: true, hasTouch: true });

/** Scrolled to, each of these is whole on the screen and on top, and nothing inside it is cut. */
const readable = async (page: Page, sels: string[]) => {
  for (const sel of sels) {
    const el = page.locator(sel).first();
    await el.scrollIntoViewIfNeeded();
    const seen = await el.evaluate((n) => {
      const r = n.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const boxes = [...n.querySelectorAll<HTMLElement>('*'), n as HTMLElement].filter((e) => !(e instanceof SVGElement));
      return { whole: r.top >= -0.5 && r.bottom <= innerHeight + 0.5 && r.left >= -0.5 && r.right <= innerWidth + 0.5, top: !!hit && (n === hit || n.contains(hit) || hit.contains(n)), cut: boxes.some((e) => e.scrollHeight > e.clientHeight + 2 && getComputedStyle(e).overflowY !== 'visible' && e.clientHeight > 0) };
    });
    expect(seen, sel).toEqual({ whole: true, top: true, cut: false });
  }
};

for (const h of handsets) for (const text of [17, 40, 53]) {
  test(`${h.width}x${h.height} at ${text}px: every line of sending and getting can be read, and the foot stands clear`, async ({ page }) => {
    await start(page, h, { text, query: '&thread=1' });
    await page.locator('[data-phone-tab="wallet"]').tap(); await page.clock.runFor(1200);
    await page.locator('[data-wallet-go="send"]').tap(); await page.clock.runFor(400);
    await expect(page.locator('[data-phone-tabs]')).toBeHidden();
    await page.locator('[data-send-to]').fill('lnbcrt5u1p5kabcdefgh0123456789acdefghjklmnpqrstuvwxyz'); await page.clock.runFor(500);
    await readable(page, ['[data-send-scan]', '[data-send-invoice]', '[data-send-review]']);
    await page.locator('[data-send-review]').tap(); await page.clock.runFor(400);
    await readable(page, ['[data-review-amount]', '[data-review-fee]', '[data-review-payee]', '[data-review-description]', '[data-review-technical] > summary', '[data-review-no-take-back]', '[data-wallet-confirm]']);
    expect(await insideWidth(page)).toEqual([]);
    const pay = (await page.locator('[data-wallet-confirm]').boundingBox())!;
    expect(pay.y + pay.height).toBeLessThanOrEqual(h.height - h.bottom); expect(pay.height).toBeGreaterThanOrEqual(44);
    for (let i = 0; i < 2; i++) await page.locator('[data-ios-back="wallet"]').tap();
    await expect(page.locator('[data-phone-tabs]')).toBeVisible();

    await page.locator('[data-wallet-go="receive"]').tap(); await page.clock.runFor(400);
    await page.locator('[data-receive-amount]').fill('2000'); await page.clock.runFor(300);
    expect(await page.locator('[data-receive-amount]').evaluate((el: HTMLInputElement) => el.scrollWidth <= el.clientWidth + 1), 'the whole amount shows').toBe(true);
    await readable(page, ['[data-receive-create]', '[data-you-row="receive-other"]']);
    await page.locator('[data-receive-create]').tap(); await page.clock.runFor(800);
    await readable(page, ['[data-receive-invoice] .phone-figure', '[data-receive-state]', '[data-receive-state] + .phone-pay-say', '[data-wallet-copy]']);
    const code = (await page.locator('[data-wallet-qr]').boundingBox())!;
    expect(code.width).toBeGreaterThan(240); expect(Math.abs(code.width - code.height)).toBeLessThan(1);
    expect(await insideWidth(page)).toEqual([]);
  });
}
