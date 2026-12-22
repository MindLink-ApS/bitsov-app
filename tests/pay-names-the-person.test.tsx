import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { setLanguagePref } from '../src/i18n';
import type { PairingView } from '../src/onboarding/pairing';
import type { BudgetView, SpendView } from '../src/control/types';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { resetActivityLog } from '../src/control/wallet';
import { setDenom } from '../src/control/prefs';
import { PAY_INVOICE_CAPABILITY } from '../src/control/payOnce';
import { payeeKnown, plainName, shortPayee } from '../src/control/bolt11';

// Paying a friend: the review and Touch ID name them only when the invoice pays
// the Lightning key the box proved for them. A bill that is not theirs needs one
// more press; a bill the app cannot place says so once, plainly. What cannot be
// paid is refused before the review.

const OWN = '1'.repeat(64);
const A = 'a'.repeat(64);
const PAYEE = `02${'5a'.repeat(32)}`;
const OTHER_KEY = `03${'7b'.repeat(32)}`;
const INVOICE = 'lntb20n1walletsampleinvoice';
const CAPS = ['owner_device_approval_v1', PAY_INVOICE_CAPABILITY];

describe('who an invoice pays', () => {
  it('named only by the key the box proved for that contact', () => {
    expect(payeeKnown(PAYEE, PAYEE, 'Robin')).toEqual({ kind: 'theirs', name: 'Robin' });
    expect(payeeKnown(PAYEE, PAYEE.toUpperCase(), 'Robin')).toEqual({ kind: 'theirs', name: 'Robin' });
    expect(payeeKnown(PAYEE, OTHER_KEY, 'Robin')).toEqual({ kind: 'not_theirs', name: 'Robin' });
    for (const none of [null, undefined, '', 'not a key', `04${'5a'.repeat(32)}`]) {
      expect(payeeKnown(PAYEE, none, 'Robin'), String(none)).toEqual({ kind: 'unknown', name: 'Robin' });
    }
  });
});

const overview = () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 1, pending_deliveries: 0,
  lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), capabilities: CAPS, network: 'signet' });
const paired: PairingView = { state: 'paired', scopes: ['read', 'receive'], short_code: 'ABCD-EFGH', code_from_node: true, reason: null, remote: false, bootstrap: null };
const locked: SpendView = { state: 'locked', basis: null, open_until_ms: null, pending: null, window_ms: 600_000 };
const budget = (): BudgetView => ({
  paused: false, waiting_for_owner: false, ceiling_msat: 500_000, max_daily_msat: 100_000_000, spent_msat: 0, unsettled_msat: 0,
  preset: 'careful', presets: [{ id: 'careful', contact_msat: 50_000, room_msat: 100_000, ceiling_msat: 500_000 }],
  rows: [{ target: A, room: false, limit_msat: 50_000, spent_msat: 0 }],
  autopay: { state: 'off', open_until_ms: null, ceiling_msat: 500_000, basis: null },
  window_ms: 600_000, node_grant: null,
} as BudgetView);

