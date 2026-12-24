import { expect, test, type Page } from '@playwright/test';
import { HANDSET, handsets, insideWidth, leave, start } from './phoneApp';

// A chat on a phone: bubbles with the time inside, the message bar in one row, and the pages behind You.
test.use({ userAgent: HANDSET, isMobile: true, hasTouch: true });

const room = async (page: Page) => {
  await page.locator('[data-phone-chats] [data-track]').first().tap();
  await expect(async () => { await page.clock.runFor(1000); await expect(page.locator('[data-message]')).toHaveCount(12, { timeout: 100 }); await expect(page.locator('[data-delivery="delivered"]').first()).toBeAttached({ timeout: 100 }); }).toPass();
};
/** Nothing that was not asked for by a keyboard wears a focus ring. */
const ringed = (page: Page) => page.evaluate(() => { const el = document.activeElement; return el && el !== document.body && getComputedStyle(el).outlineStyle !== 'none' ? el.outerHTML.slice(0, 80) : null; });

for (const h of handsets) for (const text of [17, 40]) {
  test(`${h.width}x${h.height} at ${text}px: a chat stays inside the screen, and every press has a finger's room`, async ({ page }) => {
    await start(page, h, { text, query: '&thread=1' });
    await room(page);
    expect(await ringed(page)).toBeNull();
    expect(await insideWidth(page)).toEqual([]);
    await expect(page.locator('[data-phone-tabs]')).toBeHidden();

    // The time stands inside its bubble's box.
    const loose = await page.locator('[data-message] .bubble').evaluateAll((els) => els.filter((el) => {
      const b = el.getBoundingClientRect(), t = el.querySelector('[data-message-facts]')!.getBoundingClientRect();
      return t.left < b.left || t.right > b.right || t.top < b.top || t.bottom > b.bottom;
    }).length);
    expect(loose).toBe(0);

    // The bar ends above the home indicator, and its controls are 44 px.
    const bar = (await page.locator('[data-composer-bar]').boundingBox())!;
    expect(bar.y + bar.height).toBeLessThanOrEqual(h.height - h.bottom);
    for (const sel of ['[data-composer-plus]', '[data-voice-record]']) {
      const box = (await page.locator(sel).boundingBox())!;
      expect(box.width, sel).toBeGreaterThanOrEqual(44); expect(box.height, sel).toBeGreaterThanOrEqual(44);
    }

    await page.locator('[data-composer] textarea').fill('Skal jeg tage noget med?\nJeg kan købe ind');
    await page.clock.runFor(300);
    await expect(page.locator('[data-press-cost]')).toHaveText('Koster højst 7 sats');
    await expect(page.locator('[data-voice-record]')).toBeHidden();
    const [field, send] = [(await page.locator('[data-composer] textarea').boundingBox())!, (await page.locator('[data-send]').boundingBox())!];
    expect(send.width).toBeGreaterThanOrEqual(44); expect(send.x).toBeGreaterThanOrEqual(field.x + field.width);
    expect(send.x + send.width).toBeLessThanOrEqual(h.width);
    expect(await page.locator('[data-composer] textarea').evaluate((el) => el.scrollHeight <= el.clientHeight + 1), 'the field shows both lines').toBe(true);
    expect(await insideWidth(page)).toEqual([]);

    await page.locator('[data-message="t-11"] .bubble').tap();
    const sheet = page.locator('[data-sheet] .sheet');
    await expect(sheet.locator('[data-fact="paid"] dd')).toHaveText(/^2.sats$/);
    await expect(sheet.locator('[data-fact="arrived"] dd')).toHaveText('Ja');
    expect(await ringed(page)).toBeNull();
    // The test money line is never dimmed.
    const line = (await page.locator('[data-regtest-test-build]').boundingBox())!;
    expect((await page.locator('[data-sheet]').boundingBox())!.y).toBeGreaterThanOrEqual(line.y + line.height - 0.5);
    await sheet.locator('[data-sheet-close]').tap();
    await page.locator('[data-ios-back="thread"]').tap();
    await expect(page.locator('[data-phone-tabs]')).toBeVisible();
    expect(await ringed(page), 'back on the list').toBeNull();
  });

  test(`${h.width}x${h.height} at ${text}px: You and every page behind it stay inside the screen under the test line`, async ({ page }) => {
    await start(page, h, { text });
    for (const row of [null, 'code', 'box', 'limits', 'sound', 'privacy', 'language', 'look', 'help', 'box/devices', 'box/change', 'box/technical', 'box/technical/body']) {
      await page.locator('[data-phone-tab="you"]').evaluate((el: HTMLElement) => el.click());
      for (const step of row?.split('/') ?? []) { await page.locator(`[data-you-row="${step}"]`).tap(); await page.clock.runFor(500); }
      expect(await insideWidth(page), String(row)).toEqual([]);
      // No label is cut inside a word: each word sits on one line (a soft hyphen may part it).
      const cut = await page.locator('.phone-row-label').evaluateAll((els) => els.flatMap((el) => {
        const node = [...el.childNodes].find((n) => n.nodeType === 3); if (!node) return [];
        return [...node.textContent!.matchAll(/[^\s\u00ad]+/g)].filter((m) => { const r = document.createRange(); r.setStart(node, m.index!); r.setEnd(node, m.index! + m[0].length); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size > 1; }).map((m) => m[0]);
      }));
      expect(cut, String(row)).toEqual([]);
      expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-regtest-test-build]'), [h.width / 2, h.top + 10] as const), String(row)).toBe(true);
      for (const _ of row?.split('/') ?? []) await page.locator('.phone-bar-back').tap();
    }
  });
}

