import { expect, test, type Page } from '@playwright/test';
import { HOME_RANGES, PRIVATE_RANGE } from '../../src/control/inviteAddress';
import { edges } from '../helpers/ipv4Range';

// Two people meet, each in their own window of the real app with a stand-in host: no node.
// One job on the screen at a time, reachable by keyboard, and the code with its one button in
// view without scrolling. It starts on the first screen of two new boxes. MEET_SHOTS=<folder> also writes a picture of each step.
const host = (me: { own: string; other: string; name: string; caps: string[]; shared: string }) => {
  const OWN = me.own;
  /** The week is approved here, by the person; until then nothing may pay. */
  const paid = () => w.__approved === true;
  const weekly = () => ({ op_id: 'wk', node: 'fp', client_id: 'this-mac', client_pubkey: 'ab'.repeat(32), epoch: 2, grant_op: null, request: { kind: 'weekly_budget', terms: w.__terms }, nonce: '11'.repeat(16), expires_at: Math.floor(Date.now() / 1000) + 300, approval_message: 'm', status: 'pending', owner_action: null, self_approval: true });
  const ADDR = '203.0.113.7:9736';
  const SHARED = `${me.shared}:9736`;
  const w = window as unknown as Record<string, unknown>;
  localStorage.setItem('bitsov.language', 'da');
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => { w.__copied = t; } } });
  const callbacks = new Map<number, (e: unknown) => void>();
  const R: Record<string, (a: Record<string, unknown>) => unknown> = {
    node_status: () => ({ ready: true, node_id: OWN, error: null }), trust_acknowledge: () => true,
    pairing_status: () => ({ state: 'paired', scopes: ['read', 'receive', 'spend'], short_code: 'ABCD-EFGH', code_from_node: true, reason: null, remote: false, bootstrap: null }),
    node_overview: () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 0, e2ee_sessions: 0, pending_deliveries: 0, lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), capabilities: me.caps, ...(w.__syncing ? { money_ready: false, readiness: { state: 'synchronizing', retry_attempt: 0, retry_after_secs: null, events: [] } } : { money_ready: true, readiness: null }) }),
    account_first_name: () => me.name,
    peers_list: () => [...(w.__linked ? [{ node_id: me.other, addr: null, label: null, connected: true, fingerprint: null, session: true }] : [])],
    rooms_list: () => [], messages_list: () => [], room_thread: () => [],
    price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 1000, peer_age_secs: 30, max_routing_fee_msat: 5000, peer_stale: false }),
    // Their box's signed first-contact quote, as a real box gives it: admission, the message and the fee ceiling.
    first_contact_quote: (a) => ({ recipient: a.peer, admission_msat: 1000, message_msat: 1000, max_routing_fee_msat: 5000, total_msat: 7000, expires_at: Math.floor(Date.now() / 1000) + 60 }),
    payments_overview: () => ({ balance_msat: 100000000, lightning_outbound_msat: 50000000, channels: [{ channel_id: 'c1', peer_pubkey: `02${'c1'.repeat(32)}`, capacity_msat: 100000000, local_balance_msat: 50000000, remote_balance_msat: 40000000, active: true }] }),
    fund_state: () => null, file_price: () => ({ principal_msat: 1000, max_routing_fee_msat: 5000, total_msat: 6000 }),
    spend_status: () => (paid() ? { state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, pending: null, window_ms: 600000 } : { state: 'locked', basis: null, open_until_ms: null, pending: null, window_ms: 600000 }),
    owner_approval_request: (a) => { w.__terms = (a.request as { terms: unknown }).terms; return weekly(); },
    weekly_budget_self_approve: () => { w.__approved = true; return { ...weekly(), status: 'consumed' }; },
    weekly_budget_open: () => R.spend_status({}),
    budget_status: () => ({ paused: false, waiting_for_owner: false, ceiling_msat: 500000, max_daily_msat: 100000000, spent_msat: 0, unsettled_msat: 0, preset: 'careful', presets: [{ id: 'careful', contact_msat: 50000, room_msat: 100000, ceiling_msat: 500000 }], rows: [], autopay: paid() ? { state: 'open', open_until_ms: Date.now() + 86400000, ceiling_msat: 500000, basis: 'node_grant' } : { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null }, window_ms: 600000, node_grant: null }),
    op_list: () => ({ operations: [], skipped: 0, has_more: false }), live_link: () => null,
    invite_address_mine: () => ('__tailscale' in w ? (w.__tailscale === 'on' ? SHARED : null) : ADDR), introduction_mine: () => { if (!w.__card) throw new Error('none'); return { endpoint: w.__card }; },
    tailscale_state: () => w.__tailscale ?? null, contact_reach: () => w.__reach ?? 'silent', tailscale_open_app: () => null, tailscale_open_download: () => null, device_key_status: () => ({ state: 'registered', fingerprint: 'AB' }),
    owner_device_keys: () => ({ device_approvals: 'enabled', owner_device_count: 1, owner_device_root: true, owner_key_cooldown_until: null, local_owner_device: true, device_keys: [{ key_id: 'k1', fingerprint: 'AB', name: null, registered_at: 1 }] }),
    invites_open: () => (w.__open ? [{ invite_id: 'i', invite_link: 'bitsov://invite/eyJ2IjoyfQ', invitee: me.other, addr: ADDR, expires_at_ms: Date.now() + 86400000 }] : []),
    invite_own_ask: (a) => { const kind = a.kind === 'create' ? 'invite_create' : a.kind === 'cancel' ? 'invite_cancel' : 'invite_accept'; return { op_id: 'o', approval_message: 'm', kind, asked: { kind, terms: {} }, peer: me.other, address: '__tailscale' in w ? SHARED : ADDR, expiry_unix: 1798200000 }; },
    invite_own_approve: (a) => (a.asked as { kind: string }).kind === 'invite_create'
      ? { kind: 'invite_create', invite_id: 'i', invite_link: `bitsov://invite/${'eyJ2Ijoy'.repeat(80)}`, invitee: me.other, expires_at_ms: 1798200000000 }
      : { kind: 'invite_accept', inviter_pubkey: me.other, addr: '__tailscale' in w ? SHARED : ADDR },
    'plugin:event|listen': () => 1, 'plugin:event|unlisten': () => null,
  };
  w.__TAURI_INTERNALS__ = {
    transformCallback: (cb: (e: unknown) => void) => { const id = callbacks.size + 1; callbacks.set(id, cb); return id; },
    invoke: (c: string, a: Record<string, unknown>) => { const r = R[c]; if (!r) return Promise.reject(new Error(`unexpected ${c}`)); try { return Promise.resolve(r(a)); } catch (e) { return Promise.reject(e); } },
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
  };
  w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
};

