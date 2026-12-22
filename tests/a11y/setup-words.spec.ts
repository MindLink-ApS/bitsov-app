import { expect, test, type Page } from '@playwright/test';
import { onboardingDa, onboardingEn } from '../../src/onboarding/onboardingCopy';

// Setting up a new Mac, in the real app with a stand-in host (no node, no network, test words):
// the recovery phrase and its check are each one thing on one page, whole in the window.

const WORDS = 'abandon ability able about above absent absorb abstract absurd abuse access accident'.split(' ');
const COPY = { da: onboardingDa, en: onboardingEn };
type Lang = keyof typeof COPY;
const SIZES = [{ width: 1280, height: 800 }, { width: 1100, height: 700 }];

/** The host, in the page. `__setup.refuse` makes the next confirm fail with that error. */
const host = (words: string[]) => {
  const ID = 'a1'.repeat(32);
  const w = window as unknown as Record<string, unknown>;
  const st = { phase: 'fresh', refuse: null as string | null, finalized: [] as string[][], trusted: false };
  w.__setup = st;
  const callbacks = new Map<number, (e: unknown) => void>();
  const base = { phone_setup: false, connection_error: null, locked: false, ready: false, node_id: null, error: null, keychain_protected: true, network_refusal: 'none' };
  const R: Record<string, (a: Record<string, unknown>) => unknown> = {
    node_status: () => st.phase === 'fresh' ? { ...base, local_setup_needed: true } : st.phase === 'words' ? { ...base, ready: true, node_id: ID, local_owner: true }
      : st.phase === 'restarting' ? base : { ...base, ready: true, node_id: ID },
    pairing_status: () => ({ remote: false, state: ['fresh', 'restarting'].includes(st.phase) ? 'starting' : 'paired', scopes: ['read', 'receive', 'spend'], short_code: 'ABCD-EFGH', code_from_node: true, reason: null,
      bootstrap: st.phase === 'words' ? 'bootstrap' : null, trust_acknowledged_node_id: st.trusted ? ID : null }),
    node_setup_local: () => { st.phase = 'words'; return null; },
    local_owner_create: () => ({ ceremony_id: 'c'.repeat(32), node_id: ID, mnemonic: words.join(' '), backup_check: [0, 4, 9], expires_at: Math.floor(Date.now() / 1000) + 1800 }),
    local_owner_cancel: () => null, local_owner_reconcile: () => null,
    local_owner_finalize: (a) => {
      st.finalized.push([...(a.backup_words as string[])]);
      if (st.refuse) { const why = st.refuse; st.refuse = null; throw why; }
      st.phase = 'restarting';
      return null;
    },
    trust_acknowledge: () => { st.trusted = true; return true; },
    node_overview: () => ({ node_id: ID, status: 'ok', version: 'api v2', network: 'signet', connected_peers: 0, e2ee_sessions: 0, pending_deliveries: 0, lightning_available: true, block_height: 1, uptime_secs: 60, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), capabilities: ['room_binding_v1', 'front_door_v1'], money_ready: true, readiness: null }),
    peers_list: () => [], rooms_list: () => [], messages_list: () => [], room_thread: () => [],
    payments_overview: () => ({ balance_msat: 0, lightning_outbound_msat: 0, channels: [] }), fund_state: () => null,
    device_key_status: () => ({ available: true, state: st.phase === 'ready' ? 'registered' : 'none', fingerprint: null, owner_action: null, expires_at_ms: null }),
    spend_status: () => ({ state: 'locked', lapse: null, basis: null, open_until_ms: null, pending: null, window_ms: 600000 }),
    op_list: () => ({ operations: [], skipped: 0, has_more: false }), live_link: () => null,
    'plugin:event|listen': () => 1, 'plugin:event|unlisten': () => null,
  };
  R.pairing_retry = R.pairing_status;
  w.__TAURI_INTERNALS__ = {
    transformCallback: (cb: (e: unknown) => void) => { const id = callbacks.size + 1; callbacks.set(id, cb); return id; },
    invoke: (c: string, a: Record<string, unknown>) => { const r = R[c]; if (!r) return Promise.reject(new Error(`unexpected ${c}`)); try { return Promise.resolve(r(a ?? {})); } catch (e) { return Promise.reject(e); } },
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
  };
  w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
};
type Setup = { phase: string; refuse: string | null; finalized: string[][] };
const setup = (page: Page, change: Partial<Setup>) => page.evaluate((c) => { Object.assign((window as unknown as { __setup: object }).__setup, c); }, change);
const finalized = (page: Page) => page.evaluate(() => (window as unknown as { __setup: { finalized: string[][] } }).__setup.finalized);

