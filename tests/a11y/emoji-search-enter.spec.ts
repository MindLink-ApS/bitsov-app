import { test, expect } from '@playwright/test';

// The emoji search sits inside the composer form. In a real browser, Enter in a text field
// submits its form unless the key is cancelled; here it must never submit or send, whatever
// the search holds. Enter on a match only puts that emoji in the draft.
test('Enter in the emoji search never submits the composer or sends', async ({ page }) => {
  await page.goto('/?sample', { waitUntil: 'networkidle' });
  const draft = page.locator('.composer textarea');
  await draft.fill('hello');
  await page.evaluate(() => {
    (window as unknown as { submits: number }).submits = 0;
    document.addEventListener('submit', () => { (window as unknown as { submits: number }).submits += 1; }, true);
  });
  const sent = () => page.locator('.msg.out').count();
  const before = await sent();
  await page.locator('[data-emoji]').click();
  const search = page.locator('[data-emoji-search]');
  await expect(search).toBeVisible();

  await search.focus();
  await page.keyboard.press('Enter');
  await search.fill('zzqqxxnothing');
  await expect(page.locator('.emoji-empty')).toBeVisible();
  await page.keyboard.press('Enter');
  await search.fill('heart');
  await expect(page.locator('[data-emoji-pick="❤️"]')).toBeVisible();
  await page.keyboard.press('Enter');

  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as unknown as { submits: number }).submits)).toBe(0);
  expect(await sent()).toBe(before);
  expect(await draft.inputValue()).toMatch(/^hello/);
  expect(await draft.inputValue()).not.toBe('hello');
});
