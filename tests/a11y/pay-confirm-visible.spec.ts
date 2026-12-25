import { expect, test, type Page } from '@playwright/test';

// Paying inside a chat, in the real app with sample data and in Danish: the button that confirms
// the payment is always on screen and on top, what it pays can be read before it is pressed, and
// the message box steps aside while the pay panel is open and comes back with its words.

const HANDSET = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
const NODE = '02' + 'ab'.repeat(32);
const DRAFT = 'Jeg skriver videre om lidt';
const BAR = '[data-composer-bar]';
const CONFIRM = '[data-pay-confirm]';
const PAY = '[data-composer-panel="pay"] [data-send]';

// Sample data, with an open spending window and payments that are only counted.
const PATCH = `
const __sample = sampleSource;
sampleSource = (opts) => {
  const s = __sample({ ...opts, firstLiveMs: 1e9 });
  s.pairingStatus = async () => ({ state: 'paired', scopes: ['read', 'receive', 'spend'], short_code: 'ABCD-EFGH', code_from_node: true, reason: null, remote: false, bootstrap: null });
  s.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, pending: null, window_ms: 600000 });
  window.__paid = [];
  s.keysend = async (pubkey, msat) => {
    window.__paid.push(msat);
    // A test may hold the answer back, or refuse with a host code.
    if (window.__refuse) throw await new Promise((r) => { window.__answer = () => r({ code: window.__refuse, message: 'Host words.' }); });
    return { method: 'keysend', amount_msat: msat, fee_paid_msat: 0, status: 'settled', paid_at_ms: Date.now() };
  };
  return s;
};`;

// A long note of the payer's own: on the small phone the review then has to scroll on any
// font, so that case always proves the scrolling path. The others must fit at 100%.
const LONG_NOTE = 'Tak for kaffen, for frokosten i går og for at du kørte mig hjem bagefter. Det var en rigtig god dag. Vi ses snart igen, og næste gang er det min tur til at give. Hils også hele familien mange gange fra os, og sig til, når I er tilbage i byen, så finder vi en aften, hvor vi alle kan.';
const SCREENS = [
  { name: 'mac', width: 1280, height: 800, phone: false, large: 21, note: 'Tak for kaffen', fits: true },
  { name: 'phone', width: 393, height: 852, phone: true, large: 25.5, note: 'Tak for kaffen', fits: true },
  { name: 'small phone', width: 375, height: 667, phone: true, large: 25.5, note: LONG_NOTE, fits: false },
] as const;
type Screen = (typeof SCREENS)[number];

async function openChat(page: Page, screen: Screen, rootPx = 0) {
  await page.setViewportSize({ width: screen.width, height: screen.height });
  if (screen.phone) await page.addInitScript(() => { (globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {}; });
  await page.addInitScript((px) => {
    localStorage.setItem('bitsov.language', 'da');
    if (px) document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = `${px}px`; });
  }, rootPx);
  await page.route('**/src/control/sample.ts*', async (route) => {
    const r = await route.fetch();
    await route.fulfill({ response: r, body: (await r.text()) + PATCH });
  });
  await page.goto('/?sample', { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  if (screen.phone) await page.locator('[data-phone-list] [data-track^="peer:"]').first().click();
  await expect(page.locator(BAR)).toBeVisible();
}

async function openPay(page: Page, note = 'Tak for kaffen') {
  await page.locator('[data-composer-plus]').click();
  await page.locator('[data-composer-mode="pay"]').click();
  await page.getByRole('tab', { name: 'Direkte', exact: true }).click();
  await page.locator('[data-pay-amount]').fill('400');
  await page.locator('[data-pay-pubkey]').fill(NODE);
  await page.locator('[data-pay-note]').fill(note);
}

async function openReview(page: Page) {
  await openPay(page);
  await page.locator(PAY).click();
  await page.waitForSelector('[data-pay-review]');
  await page.waitForTimeout(600); // The panel has settled, and a press now is a press on the review.
}

/** The whole control is in the window and the browser hits it at its centre and near each corner. */
const reachable = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => {
  const r = el.getBoundingClientRect();
  const inWindow = r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  const dx = Math.min(14, r.width / 4), dy = r.height / 4;
  const points = [[(r.left + r.right) / 2, (r.top + r.bottom) / 2], [r.left + dx, r.top + dy], [r.right - dx, r.top + dy], [r.left + dx, r.bottom - dy], [r.right - dx, r.bottom - dy]];
  return inWindow && points.every(([x, y]) => { const hit = document.elementFromPoint(x, y); return !!hit && (hit === el || el.contains(hit)); });
});
/** Every line of the text is drawn where it can be read: nothing clips it and nothing covers it. */
const readable = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => {
  const range = document.createRange();
  range.selectNodeContents(el);
  const lines = [...range.getClientRects()].filter((r) => r.width > 1);
  return lines.length > 0 && lines.every((r) => {
    if (r.left < 0 || r.right > innerWidth) return false;
    return [r.top + 2, r.bottom - 2].every((y) => { const hit = document.elementFromPoint((r.left + r.right) / 2, y); return !!hit && (el === hit || el.contains(hit)); });
  });
});

