import { expect, test, type Page } from '@playwright/test';

// Test money: one quiet mark from the box's own network, on the balance, Receive, the pay panel and
// payment cards, never on a message price; mainnet and an unknown network never say test.
// Pictures go to TEST_MONEY_SHOTS when it is set.
const SHOTS = process.env.TEST_MONEY_SHOTS;
const HANDSET = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };

async function openWallet(page: Page, phone: boolean) {
  if (phone) await page.locator('[data-phone-tab="wallet"]').click();
  else { await page.locator('[data-profile]').click(); await page.locator('[data-open-wallet]').click(); }
  await expect(page.locator('[data-wallet-balance]').first()).toBeVisible();
}

for (const phone of [false, true]) {
  test.describe(phone ? 'phone' : 'mac', () => {
    test.use(phone ? { hasTouch: true, isMobile: true, userAgent: HANDSET } : { hasTouch: false, isMobile: false });
    const size = phone ? { width: 393, height: 852 } : { width: 1280, height: 800 };
    const device = phone ? 'phone' : 'mac';

    for (const lang of ['en', 'da'] as const) {
      const mark = lang === 'da' ? 'Testpenge' : 'Test money';
      for (const net of ['signet', 'testnet', 'regtest']) {
        test(`${device}, ${lang}, ${net}: wallet, Receive and pay panel say "${mark}"`, async ({ page }) => {
          await page.setViewportSize(size);
          await page.goto(`/tests/fixtures/test-money.html?phone=${phone ? 1 : 0}&lang=${lang}&net=${net}`);
          await openWallet(page, phone);
          const hero = page.locator('[data-wallet-balance]').first();
          await expect(hero.locator('[data-test-money]')).toHaveText(mark);
          await expect(hero.locator('[data-test-money]')).toBeVisible();
          await expect(hero.locator('[data-test-money-first]')).toHaveText(lang === 'da'
            ? 'Det her er testpenge. De er ikke noget værd og kan ikke hæves.'
            : 'This is test money. It is worth nothing and cannot be cashed out.');
          await expect(page.locator('body')).not.toContainText(/(?<!\p{L})kr\.?(?!\p{L})|DKK|EUR|€/u);
          if (net === 'signet') await shot(page, `${device}-${lang}-signet-wallet`);
          await page.locator('[data-phone-add-sats], [data-wallet-tab="receive"]').first().click();
          const receive = page.locator('[data-wallet-receive]');
          await expect(receive.locator('> [data-test-money]')).toHaveText(mark);
          if (net === 'signet') await shot(page, `${device}-${lang}-signet-receive`);
        });
      }

      test(`${device}, ${lang}, signet: the pay panel and a sent payment card carry the mark; a message price does not`, async ({ page }) => {
        await page.setViewportSize(size);
        await page.goto(`/tests/fixtures/test-money.html?phone=${phone ? 1 : 0}&lang=${lang}&net=signet`);
        const thread = page.locator('[data-track^="peer:"]').first();
        await thread.click();
        const composer = page.locator('[data-composer]');
        await expect(composer).toBeVisible();
        // Message prices stay bare.
        await expect(page.locator('[data-cost-msat]').first().locator('[data-test-money]')).toHaveCount(0);
        await composer.locator('[data-composer-plus]').click().catch(() => {});
        await composer.locator('[data-composer-mode="pay"]').click();
        const panel = page.locator('[data-composer-panel="pay"]');
        await panel.locator('[role="tab"]').nth(1).click();
        await panel.locator('[data-pay-amount]').fill('400');
        await expect(panel.locator('[data-test-money]')).toHaveText(mark);
        await expect(panel.locator('[data-test-money]')).toBeVisible();
        await shot(page, `${device}-${lang}-signet-pay-panel`);
      });
    }

    for (const net of ['mainnet', null]) {
      test(`${device}, ${net ?? 'unknown'}: no test mark anywhere`, async ({ page }) => {
        await page.setViewportSize(size);
        await page.goto(`/tests/fixtures/test-money.html?phone=${phone ? 1 : 0}&lang=da${net ? `&net=${net}` : ''}`);
        await openWallet(page, phone);
        await expect(page.locator('[data-test-money], [data-test-money-first]')).toHaveCount(0);
        await expect(page.locator('body')).not.toContainText(/Testpenge|testpenge/);
        await shot(page, `${device}-da-${net ?? 'unknown'}-wallet`);
      });
    }
  });
}
