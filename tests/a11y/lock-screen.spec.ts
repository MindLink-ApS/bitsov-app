import { expect, test, type Page } from '@playwright/test';

// The lock screen, the question after it and the refusal of a box on another network, in the
// real app with a stand-in host (no node, no network). Desktop WebKit has no env() insets and
// no keyboard, so both are given to the page: the measured values, and a visual viewport that
// ends where a keyboard would start.
const PHONE = { width: 440, height: 956, top: 62, bottom: 34, keyboard: 336 };
const SMALL = { width: 375, height: 667, top: 20, bottom: 0, keyboard: 260 };
type Size = typeof PHONE;

const host = (o: { lang: string; status: object; keyboard: number }) => {
  const w = window as unknown as Record<string, unknown>;
  localStorage.setItem('bitsov.language', o.lang);
  const ID = 'a1'.repeat(32);
  let up = false;
  const view = new EventTarget();
  Object.defineProperties(view, { height: { get: () => innerHeight - (up ? o.keyboard : 0) }, width: { get: () => innerWidth }, offsetTop: { get: () => 0 }, offsetLeft: { get: () => 0 }, scale: { get: () => 1 } });
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: view });
  w.__keyboard = () => { up = true; view.dispatchEvent(new Event('resize')); };
  const status = { phone_setup: false, connection_error: null, locked: false, ready: false, node_id: ID, error: null, keychain_protected: true, network_refusal: 'none', typed_unlock_supported: true, ...o.status };
  const answers: Record<string, () => unknown> = {
    node_status: () => status,
    pairing_status: () => ({ remote: true, state: 'paired', scopes: ['read', 'receive', 'spend'], short_code: 'ABCD-EFGH', code_from_node: true, reason: null, bootstrap: null, trust_acknowledged_node_id: ID }),
    'plugin:event|listen': () => 1, 'plugin:event|unlisten': () => null,
  };
  let next = 1;
  w.__TAURI_INTERNALS__ = {
    transformCallback: () => next++,
    invoke: (c: string) => answers[c] ? Promise.resolve(answers[c]()) : Promise.reject(new Error(`unexpected ${c}`)),
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
  };
  w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
};

async function open(page: Page, size: Size, status: object, lang = 'da') {
  await page.setViewportSize(size);
  await page.addInitScript(host, { lang, status, keyboard: size.keyboard });
  await page.route(/\.css(\?|$)/, async (route) => {
    const response = await route.fetch();
    const inset = { top: size.top, bottom: size.bottom, left: 0, right: 0 };
    await route.fulfill({ response, body: (await response.text()).replace(/env\(safe-area-inset-(top|right|bottom|left)(?:,\s*0px)?\)/g, (_, edge: keyof typeof inset) => `${inset[edge]}px`) });
  });
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
}
const box = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())!;

test.use({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1' });

for (const size of [PHONE, SMALL]) for (const lang of ['da', 'en']) {
  test(`${lang} ${size.width}×${size.height}: with the keyboard up the field and Unlock are both in sight`, async ({ page }) => {
    await open(page, size, { locked: true, unlock_state: 'ready' }, lang);
    await page.locator('#node-unlock-password').focus();
    await page.evaluate('window.__keyboard()');
    await page.waitForTimeout(200);
    const edge = size.height - size.keyboard;
    const field = await box(page, '#node-unlock-password');
    const unlock = await box(page, '[data-unlock-typed] button[type="submit"]');
    expect(field.y).toBeGreaterThanOrEqual(size.top);
    expect(unlock.y + unlock.height).toBeLessThanOrEqual(edge);
    // Everything else is reached by scrolling, above the keyboard.
    const last = page.locator('[data-locked-hub] > summary');
    await last.scrollIntoViewIfNeeded();
    const row = (await last.boundingBox())!;
    expect(row.y + row.height).toBeLessThanOrEqual(edge);
  });

  test(`${lang} ${size.width}×${size.height}: the question is a sheet from the bottom edge, clear of the home indicator`, async ({ page }) => {
    await open(page, size, { ready: true, remember_offer: true }, lang);
    const card = await box(page, '[data-remember-unlock] [role="dialog"]');
    expect([card.x, card.width, Math.round(card.y + card.height)]).toEqual([0, size.width, size.height]);
    for (const button of await page.locator('[data-remember-unlock] button').all()) {
      const b = (await button.boundingBox())!;
      expect(b.height).toBeGreaterThanOrEqual(44);
      expect(b.y + b.height).toBeLessThanOrEqual(size.height - size.bottom);
    }
  });
}

test('the refusal of another network starts under the status bar, and at a large text size all of it is reached', async ({ page }) => {
  await open(page, PHONE, { network_refusal: 'mainnet' });
  const words = page.locator('[data-network-refusal] p');
  expect((await words.boundingBox())!.y).toBeGreaterThanOrEqual(PHONE.top);
  await page.evaluate(() => { document.documentElement.style.fontSize = '53px'; });
  const help = page.locator('[data-network-refusal-help] button, [data-network-refusal-help] a').last();
  await help.scrollIntoViewIfNeeded();
  await expect(help).toBeInViewport({ ratio: 1 });
});