for (const screen of SCREENS) {
  test.describe(screen.name, () => {
    test.use(screen.phone ? { userAgent: HANDSET } : { isMobile: false, hasTouch: false });

    for (const large of [false, true]) {
      test(`${large ? 'large text' : '100%'}: the confirm button is on screen and the review can be read`, async ({ page }) => {
        await openChat(page, screen, large ? screen.large : 0);
        await page.locator('[data-message-draft]').fill(DRAFT);
        // Large text scrolls anyway; the long note there would be taller than the window itself.
        await openPay(page, large ? 'Tak for kaffen' : screen.note);
        await expect.soft(page.locator(BAR), 'the message box steps aside').toBeHidden();
        expect.soft(await reachable(page, PAY), 'Pay is on top').toBe(true);
        await page.locator(PAY).click();
        await page.waitForSelector('[data-pay-review]');
        await page.waitForTimeout(600);
        expect(await reachable(page, CONFIRM), 'the confirm button is on top as the review opens').toBe(true);

        const body = page.locator('[data-pay-body]');
        const scrolls = await body.evaluate((el) => el.scrollHeight > el.clientHeight + 1);
        expect(await body.evaluate((el) => el.scrollTop), 'the review opens at its first line').toBe(0);
        expect(await page.locator('[data-pay-back]').evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getClientRects().length; }), 'Back is one whole word').toBe(1);
        if (!large) expect(scrolls, screen.fits ? 'it fits without scrolling' : 'the long note makes it scroll').toBe(!screen.fits);
        for (const end of ['top', 'bottom'] as const) {
          await body.evaluate((el, to) => { el.scrollTop = to === 'top' ? 0 : el.scrollHeight; }, end);
          expect(await reachable(page, CONFIRM), `confirm, text at its ${end}`).toBe(true);
          expect(await reachable(page, '[data-pay-back]'), `back, text at its ${end}`).toBe(true);
        }
        // Every part of the review, each reachable and readable with nothing over it, the button on screen.
        for (const sel of ['[data-payee]', '[data-test-money]', '[data-review-amount]', '[data-review-fee]', '[data-review-total]', '[data-review-note]', '[data-review-no-take-back]']) {
          if (scrolls) await page.locator(`[data-pay-review] ${sel}`).evaluate((el) => el.scrollIntoView({ block: 'nearest' }));
          else await body.evaluate((el) => { el.scrollTop = 0; });
          expect(await readable(page, `[data-pay-review] ${sel}`), `${sel} can be read`).toBe(true);
          expect(await reachable(page, CONFIRM), `confirm, while reading ${sel}`).toBe(true);
        }
        // A typed node id is no one's bill: the review says the key, as Touch ID will, and no name.
        await expect(page.locator('[data-pay-review] [data-payee="direct"]')).toContainText('Betaler til 02abab');
        await expect(page.locator('[data-pay-review] [data-payee]')).not.toContainText('Robin');
        await expect(page.locator(BAR)).toBeHidden();
        if (!screen.phone) {
          const thread = (await page.locator('.stream-frame').boundingBox())!;
          expect(thread.height, 'the thread keeps its part').toBeGreaterThan(screen.height * 0.35);
        }

        await page.locator('[data-pay-back]').click();
        await expect(page.locator('[data-pay-review]')).toHaveCount(0);
        await expect(page.locator('[data-pay-pubkey]')).toHaveValue(NODE);
        await page.locator('[data-composer-panel="pay"] [data-composer-close]').click();
        await expect(page.locator(BAR)).toBeVisible();
        await expect(page.locator('[data-message-draft]')).toHaveValue(DRAFT);
        expect(await reachable(page, '[data-composer-plus]')).toBe(true);
        expect(await page.evaluate(() => (window as unknown as { __paid: number[] }).__paid)).toEqual([]);
      });
    }

    test('one press pays once, and a double press on Pay only opens the review', async ({ page }) => {
      await openChat(page, screen);
      await openPay(page);
      const paid = () => page.evaluate(() => (window as unknown as { __paid: number[] }).__paid);
      const at = (await page.locator(PAY).boundingBox())!;
      const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
      await page.mouse.click(x, y);
      await page.waitForSelector('[data-pay-review]');
      await page.mouse.click(x, y);
      await page.mouse.dblclick(x, y);
      await page.waitForTimeout(600);
      expect(await paid()).toEqual([]);
      await expect(page.locator('[data-pay-review]')).toBeVisible();
      await page.locator(CONFIRM).dblclick();
      await expect.poll(paid).toEqual([400000]);
      await page.waitForTimeout(300);
      expect(await paid()).toEqual([400000]);
      // What came of it can be seen: the receipt is in the chat, and on a phone the panel steps aside for it.
      if (screen.phone) await expect(page.locator(BAR)).toBeVisible();
      await page.waitForTimeout(300);
      expect(await page.locator('[data-stream] .artifact').last().evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint((r.left + r.right) / 2, (Math.max(r.top, 0) + r.bottom) / 2);
        return !!hit && el.contains(hit);
      }), 'the receipt is in sight').toBe(true);
    });

    for (const [code, where] of [['price_changed', 'line'], ['not_ready', 'line'], ['spend_unknown', 'card']] as const) {
      test(`after ${code} the person can see what happened to the money`, async ({ page }) => {
        await openChat(page, screen);
        await openReview(page);
        await page.evaluate((c) => { (window as unknown as { __refuse: string }).__refuse = c; }, code);
        await page.locator(CONFIRM).click();
        const paying = page.locator('[data-composer-paying]');
        await expect(paying).toHaveText('Betaler op til 405 sats… Testpenge');
        await page.waitForTimeout(300);
        expect(await readable(page, '[data-composer-paying]'), 'the line about the running payment').toBe(true);
        expect(await page.locator(PAY).isDisabled()).toBe(true);
        await page.evaluate(() => (window as unknown as { __answer: () => void }).__answer());
        await expect(paying).toHaveCount(0);
        await page.waitForTimeout(400);
        if (where === 'line') {
          await expect(page.locator('[data-composer-note]')).toContainText('Intet blev betalt.');
          expect(await readable(page, '[data-composer-note]'), 'nothing was paid').toBe(true);
          await expect(page.locator('[data-composer-panel="pay"]')).toBeVisible();
          expect(await page.evaluate(() => document.activeElement !== document.body), 'focus is not lost').toBe(true);
        } else {
          await expect(page.locator('[data-composer-panel="pay"]')).toBeVisible({ visible: !screen.phone });
          await expect(page.locator('[data-stream] [data-artifact="failed"] [data-pay-unknown]')).toContainText('Betal ikke igen');
          expect(await readable(page, '[data-stream] [data-artifact="failed"] [data-pay-unknown]'), 'not known yet, do not pay again').toBe(true);
        }
      });
    }

    test('large text: Pay stays on screen under the line about the money', async ({ page }) => {
      await openChat(page, screen, screen.large);
      await openReview(page);
      await page.evaluate(() => { (window as unknown as { __refuse: string }).__refuse = 'price_changed'; });
      await page.locator(CONFIRM).click();
      await expect(page.locator('[data-composer-paying]')).toBeVisible();
      await page.evaluate(() => (window as unknown as { __answer: () => void }).__answer());
      await expect(page.locator('[data-composer-note]')).toBeVisible();
      await page.waitForTimeout(400);
      expect(await readable(page, '[data-composer-note]'), 'nothing was paid').toBe(true);
      expect(await reachable(page, PAY), 'Pay').toBe(true);
    });

    test('a known limit: why Pay is off stands over the button, and nothing asks for what is filled in', async ({ page }) => {
      await openChat(page, screen);
      await openPay(page);
      await page.locator('[data-pay-amount]').fill('5000');
      const why = page.locator('[data-pay-precheck]');
      await expect(why).toBeVisible();
      expect(await page.locator(PAY).isDisabled()).toBe(true);
      expect(await readable(page, '[data-pay-precheck]'), 'the reason').toBe(true);
      const [line, button] = [(await why.boundingBox())!, (await page.locator(PAY).boundingBox())!];
      expect(line.y + line.height).toBeLessThanOrEqual(button.y);
      await expect(page.locator('[data-send-disabled-reason]')).toHaveCount(0);
      expect(await page.locator(PAY).getAttribute('aria-describedby')).toBe(await why.getAttribute('id'));
    });

    test('focus follows the panel, the review and the way back', async ({ page }) => {
      await openChat(page, screen);
      const inside = (sel: string) => page.evaluate((s) => !!document.activeElement?.closest(s), sel);
      await page.locator('[data-composer-plus]').click();
      await page.locator('[data-composer-mode="pay"]').click();
      await expect.poll(() => inside('[data-composer-panel="pay"]')).toBe(true);
      // A phone never opens its keyboard unasked.
      if (screen.phone) expect(await inside('input, textarea')).toBe(false);
      await page.getByRole('tab', { name: 'Direkte', exact: true }).click();
      await page.locator('[data-pay-amount]').fill('400');
      await page.locator('[data-pay-pubkey]').fill(NODE);
      await page.locator(PAY).click();
      await expect.poll(() => inside('[data-pay-review]')).toBe(true);
      // Never on the button that pays: a held Enter must not reach it.
      expect(await inside(CONFIRM)).toBe(false);
      await page.locator('[data-pay-back]').click();
      await expect.poll(() => inside(PAY)).toBe(true);
      await page.locator('[data-composer-panel="pay"] [data-composer-close]').click();
      await expect.poll(() => inside(screen.phone ? '[data-composer-plus]' : '[data-message-draft]')).toBe(true);
    });
  });
}