for (const theme of ['dark', 'light']) {
  test(`${theme}: the test money line can be read, and grows with the text`, async ({ page }) => {
    const seen: number[] = [];
    for (const text of [17, 40]) {
      await start(page, handsets[1], { theme, text });
      const line = page.locator('[data-regtest-test-build]');
      const { size, contrast, cut } = await line.evaluate((el) => {
        // Painted on a canvas, since a mixed colour is not written as plain numbers.
        const px = (c: string) => { const x = document.createElement('canvas').getContext('2d')!; x.fillStyle = c; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3); };
        const light = (c: string) => { const [r, g, b] = px(c).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        const span = el.querySelector('span')!;
        const [a, b] = [light(getComputedStyle(span).color), light(getComputedStyle(span).backgroundColor)].sort((x, y) => y - x);
        return { size: parseFloat(getComputedStyle(span).fontSize), contrast: (a + 0.05) / (b + 0.05), cut: span.scrollWidth > span.clientWidth || span.scrollHeight > span.clientHeight + 1 };
      });
      expect(contrast).toBeGreaterThan(4.5); expect(contrast).toBeLessThan(21); expect(cut).toBe(false);
      seen.push(size);
      expect(await insideWidth(page)).toEqual([]);
    }
    expect(seen[1] / seen[0]).toBeGreaterThanOrEqual(2);
  });

  test(`${theme}: the time in a bubble can be read`, async ({ page }) => {
    await start(page, handsets[0], { theme, query: '&thread=1' });
    await room(page);
    const worst = await page.locator('[data-message-facts]').evaluateAll((els) => Math.min(...els.map((el) => {
      const light = (c: string) => { const [r, g, b] = c.match(/[\d.]+/g)!.slice(0, 3).map((v) => { const s = Number(v) / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const [a, b] = [light(getComputedStyle(el).color), light(getComputedStyle(el.closest('.bubble')!).backgroundColor)].sort((x, y) => y - x);
      return (a + 0.05) / (b + 0.05);
    })));
    expect(worst).toBeGreaterThan(4.5);
  });
}

test('a start with the box away shows the people this phone has names for', async ({ page }) => {
  await start(page, handsets[1]);
  await start(page, handsets[1], { query: '&away=1' });
  await expect(page.locator('[data-phone-stored] [data-track] .name').filter({ hasText: 'Maja' })).toBeVisible();
  await leave(page, 40_000);
  await page.locator('[data-phone-stored] [data-phone-link]').tap();
  await expect(page.locator('[data-sheet] [data-offline-retry]')).toBeInViewport();
  expect(await insideWidth(page)).toEqual([]);
});

for (const h of handsets) for (const text of [17, 40]) {
  test(`${h.width}x${h.height} at ${text}px: the bar with the box away, the price behind its line, and a new person`, async ({ page }) => {
    await start(page, h, { text, query: '&thread=1' });
    await room(page);
    const bar = page.locator('.track-head');
    const call = (await bar.locator('[data-call="audio"]').boundingBox())!, open = (await bar.locator('[data-contact-open]').boundingBox())!;
    expect(Math.min(call.width, call.height, open.width, open.height)).toBeGreaterThanOrEqual(44);
    await page.locator('[data-composer] textarea').fill('Hej');
    await page.clock.runFor(300);
    await page.locator('[data-press-cost]').tap();
    await expect(page.locator('[data-sheet] [data-fact="cap"] dd')).toHaveText(/^7.sats$/);
    expect(await insideWidth(page)).toEqual([]);
    await page.locator('[data-sheet-close]').tap();
    await leave(page, 40_000);
    await expect(bar.locator('[data-phone-link-state="silent"]')).toBeVisible();
    const name = (await bar.locator('h1').boundingBox())!, line = (await bar.locator('[data-phone-link]').boundingBox())!, end = (await bar.boundingBox())!;
    expect(name.y + name.height).toBeLessThanOrEqual(line.y + 0.5);
    expect(line.y + line.height).toBeLessThanOrEqual(end.y + end.height);
    expect(line.x + line.width).toBeLessThanOrEqual(call.x + 0.5);
    expect(await insideWidth(page)).toEqual([]);
  });

  test(`${h.width}x${h.height} at ${text}px: a person without a saved name`, async ({ page }) => {
    await start(page, h, { text });
    await page.locator('[data-phone-chats] [data-track]').filter({ hasText: '~box4' }).tap();
    await page.clock.runFor(1500);
    const save = page.locator('[data-use-claimed]');
    await save.scrollIntoViewIfNeeded();
    expect((await save.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await insideWidth(page)).toEqual([]);
    await save.tap();
    await expect(page.locator('.track-head h1')).toHaveText('box4');
  });
}
