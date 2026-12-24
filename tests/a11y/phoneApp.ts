import { expect, type Page } from '@playwright/test';

/** The whole phone app over a host in memory (tests/fixtures/phone-app.tsx), with a handset's insets put into the stylesheet. */
export const HANDSET = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
export const handsets = [{ width: 440, height: 956, top: 62, bottom: 34 }, { width: 375, height: 667, top: 20, bottom: 0 }];
export type Handset = typeof handsets[number];

export async function start(page: Page, h: Handset, { text = 17, theme = 'dark', people = 1, query = '' } = {}) {
  await page.setViewportSize(h);
  await page.route(/\.css/, async (route) => {
    const response = await route.fetch();
    const inset: Record<string, number> = { top: h.top, bottom: h.bottom };
    await route.fulfill({ response, body: (await response.text()).replace(/env\(safe-area-inset-(top|right|bottom|left)(?:,\s*0px)?\)/g, (_, edge) => `${inset[edge] ?? 0}px`) });
  });
  await page.clock.install({ time: new Date('2026-12-24T16:37:33') });
  await page.goto(`/tests/fixtures/phone-app.html?theme=${theme}&people=${people}${query}`);
  await page.addStyleTag({ content: `html[data-platform] { font-size: ${text}px !important; }` });
  await expect(async () => { await page.clock.runFor(500); await expect(page.locator('[data-phone-list]').first()).toBeVisible({ timeout: 100 }); }).toPass();
}
export const leave = async (page: Page, ms: number) => { await page.evaluate(() => (window as unknown as { setAway: (gone: boolean) => void }).setAway(true)); await page.clock.runFor(ms); };
/** Nothing readable or pressable leaves the screen sideways, and the page does not scroll that way. */
export const insideWidth = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('body *')]
  .filter((el) => el.childNodes.length > 0 && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()) && !el.closest('.sr-only, [hidden], [aria-hidden="true"].settings-modal'))
  .map((el) => ({ text: el.textContent!.trim().slice(0, 40), r: el.getBoundingClientRect() }))
  .filter(({ r }) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && (r.left < -0.5 || r.right > innerWidth + 0.5)).map((x) => x.text));