const ANNA = '7692c3ad3540bb803c020b3aee66cd8887123234ea0c6e7143c0add73ff431ed', BO = '3fc4ccfe745870e2c0d99f71f30ff0656c8dedd41cc1d7d3d376b0dbe685e2f3';
const shots = process.env.MEET_SHOTS;
const copied = (page: Page) => page.evaluate(() => (window as unknown as { __copied: string }).__copied);

/** Wholly inside the window and on top, with the page as it opened: nothing was scrolled. */
const inView = async (page: Page, ...selectors: string[]) => {
  for (const selector of selectors) {
    const at = await page.locator(selector).first().evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { inside: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth, top: !!top && (el === top || el.contains(top)) };
    });
    expect(at, selector).toEqual({ inside: true, top: true });
  }
  expect(await page.locator('[data-meet-page]').evaluateAll((all) => all.map((el) => el.scrollTop)).then((tops) => tops.every((t) => t === 0))).toBe(true);
};
const CAPS = ['room_binding_v1', 'front_door_v1', 'owner_device_approval_v1', 'owner_device_approval_local_self_v1', 'owner_device_approval_local_invites_v1', 'owner_device_approval_weekly_budget_v1', 'owner_device_approval_weekly_budget_self_v1'];
/** The first screen after setup: nobody to write to yet. */
const first = async (page: Page, own: string, other: string, name: string, caps = CAPS) => {
  await page.addInitScript(host, { own, other, name, caps, shared: edges(PRIVATE_RANGE).last });
  await page.goto('/');
  await page.locator('button', { hasText: 'Jeg forstår' }).first().click();
  await expect(page.locator('[data-welcome-next]')).toBeVisible();
};
const open = async (page: Page, own: string, other: string) => {
  await first(page, own, other, 'Bo');
  await page.locator('[data-track="add"]').first().click();
  await expect(page.locator('[data-meet-job]')).toHaveCount(2);
};
const viewport = { width: 1280, height: 800 };

