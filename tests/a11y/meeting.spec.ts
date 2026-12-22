import { expect, test, type Page } from '@playwright/test';

// Two people meet, each in their own window of the real app with a stand-in host: no node.
// One job on the screen at a time, reachable by keyboard, and the code with its one button in
// view without scrolling. MEET_SHOTS=<folder> also writes a picture of each step.
const host = (me: { own: string; other: string }) => {
  const OWN = me.own, A = 'a'.repeat(64);
  const ADDR = '203.0.113.7:9736';
  const w = window as unknown as Record<string, unknown>;
  localStorage.setItem('bitsov.language', 'da');
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => { w.__copied = t; } } });
  const callbacks = new Map<number, (e: unknown) => void>();
  const R: Record<string, (a: Record<string, unknown>) => unknown> = {
    node_status: () => ({ ready: true, node_id: OWN, error: null }), trust_acknowledge: () => true,
    pairing_status: () => ({ state: 'paired', scopes: ['read', 'receive', 'spend'], short_code: 'ABCD-EFGH', code_from_node: true, reason: null, remote: false, bootstrap: null }),
    node_overview: () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 1, pending_deliveries: 0, lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), capabilities: ['room_binding_v1', 'owner_device_approval_v1', 'owner_device_approval_local_self_v1', 'owner_device_approval_local_invites_v1'], money_ready: true, readiness: null }),
    peers_list: () => [{ node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null, rooms: true, session: true },
      ...(w.__linked ? [{ node_id: me.other, addr: null, label: null, connected: true, fingerprint: null, session: true }] : [])],
    rooms_list: () => [], messages_list: () => [], room_thread: () => [],
    price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 1000, peer_age_secs: 30, max_routing_fee_msat: 5000, peer_stale: false }),
    payments_overview: () => ({ balance_msat: 100000000, lightning_outbound_msat: 50000000, channels: [{ channel_id: 'c1', peer_pubkey: `02${'c1'.repeat(32)}`, capacity_msat: 100000000, local_balance_msat: 50000000, remote_balance_msat: 40000000, active: true }] }),
    fund_state: () => null, file_price: () => ({ principal_msat: 1000, max_routing_fee_msat: 5000, total_msat: 6000 }),
    spend_status: () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, pending: null, window_ms: 600000 }),
    budget_status: () => ({ paused: false, waiting_for_owner: false, ceiling_msat: 500000, max_daily_msat: 100000000, spent_msat: 0, unsettled_msat: 0, preset: 'careful', presets: [{ id: 'careful', contact_msat: 50000, room_msat: 100000, ceiling_msat: 500000 }], rows: [{ target: A, room: false, limit_msat: 50000, spent_msat: 0 }], autopay: { state: 'open', open_until_ms: Date.now() + 86400000, ceiling_msat: 500000, basis: 'node_grant' }, window_ms: 600000, node_grant: null }),
    op_list: () => ({ operations: [], skipped: 0, has_more: false }), live_link: () => null,
    invite_address_mine: () => ADDR, device_key_status: () => ({ state: 'registered', fingerprint: 'AB' }),
    owner_device_keys: () => ({ device_approvals: 'enabled', owner_device_count: 1, owner_device_root: true, owner_key_cooldown_until: null, local_owner_device: true, device_keys: [{ key_id: 'k1', fingerprint: 'AB', name: null, registered_at: 1 }] }),
    invite_own_ask: (a) => { const kind = a.kind === 'create' ? 'invite_create' : 'invite_accept'; return { op_id: 'o', approval_message: 'm', kind, asked: { kind, terms: {} }, peer: me.other, address: ADDR, expiry_unix: 1798200000 }; },
    invite_own_approve: (a) => (a.asked as { kind: string }).kind === 'invite_create'
      ? { kind: 'invite_create', invite_id: 'i', invite_link: `bitsov://invite/${'eyJ2Ijoy'.repeat(80)}`, invitee: me.other, expires_at_ms: 1798200000000 }
      : { kind: 'invite_accept', inviter_pubkey: me.other, addr: ADDR },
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
  expect(await page.locator('[data-meet-page]').evaluate((el) => el.scrollTop)).toBe(0);
};
const open = async (page: Page, own: string, other: string) => {
  await page.addInitScript(host, { own, other });
  await page.goto('/');
  await page.locator('button', { hasText: 'Jeg forstår' }).first().click();
  await page.locator('[data-track="new"]').first().click();
  await expect(page.locator('[data-meet-job]')).toHaveCount(3);
};
const viewport = { width: 1280, height: 800 };