const WROTE = '[data-words-written]';
const CONFIRM = '[data-backup-confirm]';
const NOTICE = '[data-gate="g6-local-trust-in-setup"]';

const SHOW = '[data-words-show]';
const shots = process.env.SETUP_SHOTS;

/** The page before the words. */
async function openBefore(page: Page, lang: Lang, size = SIZES[0], words = WORDS) {
  await page.setViewportSize(size);
  // The setup a person meets: the money notice is read inside it (VITE_TRUST_IN_SETUP=1).
  await page.route('**/onboarding/trustInSetup.ts*', (route) => route.fulfill({ contentType: 'text/javascript', body: 'export const trustInSetup = () => true;' }));
  await page.addInitScript((l) => localStorage.setItem('bitsov.language', l), lang);
  await page.addInitScript(host, words);
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole('button', { name: COPY[lang].obSetUpMacConfirm }).click();
  await page.waitForSelector(SHOW);
  await page.waitForTimeout(500); // The entrance has settled.
}
async function openWords(page: Page, lang: Lang, size = SIZES[0], words = WORDS) {
  await openBefore(page, lang, size, words);
  await page.locator(SHOW).click();
  await page.waitForSelector('.recovery-phrase');
}
async function openCheck(page: Page, lang: Lang, size = SIZES[0]) {
  await openWords(page, lang, size);
  await page.getByRole('button', { name: COPY[lang].obWroteItDown }).click();
  await page.waitForSelector('[data-backup-word]');
  await page.waitForTimeout(400);
}
const fill = async (page: Page, values: string[]) => { for (const [i, v] of values.entries()) await page.locator('[data-backup-word]').nth(i).fill(v); };

/** Whole in the window, and on top at its centre. */
const inSight = (page: Page, sel: string) => page.locator(sel).evaluateAll((els) => els.length > 0 && els.every((el) => {
  const r = el.getBoundingClientRect();
  const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
  return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth && !!hit && (el === hit || el.contains(hit) || hit.contains(el));
}));
const looks = (page: Page, sel: string) => page.locator(sel).evaluate((el) => { const s = getComputedStyle(el); return { bg: s.backgroundColor, ink: s.color, radius: s.borderRadius, h: el.getBoundingClientRect().height }; });
/** One thing on the page: nothing about where the box runs, pairing or a password nobody chose. */
async function alone(page: Page) {
  for (const sel of ['.node-target-section', '[data-pairing="paired"]', '.stepper', '[data-device-approvals]']) await expect(page.locator(sel).filter({ visible: true }), sel).toHaveCount(0);
  await expect(page.locator('section.track h1').filter({ visible: true })).toHaveCount(1);
  const text = await page.locator('section.track').innerText();
  expect(text).not.toMatch(/adgangskode|password|parret|paired|Secure Enclave|Intet er oprettet|Nothing has been created/i);
  return text;
}

test.use({ isMobile: false, hasTouch: false });

