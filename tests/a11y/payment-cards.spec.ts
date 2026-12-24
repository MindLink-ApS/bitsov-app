import { expect, type Page, test } from '@playwright/test';

// The request card of both sides: asked, paid, after a restart, expired. PAYMENT_CARD_SHOTS=<folder> keeps pictures.
const KIM = 'b'.repeat(64);
const shots = process.env.PAYMENT_CARD_SHOTS;

for (const phone of [true, false]) {
  test.describe(phone ? 'phone' : 'desktop', () => {
    const size = phone ? { width: 393, height: 852 } : { width: 1280, height: 800 };
    test.use({ hasTouch: phone, isMobile: phone, viewport: size });
    const open = async (page: Page, query: string) => {
      await page.goto(`/tests/fixtures/payment-cards.html?phone=${phone ? 1 : 0}&${query}`);
      await page.locator(`[data-track="peer:${KIM}"]`).click();
    };
    const keep = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: `${shots}/${name}-${phone ? 'phone' : 'mac'}.png` }); };
    /** Whole, inside the window, and never the invoice text. */
    const seen = async (page: Page, card: ReturnType<Page['locator']>) => {
      await expect(card).toBeVisible();
      const box = (await card.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width);
      expect(await page.locator('body').innerText()).not.toMatch(/lnbcrt/i);
    };

    for (const lang of ['da', 'en'] as const) {
      const da = lang === 'da';
      test(`the payer, ${lang}`, async ({ page }) => {
        await open(page, `who=payer&lang=${lang}`);
        const card = page.locator('[data-request-card]');
        await expect(card).toHaveAttribute('data-request-status', 'payable');
        await seen(page, card);
        if (da) await keep(page, '01-payer-asked');
        await card.locator('[data-request-pay]').click();
        await page.waitForTimeout(600); // A press on Confirm right after the review opened does not count.
        await page.locator('[data-pay-confirm]').click();
        const paid = card.locator('[data-request-paid]');
        await expect(paid).toHaveText(da ? /^Betalt kl\. \d\d\.\d\d\.$/ : /^Paid at \d\d:\d\d\.$/);
        await seen(page, card);
        if (da) await keep(page, '02-payer-paid');
        // A restart: only what is kept on the device and the box's record remain.
        await open(page, `who=payer&lang=${lang}&record=settled`);
        await expect(paid).toHaveText(da ? /^Betalt kl\. / : /^Paid at /);
        await expect(card.locator('[data-request-pay]')).toHaveCount(0);
        if (da) await keep(page, '03-payer-after-restart');
        await page.evaluate(() => localStorage.clear());
        await open(page, `who=payer&lang=${lang}&record=settled&age=61`);
        await expect(paid).toHaveText(da ? /^Betalt / : /^Paid /);
        if (da) await keep(page, '04-payer-paid-then-expired');
        await page.evaluate(() => localStorage.clear());
        await open(page, `who=payer&lang=${lang}&record=none&age=61`);
        await expect(card.locator('[data-request-expired]')).toHaveText(da ? 'Anmodningen er udløbet. Bed Kim om en ny.' : 'This request has expired. Ask Kim for a new one.');
        await expect(card.locator('[data-request-pay]')).toHaveCount(0);
        await seen(page, card);
        if (da) await keep(page, '05-payer-expired-unpaid');
        await page.evaluate(() => localStorage.clear());
        await open(page, `who=payer&lang=${lang}&record=open`);
        await expect(card.locator('[data-request-unresolved]')).toHaveText(da ? 'Betalingen er ikke afklaret. Betal ikke igen.' : 'This payment is not settled yet. Do not pay again.');
        const check = card.locator('[data-spend-reconcile]');
        await expect(check).toBeVisible();
        if (phone) expect((await check.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        await seen(page, card);
        if (da) await keep(page, '06-payer-not-settled');
      });

      test(`the asker, ${lang}`, async ({ page }) => {
        await open(page, `who=asker&lang=${lang}&record=open`);
        const card = page.locator('[data-own-request]');
        await expect(card).toHaveAttribute('data-own-request-status', 'open');
        await expect(card).toContainText(da ? 'Din betalingsanmodning til Kim' : 'Your payment request to Kim');
        await seen(page, card);
        if (da) await keep(page, '11-asker-asked');
        await page.evaluate(() => (window as unknown as { settle: () => void }).settle());
        // By itself, at the next read.
        const paid = card.locator('[data-own-request-paid]');
        await expect(paid).toHaveText(da ? /^Betalt kl\. \d\d\.\d\d\. Du modtog 400 sats\.$/ : /^Paid at \d\d:\d\d\. You received 400 sats\.$/, { timeout: 15_000 });
        await seen(page, card);
        if (da) await keep(page, '12-asker-paid');
        // A restart with a box that does not answer: what it said before stays.
        await open(page, `who=asker&lang=${lang}&record=down`);
        await expect(paid).toHaveText(da ? /^Betalt kl\. / : /^Paid at /);
        if (da) await keep(page, '13-asker-after-restart');
        await page.evaluate(() => localStorage.clear());
        await open(page, `who=asker&lang=${lang}&record=none&age=61`);
        await expect(card.locator('[data-request-expired]')).toHaveText(da ? 'Anmodningen er udløbet.' : 'This request has expired.');
        await seen(page, card);
        if (da) await keep(page, '14-asker-expired');
      });
    }

    test('a request made and sent, da', async ({ page }) => {
      await open(page, 'who=payer&lang=da&record=none');
      const composer = page.locator('[data-composer]');
      await composer.locator('[data-composer-plus]').click();
      await composer.locator('[data-composer-mode="request"]').click();
      await composer.locator('[data-request-amount]').fill('400');
      await composer.locator('[data-request-note]').fill('middag');
      await composer.locator('[data-send]').click();
      const made = page.locator('[data-artifact="invoice"] [data-own-request]');
      await seen(page, made);
      await keep(page, '10-asker-made');
    });
  });
}