test('two people meet, one job on the screen at a time, with the code in view at 1280x800', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const context = () => browser.newContext({ baseURL, viewport });
  const bo = await (await context()).newPage(), anna = await (await context()).newPage();
  let step = 0;
  const shot = async (page: Page, name: string) => { step++; if (shots) await page.screenshot({ path: `${shots}/meet-${step}-${name}.png`, animations: 'disabled' }); };
  await first(bo, BO, ANNA, 'Bo'); await first(anna, ANNA, BO, 'Anna');
  /** Presses, counted as they are made; a paste is not a press. */
  const presses = { bo: 0, anna: 0 };
  const tap = async (who: 'bo' | 'anna', selector: string) => { presses[who]++; await (who === 'bo' ? bo : anna).locator(selector).first().click(); };

  await inView(bo, '[data-welcome-meet="paste"]', '[data-welcome-meet="added"]');
  // Nobody to write to yet: no amount is asked for.
  await expect(bo.locator('[data-weekly-ask]:visible')).toHaveCount(0);
  await shot(bo, 'foerste-skaerm');

  await tap('bo', '[data-welcome-meet="added"]');
  await expect(bo.locator('[data-own-name-line]')).toContainText('Bo');
  await tap('bo', '[data-own-request-copy]');
  await expect(bo.locator('[data-own-request-copied]')).toBeVisible();
  await inView(bo, '[data-own-request-copy]', '[data-person-code="own"]', '[data-meet-paste]');
  await shot(bo, 'bo-inviterer');

  await tap('anna', '[data-welcome-meet="paste"]');
  await expect(anna.locator('[data-meet-paste]')).toBeVisible();
  await inView(anna, '[data-meet-paste]');
  await shot(anna, 'anna-saetter-ind');
  await anna.locator('[data-meet-paste]').fill(await copied(bo));
  await expect(anna.locator('[data-invite-own-approve]')).toBeVisible();
  await inView(anna, '[data-meet-saved-as]', '[data-person-code="theirs"]', '[data-invite-own-approve]', '[data-meet-differs]');
  await shot(anna, 'anna-kode');

  await tap('anna', '[data-invite-own-approve]');
  await expect(anna.locator('[data-invite-copy]')).toBeVisible();
  await inView(anna, '[data-meet-ready]', '[data-invite-copy]', '[data-person-code="own"]', '[data-meet-next-news]');
  await tap('anna', '[data-invite-copy]');
  await expect(anna.locator('[data-invite-copied]')).toBeVisible();
  await shot(anna, 'anna-invitation-klar');

  // The answer goes where Bo already is.
  await bo.locator('[data-meet-paste]').fill(await copied(anna));
  await expect(bo.locator('[data-invite-own-approve]')).toBeVisible();
  await inView(bo, '[data-meet-saved-as]', '[data-person-code="theirs"]', '[data-invite-own-approve]', '[data-meet-differs]');
  await shot(bo, 'bo-kode');

  await tap('bo', '[data-invite-own-approve]');
  await expect(bo.locator('[data-redeemed]')).toBeVisible();
  await shot(bo, 'bo-gemt');
  for (const p of [bo, anna]) await p.evaluate(() => { (window as unknown as { __linked: boolean }).__linked = true; });
  // What is missing stands with its button, the first time it is asked for.
  await expect(bo.locator('[data-redeemed-approve] [data-weekly-ask]')).toBeVisible({ timeout: 40_000 });
  await expect(bo.locator('[data-weekly-ask]:visible')).toHaveCount(1);
  await inView(bo, '[data-redeemed-next]', '[data-redeemed-approve] [data-weekly-ask]');
  await shot(bo, 'bo-godkend-beloeb');
  await tap('bo', '[data-redeemed-approve] [data-weekly-ask]');
  await expect(bo.locator('[data-meet-write]')).toBeVisible({ timeout: 40_000 });
  await inView(bo, '[data-redeemed-line]', '[data-meet-write]');
  await shot(bo, 'bo-kan-skrive');
  await expect(anna.locator('[data-join-notice]')).toBeVisible({ timeout: 40_000 });
  await shot(anna, 'anna-bo-er-med');
  expect(presses).toEqual({ bo: 4, anna: 3 });
  await bo.context().close(); await anna.context().close();
});