type Reply = (args?: Record<string, unknown>) => unknown;
function stubHost(opts: { localOwner: boolean; caps: string[] }, overrides: Record<string, Reply> = {}) {
  const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
  const callbacks = new Map<number, (e: unknown) => void>();
  const REPLIES: Record<string, Reply> = {
    node_status: () => ({ ready: true, node_id: OWN, error: null, local_owner: opts.localOwner }),
    trust_acknowledge: () => true,
    pairing_status: () => paired,
    node_overview: () => ({ ...overview(), capabilities: opts.caps }),
    peers_list: () => [{ node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null }],
    rooms_list: () => [],
    messages_list: () => [],
    price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
    payments_overview: () => ({ balance_msat: 1_000_000, lightning_outbound_msat: 500_000, channels: [] }),
    fund_state: () => null,
    file_price: () => ({ principal_msat: 3000, max_routing_fee_msat: 5000, total_msat: 8000 }),
    spend_status: () => locked,
    budget_status: () => budget(),
    device_key_status: () => ({ available: true, state: 'registered', fingerprint: 'AB', owner_action: null, expires_at_ms: null }),
    invoice_amount: (args) => ({ amount_msat: 2000, network: 'signet', payee: PAYEE, expires_at_ms: Date.now() + 3_600_000,
      bolt11: String(args!.bolt11).toLowerCase(), payment_hash: '07'.repeat(32), description: 'lunch' }),
    payment_pay_once: (args) => ({ method: 'invoice', amount_msat: args!.amount_msat, max_routing_fee_msat: 5000, fee_paid_msat: 3, status: 'settled', paid_at_ms: Date.now() }),
    live_link: () => null,
    'plugin:event|listen': () => 1,
    'plugin:event|unlisten': () => null,
    ...overrides,
  };
  vi.stubGlobal('__TAURI_INTERNALS__', {
    transformCallback: (cb: (e: unknown) => void) => { const id = callbacks.size + 1; callbacks.set(id, cb); return id; },
    invoke: (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      const reply = REPLIES[cmd];
      if (!reply) return Promise.reject({ code: 'node', message: `unexpected ${cmd}` });
      try { return Promise.resolve(reply(args)); } catch (e) { return Promise.reject(e); }
    },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  return { used: (cmd: string) => calls.filter((c) => c.cmd === cmd) };
}


describe('one short form of a payee key', () => {
  it('is the host’s own (pay_once.rs, the Touch ID text): first eight, an ellipsis, last four', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('src-tauri/src/pay_once.rs', 'utf8');
    const m = /format!\("\{\}…\{\}", &payee\[\.\.(\d+)\.min\(payee\.len\(\)\)\], &payee\[payee\.len\(\)\.saturating_sub\((\d+)\)\.\.\]\)/.exec(src);
    expect(m, 'the host’s short form moved').not.toBeNull();
    const [head, tail] = [Number(m![1]), Number(m![2])];
    const key = `02${'5a'.repeat(31)}cd`;
    expect(shortPayee(key)).toBe(`${key.slice(0, head)}…${key.slice(-tail)}`);
  });

  it('a name is said beside the key, in the review as in Touch ID: “Robin (025a5a5a…5a5a)”', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('src-tauri/src/pay_once.rs', 'utf8');
    expect(src, 'Touch ID no longer says the key beside the name').toContain('Some(name) => format!("{name} ({key})"),');
    const copy = readFileSync('src/appCopy.ts', 'utf8');
    expect(copy).toContain('"payeeTheirs": "Pays {0} ({1}).",');
    expect(copy).toContain('"payeeTheirs": "Betaler til {0} ({1}).",');
  });
});