test.describe('a low window on a Mac', () => {
  test.use({ hasTouch: false, isMobile: false, viewport: { width: 900, height: 650 } });
  /** The whole element is drawn: inside the window, and nothing covers its top or bottom line. */
  const whole = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && [r.top + 2, r.bottom - 2].every((y) => {
      const hit = document.elementFromPoint(r.left + r.width / 2, y);
      return !!hit && (hit === el || el.contains(hit) || hit.contains(el) && !hit.matches('body, html'));
    });
  });
  test('what is paid and the buttons are whole, wherever the review is scrolled, and so is You in the list', async ({ page }) => {
    await page.goto('/tests/fixtures/payment-cards.html?phone=0&who=payer&lang=da');
    await page.locator(`[data-track="peer:${KIM}"]`).click();
    expect(await whole(page, '.rail-foot > :last-child'), 'You').toBe(true);
    // The foot reaches the window's edge: no row of the list shows below You, at either end of the list.
    for (const top of [0, 10_000]) {
      await page.locator('.rail').evaluate((el, to) => { el.scrollTop = to; }, top);
      const edge = await page.locator('.rail').evaluate((rail) => {
        const foot = rail.querySelector<HTMLElement>(':scope > .rail-foot')!;
        const r = foot.getBoundingClientRect();
        const below = document.elementFromPoint(r.left + r.width / 2, innerHeight - 2);
        return { overflows: rail.scrollHeight > rail.clientHeight, gap: Math.round(innerHeight - r.bottom), underFoot: !!below && foot.contains(below) || below === foot };
      });
      if (edge.overflows) expect(edge.gap, `foot to the window edge at ${top}`).toBeLessThanOrEqual(1);
      expect(edge.underFoot, `nothing below the foot at ${top}`).toBe(true);
    }
    // The list's last row scrolls free of the foot.
    expect(await whole(page, '.rail .track-link >> nth=-1'), 'the last row').toBe(true);
    await page.locator('[data-request-pay]').click();
    await page.waitForSelector('[data-pay-review]');
    await page.waitForTimeout(600);
    for (const top of [0, 10_000]) {
      await page.locator('[data-pay-body]').evaluate((el, to) => { el.scrollTop = to; }, top);
      for (const sel of ['[data-review-amount]', '[data-review-fee]', '[data-review-total]', '[data-pay-confirm]', '[data-pay-back]']) expect(await whole(page, sel), `${sel} at ${top}`).toBe(true);
    }
    // Paid: the panel closes, and the card says so.
    await page.locator('[data-pay-confirm]').click();
    await expect(page.locator('[data-request-paid]')).toBeVisible();
    await expect(page.locator('[data-composer-panel="pay"]')).toHaveCount(0);
  });
});
