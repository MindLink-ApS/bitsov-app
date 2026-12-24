import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { setLanguagePref, t } from '../src/i18n';
import type { PairingView } from '../src/onboarding/pairing';
import type { BudgetView, SpendView } from '../src/control/types';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { resetActivityLog } from '../src/control/wallet';
import { setDenom } from '../src/control/prefs';
import { PAY_INVOICE_CAPABILITY, PAY_REFUSAL_REASONS, payPath } from '../src/control/payOnce';
import { checkFacts, provenUnpaid, sendFacts } from '../src/control/paymentOutcome';
import { payerState } from '../src/control/paymentRecords';
import { hostText } from '../src/control/hostCopy';

// Paying a request on the box's own Mac: one review, one Touch ID (in the
// host), and the box pays. No spend window, no budget card, no second press.

const OWN = '1'.repeat(64);
const A = 'a'.repeat(64);
const PAYEE = `02${'5a'.repeat(32)}`;
const INVOICE = 'lntb20n1walletsampleinvoice';
const CAPS = ['owner_device_approval_v1', PAY_INVOICE_CAPABILITY];

describe('which way a request is paid', () => {
  it('on the box’s own Mac: one approval with the capability, otherwise it cannot pay a request yet', () => {
    expect(payPath(CAPS, true)).toBe('one_approval');
    expect(payPath(['owner_device_approval_v1'], true)).toBe('cannot');
    expect(payPath([PAY_INVOICE_CAPABILITY], true)).toBe('cannot');
    expect(payPath(undefined, true)).toBe('cannot');
  });
  it('anywhere else today’s path stays', () => {
    expect(payPath(CAPS, false)).toBe('window');
    expect(payPath([], false)).toBe('window');
  });
  it('the box’s final “unknown” is never unpaid, yet holds nothing; and the in-flight words', () => {
    expect(provenUnpaid('payment_unknown_final')).toBe(false);
    expect(checkFacts({ ok: false, error: { code: 'payment_unknown_final' } })).toEqual({ paymentKnown: false, fenceCleared: true });
    expect(sendFacts('payment_unknown_final')).toEqual({ paymentKnown: false, fenceCleared: true });
    const none = { payment_hash: 'ab', direction: null, state: 'none' as const, amount_msat: null, at_ms: null };
    expect(payerState({ settled: null, record: none, tried: false, session: undefined, expired: false, unknown: true })).toBe('unknown');
    expect(payerState({ settled: { direction: 'sent', msat: 1, at: 1 }, record: none, tried: false, session: undefined, expired: false, unknown: true })).toBe('settled');
    expect(hostText("Your box can't tell whether the payment went through. Ask the recipient before you pay again.", 'da'))
      .toBe('Boksen kan ikke se, om betalingen gik igennem. Spørg modtageren, før du betaler igen.');
    setLanguagePref('da');
    try {
      expect(t('payInFlight')).toBe('Betalingen er ikke afklaret endnu. Beløbet er reserveret, og du kan ikke betale en ny regning, før den er afklaret. Du kan stadig skrive og ringe. Betal ikke den samme regning igen.');
    } finally {
      setLanguagePref('en');
    }
  });

  it('every refusal before the payment is proven unpaid, and has Danish words', () => {
    for (const code of ['pay_refused', 'pay_once_unavailable', 'approval_changed', 'grant_box_limit', 'approval_key_cooldown', 'approval_off']) expect(provenUnpaid(code), code).toBe(true);
    expect(PAY_REFUSAL_REASONS).toHaveLength(13);
    for (const en of [
      "Your box can't pay requests yet. Nothing was paid.",
      'The approval ran out before your box took it. Nothing was paid. You can pay again.',
      'Your box has taken too many approvals this hour. Nothing was paid. Try again later.',
      'Your box no longer takes approvals from this device. Nothing was paid.',
      'This is more than may leave your box in the last 24 hours. Messages and payments count together. Nothing was paid.',
      'Your box has spent what it may in the last 24 hours. Payments and messages count together. It frees up as that spending grows older than 24 hours. Nothing was sent.',
    ]) expect(hostText(en, 'da'), en).not.toBe(en);
    expect(hostText('Your box has spent what it may in the last 24 hours. Payments and messages count together. It frees up as that spending grows older than 24 hours. Nothing was sent.', 'da'))
      .toBe('Din boks har brugt det, den må de sidste 24 timer. Betalinger og beskeder tæller sammen. Der bliver plads igen, efterhånden som forbruget bliver ældre end 24 timer. Intet blev sendt.');
  });
});