for (const lang of ['da', 'en'] as const) for (const size of SIZES) {
  test(`${lang} ${size.width}×${size.height}: the words, whole, numbered and alone on the page`, async ({ page }) => {
    await openWords(page, lang, size);
    expect.soft(await inSight(page, '.recovery-phrase'), 'the words are in sight').toBe(true);
    expect.soft(await page.getByRole('button', { name: COPY[lang].obWroteItDown }).evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight), 'the button is in the window').toBe(true);
    await alone(page);
    const items = page.locator('.recovery-phrase li');
    await expect(items).toHaveCount(12);
    expect(await items.evaluateAll((els) => els.map((el) => el.textContent!.replace(/\s+/g, ' ').trim()))).toEqual(WORDS.map((word, i) => `${i + 1}. ${word}`));
    expect(await inSight(page, '.recovery-phrase li'), 'every word is in sight').toBe(true);
    expect(await inSight(page, WROTE), 'and the button').toBe(true);
    // Two columns read downwards, in letters large enough to copy.
    const at = await items.evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top) }; }));
    expect(new Set(at.map((p) => p.x)).size).toBe(2);
    expect(at[5].x).toBe(at[0].x);
    expect(at[6].y).toBe(at[0].y);
    expect(await items.first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(19);
    // A further line under them still leaves the button in sight.
    await page.locator('[data-phrase-brings-back]').evaluate((el) => { const p = document.createElement('p'); p.className = 'hint'; p.textContent = 'Kopiér eller gendan aldrig boksens mappe fra en backup. Brug sætningen.'; el.after(p); });
    expect(await inSight(page, WROTE), 'the button, with one more line on the page').toBe(true);
  });

  test(`${lang} ${size.width}×${size.height}: the check, whole and alone on the page, with the money notice read first`, async ({ page }) => {
    await openCheck(page, lang, size);
    expect.soft(await inSight(page, CONFIRM), 'the button is in sight').toBe(true);
    const text = await alone(page);
    await expect(page.locator('[data-backup-word]')).toHaveCount(3);
    expect(await page.locator('label').filter({ visible: true }).allInnerTexts()).toEqual([1, 5, 10].map((n) => COPY[lang].obBackupWord.replace('{0}', String(n))));
    for (const w of WORDS) expect(text.split(/\W+/)).not.toContain(w === 'about' || w === 'able' ? '' : w);
    expect(await inSight(page, '[data-backup-word]')).toBe(true);
    expect(await inSight(page, NOTICE), 'the whole notice').toBe(true);
    // The notice comes before the press that confirms it.
    const [notice, press] = [(await page.locator(NOTICE).boundingBox())!, (await page.locator(CONFIRM).boundingBox())!];
    expect(notice.y + notice.height).toBeLessThanOrEqual(press.y);
    expect(text).toContain(COPY[lang].obLocalTrustShort);
    expect(text).toContain(COPY[lang].obLocalTrustInSetup);
    if (lang === 'da') expect(text).not.toMatch(/set up this Mac|engelsk/i);
  });
}

for (const lang of ['da', 'en'] as const) for (const size of SIZES) {
  test(`${lang} ${size.width}×${size.height}: before the words, one question and one button; leaving covers them again`, async ({ page }) => {
    await openBefore(page, lang, size);
    const text = await alone(page);
    expect(text).toContain(COPY[lang].obScreenSeen);
    expect(await page.content()).not.toContain('absorb');
    expect(await inSight(page, SHOW)).toBe(true);
    await expect(page.locator('h1').filter({ visible: true })).toBeFocused();
    if (shots) await page.screenshot({ path: `${shots}/ord-1-foer-${lang}-${size.width}.png`, animations: 'disabled' });
    await page.locator(SHOW).click();
    await expect(page.locator('.recovery-phrase li')).toHaveCount(12);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect(page.locator('.recovery-phrase')).toHaveCount(0);
    expect(await page.content()).not.toContain('absorb');
    expect(await inSight(page, SHOW)).toBe(true);
    if (shots) await page.screenshot({ path: `${shots}/ord-3-daekket-${lang}-${size.width}.png`, animations: 'disabled' });
    await page.locator(SHOW).click();
    await expect(page.locator('.recovery-phrase li')).toHaveCount(12);
  });

  // The box makes 24 words; twelve is only the shorter kind.
  test(`${lang} ${size.width}×${size.height}: all 24 words and the button are in the window`, async ({ page }) => {
    await openWords(page, lang, size, [...WORDS, ...WORDS]);
    await page.waitForTimeout(300);
    if (shots) await page.screenshot({ path: `${shots}/ord-2-24-${lang}-${size.width}.png`, animations: 'disabled' });
    await expect(page.locator('.recovery-phrase li')).toHaveCount(24);
    expect.soft(await inSight(page, '.recovery-phrase li'), 'every word is in sight').toBe(true);
    expect.soft(await inSight(page, WROTE), 'and the button').toBe(true);
  });
}

test('both main buttons are the app’s ordinary main button', async ({ page }) => {
  await openWords(page, 'da');
  const ordinary = await page.evaluate(() => { const b = document.createElement('button'); b.className = 'primary'; b.textContent = 'x'; document.querySelector('[data-local-owner]')!.append(b); const s = getComputedStyle(b); const out = { bg: s.backgroundColor, ink: s.color, radius: s.borderRadius }; b.remove(); return out; });
  expect(await looks(page, WROTE)).toMatchObject(ordinary);
  await page.locator(WROTE).click();
  await page.waitForSelector(CONFIRM);
  await page.waitForTimeout(300);
  expect(await looks(page, CONFIRM)).toMatchObject(ordinary);
  expect((await looks(page, CONFIRM)).h).toBeGreaterThanOrEqual(38);
});

