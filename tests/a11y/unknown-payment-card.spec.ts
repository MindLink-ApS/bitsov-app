import { expect, test } from '@playwright/test';

for (const phone of [false, true]) {
  test.describe(phone ? 'phone' : 'desktop', () => {
    test.use({ hasTouch: phone, isMobile: phone });
  for (const lang of ['en', 'da']) {
    for (const scenario of ['free', 'stale']) {
      test(`${phone ? '320px phone' : 'desktop'}, ${lang}, ${scenario}: the card check is visible and runs once`, async ({ page }) => {
        const width = phone ? 320 : 1280;
        await page.setViewportSize({ width, height: phone ? 568 : 800 });
        await page.goto(`/tests/fixtures/unknown-payment-card.html?phone=${phone ? '1' : '0'}&lang=${lang}&scenario=${scenario}`);
        await page.locator('[data-track="peer:' + 'a'.repeat(64) + '"]').click();
        const composer = page.locator('[data-composer]');
        await composer.locator('textarea').fill('Keep these words.');
        await composer.locator('[data-send]').click();
        const card = page.locator('[data-artifact="failed"]');
        await expect(card.locator('[data-failed-check]')).toBeVisible();
        if (scenario === 'free') {
          await composer.locator('[data-composer-plus]').click();
          await composer.locator('[data-composer-mode="request"]').click();
        }
        if (scenario === 'stale') {
          await composer.locator('textarea').fill('Next message.');
          await expect(composer.locator('[data-budget-stale]')).toBeVisible();
        }
        await expect(composer.locator('[data-spend-reconcile]')).toHaveCount(0);
        const check = card.getByRole('button', { name: lang === 'da' ? 'Kontrollér afventende resultat' : 'Check pending result', exact: true });
        await expect(check).toBeVisible();
        await expect(check).toBeEnabled();
        const bounds = await check.boundingBox();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
        expect(bounds!.y).toBeGreaterThanOrEqual(0);
        expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(phone ? 568 : 800);
        if (phone) expect(bounds!.height).toBeGreaterThanOrEqual(44);
        await check.click();
        await expect(page.locator('html')).toHaveAttribute('data-checks', '1');
        await expect(check).toBeDisabled();
        await expect(page.locator('html')).toHaveAttribute('data-sends', '1');
        await expect(card.locator('[data-failed-text]')).toHaveText('Keep these words.');
      });
    }
  }
  });
}