test('while the box catches up, the switched-off button says so', async ({ browser, baseURL }) => {
  const page = await (await browser.newContext({ baseURL, viewport })).newPage();
  await page.addInitScript(() => { (window as unknown as { __syncing: boolean }).__syncing = true; });
  await first(page, ANNA, BO, 'Anna');
  await page.locator('[data-welcome-meet="paste"]').click();
  await page.locator('[data-meet-paste]').fill(BO);
  await expect(page.locator('[data-invite-create-submit]')).toHaveText('Videre');
  await expect(page.locator('[data-invite-create-submit]')).toBeDisabled();
  await expect(page.locator('[data-meet-waits]')).toHaveText('Venter på, at din boks henter det nyeste fra Bitcoin.');
  await inView(page, '[data-meet-waits]');
  if (shots) await page.screenshot({ path: `${shots}/meet-venter.png`, animations: 'disabled' });
  await page.context().close();
});

test('Tailscale: what this Mac lacks is said with one button, and the invitation goes on by itself', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const page = await (await browser.newContext({ baseURL, viewport })).newPage();
  const shot = async (name: string) => { if (shots) await page.screenshot({ path: `${shots}/ts-${name}.png`, animations: 'disabled' }); };
  const mac = (state: string) => page.evaluate((s) => { (window as unknown as { __tailscale: string }).__tailscale = s; }, state);
  await page.addInitScript(() => { (window as unknown as { __tailscale: string }).__tailscale = 'missing'; });
  await first(page, ANNA, BO, 'Anna');
  await page.locator('[data-welcome-meet="paste"]').click();
  await page.locator('[data-meet-paste]').fill(BO);
  await expect(page.locator('[data-tailscale="missing"]')).toBeVisible();
  await inView(page, '[data-ts-get]', '[data-ts-installed]', '[data-meet-address-self] > summary');
  await shot('1-mangler');
  await page.locator('[data-meet-address-self] > summary').click();
  await expect(page.locator('[data-tailscale]')).toHaveCount(0);
  await inView(page, '[data-addr]');
  await shot('1b-skriv-selv');
  await page.locator('[data-meet-address-self] > summary').click();
  await expect(page.locator('[data-tailscale="missing"]')).toBeVisible();
  await mac('off');
  await expect(page.locator('[data-ts-open]')).toBeVisible();
  await inView(page, '[data-ts-open]');
  await shot('2-slukket');
  await mac('on');
  await expect(page.locator('[data-invite-own-confirm]')).toBeVisible();
  await expect(page.locator('[data-tailscale]')).toHaveCount(0);
  await shot('3-taendt-gaar-videre');
  await page.context().close();
});

test('Tailscale: the same wifi needs none of it, and after a minute the two things to check are said', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const page = await (await browser.newContext({ baseURL, viewport })).newPage();
  await page.clock.install();
  await page.addInitScript((card) => { Object.assign(window, { __tailscale: 'missing', __card: card }); }, `${edges(HOME_RANGES[2]).last}:9736`);
  await first(page, BO, ANNA, 'Bo');
  await page.locator('[data-welcome-meet="paste"]').click();
  await page.locator('[data-meet-paste]').fill(ANNA);
  await expect(page.locator('[data-invite-create-submit]')).toBeEnabled();
  await inView(page, '[data-meet-address-why]', '[data-invite-create-submit]');
  if (shots) await page.screenshot({ path: `${shots}/ts-4-samme-wifi.png`, animations: 'disabled' });
  await page.locator('[data-meet-back]').click();
  await page.evaluate(() => { (window as unknown as { __tailscale: string }).__tailscale = 'on'; });
  await page.locator('[data-meet-job="paste"]').click();
  await page.locator('[data-meet-paste]').fill('bitsov://invite/eyJ2IjoyfQ');
  await page.locator('[data-inviter-name]').fill('Anna');
  await page.locator('[data-invite-own-approve]').click();
  await expect(page.locator('[data-redeemed]')).toBeVisible();
  for (let i = 0; i < 8; i++) await page.clock.runFor(10_000);
  await expect(page.locator('[data-redeemed-line]')).toHaveText('Din Mac kan ikke nå Annas Mac.');
  // The likely cause first (their Mac asleep or BitSov closed), then the network.
  await expect(page.locator('[data-redeemed-next]')).toHaveText(/^Er Annas Mac tændt og vågen, og er BitSov åben\?/);
  await expect(page.locator('[data-redeemed-also]').first()).toHaveText('I skal være på samme Tailscale-netværk. Har du taget imod invitationen til det?');
  if (shots) await page.screenshot({ path: `${shots}/ts-5-efter-et-minut.png`, animations: 'disabled' });
  await page.evaluate(() => { (window as unknown as { __reach: string }).__reach = 'answers'; });
  for (let i = 0; i < 24; i++) await page.clock.runFor(10_000);
  await expect(page.locator('[data-redeemed-line]')).toHaveText('Deres Mac svarer, men jeres bokse finder ikke hinanden.');
  await inView(page, '[data-redeemed-ask]', '[data-redeemed-paste]');
  if (shots) await page.screenshot({ path: `${shots}/ts-6-svarer-men.png`, animations: 'disabled' });
  await page.context().close();
});

