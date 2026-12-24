import { expect, test, type Page } from '@playwright/test';

// The whole phone app over a host in memory (tests/fixtures/phone-app.tsx), with the insets of a
// handset put into the stylesheet: what the owner's own phone showed when his box was away.
const HANDSET = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
test.use({ userAgent: HANDSET, isMobile: true, hasTouch: true });

const handsets = [{ width: 440, height: 956, top: 62, bottom: 34 }, { width: 375, height: 667, top: 20, bottom: 0 }];
type Handset = typeof handsets[number];

async function start(page: Page, h: Handset, { text = 17, theme = 'dark', people = 1 } = {}) {
  await page.setViewportSize(h);
  await page.route(/\.css/, async (route) => {
    const response = await route.fetch();
    const inset: Record<string, number> = { top: h.top, bottom: h.bottom };
    await route.fulfill({ response, body: (await response.text()).replace(/env\(safe-area-inset-(top|right|bottom|left)(?:,\s*0px)?\)/g, (_, edge) => `${inset[edge] ?? 0}px`) });
  });
  await page.clock.install({ time: new Date('2026-12-24T16:37:33') });
  await page.goto(`/tests/fixtures/phone-app.html?theme=${theme}&people=${people}`);
  await page.addStyleTag({ content: `html[data-platform] { font-size: ${text}px !important; }` });
  await expect(async () => { await page.clock.runFor(500); await expect(page.locator('[data-phone-list]')).toBeVisible({ timeout: 100 }); }).toPass();
}
const leave = async (page: Page, ms: number) => { await page.evaluate(() => (window as unknown as { setAway: (gone: boolean) => void }).setAway(true)); await page.clock.runFor(ms); };
/** Nothing readable or pressable leaves the screen sideways, and the page does not scroll that way. */
const insideWidth = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('body *')]
  .filter((el) => el.childNodes.length > 0 && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()) && !el.closest('.sr-only, [hidden], [aria-hidden="true"].settings-modal'))
  .map((el) => ({ text: el.textContent!.trim().slice(0, 40), r: el.getBoundingClientRect() }))
  .filter(({ r }) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && (r.left < -0.5 || r.right > innerWidth + 0.5)).map((x) => x.text));

for (const h of handsets) for (const text of [17, 40]) {
  test(`${h.width}x${h.height} at ${text}px: a box away is said once, and the chats keep the page`, async ({ page }) => {
    await start(page, h, { text });
    const rows = page.locator('[data-phone-chats] [data-track]');
    await expect(async () => { await page.clock.runFor(1000); await expect(rows).toHaveCount(6, { timeout: 100 }); }).toPass();
    const top = (await rows.first().boundingBox())!.y;
    const line = page.locator('.phone-title [data-phone-link-state]:visible');
    await expect(page.locator('[data-phone-list] [data-phone-link-state]')).toHaveAttribute('data-phone-link-state', 'ok');

    await leave(page, 3000);
    await expect(line).toHaveText('Forbinder…');
    await leave(page, 60_000);
    await expect(line).toHaveText('Boksen svarer ikke');
    await expect(page.locator('body')).not.toContainText(/offline|Ikke forbundet|venter \d+ s/);
    if (text === 17) expect((await rows.first().boundingBox())!.y, 'the list does not move').toBeCloseTo(top, 0);
    expect(await insideWidth(page)).toEqual([]);

    // The test line: thin, and nothing lies over it.
    const note = page.locator('[data-regtest-test-build]');
    expect((await note.boundingBox())!.height).toBeLessThanOrEqual(h.top + 28);
    for (const x of [0.1, 0.5, 0.9]) {
      expect(await page.evaluate(([px, py]) => !!document.elementFromPoint(px, py)?.closest('[data-regtest-test-build]'), [h.width * x, h.top + 10] as const)).toBe(true);
    }
    // A finger's room: what elementFromPoint finds 21 px above and below the middle.
    for (const selector of ['.phone-title [data-phone-link]', '.phone-title .phone-new', '[data-phone-chats] [data-track]']) {
      const box = (await page.locator(`${selector}:visible`).first().boundingBox())!;
      for (const dy of [-21, 21]) {
        expect(await page.evaluate(([s, x, y]) => !!document.elementFromPoint(x as number, y as number)?.closest(s as string), [selector, box.x + box.width / 2, box.y + box.height / 2 + dy] as const), `${selector} ${dy}`).toBe(true);
      }
    }

    await page.locator('[data-phone-list] [data-phone-link]').click();
    const sheet = page.locator('[data-sheet] .sheet');
    await expect(sheet.locator('[data-offline-retry]')).toBeInViewport();
    expect(await insideWidth(page)).toEqual([]);
    const box = (await sheet.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(h.top);
    expect(box.y + box.height).toBeCloseTo(h.height, 0);
    await sheet.locator('[data-sheet-close]').click();
    await expect(sheet).toHaveCount(0);

    for (const tab of ['wallet', 'you']) {
      await page.locator(`[data-phone-tab="${tab}"]`).click();
      await expect(page.locator('.phone-title [data-phone-link-state]:visible')).toHaveText('Boksen svarer ikke');
      expect(await insideWidth(page)).toEqual([]);
      expect((await page.locator('[data-regtest-test-build]').boundingBox())!.height).toBeLessThanOrEqual(h.top + 28);
    }
  });
}

for (const theme of ['dark', 'light']) {
  test(`${theme}: every row's letters stand out from the person's colour`, async ({ page }) => {
    await start(page, handsets[0], { theme });
    const ratios = await page.locator('[data-track-avatar]').evaluateAll((els) => els.map((el) => {
      const rgb = (c: string) => c.match(/[\d.]+/g)!.slice(0, 3).map(Number);
      const light = (c: string) => { const [r, g, b] = rgb(c).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const style = getComputedStyle(el); const [a, b] = [light(style.color), light(style.backgroundColor)].sort((x, y) => y - x);
      return (a + 0.05) / (b + 0.05);
    }));
    expect(ratios.length).toBeGreaterThan(5);
    expect(Math.min(...ratios)).toBeGreaterThan(4.5);
  });
}