test.describe('the recipient', () => {
  test.use({ userAgent: HANDSET });
  test('the node id is shortened in the middle, copied in full, and never cut without a sign', async ({ page }) => {
    await openChat(page, SCREENS[2]);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => { (window as unknown as { __copied: string }).__copied = t; } } });
    });
    await openPay(page);
    await page.locator('[data-pay-note]').focus();
    expect(await page.locator('[data-pay-pubkey]').evaluate((el) => getComputedStyle(el).textOverflow)).toBe('ellipsis');
    await page.locator(PAY).click();
    await page.waitForSelector('[data-pay-review]');
    await expect(page.locator('[data-pay-review] [data-payee]')).toContainText('02ababab…abab');
    await page.locator('[data-pay-review] [data-wallet-copy]').click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __copied?: string }).__copied)).toBe(NODE);
  });
});

test.describe('movement', () => {
  /**
   * Presses `act` and walks the movement it starts through its own time, so the heights do not
   * depend on how many frames this machine draws while it runs.
   */
  const walk = (page: Page, act: string) => page.evaluate(async (sel) => {
    const el = document.querySelector('.composer')!;
    const height = () => el.getBoundingClientRect().height;
    const before = height();
    document.querySelector<HTMLElement>(sel)!.click();
    // The reduced-motion rule leaves 0.01 ms transitions: no movement a person could see.
    const moves = el.getAnimations().filter((a) => Number(a.effect!.getComputedTiming().duration) > 1);
    if (moves.length !== 1) return { moves: moves.length, ms: 0, before, heights: [], after: height(), done: !el.hasAttribute('data-moving') };
    const [move] = moves;
    move.pause();
    const ms = Number(move.effect!.getComputedTiming().duration);
    const heights = [0, 0.25, 0.5, 0.75, 0.999].map((part) => { move.currentTime = ms * part; return height(); });
    move.play();
    await move.finished;
    await new Promise((r) => setTimeout(r));
    return { moves: 1, ms, before, heights, after: height(), done: !el.hasAttribute('data-moving') };
  }, act);
  for (const screen of SCREENS.slice(0, 2)) for (const motion of ['no-preference', 'reduce'] as const) {
    test.describe(`${screen.name}, ${motion}`, () => {
      test.use({ ...(screen.phone ? { userAgent: HANDSET } : { isMobile: false, hasTouch: false }), contextOptions: { reducedMotion: motion } });
      test('opens and closes in one short movement, or none', async ({ page }) => {
        await openChat(page, screen);
        for (const act of ['[data-composer-mode="pay"]', '[data-composer-panel="pay"] [data-composer-close]']) {
          const { moves, ms, before, heights, after, done } = await walk(page, act);
          expect(Math.abs(after - before), act).toBeGreaterThan(80);
          expect(done, `${act}: it has come to rest`).toBe(true);
          expect(moves, act).toBe(motion === 'reduce' ? 0 : 1);
          if (motion !== 'reduce') {
            expect(ms, act).toBeGreaterThanOrEqual(150);
            expect(ms, act).toBeLessThanOrEqual(200);
            // From where it stood to where it ends, one way all the time.
            const path = [before, ...heights, after], up = after > before;
            expect(Math.abs(heights[0] - before), `${act}: starts where it stood`).toBeLessThan(2);
            expect(Math.abs(heights[4] - after), `${act}: ends without a jump`).toBeLessThan(4);
            expect(path.every((h, i) => i === 0 || (up ? h >= path[i - 1] - 0.5 : h <= path[i - 1] + 0.5)), `${act} ${path.map(Math.round)}`).toBe(true);
            expect(Math.abs(heights[1] - before), `${act}: it moves on the way`).toBeGreaterThan(8);
            expect(Math.abs(after - heights[1]), `${act}: and is not there at once`).toBeGreaterThan(8);
          }
          await page.waitForTimeout(100);
        }
      });
    });
  }
});