for (const size of SIZES) test(`${size.width}×${size.height}: a double click on "I wrote it down" goes one page on and cancels nothing`, async ({ page }) => {
  await openWords(page, 'en', size);
  const at = (await page.locator(WROTE).boundingBox())!;
  for (const y of [at.y + 4, at.y + at.height / 2, at.y + at.height - 4]) {
    await page.mouse.dblclick(at.x + at.width / 2, y);
    await page.waitForTimeout(300);
    await expect(page.locator('[data-backup-word]')).toHaveCount(3);
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('button', { name: COPY.en.obSetUpMacConfirm }).click();
    await page.locator(SHOW).click();
    await page.waitForSelector('.recovery-phrase');
    await page.waitForTimeout(500);
  }
});

test('Enter goes from word to word and then to the button, which alone confirms', async ({ page }) => {
  await openCheck(page, 'da');
  const focused = () => page.evaluate(() => document.activeElement?.hasAttribute('data-backup-confirm') ? 'confirm' : document.activeElement?.id);
  expect(await focused()).toBe('backup-0');
  await page.keyboard.type('abandon'); await page.keyboard.press('Enter');
  expect(await focused()).toBe('backup-1');
  await page.keyboard.type('above'); await page.keyboard.press('Enter');
  expect(await focused()).toBe('backup-2');
  await page.keyboard.type('abuse'); await page.keyboard.press('Enter');
  expect(await focused()).toBe('confirm');
  expect(await finalized(page), 'nothing is confirmed by filling in the words').toEqual([]);
  await page.keyboard.press('Enter');
  await expect.poll(() => finalized(page)).toEqual([['abandon', 'above', 'abuse']]);
});

test('a missing, a misspelt and a wrong word are each said kindly, and the page stays', async ({ page }) => {
  await openCheck(page, 'da');
  await fill(page, ['abandon', '', 'abuse']);
  await page.locator(CONFIRM).click();
  await expect(page.locator('#backup-1-error')).toHaveText('Ord 5 mangler.');
  expect(await finalized(page)).toEqual([]);

  await fill(page, ['abandon', 'abowe', 'abuse']);
  await setup(page, { refuse: 'backup_word_misspelt:1' });
  await page.locator(CONFIRM).click();
  await expect(page.locator('#backup-1-error')).toHaveText('Ord 5 ser stavet forkert ud. Sammenlign med dit papir.');
  await expect(page.locator('[data-backup-word]').nth(1)).toBeFocused();
  await expect(page.locator('[data-backup-word]').nth(0)).toHaveValue('abandon');
  await expect(page.locator('.recovery-phrase')).toHaveCount(0);

  await fill(page, ['abandon', 'zoo', 'abuse']);
  await setup(page, { refuse: 'Local owner setup refused (HTTP 400, backup_check_failed). No completion is confirmed. Check the node or cancel this attempt before starting again.' });
  await page.locator(CONFIRM).click();
  await expect(page.locator('[data-words-mismatch]')).toBeVisible();
  expect(await page.locator('section.track').innerText()).not.toMatch(/HTTP|backup_check|refused/);
  expect(await inSight(page, CONFIRM)).toBe(true);

  await fill(page, ['abandon', 'above', 'abuse']);
  await page.locator(CONFIRM).click();
  await expect.poll(async () => (await finalized(page)).length).toBe(3);
});

test('after the words: one waiting line, then one next step', async ({ page }) => {
  await openCheck(page, 'da');
  await fill(page, ['abandon', 'above', 'abuse']);
  await page.locator(CONFIRM).click();
  await page.waitForTimeout(3500); // Long enough for the status poll to see the restart.
  const waiting = await alone(page);
  expect(waiting).toContain(onboardingDa.obLocalSetupFinishing);
  await setup(page, { phase: 'ready' });
  await expect(page.locator('[data-welcome]')).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('[data-welcome] button.primary')).toHaveCount(1);
  await expect(page.locator('[data-welcome] article').first().locator('button.primary')).toHaveCount(1);
});
