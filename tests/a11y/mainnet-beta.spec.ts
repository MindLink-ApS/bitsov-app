import { expect, test, type Page } from '@playwright/test';

// The mainnet beta: a line that says real bitcoin on top of every screen, the same beside amounts,
// and no word of test money. Pictures go to MAINNET_SHOTS when it is set.
const SHOTS = process.env.MAINNET_SHOTS;
const URL = '/tests/fixtures/mainnet-beta.html';
const LINE = { en: 'Real bitcoin · Bitcoin mainnet.', da: 'Rigtige bitcoin · Bitcoin mainnet.' };
const TEST_WORDS = /test money|testpenge|remote test|test version|testversion|signet/i;

async function seen(page: Page, name: string) {
  const line = page.locator('[data-mainnet-beta]');
  await expect(line).toBeVisible();
  await expect(line).toBeInViewport();
  const box = (await line.boundingBox())!;
  expect(box.y).toBeLessThanOrEqual(1);
  // On top at both ends and in the middle: no sheet, page or dialog covers it.
  for (const f of [0.02, 0.5, 0.98]) {
    const covered = await page.evaluate(([x, y]) => !document.elementFromPoint(x, y)?.closest('[data-mainnet-beta]'), [box.x + box.width * f, box.y + box.height / 2] as const);
    expect(covered, `${name}: covered at ${f}`).toBe(false);
  }
  await expect(page.locator('body')).not.toContainText(TEST_WORDS);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

for (const [width, height] of [[1280, 800], [900, 650]] as const) for (const theme of ['light', 'dark'] as const) for (const lang of ['en', 'da'] as const) {
  const id = `${width}x${height}-${theme}-${lang}`;
  test.describe(id, () => {
    test.use({ viewport: { width, height }, isMobile: false, hasTouch: false, colorScheme: theme });
    const open = (page: Page, query: string) => page.goto(`${URL}?lang=${lang}&theme=${theme}&${query}`);

    test('chat, wallet, receive and settings', async ({ page }) => {
      await open(page, 'net=bitcoin');
      await expect(page.locator('[data-mainnet-beta]')).toContainText(LINE[lang]);
      await expect(page.locator('[data-composer]')).toBeVisible();
      await seen(page, `${id}-1-chat`);
      await page.locator('[data-composer-plus]').click().catch(() => {});
      await page.locator('[data-composer-mode="pay"]').click();
      const panel = page.locator('[data-composer-panel="pay"]');
      await panel.locator('[role="tab"]').nth(1).click();
      await panel.locator('[data-pay-amount]').fill('400');
      await expect(panel.locator('[data-real-money]')).toBeVisible();
      await seen(page, `${id}-2-pay`);
      await page.locator('[data-profile]').click();
      await page.locator('[data-open-wallet]').click();
      await expect(page.locator('[data-wallet-balance] [data-real-money]').first()).toBeVisible();
      await seen(page, `${id}-3-wallet`);
      await page.locator('[data-wallet-tab="receive"]').first().click();
      await expect(page.locator('[data-wallet-receive] [data-fund-words-elsewhere]')).toBeVisible();
      await expect(page.locator('[data-wallet-receive] [data-words-not-channels]')).toBeVisible();
      // In a low window one scrolls to the button, and passes this sentence on the way.
      await page.locator('[data-fund-words-saved]').first().scrollIntoViewIfNeeded();
      await expect(page.locator('[data-wallet-receive] [data-way-out]')).toBeInViewport();
      await seen(page, `${id}-4-receive-held`);
      await page.locator('[data-fund-words-saved]').first().click();
      await expect(page.locator('[data-wallet-receive] [data-fund-words]')).toHaveCount(0);
      await expect(page.locator('[data-wallet-receive] [data-way-out]')).toBeVisible();
      await seen(page, `${id}-5-receive`);
      await page.locator('[data-wallet-close]').click();
      await page.locator('.context-toggle').first().click();
      await expect(page.locator('[data-settings-open="true"]')).toBeVisible();
      await seen(page, `${id}-6-settings`);
      // This Mac is never offered in the box's place; removing the connection asks first.
      await page.locator('[data-tab="node"]').click();
      await expect(page.locator('[data-use-local]')).toHaveCount(0);
      await page.locator('[data-remove-connection]').click();
      await page.locator('[data-remove-connection-asks]').scrollIntoViewIfNeeded();
      await expect(page.locator('[data-remove-connection-keep]')).toBeInViewport();
      await expect(page.locator('[data-remove-connection-yes]')).toBeInViewport();
      await seen(page, `${id}-18-remove`);
    });

    test('a call: sixty minutes, whose budget it is, and what stops it', async ({ page }) => {
      const card = page.locator('[data-call-confirm-box]');
      const at = async (call: string) => {
        await open(page, `net=bitcoin&call=${call}`);
        await page.locator('[data-call="audio"]').first().click();
        await expect(card).toBeVisible();
      };
      await at('short');
      await expect(card.locator('[data-call-cost-one="921000"]')).toBeVisible();
      await expect(card.locator('[data-real-money]')).toBeVisible();
      await expect(card).not.toContainText(/4 hours|4 timer/);
      await expect(card.locator('[data-call-confirm="audio"]')).toBeInViewport();
      await seen(page, `${id}-11-call`);
      await card.locator('[data-call-confirm="audio"]').click();
      await expect(page.locator('[data-call-approval-most="921000"]')).toBeInViewport();
      await seen(page, `${id}-12-call-approve`);
      // The app's own day for this contact: one press opens it in Budget, with what the call needs in the field.
      await at('short');
      await card.locator('[data-call-app-limit-change]').click();
      await expect(page.locator('[data-budget-input]')).toHaveValue('941');
      await expect(page.locator('[data-budget-input]')).toBeInViewport();
      await expect(page.locator('[data-budget-save]')).toBeInViewport();
      await seen(page, `${id}-14-call-limit`);
      await at('week');
      await expect(card.locator('[data-call-weekly-renew]')).toBeInViewport();
      await seen(page, `${id}-15-call-week`);
      await card.locator('[data-call-confirm="audio"]').click();
      await expect(page.locator('[data-call-weekly] [data-weekly-ask]')).toBeInViewport();
      await seen(page, `${id}-16-call-week-new`);
      for (const ring of ['paid', 'free']) {
        await open(page, `net=bitcoin&call=needs&ring=${ring}`);
        await expect(page.locator('[data-call-answer-says]')).toBeInViewport();
        await expect(page.locator('[data-call-accept]')).toBeInViewport();
        await seen(page, `${id}-17-ringing-${ring}`);
      }
      for (const why of ['needs', 'long']) {
        await at(why);
        await expect(card.locator('[data-call-never]')).toBeInViewport();
        await expect(card.locator('[data-call-confirm="audio"]')).toHaveCount(0);
        await seen(page, `${id}-13-call-${why}`);
      }
    });

    test('nothing that fills or tops the window covers the line', async ({ page }) => {
      await open(page, 'net=bitcoin');
      await expect(page.locator('[data-composer]')).toBeVisible();
      const under = await page.evaluate(() => {
        const line = document.querySelector('[data-mainnet-beta]')!.getBoundingClientRect();
        const kinds = ['div.settings-scrim.open', 'div.context.settings-modal.open', 'div.info-scrim', 'div.info-scrim.help-overlay', 'div.qr-scan-overlay',
          'div.pairing-link-layer.reviewing', 'div.pairing-link-banner', 'div.waiting-calls', 'dialog.first-spend-scrim', 'dialog.owner-sheet-scrim'];
        return kinds.filter((kind) => {
          const [tag, ...classes] = kind.split('.');
          const el = document.createElement(tag); el.className = classes.join(' '); el.textContent = 'x';
          document.body.append(el);
          if (el instanceof HTMLDialogElement) el.showModal();
          const box = el.getBoundingClientRect();
          el.remove();
          return box.top < line.bottom - 0.5 || box.bottom > innerHeight + 0.5 || box.height === 0;
        });
      });
      expect(under).toEqual([]);
    });

    test('a box whose network is not confirmed', async ({ page }) => {
      await open(page, 'x=1');
      await expect(page.locator('[data-mainnet-beta="unknown"]')).toBeVisible();
      await page.locator('[data-profile]').click();
      await page.locator('[data-open-wallet]').click();
      await expect(page.locator('[data-wallet-balance] [data-money-unknown]').first()).toBeVisible();
      await seen(page, `${id}-7-unknown`);
    });

    test('connecting, setting up and a refused box', async ({ page }) => {
      await open(page, 'scene=trust');
      await expect(page.locator('[data-gate="g6-remote-trust"] [data-words-not-channels]')).toBeVisible();
      await seen(page, `${id}-8-connect`);
      await open(page, 'scene=refused');
      await expect(page.locator('[data-network-refusal]')).toBeVisible();
      await seen(page, `${id}-9-refused`);
      await open(page, 'scene=setup');
      await page.locator('#box-password').fill('made up');
      await page.locator('#box-claim').fill('made up');
      await page.locator('[data-remote-owner] button').first().click();
      await page.locator('[data-remote-owner] button').first().click();
      await page.getByRole('button', { name: /Show the words|Vis ordene/ }).click();
      const said = page.locator('[data-remote-owner] [data-words-not-channels]');
      await said.scrollIntoViewIfNeeded();
      await expect(said).toBeInViewport();
      await seen(page, `${id}-10-words`);
    });
  });
}