test('two people meet, one job on the screen at a time, with the code in view at 1280x800', async ({ browser }) => {
  test.setTimeout(120_000);
  const context = () => browser.newContext({ baseURL: 'http://127.0.0.1:1423', viewport });
  const bo = await (await context()).newPage(), anna = await (await context()).newPage();
  let step = 0;
  const shot = async (page: Page, name: string) => { step++; if (shots) await page.screenshot({ path: `${shots}/meet-${step}-${name}.png`, animations: 'disabled' }); };
  await open(bo, BO, ANNA); await open(anna, ANNA, BO);

  await inView(bo, '[data-meet-job="added"]', '[data-meet-job="add"]', '[data-meet-job="accept"]');
  for (const row of await bo.locator('[data-meet-job]').all()) {
    // Read once the entrance has settled.
    await expect.poll(async () => (await row.boundingBox())!.height).toBeGreaterThanOrEqual(64);
  }
  await shot(bo, 'valg');

  await bo.locator('[data-meet-job="added"]').click();
  await bo.locator('[data-own-name]').fill('Bo');
  await bo.locator('[data-own-request-copy]').click();
  await expect(bo.locator('[data-own-request-copied]')).toBeVisible();
  await inView(bo, '[data-own-request-copy]', '[data-person-code="own"]');
  await shot(bo, 'bo-anmodning');

  await anna.locator('[data-meet-job="added"]').click(); await anna.locator('[data-own-name]').fill('Anna');
  await anna.locator('[data-meet-back]').click(); await anna.locator('[data-meet-job="add"]').click();
  await anna.locator('[data-invitee]').fill(await copied(bo));
  await expect(anna.locator('[data-invitee-read]')).toBeVisible();
  await expect(anna.locator('[data-addr]')).toBeHidden();
  await inView(anna, '[data-invitee-name]', '[data-invite-create-submit]');
  await shot(anna, 'anna-sat-ind');

  await anna.locator('[data-invite-create-submit]').click();
  await expect(anna.locator('[data-invite-own-approve]')).toBeVisible();
  await inView(anna, '[data-meet-answered]', '[data-person-code="theirs"]', '[data-invite-own-approve]', '[data-meet-differs]');
  await shot(anna, 'anna-kode');

  await anna.locator('[data-invite-own-approve]').click();
  await expect(anna.locator('[data-invite-copy]')).toBeVisible();
  await inView(anna, '[data-meet-ready]', '[data-invite-copy]', '[data-person-code="own"]', '[data-meet-next-news]');
  await anna.locator('[data-invite-copy]').click();
  await expect(anna.locator('[data-invite-copied]')).toBeVisible();
  await shot(anna, 'anna-invitation-klar');

  // Bo pastes it in the wrong place: the app opens the right one.
  await bo.locator('[data-meet-back]').click(); await bo.locator('[data-meet-job="add"]').click();
  await bo.locator('[data-invitee]').fill(await copied(anna));
  await expect(bo.locator('[data-invite-redeem]')).toBeVisible();
  await shot(bo, 'bo-rette-sted');
  await bo.locator('[data-invite-accept-submit]').click();
  await expect(bo.locator('[data-invite-own-approve]')).toBeVisible();
  await inView(bo, '[data-meet-saved-as]', '[data-person-code="theirs"]', '[data-invite-own-approve]', '[data-meet-differs]');
  await shot(bo, 'bo-kode');

  await bo.locator('[data-invite-own-approve]').click();
  await expect(bo.locator('[data-redeemed]')).toBeVisible();
  await shot(bo, 'bo-gemt');
  for (const p of [bo, anna]) await p.evaluate(() => { (window as unknown as { __linked: boolean }).__linked = true; });
  await expect(bo.locator('[data-meet-write]')).toBeVisible({ timeout: 40_000 });
  await inView(bo, '[data-redeemed-line]', '[data-meet-write]');
  await shot(bo, 'bo-kan-skrive');
  await expect(anna.locator('[data-join-notice]')).toBeVisible({ timeout: 40_000 });
  await shot(anna, 'anna-bo-er-med');
  await bo.context().close(); await anna.context().close();
});

test('the choice works from the keyboard and is named for a screen reader', async ({ browser }) => {
  const page = await (await browser.newContext({ baseURL: 'http://127.0.0.1:1423', viewport })).newPage();
  await open(page, BO, ANNA);
  const choice = page.getByRole('navigation', { name: 'Hvad vil du?' });
  await expect(choice.getByRole('listitem')).toHaveCount(3);
  await choice.getByRole('button', { name: 'En ven har sendt mig en anmodning' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-meet-title]')).toBeFocused();
  await expect(page.locator('[data-meet-title]')).toHaveText('Tilføj nogen');
  await page.locator('[data-meet-back]').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-meet-job="add"]')).toBeFocused();
  await page.context().close();
});

test('the choice and a job fit a phone-wide window without sideways scrolling', async ({ browser }) => {
  const page = await (await browser.newContext({ baseURL: 'http://127.0.0.1:1423', viewport: { width: 393, height: 852 } })).newPage();
  await open(page, BO, ANNA);
  for (const job of ['added', 'add', 'accept']) {
    await page.locator(`[data-meet-job="${job}"]`).click();
    expect(await page.locator('[data-meet-page]').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.locator('[data-meet-back]').click();
  }
  await page.context().close();
});