describe('paying a friend from the chat', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;
  beforeEach(() => {
    resetContactsForTests();
    resetActivityLog();
    setDenom('sats');
    setPetname(A, 'Robin');
    setLanguagePref('en');
  });
  afterEach(() => {
    setLanguagePref('en');
    dispose?.();
    dispose = undefined;
    mount?.remove();
    vi.unstubAllGlobals();
    resetContactsForTests();
    resetActivityLog();
  });
  const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
  const all = (sel: string) => [...mount.querySelectorAll(sel)];
  const text = (sel: string) => ($(sel)?.textContent ?? '').replace(/\u202f|\u00a0/g, ' ');
  const click = (sel: string) => $<HTMLButtonElement>(sel)!.click();
  const type = (sel: string, value: string) => {
    const el = $<HTMLInputElement | HTMLTextAreaElement>(sel)!;
    el.value = value;
    el.dispatchEvent(new InputEvent('input', { bubbles: true }));
  };
  async function openApp() {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    const go = (b: Element) => b.hasAttribute('data-trust-continue') || /I understand|Jeg forstår/.test(b.textContent ?? '');
    await vi.waitFor(() => expect([...mount.querySelectorAll('button')].some(go)).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find(go)!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-profile]')?.disabled).toBe(false));
  }
  async function openComposer(mode: 'pay' | 'request') {
    await openApp();
    await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)).not.toBeNull());
    click(`[data-track="peer:${A}"]`);
    await vi.waitFor(() => expect($(`[data-composer-mode="${mode}"]`)).not.toBeNull());
    click(`[data-composer-mode="${mode}"]`);
  }
  const peers = (proven: string | null) => () => [{ node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null, ...(proven ? { proven_ln_pubkey: proven } : {}) }];
  async function review(host: ReturnType<typeof stubHost>) {
    await openComposer('pay');
    await vi.waitFor(() => expect($('[data-pay-invoice]')).not.toBeNull());
    type('[data-pay-invoice]', INVOICE);
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    click('[data-send]');
    await vi.waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    return host;
  }

  it('the box proved the key: the review names the friend, no warning, and the host is told whom', async () => {
    const host = await review(stubHost({ localOwner: true, caps: CAPS }, { peers_list: peers(PAYEE) }));
    expect(text('[data-payee="theirs"]')).toBe('Pays Robin (025a5a5a…5a5a).');
    expect($('.payee.unverified')).toBeNull();
    click('[data-pay-confirm]');
    await vi.waitFor(() => expect(host.used('payment_pay_once')).toHaveLength(1));
    expect(host.used('payment_pay_once')[0].args).toEqual({ bolt11: INVOICE, amount_msat: 2000, max_msat: 7000, contact: A, name: 'Robin', lang: 'en' });
  });

  it.each([
    ['no name given', null],
    ['a name Touch ID would not say', 'Robin 2'],
  ] as const)('the box proved the key, %s: the review says the key, as Touch ID will, and the host is told no name', async (_, petname) => {
    resetContactsForTests();
    if (petname) setPetname(A, petname);
    const host = await review(stubHost({ localOwner: true, caps: CAPS }, { peers_list: peers(PAYEE) }));
    expect(text('[data-payee="theirs"]')).toBe('Pays 025a5a5a…5a5a, the key your box proved for this contact.');
    expect(text('[data-pay-review]')).not.toContain(petname ?? 'New contact');
    click('[data-pay-confirm]');
    await vi.waitFor(() => expect(host.used('payment_pay_once')).toHaveLength(1));
    expect(host.used('payment_pay_once')[0].args).toEqual({ bolt11: INVOICE, amount_msat: 2000, max_msat: 7000, lang: 'en' });
  });

  it.each([
    ['Robin', 'Robin'], [' Anna-Marie O’Neil ', null], ['Anna-Marie O\'Neil', 'Anna-Marie O\'Neil'], ['Jo  Ann', null], ['R2', null], ['Ⅻ', null],
    ['a'.repeat(32), 'a'.repeat(32)], ['a'.repeat(33), null], ['', null], ['...', null], ['Zoë', 'Zoë'],
  ] as const)('plainName(%j) is the host’s own rule', (name, plain) => {
    expect(plainName(name)).toBe(plain);
  });

  it.each([
    ['en', 'This bill is not from Robin’s box.', 'Pay anyway'],
    ['da', 'Regningen er ikke fra Robins boks.', 'Betal alligevel'],
  ] as const)('%s: another key than the one the box proved for the friend: one more press, “Pay anyway”', async (lang, line, anyway) => {
    setLanguagePref(lang);
    const host = await review(stubHost({ localOwner: true, caps: CAPS }, { peers_list: peers(OTHER_KEY) }));
    expect(text('[data-payee="not_theirs"]')).toBe(line);
    expect($('[data-pay-confirm]')).toBeNull();
    expect(text('[data-pay-anyway]')).toBe(anyway);
    click('[data-pay-anyway]');
    await vi.waitFor(() => expect($('[data-pay-confirm]')).not.toBeNull());
    click('[data-pay-confirm]');
    await vi.waitFor(() => expect(host.used('payment_pay_once')).toHaveLength(1));
  });

  it.each([
    ['en', 'The app can’t tell who this bill is from. It pays 025a5a5a…5a5a.'],
    ['da', 'Appen kan ikke se, hvem regningen er fra. Den betaler til 025a5a5a…5a5a.'],
  ] as const)('%s: nothing known: said once, plainly, with no alarm and no extra press', async (lang, line) => {
    setLanguagePref(lang);
    const host = await review(stubHost({ localOwner: true, caps: CAPS }, { peers_list: peers(null) }));
    expect(all('[data-payee]')).toHaveLength(1);
    expect(text('[data-payee="unknown"]')).toBe(line);
    expect($('[data-payee="unknown"]')!.closest('.err-note, .warn, .unverified')).toBeNull();
    expect($('[data-pay-anyway]')).toBeNull();
    click('[data-pay-confirm]');
    await vi.waitFor(() => expect(host.used('payment_pay_once')).toHaveLength(1));
  });

  it.each([
    ['en', 'Once sent, it can’t be taken back.'],
    ['da', 'Når den er sendt, kan den ikke trækkes tilbage.'],
  ] as const)('%s: one quiet sentence in the review that it cannot be taken back', async (lang, line) => {
    setLanguagePref(lang);
    await review(stubHost({ localOwner: true, caps: CAPS }));
    expect(all('[data-review-no-take-back]')).toHaveLength(1);
    expect(text('[data-review-no-take-back]')).toBe(line);
    expect($('[data-review-no-take-back]')!.closest('.err-note')).toBeNull();
  });

  const BOUND = (per: number) => ({ ...budget(), spend_bounds: { reported: true, per_payment_max_msat: per, daily_max_msat: 25_000_000, weekly_max_msat: 25_000_000, max_msat_per_10_minutes: 12_100_000 } } as BudgetView);
  it.each([
    ['another network', { invoice_amount: (args: Record<string, unknown> | undefined) => ({ amount_msat: 2000, network: 'mainnet', payee: PAYEE, expires_at_ms: Date.now() + 3_600_000, bolt11: String(args!.bolt11).toLowerCase(), payment_hash: '07'.repeat(32), description: null }) },
      'wrong_network', 'This invoice is for another Bitcoin network.'],
    ['one’s own bill', { node_overview: () => ({ ...overview(), lightning_node_pubkey: PAYEE }) }, 'own_bill', 'This bill is from your own box. There is nothing to pay.'],
    ['above the box’s bound', { budget_status: () => BOUND(5_000) }, 'per_payment', 'One payment can be at most 5 sats.'],
  ] as const)('refused before the review: %s', async (_name, over, code, line) => {
    const host = stubHost({ localOwner: true, caps: CAPS }, over as never);
    await openComposer('pay');
    await vi.waitFor(() => expect($('[data-pay-invoice]')).not.toBeNull());
    type('[data-pay-invoice]', INVOICE);
    await vi.waitFor(() => expect($(`[data-pay-precheck="${code}"]`)).not.toBeNull());
    expect(text(`[data-pay-precheck="${code}"]`)).toBe(line);
    expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
    $<HTMLFormElement>('form[data-composer]')?.requestSubmit();
    await new Promise((r) => setTimeout(r, 20));
    expect($('[data-pay-review]')).toBeNull();
    expect(host.used('payment_pay_once')).toHaveLength(0);
  });

  it.each([
    ['en', 'Your box can pay at most 6 000 sats at once. Robin’s box probably has the same limit, but the app does not know it. Test money'],
    ['da', 'Din boks kan højst betale 6 000 sats på én gang. Robins boks har nok samme grænse, men appen kender den ikke. Testpenge'],
  ] as const)('%s: asking a friend for more than the bound says so at once, with the test-money mark', async (lang, line) => {
    setLanguagePref(lang);
    stubHost({ localOwner: true, caps: CAPS }, { budget_status: () => BOUND(6_010_000) });
    await openComposer('request');
    await vi.waitFor(() => expect($('[data-request-amount]')).not.toBeNull());
    // 6,000 sats and its fee fit the box's 6,010; one sat more does not.
    type('[data-request-amount]', '6000');
    await new Promise((r) => setTimeout(r, 20));
    expect($('[data-request-bound]')).toBeNull();
    type('[data-request-amount]', '6001');
    await vi.waitFor(() => expect(text('[data-request-bound]')).toBe(line));
  });
});
