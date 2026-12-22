import { test, expect, type Page } from '@playwright/test';

// The emoji picker by keyboard, in a real WebKit: the emoji are one tab stop, a computer opens
// in the search, a touch screen does not raise its keyboard, a chosen skin tone keeps focus in
// the picker, and Escape returns to the draft with its text and caret as they were.

const draftAt = async (page: Page, text: string, caret: number) => {
  const draft = page.locator('.composer textarea');
  await draft.fill(text);
  await draft.evaluate((el: HTMLTextAreaElement, at: number) => { el.focus(); el.setSelectionRange(at, at); }, caret);
  return draft;
};
const caret = (page: Page) => page.locator('.composer textarea').evaluate((el: HTMLTextAreaElement) => [el.value, el.selectionStart, el.selectionEnd]);
const stops = (page: Page) => page.locator('[data-emoji-picker]').evaluate((p) => {
  const all = [...p.querySelectorAll<HTMLElement>('button, input')].filter((b) => b.tabIndex >= 0);
  return { all: all.length, emoji: all.filter((b) => b.matches('[data-emoji-pick], [data-emoji-recent]')).length, buttons: p.querySelectorAll('[data-emoji-pick]').length };
});
const focused = (page: Page) => page.evaluate(() => {
  const a = document.activeElement;
  return a?.hasAttribute('data-emoji-search') ? 'search' : a?.hasAttribute('data-emoji-pick') ? 'emoji' : a?.hasAttribute('data-emoji-tone-toggle') ? 'tone' : a?.tagName === 'TEXTAREA' ? 'draft' : a?.tagName.toLowerCase();
});

test.describe('on a computer', () => {
  test.use({ isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 } });

  test('opens in the search; "hjerte" then Enter puts ❤️ at the caret; the emoji are one tab stop', async ({ page }) => {
    await page.goto('/?sample&lang=da', { waitUntil: 'networkidle' });
    await draftAt(page, 'Hej verden', 4);
    await page.locator('[data-emoji]').click();
    await expect(page.locator('[data-emoji-search]')).toBeFocused();
    const s = await stops(page);
    expect(s.buttons).toBeGreaterThan(1800);
    expect(s.emoji).toBe(1);
    expect(s.all).toBeLessThanOrEqual(12);
    await page.keyboard.type('hjerte');
    await expect(page.locator('[data-emoji-section="search"] [data-emoji-pick]').first()).toHaveAttribute('data-emoji-pick', '❤️');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-emoji-picker]')).toHaveCount(0);
    expect(await focused(page)).toBe('draft');
    expect(await caret(page)).toEqual(['Hej ❤️verden', 4 + '❤️'.length, 4 + '❤️'.length]);
  });

  test('a chosen skin tone leaves focus on the tone button; Escape keeps the draft as it was', async ({ page }) => {
    await page.goto('/?sample&lang=da', { waitUntil: 'networkidle' });
    await draftAt(page, 'Hej verden', 4);
    await page.locator('[data-emoji]').click();
    await page.locator('[data-emoji-tone-toggle]').click();
    await page.locator('[data-emoji-tone="3"]').click();
    await expect(page.locator('[data-emoji-tone="3"]')).toHaveCount(0);
    expect(await focused(page)).toBe('tone');
    await expect(page.locator('[data-emoji-tone-toggle]')).toHaveAttribute('aria-label', /: /);
    // Arrow keys still move the one emoji stop.
    await page.locator('[data-emoji-pick][tabindex="0"]').focus();
    await page.keyboard.press('ArrowRight');
    expect((await stops(page)).emoji).toBe(1);
    expect(await page.evaluate(() => document.activeElement?.getAttribute('tabindex'))).toBe('0');
    await page.keyboard.press('Escape');
    expect(await focused(page)).toBe('draft');
    expect(await caret(page)).toEqual(['Hej verden', 4, 4]);
  });
});

test('on a touch screen the picker opens on the emoji, not the search (no keyboard comes up)', async ({ page }) => {
  await page.goto('/?sample&lang=da', { waitUntil: 'networkidle' });
  await page.locator('[data-emoji]').tap();
  await expect(page.locator('[data-emoji-picker]')).toBeVisible();
  await expect.poll(() => focused(page)).toBe('emoji');
  expect((await stops(page)).emoji).toBe(1);
});