// ---- in the app --------------------------------------------------------------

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
    node_overview: () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 1, pending_deliveries: 0,
      lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), capabilities: opts.caps }),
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

/** Everything that could open a window, ask a contact approval or pay another way. */
const OTHER_MONEY = ['spend_request', 'payment_pay', 'payment_keysend', 'relation_approve', 'weekly_budget_self_approve', 'approval_request'];

describe('paying a request on the box’s own Mac', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;
  beforeEach(() => {
    resetContactsForTests();
    resetActivityLog();
    setDenom('sats');
    setPetname(A, 'Robin');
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
  const text = (sel: string) => $(sel)?.textContent ?? '';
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
  async function openWalletSend() {
    await openApp();
    click('[data-profile]');
    await vi.waitFor(() => expect($('[data-avatar-menu]')).not.toBeNull());
    click('[data-open-wallet]');
    await vi.waitFor(() => expect($('[data-wallet-page]')).not.toBeNull());
    click('[data-wallet-tab="send"]');
    await vi.waitFor(() => expect($('[data-send-amount]')).not.toBeNull());
  }
  async function openComposerPay() {
    await openApp();
    await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)).not.toBeNull());
    click(`[data-track="peer:${A}"]`);
    await vi.waitFor(() => expect($('[data-composer-mode="pay"]')).not.toBeNull());
    click('[data-composer-mode="pay"]');
    await vi.waitFor(() => expect($('[data-pay-invoice]')).not.toBeNull());
  }

  it('Wallet Send: one review, one press, the box pays exactly the reviewed request; no window, no budget words', async () => {
    const host = stubHost({ localOwner: true, caps: CAPS });
    await openWalletSend();
    type('[data-send-to]', INVOICE);
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(false));
    // Nothing asks for a spending window first.
    expect($('[data-send-window]')).toBeNull();
    expect(text('[data-send-review]')).not.toMatch(/approve/i);
    click('[data-send-review]');
    await vi.waitFor(() => expect($('[data-wallet-review]')).not.toBeNull());
    // The payee's words are theirs, never the app's.
    expect(text('[data-review-description]')).toBe('The recipient writes: lunch');
    expect(text('[data-wallet-review]')).not.toMatch(/budget|window|week/i);
    click('[data-wallet-confirm]');
    await vi.waitFor(() => expect(host.used('payment_pay_once')).toHaveLength(1));
    expect(host.used('payment_pay_once')[0].args).toEqual({ bolt11: INVOICE, amount_msat: 2000, max_msat: 7000, lang: 'en' });
    for (const cmd of OTHER_MONEY) expect(host.used(cmd), cmd).toHaveLength(0);
    await vi.waitFor(() => expect($('[data-send-result="ok"]')).not.toBeNull());
  });

  it.each([
    ['en', 'Your box can’t pay requests yet.'],
    ['da', 'Din boks kan ikke betale anmodninger endnu.'],
  ] as const)('%s: a box without the capability says so before anything is pressed, and asks for nothing', async (locale, line) => {
    setLanguagePref(locale);
    const host = stubHost({ localOwner: true, caps: ['owner_device_approval_v1'] });
    await openWalletSend();
    type('[data-send-to]', INVOICE);
    await vi.waitFor(() => expect(text('[data-send-hint]')).toBe(line));
    expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(true);
    $<HTMLFormElement>('[data-wallet-send] form')!.requestSubmit();
    await vi.waitFor(() => true);
    expect($('[data-wallet-review]')).toBeNull();
    for (const cmd of [...OTHER_MONEY, 'payment_pay_once']) expect(host.used(cmd), cmd).toHaveLength(0);
  });

  it('the composer pays a request the same way: no contact card, one review, the box pays', async () => {
    const host = stubHost({ localOwner: true, caps: CAPS });
    await openComposerPay();
    type('[data-pay-invoice]', INVOICE);
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    // F4: the contact approval (a messaging approval) is never offered to pay a request.
    expect($('[data-touch-approval], .touch-approval, [data-relation-approval]')).toBeNull();
    $<HTMLButtonElement>('[data-send]')!.click();
    await vi.waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    expect(text('[data-review-description]')).toMatch(/writes: lunch$/);
    click('[data-pay-confirm]');
    await vi.waitFor(() => expect(host.used('payment_pay_once')).toHaveLength(1));
    expect(host.used('payment_pay_once')[0].args).toEqual({ bolt11: INVOICE, amount_msat: 2000, max_msat: 7000, lang: 'en' });
    for (const cmd of OTHER_MONEY) expect(host.used(cmd), cmd).toHaveLength(0);
  });

  /** A messaging grant and message budget used up to the last sat: nothing to do with one payment. */
  const usedUp = (): BudgetView => ({
    ...budget(), spent_msat: 500_000, week_msat: 25_000_000, week_accounted_msat: 25_000_000,
    rows: [{ target: A, room: false, limit_msat: 50_000, spent_msat: 50_000 }],
    node_grant: { expires_at_ms: Date.now() + 86_400_000, budget_msat: 25_000_000, remaining_msat: 0, per_call_max_msat: 1_000,
      breakers: { limits: { max_payments_per_minute: 5, max_payments_per_hour: 60, max_consecutive_failures: 3, max_msat_per_10_minutes: 12_100_000 },
        payments_last_minute: 5, payments_last_hour: 60, reserved_msat_last_10_minutes: 12_100_000, consecutive_failures: 0, unresolved_payments: 0, paused: false } },
  } as BudgetView);
  const BOUNDS = { reported: true, per_payment_max_msat: 6_010_000, daily_max_msat: 25_000_000, weekly_max_msat: 25_000_000, max_msat_per_10_minutes: 12_100_000 };

  it.each([
    ['en', 'Your box pays for messages by itself within the weekly budget.'],
    ['da', 'Din boks betaler beskeder selv inden for ugebudgettet.'],
  ] as const)('%s: on the box’s own Mac the spend line never offers a ten-minute approval that leads nowhere', async (locale, line) => {
    stubHost({ localOwner: true, caps: CAPS });
    await openComposerPay();
    setLanguagePref(locale);
    await vi.waitFor(() => expect(text('[data-spend-weekly]')).toBe(line));
    expect(mount.textContent).not.toMatch(/ten minutes|ti minutter/);
  });

  it('where a console can grant it, the ten-minute line stays', async () => {
    stubHost({ localOwner: false, caps: CAPS });
    await openComposerPay();
    await vi.waitFor(() => expect(mount.textContent).toContain('One approval covers the next ten minutes'));
    expect($('[data-spend-weekly]')).toBeNull();
  });

  it('a used-up message budget never blocks one payment: Wallet Send and the composer both pay', async () => {
    const host = stubHost({ localOwner: true, caps: CAPS }, { budget_status: () => usedUp() });
    await openWalletSend();
    type('[data-send-to]', INVOICE);
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(false));
    click('[data-send-review]');
    await vi.waitFor(() => expect($('[data-wallet-review]')).not.toBeNull());
    expect($('[data-send-precheck]')).toBeNull();
    expect($<HTMLButtonElement>('[data-wallet-confirm]')!.disabled).toBe(false);
    click('[data-wallet-confirm]');
    await vi.waitFor(() => expect(host.used('payment_pay_once')).toHaveLength(1));
    dispose?.(); mount.remove(); vi.unstubAllGlobals();
    const again = stubHost({ localOwner: true, caps: CAPS }, { budget_status: () => usedUp() });
    await openComposerPay();
    type('[data-pay-invoice]', INVOICE);
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    $<HTMLButtonElement>('[data-send]')!.click();
    await vi.waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    click('[data-pay-confirm]');
    await vi.waitFor(() => expect(again.used('payment_pay_once')).toHaveLength(1));
  });

  it('pay-once asks nothing of the weekly budget: none set up, the box quiet about its terms, its day and week used', async () => {
    const weeklyCaps = [...CAPS, 'owner_device_approval_weekly_budget_v1', 'owner_device_approval_weekly_budget_self_v1', 'spend_bounds_v1'];
    const quiet = (): BudgetView => ({ ...usedUp(), node_grant: null, spend_bounds: { ...BOUNDS, old: true },
      box_budget: { daily_msat: 12_500_000, day_left_msat: 0, weekly_msat: 25_000_000, week_left_msat: 0 } } as BudgetView);
    const host = stubHost({ localOwner: true, caps: weeklyCaps }, { budget_status: quiet });
    await openWalletSend();
    type('[data-send-to]', INVOICE);
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(false));
    click('[data-send-review]');
    await vi.waitFor(() => expect($('[data-wallet-review]')).not.toBeNull());
    expect($('[data-send-precheck]')).toBeNull();
    click('[data-wallet-confirm]');
    await vi.waitFor(() => expect(host.used('payment_pay_once')).toHaveLength(1));
    // Nothing about a weekly budget was asked, approved or read for it.
    for (const cmd of ['approval_request', 'weekly_budget_self_approve']) expect(host.used(cmd)).toHaveLength(0);
  });

  // The refusal says which limit (its reason); how much that limit is, the box reports beside the budget.
  it.each([
    ['en', 'payment_limit_per_payment', 'One payment on your box may cost at most 6,010 sats, the fee included. Nothing was paid.'],
    ['en', 'payment_limit_10_minutes', 'At most 12,100 sats may leave your box within ten minutes. Try again later. Nothing was paid.'],
    ['en', 'payment_limit_daily', 'At most 12,500 sats may leave your box in 24 hours. Messages and payments count together. Nothing was paid.'],
    ['en', 'payment_limit_weekly', 'At most 25,000 sats may leave your box in seven days. Messages and payments count together. Nothing was paid.'],
    ['da', 'payment_limit_per_payment', 'En betaling på din boks må højst koste 6.010 sats, gebyret medregnet. Intet blev betalt.'],
    ['da', 'payment_limit_daily', 'Der må højst gå 12.500 sats ud af din boks på 24 timer. Beskeder og betalinger tæller sammen. Intet blev betalt.'],
  ] as const)('a refusal by a limit names the box’s own figure for it (%s, %s)', async (lang, reason, words) => {
    setLanguagePref(lang);
    const bounds = { per_payment_max_msat: 6_010_000, daily_max_msat: 12_500_000, weekly_max_msat: 25_000_000, max_msat_per_10_minutes: 12_100_000 };
    for (const [kept, said] of [[{ ...bounds, reported: true }, true], [{ ...bounds, reported: false }, false], [{ ...bounds, reported: true, old: true }, false], [undefined, false]] as const) {
      stubHost({ localOwner: true, caps: CAPS }, {
        budget_status: () => ({ ...budget(), spend_bounds: kept }),
        payment_pay_once: () => { throw { code: 'pay_refused', reason, message: 'This is more than one payment may cost on your box. Nothing was paid.' }; },
      });
      await openWalletSend();
      type('[data-send-to]', INVOICE);
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(false));
      click('[data-send-review]');
      await vi.waitFor(() => expect($('[data-wallet-confirm]')).not.toBeNull());
      click('[data-wallet-confirm]');
      await vi.waitFor(() => expect($('[data-send-result="failed"]')).not.toBeNull());
      const shown = text('[data-send-result="failed"]').replace(/\u202f|\u00a0/g, ' ');
      if (said) expect(shown).toContain(words);
      // No figure the box did not just give: the plain sentence stays.
      else expect(shown).toContain(lang === 'da' ? 'Det er mere, end én betaling må koste på din boks.' : 'This is more than one payment may cost on your box.');
      dispose?.(); dispose = undefined; mount.remove();
    }
  });

  it('the box’s own per-payment bound still stops it before anything is pressed', async () => {
    const host = stubHost({ localOwner: true, caps: CAPS }, { budget_status: () => ({ ...usedUp(), spend_bounds: { ...BOUNDS, per_payment_max_msat: 5_000 } }) });
    await openWalletSend();
    type('[data-send-to]', INVOICE);
    await vi.waitFor(() => expect($('[data-send-precheck="per_payment"]')).not.toBeNull());
    expect(text('[data-send-precheck]')).toBe('One payment can be at most 5 sats.');
    expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(true);
    $<HTMLFormElement>('[data-wallet-send] form')!.requestSubmit();
    await vi.waitFor(() => true);
    expect(host.used('payment_pay_once')).toHaveLength(0);
  });

  it('the composer on a box that cannot pay a request: one plain line, Pay off, no approval card', async () => {
    setLanguagePref('da');
    const host = stubHost({ localOwner: true, caps: ['owner_device_approval_v1'] });
    await openComposerPay();
    type('[data-pay-invoice]', INVOICE);
    await vi.waitFor(() => expect(text('[data-pay-cannot]')).toBe('Din boks kan ikke betale anmodninger endnu.'));
    expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
    expect($('[data-touch-approval], .touch-approval, [data-relation-approval]')).toBeNull();
    $<HTMLFormElement>('form[data-composer]')?.requestSubmit();
    await vi.waitFor(() => true);
    expect($('[data-pay-review]')).toBeNull();
    for (const cmd of [...OTHER_MONEY, 'payment_pay_once']) expect(host.used(cmd), cmd).toHaveLength(0);
  });

  it.each([
    ['en', 'The payment is not settled yet. The amount is held, and you can’t pay a new bill until it is settled.', 'Do not pay the same bill again.'],
    ['da', 'Betalingen er ikke afklaret endnu. Beløbet er reserveret, og du kan ikke betale en ny regning, før den er afklaret.', 'Betal ikke den samme regning igen.'],
  ] as const)('%s: Wallet Send, a payment under way: the held amount and not to pay again, never the plain waiting line', async (locale, held, again) => {
    setLanguagePref(locale);
    stubHost({ localOwner: true, caps: CAPS }, {
      payment_pay_once: (args) => ({ method: 'invoice', amount_msat: args!.amount_msat, max_routing_fee_msat: 5000, status: 'in_flight' }),
    });
    await openWalletSend();
    type('[data-send-to]', INVOICE);
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(false));
    click('[data-send-review]');
    await vi.waitFor(() => expect($('[data-wallet-confirm]')).not.toBeNull());
    click('[data-wallet-confirm]');
    await vi.waitFor(() => expect($('[data-send-result]')).not.toBeNull());
    expect(text('[data-send-result]')).toContain(held);
    expect(text('[data-send-result]')).toContain(again);
  });

  it('a refusal from the box is said in plain words and leaves no unknown payment behind', async () => {
    const host = stubHost({ localOwner: true, caps: CAPS }, {
      payment_pay_once: () => { throw { code: 'pay_refused', reason: 'payment_limit_daily', message: 'This is more than may leave your box in the last 24 hours. Messages and payments count together. Nothing was paid.' }; },
    });
    await openWalletSend();
    type('[data-send-to]', INVOICE);
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(false));
    click('[data-send-review]');
    await vi.waitFor(() => expect($('[data-wallet-confirm]')).not.toBeNull());
    click('[data-wallet-confirm]');
    await vi.waitFor(() => expect(text('[data-send-result="failed"]')).toMatch(/more than may leave your box in the last 24 hours/));
    expect(host.used('payment_pay_once')).toHaveLength(1);
  });

  it('F4: the contact card (a messaging approval) is never offered in Pay, on any box', async () => {
    stubHost({ localOwner: false, caps: CAPS });
    await openApp();
    click(`[data-track="peer:${A}"]`);
    // A message to the contact gets the card: it approves messages.
    await vi.waitFor(() => expect($('[data-touch-approval]')).not.toBeNull());
    click('[data-composer-mode="pay"]');
    await vi.waitFor(() => expect($('[data-pay-invoice]')).not.toBeNull());
    type('[data-pay-invoice]', INVOICE);
    await vi.waitFor(() => expect($('[data-touch-approval]')).toBeNull());
  });

  it.each([
    ['en', 'Your box can’t pay to an id yet. Ask them for a request instead.', 'Your box can’t send on-chain yet. This app sends over Lightning only.'],
    ['da', 'Din boks kan ikke betale til et id endnu. Bed dem om en anmodning i stedet.', 'Din boks kan ikke sende på kæden endnu. Denne app sender kun over Lightning.'],
  ] as const)('%s: on the box’s own Mac the Wallet offers no direct or on-chain send that cannot work', async (locale, direct, onchain) => {
    setLanguagePref(locale);
    const host = stubHost({ localOwner: true, caps: CAPS });
    await openWalletSend();
    type('[data-send-amount]', '1');
    type('[data-send-to]', PAYEE);
    await vi.waitFor(() => expect(text('[data-send-hint]')).toBe(direct));
    // No "Approve spending" that leads nowhere: the one button is off, and says Review.
    expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(true);
    expect(text('[data-send-review]')).not.toMatch(/approve|godkend/i);
    expect($('[data-send-window]')).toBeNull();
    $<HTMLFormElement>('[data-wallet-send] form')!.requestSubmit();
    type('[data-send-to]', 'tb1qsampledata0notarealaddress0donotsend');
    await vi.waitFor(() => expect(text('[data-send-hint]')).toBe(onchain));
    for (const cmd of [...OTHER_MONEY, 'payment_pay_once']) expect(host.used(cmd), cmd).toHaveLength(0);
  });

  it('on the box’s own Mac the composer’s Direct says why it cannot pay, and asks for nothing', async () => {
    const host = stubHost({ localOwner: true, caps: CAPS });
    await openComposerPay();
    [...mount.querySelectorAll<HTMLButtonElement>('button[role="tab"]')].find((b) => b.textContent === 'Direct')!.click();
    await vi.waitFor(() => expect($('[data-pay-pubkey]')).not.toBeNull());
    type('[data-pay-pubkey]', PAYEE);
    type('[data-pay-amount]', '1');
    await vi.waitFor(() => expect(text('[data-pay-cannot]')).toBe('Your box can’t pay to an id yet. Ask them for a request instead.'));
    expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
    expect(text('[data-send]')).not.toMatch(/approve/i);
    $<HTMLFormElement>('form[data-composer]')?.requestSubmit();
    await vi.waitFor(() => true);
    for (const cmd of [...OTHER_MONEY, 'payment_pay_once']) expect(host.used(cmd), cmd).toHaveLength(0);
  });

  it.each([true, false])('the channel sentence says the app cannot close one only on the box’s own Mac (%s)', async (localOwner) => {
    stubHost({ localOwner, caps: CAPS }, {
      payments_overview: () => ({ balance_msat: 1_000_000, lightning_outbound_msat: 500_000,
        channels: [{ channel_id: 'c1', peer_pubkey: `02${'c1'.repeat(32)}`, capacity_msat: 1_000_000, local_balance_msat: 500_000, remote_balance_msat: 400_000, active: true }] }),
    });
    await openApp();
    click('[data-profile]');
    await vi.waitFor(() => expect($('[data-avatar-menu]')).not.toBeNull());
    click('[data-open-wallet]');
    await vi.waitFor(() => expect($('[data-wallet-channel-comes-back]')).not.toBeNull());
    expect(text('[data-wallet-channel-close-cannot]')).toBe(localOwner ? 'This app can’t close a channel yet.' : '');
  });

  it('elsewhere (not the box’s own Mac) payments keep today’s path', async () => {
    const host = stubHost({ localOwner: false, caps: CAPS });
    await openWalletSend();
    type('[data-send-to]', INVOICE);
    await vi.waitFor(() => expect($('[data-send-window]')).not.toBeNull());
    expect(host.used('payment_pay_once')).toHaveLength(0);
  });
});