test('an invitation made before a restart is listed, can be copied, and can be replaced', async ({ browser, baseURL }) => {
  const page = await (await browser.newContext({ baseURL, viewport })).newPage();
  await page.addInitScript(() => { (window as unknown as { __open: boolean }).__open = true; });
  await open(page, ANNA, BO);
  await expect(page.locator('[data-meet-open]')).toHaveCount(1);
  await inView(page, '[data-meet-open-show]', '[data-meet-job="paste"]');
  if (shots) await page.screenshot({ path: `${shots}/meet-aabne-1-liste.png`, animations: 'disabled' });
  await page.locator('[data-meet-open-show]').click();
  await inView(page, '[data-meet-ready]', '[data-invite-copy]', '[data-meet-remake]');
  if (shots) await page.screenshot({ path: `${shots}/meet-aabne-2-send-igen.png`, animations: 'disabled' });
  await page.locator('[data-meet-remake]').click();
  await inView(page, '[data-meet-remake-next]', '[data-invite-own-approve]');
  if (shots) await page.screenshot({ path: `${shots}/meet-aabne-3-ny.png`, animations: 'disabled' });
  await page.context().close();
});

test('a box that does not take the new way shows one line and the old way whole', async ({ browser, baseURL }) => {
  const page = await (await browser.newContext({ baseURL, viewport })).newPage();
  await first(page, BO, ANNA, 'Bo', CAPS.filter((c) => !c.includes('local_invites')));
  await page.locator('[data-welcome-meet="added"]').click();
  await expect(page.locator('[data-old-box]')).toHaveText('Den nye måde virker ikke med din boks endnu. Her er den gamle.');
  for (const part of ['[data-old-own-id]', '[data-invite-create]', '[data-invite-redeem]']) await expect(page.locator(part)).toBeVisible();
  for (const gone of ['[data-meet-job]', '[data-meet-paste]', '[data-own-request-copy]']) await expect(page.locator(gone)).toHaveCount(0);
  if (shots) await page.screenshot({ path: `${shots}/meet-old-box.png`, animations: 'disabled' });
  await page.context().close();
});

test('the choice works from the keyboard and is named for a screen reader', async ({ browser, baseURL }) => {
  const page = await (await browser.newContext({ baseURL, viewport })).newPage();
  await open(page, BO, ANNA);
  if (shots) await page.screenshot({ path: `${shots}/meet-tilfoej-en-person.png`, animations: 'disabled' });
  const choice = page.getByRole('navigation', { name: 'Hvad vil du?' });
  await expect(choice.getByRole('listitem')).toHaveCount(2);
  await choice.getByRole('button', { name: 'Jeg har en kode eller et link fra en ven' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-meet-title]')).toBeFocused();
  await expect(page.locator('[data-meet-title]')).toHaveText('Jeg har en kode eller et link fra en ven');
  await page.locator('[data-meet-back]').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-meet-job="paste"]')).toBeFocused();
  await page.context().close();
});

test('the choice and a job fit a phone-wide window without sideways scrolling', async ({ browser, baseURL }) => {
  const page = await (await browser.newContext({ baseURL, viewport: { width: 393, height: 852 } })).newPage();
  await open(page, BO, ANNA);
  for (const job of ['added', 'paste']) {
    await page.locator(`[data-meet-job="${job}"]`).click();
    expect(await page.locator('[data-meet-page]').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.locator('[data-meet-back]').click();
  }
  await page.context().close();
});
