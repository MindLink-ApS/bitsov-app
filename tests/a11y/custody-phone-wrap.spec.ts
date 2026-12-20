import { expect, test } from '@playwright/test';

async function fits(page: import('@playwright/test').Page, selector: string) {
  const boxes = page.locator(selector);
  const count = await boxes.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    const measured = await boxes.nth(i).evaluate((el) => {
      const parent = el.parentElement!;
      const rect = el.getBoundingClientRect();
      const parentRect = parent.getBoundingClientRect();
      return {
        scroll: el.scrollWidth <= el.clientWidth + 1,
        insideParent: rect.right <= parentRect.right + 1 && rect.left >= parentRect.left - 1,
      };
    });
    expect(measured.scroll, selector).toBe(true);
    expect(measured.insideParent, selector).toBe(true);
  }
}

for (const lang of ['en', 'da'] as const) {
  test(`phone custody lines fit a 393px iPhone (${lang})`, async ({ page }) => {
    await page.goto(`/tests/fixtures/custody-phone.html?lang=${lang}`, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    const closed = [
      '[data-custody-fixture="wallet"] summary',
      '[data-custody-fixture="wallet"] [data-custody-note]',
      '[data-custody-fixture="node"] summary',
      '[data-custody-fixture="node"] [data-custody-note]',
    ];
    for (const selector of closed) await fits(page, selector);

    await page.locator('[data-custody-fixture="wallet"] summary').click();
    await expect(page.locator('[data-custody-fixture="wallet"] [data-custody-detail]')).toBeVisible();
    await fits(page, '[data-custody-fixture="wallet"] [data-custody-detail]');
    await page.locator('[data-custody-fixture="node"] summary').click();
    await expect(page.locator('[data-custody-fixture="node"] [data-custody-detail]')).toBeVisible();
    await fits(page, '[data-custody-fixture="node"] [data-custody-detail]');

    // iOS body text grows up to 32px. Recheck the same lines at that cap.
    await page.addStyleTag({ content: 'html[data-platform="ios"] { font-size: 32px; }' });
    for (const selector of [
      ...closed,
      '[data-custody-fixture="wallet"] [data-custody-detail]',
      '[data-custody-fixture="node"] [data-custody-detail]',
    ]) await fits(page, selector);
  });
}
