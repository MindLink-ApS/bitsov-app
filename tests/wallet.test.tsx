import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setLanguagePref } from '../src/i18n';
import { onboardingDa, onboardingEn } from '../src/onboarding/onboardingCopy';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import type { PairingView } from '../src/onboarding/pairing';
import type { Artifact, BudgetView, Channel, Message, SpendView, WalletOverview } from '../src/control/types';
import {
  activityTotals, artifactActivity, bitcoinUri, channelWords, filterActivity, logActivity, loggedActivity, mergeActivity, messageActivity,
  openInvoices, openPayments, readRecipient, resetActivityLog, splitBalance, statusWords, updateInvoice, updatePayment,
} from '../src/control/wallet';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { setDenom } from '../src/control/prefs';
import { invoiceFromNode } from '../src/control/sample';
import NODE_PAYMENT_STATUS from './fixtures/node-payment-status.json';

const OWN = '1'.repeat(64);
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const PAYEE = `02${'5a'.repeat(32)}`;
const INVOICE = 'lntb20n1walletsampleinvoice';
/** The node's `GET /payments/{hash}` reply, in its own names; the stub maps it as the host does. */
const nodePayment = (status: string, amountMsat = 2000) =>
  invoiceFromNode(200, { payment_hash: '00'.repeat(32), status, amount_msat: amountMsat, direction: 'Incoming', liquidity: null });

const channel = (over: Partial<Channel> = {}): Channel => ({
  channel_id: 'c1', peer_pubkey: `02${'c1'.repeat(32)}`, capacity_msat: 500_000_000, local_balance_msat: 300_000_000, remote_balance_msat: 190_000_000, active: true, ...over,
});
const WALLET: WalletOverview = {
  balance_msat: 480_000_000,
  lightning_outbound_msat: 300_000_000,
  channels: [
    channel(),
    channel({ channel_id: 'c2', peer_pubkey: `03${'c2'.repeat(32)}`, capacity_msat: 100_000_000, local_balance_msat: 80_000_000, remote_balance_msat: 15_000_000, active: false }),
  ],
};
const msg = (id: string, kind: number, sender: string, recipient: string, paid: number | null, timestamp = 1_000): Message => ({
  id, kind, sender, recipient, timestamp, plaintext: 'x', payment_amount_msat: paid,
});

describe('wallet: balance and channels in plain words', () => {
  it('keeps the node total without treating channel capacity or the remainder as spendable', () => {
    expect(splitBalance(WALLET)).toEqual({ total: 480_000_000, hasBreakdown: false, pending: null, lightning: null, onchain: null, onchainTotal: null, reserved: null, closing: null, contested: null });
  });
  it.each([0, 200_000_000, 480_000_000])('preserves a reported total of %i even without a breakdown', (total) => {
    expect(splitBalance({ ...WALLET, balance_msat: total })).toEqual({ total, hasBreakdown: false, pending: null, lightning: null, onchain: null, onchainTotal: null, reserved: null, closing: null, contested: null });
  });
  it.each([
    [undefined, null],
    [null, null],
    [0, 0],
    [15_000, 15_000_000],
  ])('uses only reported pending with an anchor reserve: %s', (reported, pending) => {
    expect(splitBalance({ ...WALLET,
      onchain_total_sats: 130_000, onchain_spendable_sats: 90_000,
      anchor_reserve_sats: 25_000, onchain_pending_sats: reported,
    })).toMatchObject({ pending, onchainTotal: 130_000_000, onchain: 90_000_000, reserved: 25_000_000 });
  });
  it('an open channel says what can be sent and received; an offline one says funds stay yours', () => {
    expect(channelWords(channel())).toMatchObject({ state: 'open', line: 'You can send up to 300\u202f000 sats and receive up to 190\u202f000 sats through it.' });
    expect(channelWords(channel({ active: false })).line).toMatch(/offline, or the channel is still opening or closing\. What you hold in it stays yours/);
  });
});

describe('wallet: receive and send inputs', () => {
  it('an on-chain request carries its amount in whole sats only', () => {
    expect(bitcoinUri('tb1qaddr', null)).toBe('bitcoin:tb1qaddr');
    expect(bitcoinUri('tb1qaddr', 150_000_000)).toBe('bitcoin:tb1qaddr?amount=0.0015');
    expect(bitcoinUri('tb1qaddr', 100_000_000_000)).toBe('bitcoin:tb1qaddr?amount=1');
    expect(bitcoinUri('tb1qaddr', 1_500)).toBeNull();
  });
  it('tells an invoice from a node id and an on-chain address', () => {
    expect(readRecipient(' lightning:LNTB20N1abc ')).toEqual({ kind: 'invoice', text: 'lightning:LNTB20N1abc' });
    expect(readRecipient(PAYEE.toUpperCase())).toEqual({ kind: 'node', pubkey: PAYEE });
    expect(readRecipient('tb1qsampledata0notarealaddress0donotsend')).toEqual({ kind: 'onchain' });
    expect(readRecipient('hello')).toEqual({ kind: 'unknown' });
  });
});

describe('wallet: activity', () => {
  beforeEach(() => resetActivityLog());
  it('lists paid messages, calls and files with their direction; unpaid messages are not transactions', () => {
    const items = messageActivity([
      msg('m1', 0, A, OWN, 2000),
      msg('m2', 0, OWN, A, 3000),
      msg('m3', 400, OWN, B, 10_000),
      msg('m4', 200, B, OWN, 4000),
      msg('m5', 0, A, OWN, null),
      // A paid call minute (M6 block, kind 404) is part of the call, not a message.
      msg('m6', 404, OWN, B, 10_000),
    ], OWN);
    expect(items.map((a) => [a.kind, a.direction, a.who, a.label])).toEqual([
      ['message', 'in', A, 'Message received'],
      ['message', 'out', A, 'Message sent'],
      ['call', 'out', B, 'Call'],
      ['file', 'in', B, 'Received a file'],
      ['call', 'out', B, 'Call'],
    ]);
  });
  it('never lists a room send that reached no one', () => {
    expect(artifactActivity({ id: 'r', at: 5, type: 'failed', action: 'Room message not sent',
      error: { code: 'room_none_reached', message: 'Not sent: no member could be reached. Nothing was paid.' } }, null)).toBeNull();
  });
  it('filters by kind and direction, and totals only money that moved', () => {
    const invoice = artifactActivity({ id: 'x', at: 5, type: 'invoice', invoice: { bolt11: INVOICE, amount_msat: 9000, note: null, expires_at_ms: 10 } }, null)!;
    const items = mergeActivity(messageActivity([msg('m1', 0, A, OWN, 2000, 1), msg('m3', 400, OWN, B, 10_000, 2)], OWN), [invoice]);
    expect(items.map((a) => a.id)).toEqual([invoice.id, 'm:m3', 'm:m1']);
    expect(filterActivity(items, 'calls', 'all').map((a) => a.id)).toEqual(['m:m3']);
    expect(filterActivity(items, 'all', 'in').map((a) => a.id)).toEqual([invoice.id, 'm:m1']);
    expect(filterActivity(items, 'payments', 'all').map((a) => a.id)).toEqual([invoice.id]);
    // An invoice not paid yet moved nothing.
    expect(activityTotals(items)).toEqual({ in: 2000, out: 10_000, unknown: 0 });
    expect(activityTotals([{ ...invoice, status: 'paid' }])).toEqual({ in: 9000, out: 0, unknown: 0 });
  });
  it('a failed payment is not in "out"; a settled one is', () => {
    const pay = (id: string, status: string, msat: number) =>
      ({ id, at: 1, kind: 'payment' as const, direction: 'out' as const, msat, who: null, label: 'Paid a node directly', status });
    expect(activityTotals([pay('s', 'settled', 3000)])).toEqual({ in: 0, out: 3000, unknown: 0 });
    expect(activityTotals([pay('f', 'failed', 5000)])).toEqual({ in: 0, out: 0, unknown: 0 });
    expect(activityTotals([pay('s', 'settled', 3000), pay('f', 'failed', 5000), { ...pay('i', 'failed', 7000), label: 'Paid an invoice' }])).toEqual({ in: 0, out: 3000, unknown: 0 });
  });
  it('an open payment is not in "Sent" but kept apart; it moves to Sent once settled and vanishes once failed', () => {
    const pay = (status: string | undefined) =>
      ({ id: 'p', at: 1, kind: 'payment' as const, direction: 'out' as const, msat: 4000, who: null, label: 'Paid a node directly', ...(status ? { status } : {}) });
    for (const open of ['pending', 'inflight', undefined]) expect(activityTotals([pay(open)]), String(open)).toEqual({ in: 0, out: 0, unknown: 4000 });
    expect(activityTotals([pay('settled')])).toEqual({ in: 0, out: 4000, unknown: 0 });
    expect(activityTotals([pay('failed')])).toEqual({ in: 0, out: 0, unknown: 0 });
  });
  it('a payment logged while not final is keyed by its ledger id and moves forward only', () => {
    resetActivityLog();
    const receipt = (status: 'pending' | 'inflight' | 'settled' | 'failed', pending_id?: string) =>
      ({ method: 'keysend' as const, amount_msat: 4000, max_routing_fee_msat: 5000, status, paid_at_ms: 7, ...(pending_id ? { pending_id } : {}) });
    const art = (r: ReturnType<typeof receipt>) => artifactActivity({ id: 'a', at: 7, type: 'payment', receipt: r }, null)!;
    expect(art(receipt('pending', 'h1'))).toMatchObject({ id: 'p:h1', pendingId: 'h1', status: 'pending' });
    expect(art(receipt('pending'))).toMatchObject({ id: 'p:keysend:7:4000' });
    expect(art(receipt('pending')).pendingId).toBeUndefined();
    // Logged twice (every read re-logs the cards): one row.
    logActivity([art(receipt('pending', 'h1')), art(receipt('inflight', 'h2')), art(receipt('pending'))]);
    logActivity([art(receipt('pending', 'h1'))]);
    expect(loggedActivity().map((a) => a.id)).toEqual(['p:h1', 'p:h2', 'p:keysend:7:4000']);
    expect(openPayments(loggedActivity()).map((a) => a.id)).toEqual(['p:h1', 'p:h2']);
    const status = (id: string) => loggedActivity().find((a) => a.id === id)!.status;
    // Open or unknown changes nothing.
    updatePayment('h1', 'open');
    updatePayment('h1', 'unknown');
    updatePayment('h1', 'paid');
    expect(status('p:h1')).toBe('pending');
    // Forward to settled; never back, never on to failed.
    updatePayment('h1', 'settled');
    expect(status('p:h1')).toBe('settled');
    for (const later of ['open', 'unknown', 'failed', 'pending']) updatePayment('h1', later);
    expect(status('p:h1')).toBe('settled');
    // Nothing but settled moves a row: not even a "failed" answer (the book cannot tell a
    // failure from a second attempt at a payment already made).
    updatePayment('h2', 'failed');
    expect(status('p:h2')).toBe('inflight');
    updatePayment('h2', 'settled');
    expect(status('p:h2')).toBe('settled');
    // A row already final never moves, even to settled: forward only.
    logActivity([{ ...art(receipt('pending', 'h9')), status: 'failed' }]);
    updatePayment('h9', 'settled');
    expect(status('p:h9')).toBe('failed');
    // An old row has no ledger id: nothing can name it.
    updatePayment('keysend:7:4000', 'settled');
    updatePayment('', 'settled');
    expect(status('p:keysend:7:4000')).toBe('pending');
    expect(openPayments(loggedActivity())).toEqual([]);
    expect(loggedActivity()).toHaveLength(4);
  });
  it('logs a payment or invoice once, keeps it across reads, and reads an invoice as received when the node says paid', () => {
    const inv: Artifact = { id: 'local-1', at: 100, type: 'invoice', invoice: { bolt11: INVOICE, amount_msat: 2000, note: 'lunch', expires_at_ms: Date.now() + 60_000 } };
    const paid: Artifact = { id: 'local-2', at: 200, type: 'payment', receipt: { method: 'invoice', amount_msat: 1000, status: 'settled', paid_at_ms: 200 } };
    logActivity([artifactActivity(inv, A)!, artifactActivity(paid, null)!]);
    logActivity([artifactActivity(inv, A)!]);
    expect(loggedActivity().map((a) => [a.kind, a.label, a.status])).toEqual([['payment', 'Paid an invoice', 'settled'], ['invoice', 'Invoice · lunch', 'waiting']]);
    const open = openInvoices(loggedActivity(), Date.now());
    expect(open).toHaveLength(1);
    updateInvoice(open[0].id, { state: 'paid', amount_msat: 2000 });
    const now = loggedActivity().find((a) => a.kind === 'invoice')!;
    expect(statusWords(now, Date.now())).toBe('Received');
    expect(openInvoices(loggedActivity(), Date.now())).toHaveLength(0);
    // "unknown" never overwrites what is known.
    updateInvoice(now.id, { state: 'unknown', amount_msat: null });
    expect(loggedActivity().find((a) => a.kind === 'invoice')!.status).toBe('paid');
  });
});

describe('the node payment contract', () => {
  it('reads the node’s own names exactly as the host does (shared fixture with act.rs)', () => {
    expect(NODE_PAYMENT_STATUS.length).toBeGreaterThanOrEqual(9);
    for (const c of NODE_PAYMENT_STATUS) expect(invoiceFromNode(c.http, c.body), JSON.stringify(c.body)).toEqual(c.want);
  });
});

// ---- the page, in the shell ---------------------------------------------------

const paired: PairingView = { state: 'paired', scopes: ['read', 'receive'], short_code: 'ABCD-EFGH', code_from_node: true, reason: null, remote: false, bootstrap: null };
const budget = (): BudgetView => ({
  paused: false, waiting_for_owner: false, ceiling_msat: 500_000, max_daily_msat: 100_000_000, spent_msat: 0, unsettled_msat: 0,
  preset: 'careful', presets: [{ id: 'careful', contact_msat: 50_000, room_msat: 100_000, ceiling_msat: 500_000 }],
  rows: [{ target: A, room: false, limit_msat: 50_000, spent_msat: 0 }],
  autopay: { state: 'open', open_until_ms: Date.now() + 86_400_000, ceiling_msat: 500_000, basis: 'node_grant' },
  window_ms: 600_000, node_grant: null,
});
const locked: SpendView = { state: 'locked', basis: null, open_until_ms: null, pending: null, window_ms: 600_000 };
const open = (): SpendView => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 });

type Reply = (args?: Record<string, unknown>) => unknown;
function stubHost(overrides: Record<string, Reply> = {}) {
  const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
  const callbacks = new Map<number, (e: unknown) => void>();
  const REPLIES: Record<string, Reply> = {
    node_status: () => ({ ready: true, node_id: OWN, error: null }),
    trust_acknowledge: () => true,
    pairing_status: () => paired,
    node_overview: () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 2, e2ee_sessions: 2, pending_deliveries: 0,
      lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), capabilities: [] }),
    peers_list: () => [
      { node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null },
      { node_id: B, addr: null, label: 'Jon', connected: true, fingerprint: null },
    ],
    rooms_list: () => [],
    messages_list: (args) => (args!.peer === A
      ? [msg('ma1', 0, A, OWN, 2000, Date.now() - 60_000), msg('ma2', 0, OWN, A, 3000, Date.now() - 50_000)]
      : args!.peer === B ? [msg('mb1', 400, OWN, B, 10_000, Date.now() - 40_000)] : []),
    price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
    payments_overview: () => WALLET,
    fund_state: () => null,
    funding_address: () => ({ address: 'tb1qwalletaddress0000000000000000000000', network: 'signet', note: null }),
    file_price: () => ({ principal_msat: 3000, max_routing_fee_msat: 5000, total_msat: 8000 }),
    spend_status: () => locked,
    budget_status: () => budget(),
    invoice_create: (args) => ({ bolt11: 'lntb25u1walletreceive', amount_msat: args!.amount_msat, note: args!.note || null, expires_at_ms: Date.now() + 3_600_000 }),
    invoice_status: () => nodePayment('Pending'),
    invoice_amount: (args) => ({ amount_msat: 2000, network: 'signet', payee: PAYEE, expires_at_ms: Date.now() + 3_600_000, bolt11: String(args!.bolt11).toLowerCase(), payment_hash: '00'.repeat(32), description: 'coffee' }),
    payment_pay: (args) => ({ method: 'invoice', amount_msat: args!.amount_msat, max_routing_fee_msat: 5000, status: 'settled', paid_at_ms: Date.now() }),
    payment_keysend: (args) => ({ method: 'keysend', amount_msat: args!.amount_msat, max_routing_fee_msat: 5000, status: 'settled', paid_at_ms: Date.now() }),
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
      if (!reply) return Promise.reject(new Error(`unexpected ${cmd}`));
      try { return Promise.resolve(reply(args)); } catch (e) { return Promise.reject(e); }
    },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  return { used: (cmd: string) => calls.filter((c) => c.cmd === cmd) };
}

describe('the Wallet page', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;
  beforeEach(() => {
    resetContactsForTests();
    resetActivityLog();
    setDenom('sats');
    setPetname(A, 'Robin');
    setPetname(B, 'Jon');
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
  const moneyCalls = (host: ReturnType<typeof stubHost>) => [...host.used('payment_pay'), ...host.used('payment_keysend'), ...host.used('message_send')];
  async function openWallet(tab?: string) {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect([...mount.querySelectorAll('button')].some((b) => b.hasAttribute('data-trust-continue'))).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.hasAttribute('data-trust-continue'))!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-profile]')?.disabled).toBe(false));
    click('[data-profile]');
    await vi.waitFor(() => expect($('[data-avatar-menu]')).not.toBeNull());
    click('[data-open-wallet]');
    await vi.waitFor(() => expect($('[data-wallet-page]')).not.toBeNull());
    if (tab) click(`[data-wallet-tab="${tab}"]`);
  }

  describe('Activity rows for payments say what happened, not "Paid", until it settled', () => {
    const WORDS = {
      en: {
        settled: { invoice: 'Paid an invoice', keysend: 'Paid a node directly' },
        unknown: { invoice: 'Invoice payment, result not known yet', keysend: 'Direct payment, result not known yet' },
        failed: { invoice: 'Invoice payment did not go through', keysend: 'Direct payment did not go through' },
        nothing: ' · Nothing was paid',
        paid: /\bPaid\b/,
      },
      da: {
        settled: { invoice: 'Betalte en faktura', keysend: 'Betalte direkte til en node' },
        unknown: { invoice: 'Betaling af faktura, resultatet kendes ikke endnu', keysend: 'Direkte betaling, resultatet kendes ikke endnu' },
        failed: { invoice: 'Betaling af faktura gik ikke igennem', keysend: 'Direkte betaling gik ikke igennem' },
        nothing: ' · Der blev ikke betalt noget',
        paid: /\bBetalte?\b/,
      },
    } as const;
    const STATUSES = ['settled', 'pending', 'inflight', 'failed', undefined] as const;
    const logPayments = () => {
      let at = Date.now() - 60_000;
      for (const method of ['invoice', 'keysend'] as const) {
        for (const status of STATUSES) {
          logActivity([{
            id: `${method}:${status ?? 'none'}`, at: at++, kind: 'payment', direction: 'out', msat: 1_250_000, who: null,
            label: method === 'invoice' ? 'Paid an invoice' : 'Paid a node directly', ...(status ? { status } : {}),
          }]);
        }
      }
    };
    const row = (id: string) => $(`[data-activity-id="${id}"]`)!;
    const title = (id: string) => row(id).querySelector('.wallet-row-title')!.textContent;
    const amount = (id: string) => row(id).querySelector('.wallet-row-amount')!.textContent;

    it.each(['en', 'da'] as const)('%s: title, sign and suffix per status, for an invoice and a direct payment', async (locale) => {
      setLanguagePref(locale);
      const w = WORDS[locale];
      stubHost();
      logPayments();
      await openWallet('activity');
      await vi.waitFor(() => expect(document.querySelectorAll('[data-activity="payment"]')).toHaveLength(10));
      for (const method of ['invoice', 'keysend'] as const) {
        // settled: "Paid …", the amount leaves the wallet (−), no suffix
        expect(title(`${method}:settled`)).toBe(w.settled[method]);
        expect(amount(`${method}:settled`)).toMatch(/^−1\s?250 sats$/);
        // pending, in flight or with no status: not known yet, no sign, no suffix, never "Paid"
        for (const status of ['pending', 'inflight', 'none']) {
          const id = `${method}:${status}`;
          expect(title(id), id).toBe(w.unknown[method]);
          expect(title(id), id).not.toMatch(w.paid);
          expect(amount(id), id).toMatch(/^1\s?250 sats$/);
          expect(row(id).querySelector('[data-activity-nothing-paid]'), id).toBeNull();
        }
        // failed: did not go through, the attempted amount with no sign, then "Nothing was paid"
        const id = `${method}:failed`;
        expect(title(id)).toBe(w.failed[method]);
        expect(title(id)).not.toMatch(w.paid);
        expect(amount(id)).toMatch(new RegExp(`^1\\s?250 sats${w.nothing}$`));
        expect(amount(id)).not.toContain('−');
      }
    });

    it('the Sent total on screen leaves out a failed payment', async () => {
      stubHost();
      logActivity([
        { id: 'keysend:settled', at: Date.now() - 2000, kind: 'payment', direction: 'out', msat: 3_000_000, who: null, label: 'Paid a node directly', status: 'settled' },
        { id: 'keysend:failed', at: Date.now() - 1000, kind: 'payment', direction: 'out', msat: 5_000_000, who: null, label: 'Paid a node directly', status: 'failed' },
      ]);
      await openWallet('activity');
      await vi.waitFor(() => expect(document.querySelectorAll('[data-activity="payment"]')).toHaveLength(2));
      // The stub's own paid message adds 3 000 msat; the failed 5 000 000 is not there.
      expect($('[data-activity-out]')!.getAttribute('data-activity-out')).toBe(String(3_000_000 + 3000));
      expect($('[data-activity-unknown]')).toBeNull();
    });

    const openRow = (pendingId: string | null, status = 'pending') => ({
      id: pendingId ? `p:${pendingId}` : 'p:keysend:1:1250000', at: Date.now() - 1000, kind: 'payment' as const, direction: 'out' as const,
      msat: 1_250_000, who: null, label: 'Paid a node directly', status, ...(pendingId ? { pendingId } : {}),
    });

    it.each(['en', 'da'] as const)('%s: opening the wallet reads a not-known payment; settled → Paid and into Sent, once', async (locale) => {
      setLanguagePref(locale);
      const host = stubHost({ payment_outcome: () => ({ status: 'settled' }) });
      logActivity([openRow('h1')]);
      await openWallet('activity');
      await vi.waitFor(() => expect(title('p:h1')).toBe(WORDS[locale].settled.keysend));
      expect(host.used('payment_outcome').map((c) => c.args)).toEqual([{ pending_id: 'h1' }]);
      expect(amount('p:h1')).toMatch(/^−1\s?250 sats$/);
      // The fixture's own paid messages add a little; the settled payment is in Sent.
      expect(Number($('[data-activity-out]')!.getAttribute('data-activity-out'))).toBeGreaterThanOrEqual(1_250_000);
      expect($('[data-activity-unknown]')).toBeNull();
      expect(document.querySelectorAll('[data-activity="payment"]')).toHaveLength(1);
    });

    it.each(['en', 'da'] as const)('%s: a second attempt at a paid invoice (the book reads unknown) never says "did not go through" or "Nothing was paid"', async (locale) => {
      setLanguagePref(locale);
      const host = stubHost({ payment_outcome: () => ({ status: 'unknown' }) });
      logActivity([{ ...openRow('h2'), label: 'Paid an invoice' }]);
      await openWallet('activity');
      await vi.waitFor(() => expect(host.used('payment_outcome')).toHaveLength(1));
      await Promise.resolve();
      expect(title('p:h2')).toBe(WORDS[locale].unknown.invoice);
      expect(title('p:h2')).not.toBe(WORDS[locale].failed.invoice);
      expect($('[data-activity-id="p:h2"] [data-activity-nothing-paid]')).toBeNull();
      expect($('[data-activity-unknown]')!.getAttribute('data-activity-unknown')).toBe('1250000');
    });

    it('even a "failed" answer from the box leaves the row not known yet: only the send reply says it did not go through', async () => {
      const host = stubHost({ payment_outcome: () => ({ status: 'failed' }) });
      logActivity([openRow('h6')]);
      await openWallet('activity');
      await vi.waitFor(() => expect(host.used('payment_outcome')).toHaveLength(1));
      await Promise.resolve();
      expect(title('p:h6')).toBe(WORDS.en.unknown.keysend);
      expect($('[data-activity-id="p:h6"] [data-activity-nothing-paid]')).toBeNull();
    });

    it('open or unknown leaves the row not known yet; a settled row is never read again; an old row is never read', async () => {
      let answer = 'open';
      const host = stubHost({ payment_outcome: () => ({ status: answer }) });
      logActivity([openRow('h3'), openRow('h4', 'settled'), openRow(null)]);
      await openWallet('activity');
      await vi.waitFor(() => expect(host.used('payment_outcome')).toHaveLength(1));
      expect(host.used('payment_outcome')[0].args).toEqual({ pending_id: 'h3' });
      expect(title('p:h3')).toBe(WORDS.en.unknown.keysend);
      expect(title('p:h4')).toBe(WORDS.en.settled.keysend);
      expect(title('p:keysend:1:1250000')).toBe(WORDS.en.unknown.keysend);
      expect($('[data-activity-unknown]')!.getAttribute('data-activity-unknown')).toBe('2500000');
      answer = 'unknown';
      click('[data-wallet-tab="channels"]');
      click('[data-wallet-tab="activity"]');
      expect(title('p:h3')).toBe(WORDS.en.unknown.keysend);
    });

    it('Check pending result reads the book too, and moves the row', async () => {
      const host = stubHost({
        payment_outcome: () => ({ status: 'settled' }),
        budget_status: () => ({ ...budget(), unsettled_msat: 1_250_000 }),
        spend_reconcile: () => 'Previous action settled. Nothing was dispatched again.',
      });
      // Logged after the wallet opened, so only the check reads it.
      await openWallet('activity');
      logActivity([openRow('h5')]);
      await vi.waitFor(() => expect($('[data-activity-id="p:h5"]')).not.toBeNull());
      expect(host.used('payment_outcome')).toHaveLength(0);
      click('[data-wallet-page] [data-spend-reconcile]');
      await vi.waitFor(() => expect(title('p:h5')).toBe(WORDS.en.settled.keysend));
      expect(host.used('payment_outcome').map((c) => c.args)).toEqual([{ pending_id: 'h5' }]);
    });

    it.each(['en', 'da'] as const)('%s: an open payment shows apart from Sent as "N sats not known yet", rounded up', async (locale) => {
      setLanguagePref(locale);
      stubHost();
      logActivity([
        { id: 'keysend:pending', at: Date.now() - 2000, kind: 'payment', direction: 'out', msat: 1_250_500, who: null, label: 'Paid a node directly', status: 'pending' },
        { id: 'invoice:inflight', at: Date.now() - 1000, kind: 'payment', direction: 'out', msat: 1_000_000, who: null, label: 'Paid an invoice', status: 'inflight' },
      ]);
      await openWallet('activity');
      await vi.waitFor(() => expect(document.querySelectorAll('[data-activity="payment"]')).toHaveLength(2));
      // Only the stub's own paid message is sent.
      expect($('[data-activity-out]')!.getAttribute('data-activity-out')).toBe('3000');
      expect($('[data-activity-unknown]')!.getAttribute('data-activity-unknown')).toBe('2250500');
      // Rounded up; a fraction of a sat says "about", as every rounded amount does.
      expect(text('[data-activity-unknown]').replace(/\s/g, ' ')).toBe(locale === 'en' ? 'about 2 251 sats not known yet' : 'ca. 2 251 sats kendes ikke endnu');
    });

    it.each(['en', 'da'] as const)('%s: whole sats read exactly "N sats not known yet"', async (locale) => {
      setLanguagePref(locale);
      stubHost();
      logActivity([{ id: 'keysend:pending', at: Date.now() - 1000, kind: 'payment', direction: 'out', msat: 1_250_000, who: null, label: 'Paid a node directly', status: 'pending' }]);
      await openWallet('activity');
      await vi.waitFor(() => expect($('[data-activity-unknown]')).not.toBeNull());
      expect(text('[data-activity-unknown]').replace(/\s/g, ' ')).toBe(locale === 'en' ? '1 250 sats not known yet' : '1 250 sats kendes ikke endnu');
    });
  });

  it('opens full screen from the avatar menu: the node total with unknown spendability; Escape closes it', async () => {
    stubHost();
    await openWallet();
    expect(text('[data-avatar-balance]')).toBe('');
    await vi.waitFor(() => expect($('[data-balance-total]')?.getAttribute('data-balance-total')).toBe('480000000'));
    expect(text('[data-balance-total]')).toBe('480\u202f000sats');
    for (const category of ['spendable', 'reserved', 'closing']) {
      expect(text(`[data-balance-${category}] .split-amount`)).toBe('Unknown');
    }
    expect(text('[data-balance-spendable]')).toMatch(/Spendable/);
    expect(text('[data-balance-reserved]')).toMatch(/Reserved.*channel fee reserve/i);
    expect(text('[data-balance-closing]')).toMatch(/Closing\/locked/);
    expect(text('[data-wallet-basis]')).toMatch(/does not report.*separately/);
    expect(text('[data-wallet-online]')).toMatch(/home node must stay online.*no watchtower/i);
    // What is behind the page is out of reach while it is open.
    const inert = (el: Element | null) => !!el && (el.hasAttribute('inert') || (el as HTMLElement & { inert?: boolean }).inert === true);
    expect(inert($('nav.rail'))).toBe(true);
    expect(inert($('section.track'))).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await vi.waitFor(() => expect($('[data-wallet-page]')).toBeNull());
    expect(inert($('nav.rail'))).toBe(false);
    // The node total is not a spendable balance: with no spendable figure, the menu shows no number.
    click('[data-profile]');
    await vi.waitFor(() => expect($('[data-open-wallet]')).not.toBeNull());
    expect($('[data-avatar-balance]')).toBeNull();
  });

  it('the avatar menu shows the Wallet headline’s spendable figure, never the node total', async () => {
    stubHost({ payments_overview: () => ({ ...WALLET, lightning_spendable_sats: 4210 }) });
    await openWallet();
    await vi.waitFor(() => expect($('[data-wallet-spend-now]')?.getAttribute('data-wallet-spend-now')).toBe('4210'));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await vi.waitFor(() => expect($('[data-wallet-page]')).toBeNull());
    click('[data-profile]');
    await vi.waitFor(() => expect(text('[data-avatar-balance]')).toBe('4\u2009210 sats'));
    expect(text('[data-avatar-menu]')).not.toMatch(/480/);
  });

  it('labels custody under the balance only when the node reports it, and marks unknown amounts as unknown', async () => {
    stubHost();
    await openWallet();
    await vi.waitFor(() => expect($('[data-balance-total]')).not.toBeNull());
    // The overview above reports no custody_mode: no label, no guess.
    expect($('[data-wallet-balance] [data-custody]')).toBeNull();
    for (const category of ['spendable', 'reserved', 'closing']) {
      expect($(`[data-balance-${category}] .split-amount`)?.classList.contains('unknown')).toBe(true);
    }
    dispose?.(); mount.remove();
    localStorage.clear(); // a fresh mount shows the trust gate again

    const reported = stubHost({
      node_overview: () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 2, e2ee_sessions: 2, pending_deliveries: 0,
        lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), capabilities: [],
        custody_mode: 'hosted_custody' }),
    });
    void reported;
    await openWallet();
    await vi.waitFor(() => expect($('[data-wallet-balance] [data-custody]')?.textContent).toBe('Hosted custody'));
  });

  it('does not invent reserve or closing amounts from a wallet with active and closing channels', async () => {
    // The public API loses the underlying reserve/closing breakdown. A 25k-sat
    // reserve and 80k-sat closing balance cannot be recovered from this reply.
    // Even the inactive channel might instead be opening or temporarily offline.
    stubHost({ payments_overview: () => ({ ...WALLET, balance_msat: 505_000_000 }) });
    await openWallet();
    await vi.waitFor(() => expect(text('[data-balance-total]')).toBe('505\u202f000sats'));
    expect(text('[data-balance-spendable] .split-amount')).toBe('Unknown');
    expect(text('[data-balance-reserved] .split-amount')).toBe('Unknown');
    expect(text('[data-balance-closing] .split-amount')).toBe('Unknown');
    expect($('[data-balance-onchain]')).toBeNull();
    expect($('[data-balance-onchain-total]')).toBeNull();
    expect($('[data-balance-lightning]')).toBeNull();
  });

  it.each([
    [{ onchain_total_sats: 190804, onchain_spendable_sats: 2004 }, 'Pending on-chain: Unknown'],
    [{ onchain_total_sats: 130_000, onchain_spendable_sats: 90_000, anchor_reserve_sats: 25_000 }, 'Pending on-chain: Unknown'],
    [{ onchain_total_sats: 130_000, onchain_spendable_sats: 90_000, anchor_reserve_sats: 25_000, onchain_pending_sats: null }, 'Pending on-chain: Unknown'],
    [{ onchain_total_sats: 130_000, onchain_spendable_sats: 90_000, anchor_reserve_sats: 25_000, onchain_pending_sats: 15_000 }, '15\u202f000 sats pending'],
    [{ onchain_pending_sats: 188800 }, '188\u202f800 sats pending'],
    [{ onchain_pending_sats: 0, onchain_total_sats: 190804, onchain_spendable_sats: 2004 }, '0 sats pending'],
    [{ onchain_total_sats: 190804 }, 'Pending on-chain: Unknown'],
    [{ onchain_spendable_sats: 2004 }, 'Pending on-chain: Unknown'],
    [{ onchain_total_sats: 1000, onchain_spendable_sats: 2004 }, 'Pending on-chain: Unknown'],
    [{}, 'Pending on-chain: Unknown'],
  ])('keeps pending funds separate from the headline: %j', async (fields, pending) => {
    stubHost({ payments_overview: () => ({ ...WALLET, balance_msat: 2004000, ...fields }) });
    await openWallet();
    await vi.waitFor(() => expect(text('[data-balance-total]')).toBe('2\u202f004sats'));
    expect(text('[data-balance-pending]')).toBe(pending);
    if ('onchain_pending_sats' in fields) expect(text('[data-wallet-basis]')).not.toContain('one total');
    expect($('[data-balance-pending]')?.closest('[data-wallet-balance]')).not.toBeNull();
  });

  it('names a channel only from an unambiguous node-reported LN mapping', async () => {
    stubHost({ peers_list: () => [{ node_id: A, connected: true, label: null, addr: null, fingerprint: null, ln_pubkey: WALLET.channels[0].peer_pubkey.toUpperCase() }] });
    setPetname(A, 'Robin');
    await openWallet();
    $<HTMLButtonElement>('[data-wallet-tab="channels"]')!.click();
    await vi.waitFor(() => expect(text('[data-channel="c1"] .channel-peer')).toBe('Robin'));
    expect(text('[data-channel="c2"] .channel-peer')).toContain('New contact');
  });

  it('keeps the honest channel fallback when two contacts claim the same LN key', async () => {
    stubHost({ peers_list: () => [A, B].map((node_id) => ({ node_id, connected: true, label: null, addr: null, fingerprint: null, ln_pubkey: WALLET.channels[0].peer_pubkey })) });
    setPetname(A, 'Robin'); setPetname(B, 'Kim');
    await openWallet();
    $<HTMLButtonElement>('[data-wallet-tab="channels"]')!.click();
    expect(text('[data-channel="c1"] .channel-peer')).toContain('New contact');
  });

  it('shows independent node categories with overlap and routing limits, without a derived total', async () => {
    const host = stubHost({ payments_overview: () => ({ ...WALLET,
      lightning_spendable_sats: 210_000, onchain_spendable_sats: 90_000,
      onchain_total_sats: 130_000, anchor_reserve_sats: 25_000,
      closing_sats: 80_000, contested_sats: 7_000,
    }) });
    await openWallet();
    await vi.waitFor(() => expect(text('[data-balance-lightning] .split-amount')).toBe('210\u202f000 sats'));
    expect(text('[data-balance-onchain] .split-amount')).toBe('90\u202f000 sats');
    expect(text('[data-balance-onchain-total] .split-name')).toBe('On-chain total');
    expect(text('[data-balance-onchain-total] .split-amount')).toBe('130\u202f000 sats');
    expect(text('[data-balance-reserved] .split-amount')).toBe('25\u202f000 sats');
    expect(text('[data-balance-pending]')).toBe('Pending on-chain: Unknown');
    expect($('[data-balance-pending]')?.getAttribute('data-balance-pending')).toBe('unknown');
    expect(text('[data-balance-closing] .split-amount')).toBe('80\u202f000 sats');
    expect(text('[data-balance-contested] .split-amount')).toBe('7\u202f000 sats');
    expect(text('[data-balance-lightning]')).toMatch(/outbound capacity.*not.*guarantee.*routing fees.*per-HTLC limits.*remote liquidity/i);
    expect(text('[data-balance-contested]')).toMatch(/conditional.*not guaranteed/i);
    expect(text('[data-wallet-basis]')).toMatch(/overlap.*do not add up/i);
    expect(text('[data-wallet-basis]')).toMatch(/closing.*before sweep fees.*already.*on-chain/i);
    expect(text('[data-balance-reserved]')).toMatch(/included in.*on-chain total/i);
    expect(text('[data-wallet-balance]')).toContain('Total from your box');
    expect(text('[data-balance-total]')).toBe('480\u202f000sats');
    // These deliberately non-reconciling amounts must never become a second total.
    expect(text('[data-wallet-balance]')).not.toMatch(/387\u202f000|412\u202f000|452\u202f000/);
    expect(mount.querySelectorAll('.wallet-hero .split-amount')).toHaveLength(6);
    expect(moneyCalls(host)).toHaveLength(0);
  });

  it('shows known zeros and hides zero contested claims', async () => {
    stubHost({ payments_overview: () => ({ ...WALLET,
      lightning_spendable_sats: 0, onchain_spendable_sats: 0, onchain_total_sats: 0,
      anchor_reserve_sats: 0, closing_sats: 0, contested_sats: 0,
    }) });
    await openWallet();
    await vi.waitFor(() => expect(text('[data-balance-lightning] .split-amount')).toBe('0 sats'));
    for (const category of ['onchain', 'onchain-total', 'reserved', 'closing']) {
      expect(text(`[data-balance-${category}] .split-amount`)).toBe('0 sats');
    }
    expect($('[data-balance-contested]')).toBeNull();
    expect(text('[data-balance-total]')).toBe('480\u202f000sats');
  });

  it.each([
    { closing_sats: 42 },
    { onchain_total_sats: 42 },
  ])('keeps missing categories unknown with a partial breakdown %j', async (fields) => {
    stubHost({ payments_overview: () => ({ ...WALLET, ...fields }) });
    await openWallet();
    await vi.waitFor(() => expect(text('[data-balance-lightning] .split-amount')).toBe('Unknown'));
    expect(text('[data-balance-onchain] .split-amount')).toBe('Unknown');
    expect(text('[data-balance-onchain-total] .split-amount')).toBe('onchain_total_sats' in fields ? '42 sats' : 'Unknown');
    expect(text('[data-balance-reserved] .split-amount')).toBe('Unknown');
    expect(text('[data-balance-closing] .split-amount')).toBe('closing_sats' in fields ? '42 sats' : 'Unknown');
    expect($('[data-balance-contested]')).toBeNull();
    expect(text('[data-wallet-basis]')).toMatch(/overlap/);
    // Unreported categories are marked unknown; reported ones are not.
    const unknown = (sel: string) => $(`${sel} .split-amount`)!.classList.contains('unknown');
    expect(unknown('[data-balance-lightning]')).toBe(true);
    expect(unknown('[data-balance-onchain]')).toBe(true);
    expect(unknown('[data-balance-reserved]')).toBe(true);
    expect(unknown('[data-balance-closing]')).toBe(!('closing_sats' in fields));
    expect(unknown('[data-balance-onchain-total]')).toBe(!('onchain_total_sats' in fields));
  });

  it.each([undefined, null])('preserves the entire old-node view for absent categories (%s)', async (missing) => {
    stubHost({ payments_overview: () => ({ ...WALLET,
      lightning_spendable_sats: missing, onchain_spendable_sats: missing, onchain_total_sats: missing,
      anchor_reserve_sats: missing, closing_sats: missing, contested_sats: missing,
    }) });
    await openWallet();
    await vi.waitFor(() => expect(text('[data-balance-total]')).toBe('480\u202f000sats'));
    expect([...mount.querySelectorAll('.wallet-hero .split-name')].map((el) => el.textContent))
      .toEqual(['Spendable', 'Reserved (channel fee reserve)', 'Closing/locked']);
    expect([...mount.querySelectorAll('.wallet-hero .split-amount')].map((el) => el.textContent))
      .toEqual(['Unknown', 'Unknown', 'Unknown']);
    expect(text('[data-wallet-basis]').trim()).toBe('Your node reports one total, but does not report these amounts separately. The total is not a spendable balance.');
    expect($('[data-balance-contested]')).toBeNull();
  });

  it.each([
    [undefined, '300\u2009000 sats'], [null, '300\u2009000 sats'], [210_000, '210\u2009000 sats'], [0, '0 sats'],
  ])('side panel uses outbound capacity and prefers a reported spendable value (%s)', async (reported, expected) => {
    stubHost({ payments_overview: () => ({ ...WALLET, lightning_spendable_sats: reported }) });
    await openWallet();
    click('[data-wallet-close]');
    click('[data-tab="wallet"]');
    await vi.waitFor(() => expect(text('[data-panel="wallet"] dl.facts dd')).toBe(expected));
    expect(text('[data-panel="wallet"] dl.facts dt')).toBe('Lightning outbound capacity');
    expect(text('[data-panel="wallet"]')).not.toMatch(/ready to send/);
  });

  it('follows the BTC setting', async () => {
    stubHost();
    setDenom('btc');
    await openWallet();
    await vi.waitFor(() => expect(text('[data-balance-total]')).toBe('0.0048BTC'));
    expect(text('[data-balance-reserved] .split-amount')).toBe('Unknown');
  });

  it.each(['receive', 'send'] as const)('protects %s drafts on unit and language changes', async tab => {
    const host = stubHost();
    await openWallet(tab);
    setLanguagePref('da');
    const input = `[data-${tab}-amount]`;
    const button = tab === 'receive' ? '[data-receive-create]' : '[data-send-review]';
    if (tab === 'send') type('[data-send-to]', PAYEE);
    for (const change of ['unit', 'language']) {
      setDenom('sats'); setLanguagePref('da');
      type(input, '1.000');
      if (change === 'unit') setDenom('btc'); else setLanguagePref('en');
      expect($<HTMLInputElement>(input)!.value).toBe('');
      expect($('[data-amount-cleared]')).not.toBeNull();
      expect($<HTMLButtonElement>(button)!.disabled).toBe(true);
      click(button);
    }
    expect(host.used('invoice_create')).toHaveLength(0);
    expect(moneyCalls(host)).toHaveLength(0);
    setDenom('sats');
    type(input, '1500');
    setDenom('btc');
    expect($<HTMLInputElement>(input)!.value).toBe('0.000015');
    setDenom('sats');
    expect($<HTMLInputElement>(input)!.value).toBe('1500');
  });

  it('Channels: each peer, size, what you can send and receive, and its state in plain words', async () => {
    stubHost();
    await openWallet('channels');
    await vi.waitFor(() => expect($('[data-channel="c1"]')).not.toBeNull());
    expect(text('[data-channels-summary]')).toMatch(/1 of 2 open.*You can send 300\u202f000 sats.*receive 190\u202f000 sats/);
    expect($('[data-channel="c1"]')!.getAttribute('data-channel-state')).toBe('open');
    expect($('[data-channel="c1"] [data-channel-capacity]')!.getAttribute('data-channel-capacity')).toBe('500000000');
    expect(text('[data-channel="c1"] [data-channel-words]')).toMatch(/send up to 300\u202f000 sats and receive up to 190\u202f000 sats/);
    expect(text('[data-channel="c2"] [data-channel-pill]')).toBe('Not usable now');
    expect(text('[data-channel="c2"] [data-channel-words]')).toMatch(/stays yours/);
  });

  it('a receive invoice never shows more than it asks for: 1.5 sats reads about 1, with the exact amount one tap away', async () => {
    setLanguagePref('en');
    const host = stubHost();
    await openWallet('receive');
    await vi.waitFor(() => expect($('[data-receive-create]')).not.toBeNull());
    type('[data-receive-amount]', '1.5');
    click('[data-receive-create]');
    await vi.waitFor(() => expect($('[data-receive-invoice]')).not.toBeNull());
    const asked = (host.used('invoice_create')[0].args as { amount_msat: number }).amount_msat;
    expect(asked).toBe(1500);
    const shown = text('[data-receive-invoice] .wallet-request-amount');
    expect(shown).not.toMatch(/about 2/);
    expect(shown).toMatch(/about 1 sat/);
    expect($('[data-receive-invoice] [data-exact-amount-value]')?.textContent).toMatch(/1\.5/);
  });

  it.each(['en', 'da'] as const)('Receive over Lightning (%s): an amount makes an invoice with a QR; it reads as received once the node says paid; nothing is paid', async locale => {
    setLanguagePref(locale);
    let paid = false;
    const host = stubHost({ invoice_status: () => nodePayment(paid ? 'Settled' : 'Pending', 2_500_000) });
    await openWallet('receive');
    await vi.waitFor(() => expect($('[data-receive-create]')).not.toBeNull());
    expect($<HTMLButtonElement>('[data-receive-create]')!.disabled).toBe(true);
    expect(text('[data-receive-hint]')).toContain(locale === 'da' ? 'beløb til en Lightning-faktura' : 'needs an amount for a Lightning invoice');
    type('[data-receive-amount]', '1.250');
    expect($<HTMLButtonElement>('[data-receive-create]')!.disabled).toBe(locale === 'da');
    if (locale === 'da') expect(text('[data-wallet-receive]')).toContain('Brug mellemrum: 1 000');
    type('[data-receive-amount]', '2500');
    type('[data-receive-memo]', 'lunch');
    click('[data-receive-create]');
    await vi.waitFor(() => expect($('[data-receive-invoice]')).not.toBeNull());
    expect(host.used('invoice_create')[0].args).toMatchObject({ amount_msat: 2_500_000, note: 'lunch' });
    expect($('[data-receive-invoice] [data-wallet-qr]')).not.toBeNull();
    expect(text('[data-receive-invoice] [data-bolt11]')).toBe('lntb25u1walletreceive');
    await vi.waitFor(() => expect(text('[data-receive-state]')).toBe(locale === 'da' ? 'Venter på betaling' : 'Waiting to be paid'));
    expect($('[data-wallet-settled]')).toBeNull();
    expect($('[data-receive-state]')!.classList.contains('ok')).toBe(false);
    const logged = loggedActivity();
    resetActivityLog();
    expect(text('[data-receive-state]')).toBe(locale === 'da' ? 'Venter på betaling' : 'Waiting to be paid');
    logActivity(logged);
    paid = true;
    await vi.waitFor(() => expect(text('[data-receive-state]')).toBe(locale === 'da' ? 'Modtaget' : 'Received'), { timeout: 6000 });
    expect($('[data-receive-state]')!.classList.contains('ok')).toBe(true);
    expect(text('[data-wallet-settled]')).toContain('2\u202f500 sats');
    expect($('[data-receive-invoice] [data-wallet-qr]')).toBeNull();
    expect(host.used('invoice_status').every((c) => c.args!.bolt11 === 'lntb25u1walletreceive')).toBe(true);
    expect(moneyCalls(host)).toHaveLength(0);
    click('[data-wallet-tab="activity"]');
    await vi.waitFor(() => expect($('[data-activity="invoice"]')).not.toBeNull());
    expect(text('[data-activity="invoice"]')).toMatch(locale === 'da' ? /Faktura · lunch.*Modtaget.*\+2\u202f500 sats/ : /Invoice · lunch.*Received.*\+2\u202f500 sats/);
  }, 10_000);

  it.each([1500, null])('Receive shows only the node-reported settled amount: %s', async reported => {
    stubHost({ invoice_status: () => ({ state: 'paid', amount_msat: reported }) });
    await openWallet('receive');
    type('[data-receive-amount]', '2');
    click('[data-receive-create]');
    await vi.waitFor(() => expect($('[data-wallet-settled]')).not.toBeNull());
    // The node's settled amount (1.5 sats: about 1, exactly 1.5 under Details), never the 2 sats requested.
    expect(text('[data-wallet-settled]')).toContain(reported === null ? 'Amount unknown' : 'about 1 sat');
    expect(text('[data-wallet-settled]')).not.toContain('2 sats');
    expect($('[data-wallet-settled] [data-settled-exact]')?.textContent ?? null).toBe(reported === null ? null : 'Detailsexactly 1.5 sats');
    expect($('[data-receive-invoice] [data-wallet-qr]')).toBeNull();
  });

  it.each([['en', 'No channels yet'], ['da', 'Ingen kanaler endnu']] as const)('Receive over Lightning: a box with no channel says so and makes no invoice nobody could pay (%s)', async (locale, words) => {
    setLanguagePref(locale);
    const host = stubHost({ payments_overview: () => ({ ...WALLET, channels: [] }) });
    await openWallet('receive');
    await vi.waitFor(() => expect($('[data-receive-no-channel]')).not.toBeNull());
    expect(text('[data-receive-no-channel]')).toContain(words);
    expect($('[data-receive-hint]')).toBeNull();
    type('[data-receive-amount]', '2500');
    expect($<HTMLButtonElement>('[data-receive-create]')!.disabled).toBe(true);
    // Enter in the form reaches the handler without the button.
    $<HTMLFormElement>('[data-wallet-receive] form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 20));
    expect(host.used('invoice_create')).toHaveLength(0);
    // The address still works: a deposit needs no channel.
    click('[data-receive-how="onchain"]');
    await vi.waitFor(() => expect($('[data-receive-address]')).not.toBeNull());
  });

  it('Receive over Lightning: an invoice the node reports Expired reads as not paid', async () => {
    const host = stubHost({ invoice_status: () => nodePayment('Expired', 2_500_000) });
    await openWallet('receive');
    await vi.waitFor(() => expect($('[data-receive-create]')).not.toBeNull());
    type('[data-receive-amount]', '2500');
    click('[data-receive-create]');
    await vi.waitFor(() => expect(text('[data-receive-state]')).toBe('Not paid'));
    expect(moneyCalls(host)).toHaveLength(0);
  });

  it('Receive: an invoice that could not be read says so on that invoice only, not on another that was read', async () => {
    let n = 0;
    const host = stubHost({
      invoice_create: (args) => ({ bolt11: `lntb25u1walletreceive${++n}`, amount_msat: args!.amount_msat, note: null, expires_at_ms: Date.now() + 3_600_000 }),
      invoice_status: (args) => {
        if (args!.bolt11 === 'lntb25u1walletreceive1') throw { code: 'node', message: 'Your node did not answer.' };
        return nodePayment('Pending', 2_500_000);
      },
    });
    await openWallet('receive');
    await vi.waitFor(() => expect($('[data-receive-create]')).not.toBeNull());
    type('[data-receive-amount]', '2500');
    click('[data-receive-create]');
    await vi.waitFor(() => expect(text('[data-bolt11]')).toBe('lntb25u1walletreceive1'));
    await vi.waitFor(() => expect($('[data-receive-unread]')).not.toBeNull(), { timeout: 6000 });
    expect(text('[data-receive-unread]')).toMatch(/could not be checked/);
    expect(text('[data-receive-state]')).toBe('Waiting to be paid');
    click('[data-receive-new]');
    type('[data-receive-amount]', '2500');
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-receive-create]')?.disabled).toBe(false));
    click('[data-receive-create]');
    await vi.waitFor(() => expect(text('[data-bolt11]')).toBe('lntb25u1walletreceive2'));
    // A sweep reads both, the first (failing) before the second: wait until the second was read.
    const reads = (bolt11: string) => host.used('invoice_status').filter((c) => c.args!.bolt11 === bolt11).length;
    await vi.waitFor(() => expect(reads('lntb25u1walletreceive2')).toBeGreaterThan(0), { timeout: 6000 });
    await new Promise((r) => setTimeout(r, 20));
    expect(reads('lntb25u1walletreceive1')).toBeGreaterThanOrEqual(reads('lntb25u1walletreceive2'));
    expect($('[data-receive-unread]')).toBeNull();
    expect(text('[data-receive-state]')).toBe('Waiting to be paid');
    expect(moneyCalls(host)).toHaveLength(0);
  }, 20_000);

  it('Receive: an invoice the node cannot place reads as unknown, never as paid or as waiting to be paid', async () => {
    const host = stubHost({ invoice_status: () => invoiceFromNode(200, { payment_hash: '00'.repeat(32), status: 'Mystery', amount_msat: 2_500_000, direction: 'Incoming' }) });
    await openWallet('receive');
    await vi.waitFor(() => expect($('[data-receive-create]')).not.toBeNull());
    type('[data-receive-amount]', '2500');
    click('[data-receive-create]');
    await vi.waitFor(() => expect(text('[data-receive-state]')).toBe('Unknown'), { timeout: 6000 });
    expect(text('[data-receive-unknown]')).toMatch(/could not say whether this was paid/);
    expect($('[data-receive-unread]')).toBeNull();
    expect(text('[data-receive-invoice]')).not.toMatch(/Waiting to be paid|Received|Not paid/);
    // It stays open: the log is not changed, so a later read can still settle it.
    expect(loggedActivity().find((a) => a.bolt11 === 'lntb25u1walletreceive')?.status).toBe('waiting');
    // The activity row says the same.
    click('[data-wallet-tab="activity"]');
    await vi.waitFor(() => expect($('[data-activity="invoice"]')).not.toBeNull());
    expect(text('[data-activity="invoice"]')).toMatch(/Unknown/);
    expect(text('[data-activity="invoice"]')).not.toMatch(/Waiting to be paid|Received|Not paid/);
    expect(moneyCalls(host)).toHaveLength(0);
  }, 20_000);

  it('Receive on-chain: a failed address read offers a retry that reads it again', async () => {
    let n = 0;
    const host = stubHost({
      funding_address: () => {
        n += 1;
        if (n === 1) throw { code: 'node', message: 'Your node did not answer.' };
        return { address: 'tb1qwalletaddress0000000000000000000000', network: 'signet', note: null };
      },
    });
    await openWallet('receive');
    click('[data-receive-how="onchain"]');
    await vi.waitFor(() => expect($('[data-receive-error] [data-soft-reconnect]')).not.toBeNull());
    expect($('[data-receive-address]')).toBeNull();
    expect(host.used('funding_address')).toHaveLength(1);
    click('[data-receive-error] [data-soft-reconnect]');
    await vi.waitFor(() => expect(text('[data-receive-address] .address')).toBe('tb1qwalletaddress0000000000000000000000'));
    expect(host.used('funding_address')).toHaveLength(2);
    expect($('[data-receive-error]')).toBeNull();
    expect(moneyCalls(host)).toHaveLength(0);
  });

  it('Receive on-chain: the node’s address with a QR; the amount is optional and whole sats', async () => {
    const host = stubHost();
    await openWallet('receive');
    click('[data-receive-how="onchain"]');
    await vi.waitFor(() => expect($('[data-receive-address]')).not.toBeNull());
    expect(host.used('funding_address')).toHaveLength(1);
    expect($('[data-receive-address] [data-wallet-qr]')).not.toBeNull();
    expect(text('[data-receive-address] .address')).toBe('tb1qwalletaddress0000000000000000000000');
    expect(text('[data-receive-note]')).toMatch(/Amount is optional/);
    type('[data-receive-amount]', '1.5');
    await vi.waitFor(() => expect($('[data-receive-whole]')).not.toBeNull());
    expect($('[data-receive-address] [data-wallet-qr]')).toBeNull();
    type('[data-receive-amount]', '1500');
    await vi.waitFor(() => expect($('[data-receive-address] [data-wallet-qr]')).not.toBeNull());
    expect(moneyCalls(host)).toHaveLength(0);
  });

  it('Send needs the ten-minute window: the button is the one tap that asks for it, and it pays nothing', async () => {
    const pending: SpendView = { ...locked, state: 'pending', pending: { owner_action: 'konsensus approve ABCD', expires_at_ms: Date.now() + 300_000 } } as SpendView;
    const host = stubHost({ spend_request: () => pending });
    await openWallet('send');
    await vi.waitFor(() => expect($('[data-send-amount]')).not.toBeNull());
    expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(true);
    type('[data-send-amount]', '2');
    type('[data-send-to]', INVOICE);
    await vi.waitFor(() => expect($('[data-send-invoice]')).not.toBeNull());
    expect(text('[data-send-window]')).toMatch(/ten-minute approval/);
    expect(text('[data-send-review]')).toBe('Approve spending');
    click('[data-send-review]');
    await vi.waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    await vi.waitFor(() => expect(text('[data-send-review]')).toBe('Waiting for approval'));
    expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(true);
    expect(text('[data-wallet-send] [data-owner-action]')).toBe('konsensus approve ABCD');
    expect($('[data-wallet-review]')).toBeNull();
    expect(moneyCalls(host)).toHaveLength(0);
  });

  it('on a test box the review itself carries the test-money mark, beside its amounts', async () => {
    stubHost({
      spend_status: () => open(),
      node_overview: () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 2, e2ee_sessions: 2, pending_deliveries: 0,
        lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), capabilities: [], network: 'signet' }),
    });
    await openWallet('send');
    await vi.waitFor(() => expect($('[data-send-amount]')).not.toBeNull());
    type('[data-send-amount]', '2');
    type('[data-send-to]', INVOICE);
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(false));
    click('[data-send-review]');
    await vi.waitFor(() => expect($('[data-wallet-review]')).not.toBeNull());
    expect(text('[data-wallet-review] [data-test-money]')).toBe('Test money');
  });

  it('Send an invoice, amount first: the host reads the invoice, a mismatch blocks, the one review pays once at its all-in cap', async () => {
    const host = stubHost({ spend_status: () => open() });
    await openWallet('send');
    await vi.waitFor(() => expect($('[data-send-amount]')).not.toBeNull());
    type('[data-send-amount]', '3');
    type('[data-send-to]', INVOICE);
    await vi.waitFor(() => expect($('[data-send-mismatch]')).not.toBeNull());
    expect(host.used('invoice_amount')[0].args).toEqual({ bolt11: INVOICE });
    expect(text('[data-send-mismatch]')).toMatch(/asks for 2 sats, not the amount above/);
    await vi.waitFor(() => expect($('[data-wallet-send] [data-cost-msat]')).not.toBeNull());
    expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(true);
    click('[data-send-use-invoice]');
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(false));
    expect($('[data-wallet-send] [data-cost-msat]')!.getAttribute('data-cost-msat')).toBe('7000');
    click('[data-send-review]');
    await vi.waitFor(() => expect($('[data-wallet-review]')).not.toBeNull());
    expect($('[data-wallet-review]')!.getAttribute('data-review-max-msat')).toBe('7000');
    // The same short key as the chat's review and the Touch ID text (the host's rule).
    expect(text('[data-review-payee]')).toBe('The app can’t tell who this bill is from. It pays 025a5a5a…5a5a.');
    // Everything the chat's review says: their own words, the test-money mark, and that it can't be taken back.
    expect(text('[data-wallet-review] [data-review-description]')).toMatch(/coffee/);
    expect(text('[data-wallet-review] [data-review-no-take-back]')).toBe('Once sent, it can’t be taken back.');
    expect(moneyCalls(host)).toHaveLength(0);
    // Back withdraws it; a fresh review is needed.
    click('[data-review-back]');
    await vi.waitFor(() => expect($('[data-wallet-review]')).toBeNull());
    click('[data-send-review]');
    await vi.waitFor(() => expect($('[data-wallet-confirm]')).not.toBeNull());
    click('[data-wallet-confirm]');
    expect($('[data-wallet-confirm]')).toBeNull();
    await vi.waitFor(() => expect($('[data-send-result="ok"]')).not.toBeNull());
    expect(host.used('payment_pay').map((c) => c.args)).toEqual([{ bolt11: INVOICE, amount_msat: 2000, max_msat: 7000 }]);
    expect(text('[data-send-result]')).toMatch(/Paid 2 sats/);
    expect(text('[data-send-result]')).toContain('Network fee: amount unknown');
    expect(text('[data-wallet-settled]')).toContain('2 sats');
    expect(text('[data-wallet-settled]')).not.toContain('7 sats');
    click('[data-wallet-tab="activity"]');
    await vi.waitFor(() => expect($('[data-activity="payment"]')).not.toBeNull());
    expect(text('[data-activity="payment"]')).toMatch(/Paid an invoice.*Paid.*−2 sats/);
  });

  it('a payment not known yet shows a still, muted mark; only a settled one keeps the bright payment mark', async () => {
    stubHost();
    const row = (id: string, status: string | undefined) => ({ id, at: Date.now() - 1000, kind: 'payment' as const, direction: 'out' as const,
      msat: 1000, who: null, label: 'Paid a node directly', ...(status ? { status } : {}) });
    logActivity([row('p:settled', 'settled'), row('p:pending', 'pending'), row('p:inflight', 'inflight'), row('p:failed', 'failed'), row('p:none', undefined)]);
    await openWallet('activity');
    await vi.waitFor(() => expect($('[data-activity-id="p:settled"]')).not.toBeNull());
    const icon = (id: string) => $(`[data-activity-id="${id}"] .wallet-icon`)!;
    for (const id of ['p:pending', 'p:inflight', 'p:none']) {
      expect(icon(id).hasAttribute('data-activity-open-mark'), id).toBe(true);
      expect(icon(id).className, id).toBe('wallet-icon open');
      expect(icon(id).textContent, id).toBe('◷');
    }
    for (const id of ['p:settled', 'p:failed']) {
      expect(icon(id).hasAttribute('data-activity-open-mark'), id).toBe(false);
      expect(icon(id).textContent, id).toBe('⚡');
    }
    // Never a spinner on a row: a result not known yet may stay that way.
    expect(mount.querySelector('[data-activity="payment"] .spinner, [data-activity="payment"] [role="progressbar"]')).toBeNull();
  });

  it('the not-known mark never animates, whatever the motion setting', () => {
    const css = readFileSync(join(__dirname, '../src/styles.css'), 'utf8');
    const rule = css.match(/\.wallet-icon\.open\s*\{([^}]*)\}/);
    expect(rule?.[1]).toMatch(/animation:\s*none/);
    expect(rule?.[1]).not.toMatch(/var\(--accent\)|var\(--ember\)/);
  });

  it('Send to a node id pays directly (keysend) through the same review; an on-chain address is not sent from here', async () => {
    const host = stubHost({ spend_status: () => open() });
    await openWallet('send');
    await vi.waitFor(() => expect($('[data-send-amount]')).not.toBeNull());
    type('[data-send-amount]', '1');
    type('[data-send-to]', 'tb1qsampledata0notarealaddress0donotsend');
    await vi.waitFor(() => expect(text('[data-send-hint]')).toMatch(/on-chain is an owner action at your node/));
    expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(true);
    type('[data-send-to]', PAYEE);
    type('[data-send-memo]', 'thanks');
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(false));
    click('[data-send-review]');
    await vi.waitFor(() => expect($('[data-wallet-confirm]')).not.toBeNull());
    click('[data-wallet-confirm]');
    await vi.waitFor(() => expect(host.used('payment_keysend')).toHaveLength(1));
    expect(host.used('payment_keysend')[0].args).toEqual({ dest_pubkey: PAYEE, amount_msat: 1000, memo: 'thanks', max_msat: 6000 });
    expect(host.used('payment_pay')).toHaveLength(0);
  });

  it('a payment the box cannot make is said before Review, and Review stays off', async () => {
    const host = stubHost({ spend_status: () => open(), payments_overview: () => ({ ...WALLET, lightning_spendable_sats: 5 }) });
    await openWallet('send');
    await vi.waitFor(() => expect($('[data-send-amount]')).not.toBeNull());
    type('[data-send-amount]', '1');
    type('[data-send-to]', PAYEE);
    await vi.waitFor(() => expect(text('[data-send-precheck]')).toBe('Your box can send at most 5 sats now.'));
    expect($('[data-send-precheck]')!.getAttribute('data-send-precheck')).toBe('spendable');
    expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(true);
    click('[data-send-review]');
    expect($('[data-wallet-review]')).toBeNull();
    expect(moneyCalls(host)).toHaveLength(0);
  });

  it('a payment above the signed per-payment limit is said before Review, never after Confirm', async () => {
    const grant = { expires_at_ms: Date.now() + 86_400_000, budget_msat: 17_500_000, remaining_msat: 17_500_000, per_call_max_msat: 700_000 };
    const host = stubHost({ spend_status: () => open(), budget_status: () => ({ ...budget(), ceiling_msat: 25_000_000, node_grant: grant }) });
    await openWallet('send');
    await vi.waitFor(() => expect($('[data-send-amount]')).not.toBeNull());
    type('[data-send-amount]', '5000');
    type('[data-send-to]', PAYEE);
    await vi.waitFor(() => expect(text('[data-send-precheck]')).toBe('One payment can be at most 700 sats.'));
    expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(true);
    // Within the limit, Review and Confirm work as before.
    type('[data-send-amount]', '600');
    await vi.waitFor(() => expect($('[data-send-precheck]')).toBeNull());
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(false));
    click('[data-send-review]');
    await vi.waitFor(() => expect($('[data-wallet-confirm]')).not.toBeNull());
    expect($<HTMLButtonElement>('[data-wallet-confirm]')!.disabled).toBe(false);
    expect(moneyCalls(host)).toHaveLength(0);
  });

  it('a failed payment says why, and nothing else is tried', async () => {
    const host = stubHost({
      spend_status: () => open(),
      payment_pay: () => { throw { code: 'ceiling_exhausted', message: 'Today’s all-in limit is used up. Nothing was paid.' }; },
    });
    await openWallet('send');
    await vi.waitFor(() => expect($('[data-send-to]')).not.toBeNull());
    type('[data-send-to]', INVOICE);
    // An empty amount takes the invoice's.
    await vi.waitFor(() => expect($<HTMLInputElement>('[data-send-amount]')!.value).toBe('2'));
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(false));
    click('[data-send-review]');
    await vi.waitFor(() => expect($('[data-wallet-confirm]')).not.toBeNull());
    click('[data-wallet-confirm]');
    await vi.waitFor(() => expect($('[data-send-result="failed"]')).not.toBeNull());
    expect(text('[data-send-result]')).toMatch(/limit is used up/);
    expect(host.used('payment_pay')).toHaveLength(1);
  });

  it.each([
    ['an unknown error', { payment_pay: () => { throw { code: 'node', message: 'x' }; } }],
    ['a pending receipt', { payment_pay: () => ({ method: 'invoice', amount_msat: 2000, status: 'pending', paid_at_ms: Date.now() }) }],
  ] as const)('after %s, the next payment waits with the reason, and Confirm pays nothing', async (_n, reply) => {
    const host = stubHost({ spend_status: () => open(), ...reply });
    await openWallet('send');
    await vi.waitFor(() => expect($('[data-send-to]')).not.toBeNull());
    type('[data-send-to]', INVOICE);
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(false));
    click('[data-send-review]');
    await vi.waitFor(() => expect($('[data-wallet-confirm]')).not.toBeNull());
    click('[data-wallet-confirm]');
    await vi.waitFor(() => expect(host.used('payment_pay')).toHaveLength(1));
    await vi.waitFor(() => expect(text('[data-send-hold]')).toBe('The last payment’s result is not known yet. Check pending result before you pay again.'));
    type('[data-send-to]', INVOICE);
    await new Promise((r) => setTimeout(r, 50));
    expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(true);
    expect($('[data-wallet-confirm]')).toBeNull();
    expect(host.used('payment_pay')).toHaveLength(1);
    // The way out is on this page, even with nothing counted as unsettled.
    expect($('[data-spend-reconcile]')).not.toBeNull();
  });

  it('a proven refusal does not hold the next payment', async () => {
    stubHost({ spend_status: () => open(), payment_pay: () => { throw { code: 'ceiling_exhausted', message: 'Nothing was paid.' }; } });
    await openWallet('send');
    await vi.waitFor(() => expect($('[data-send-to]')).not.toBeNull());
    type('[data-send-to]', INVOICE);
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(false));
    click('[data-send-review]');
    await vi.waitFor(() => expect($('[data-wallet-confirm]')).not.toBeNull());
    click('[data-wallet-confirm]');
    await vi.waitFor(() => expect($('[data-send-result="failed"]')).not.toBeNull());
    expect($('[data-send-hold]')).toBeNull();
  });

  it.each(['pending', 'inflight', 'failed'] as const)('does not celebrate a %s receipt', async status => {
    stubHost({ spend_status: () => open(), payment_keysend: () => ({ method: 'keysend', amount_msat: 2000, status, paid_at_ms: Date.now() }) });
    await openWallet('send');
    type('[data-send-amount]', '2');
    type('[data-send-to]', PAYEE);
    click('[data-send-review]');
    click('[data-wallet-confirm]');
    await vi.waitFor(() => expect($('[data-send-result]')).not.toBeNull());
    expect($('[data-wallet-settled]')).toBeNull();
    expect(text('[data-send-result]')).not.toContain('Paid');
  });

  it('shows the settled receipt amount and proven fee, never the requested amount or ceiling', async () => {
    stubHost({ spend_status: () => open(), payment_keysend: () => ({ method: 'keysend', amount_msat: 1500, fee_paid_msat: 125, max_routing_fee_msat: 5000, status: 'settled', paid_at_ms: Date.now() }) });
    await openWallet('send');
    type('[data-send-amount]', '2');
    type('[data-send-to]', PAYEE);
    click('[data-send-review]');
    click('[data-wallet-confirm]');
    await vi.waitFor(() => expect($('[data-wallet-settled]')).not.toBeNull());
    expect(text('[data-wallet-settled]')).toContain('about 2 sats');
    expect(text('[data-wallet-settled] [data-settled-exact]')).toBe('Detailsexactly 1.5 sats');
    expect(text('[data-send-result]')).toContain('about 1 sat');
    expect(text('[data-send-result]')).not.toContain('7 sats');
  });

  it('says the contacts could not be read once, in the main pane, when no chat is open', async () => {
    stubHost({ peers_list: () => { throw 'read failed'; } });
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect([...mount.querySelectorAll('button')].some((b) => b.hasAttribute('data-trust-continue'))).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.hasAttribute('data-trust-continue'))!.click();
    await vi.waitFor(() => expect(mount.textContent).toContain('We could not load your contacts.'));
    expect(mount.textContent!.split('We could not load your contacts.')).toHaveLength(2);
    expect(mount.querySelector('.rail')?.textContent).not.toContain('No contacts yet');
  });

  it('does not say there are no contacts or payments when contacts could not be read', async () => {
    stubHost({ peers_list: () => { throw 'read failed'; } });
    await openWallet();
    await vi.waitFor(() => expect(mount.querySelector('.rail')?.textContent).toContain('We could not load your contacts.'));
    expect(mount.querySelector('.rail')?.textContent).not.toContain('No contacts yet');
    await vi.waitFor(() => expect($('[data-activity-incomplete]')).not.toBeNull());
    expect($('[data-activity-empty="none"]')).toBeNull();
  });

  it('Activity never says no payments when history could not be read', async () => {
    stubHost({ messages_list: () => { throw 'read failed'; } });
    await openWallet();
    await vi.waitFor(() => expect($('[data-activity-incomplete]')).not.toBeNull());
    expect(text('[data-activity-incomplete]')).toContain('may be incomplete');
    expect($('[data-activity-empty="none"]')).toBeNull();
  });

  it('Activity with nothing yet says what shows there and offers Receive; a filter that matches nothing says so', async () => {
    stubHost({ messages_list: () => [] });
    await openWallet();
    await vi.waitFor(() => expect($('[data-activity-empty="none"]')).not.toBeNull());
    expect(text('[data-activity-empty]')).toContain('No payments yet. Payments you send and receive in this app show here.');
    click('[data-activity-direction="in"]');
    await vi.waitFor(() => expect($('[data-activity-empty="filtered"]')).not.toBeNull());
    expect(text('[data-activity-empty]')).toBe('Nothing matches this filter.');
    click('[data-activity-direction="all"]');
    await vi.waitFor(() => expect($('[data-activity-receive]')).not.toBeNull());
    click('[data-activity-receive]');
    await vi.waitFor(() => expect($('[data-wallet-receive]')).not.toBeNull());
  });

  it('no channels: one sentence, the same in Wallet → Channels and in Settings → Wallet, and no funding promise', async () => {
    stubHost({ payments_overview: () => ({ ...WALLET, channels: [] }) });
    await openWallet('channels');
    await vi.waitFor(() => expect($('[data-wallet-page] [data-channels-empty]')).not.toBeNull());
    const sentence = 'No channels yet. A channel is how your node sends and receives over Lightning; paid messages need one.';
    expect(text('[data-wallet-page] [data-channels-empty]')).toBe(sentence);
    expect(text('[data-wallet-page] [data-channels-empty]')).not.toMatch(/fund|deposit/i);
    // The second surface: Settings → Wallet.
    $<HTMLElement>('[data-settings] [data-tab="wallet"]')!.click();
    await vi.waitFor(() => expect($('[data-settings] [data-channels-empty]')).not.toBeNull());
    expect(text('[data-settings] [data-channels-empty]')).toBe(sentence);
  });

  it('Activity: paid messages and calls from each contact’s history, filtered by kind and direction', async () => {
    stubHost();
    await openWallet();
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-activity-list] .wallet-row')).toHaveLength(3));
    expect(text('[data-activity-in]')).toBe('2 sats');
    expect(text('[data-activity-out]')).toBe('13 sats');
    expect(text('[data-activity-id="m:mb1"]')).toMatch(/Call.*Jon.*−10 sats/);
    click('[data-activity-filter="calls"]');
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-activity-list] .wallet-row')).toHaveLength(1));
    click('[data-activity-filter="all"]');
    click('[data-activity-direction="in"]');
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-activity-list] .wallet-row')).toHaveLength(1));
    expect(text('[data-activity-list] .wallet-row')).toMatch(/Message received.*Robin.*\+2 sats/);
    click('[data-activity-filter="payments"]');
    await vi.waitFor(() => expect($('[data-activity-empty]')).not.toBeNull());
    expect(text('[data-activity-scope]')).toMatch(/made in this app on this Mac/);
  });

  // What the person can spend now (UX-RT 78, red-team spec): from lightning_spendable_sats only,
  // shown as is, unknown (never 0) when missing or when the box is not ready for money. These lines
  // never fold; the eight categories fold under a named summary.
  const folded = (el: Element | null) => !el || !!el.closest('[hidden], details:not([open])');
  const closeWallet = () => { const d = dispose; dispose = undefined; d?.(); mount.remove(); vi.unstubAllGlobals(); };
  const BREAKDOWN: WalletOverview = { ...WALLET, lightning_spendable_sats: 4210, onchain_spendable_sats: 12_500, onchain_total_sats: 13_000 };

  it.each(['en', 'da'] as const)('%s: an unsettled payment alone does not hold this app: the figure stays, says it may change, and a known check clears that', async (locale) => {
    setLanguagePref(locale);
    const MAY = { en: 'A payment’s result is not known yet: this may still change.', da: 'Resultatet af en betaling kendes ikke endnu: tallet kan stadig ændre sig.' }[locale];
    let unsettled = 2000;
    const host = stubHost({
      payments_overview: () => BREAKDOWN,
      budget_status: () => ({ ...budget(), unsettled_msat: unsettled }),
      spend_reconcile: () => 'Previous action settled.',
    });
    await openWallet();
    await vi.waitFor(() => expect($('[data-wallet-spend-may-change]')).not.toBeNull());
    // Sends are not held here (only a check-first result does that), so the figure is true and stays.
    expect($('[data-wallet-spend-now]')!.getAttribute('data-wallet-spend-now')).toBe('4210');
    expect($('[data-wallet-spend-held]')).toBeNull();
    expect(text('[data-wallet-spend-may-change]')).toBe(MAY);
    expect(folded($('[data-wallet-spend-may-change]'))).toBe(false);
    expect(text('[data-balance-lightning] [data-balance-lightning-open]')).toBe(MAY);
    unsettled = 0;
    click('[data-wallet-page] [data-spend-reconcile]');
    await vi.waitFor(() => expect($('[data-wallet-spend-may-change]')).toBeNull());
    expect($('[data-balance-lightning-open]')).toBeNull();
    expect($('[data-wallet-spend-now]')!.getAttribute('data-wallet-spend-now')).toBe('4210');
    expect(host.used('spend_reconcile')).toHaveLength(1);
  });

  it('spend now: the host field as is, on screen; the categories fold under "Details"', async () => {
    stubHost({ payments_overview: () => BREAKDOWN });
    await openWallet();
    await vi.waitFor(() => expect($('[data-wallet-spend-now]')).not.toBeNull());
    expect($('[data-wallet-spend-now]')!.getAttribute('data-wallet-spend-now')).toBe('4210');
    expect(text('[data-wallet-spend-now]').replace(/\s/g, ' ')).toBe('You can spend 4 210 sats now from your channels.');
    expect(folded($('[data-wallet-spend-now]'))).toBe(false);
    expect(text('[data-wallet-channel-comes-back]')).toBe('When a channel closes, your share comes back to your wallet by itself; it can take time and a small fee.');
    expect(folded($('[data-wallet-channel-comes-back]'))).toBe(false);
    expect(text('[data-wallet-onchain-more]').replace(/\s/g, ' ')).toBe('12 500 sats more are on the chain; move them into a channel to use them here.');
    expect(folded($('[data-wallet-onchain-more]'))).toBe(false);
    expect(text('[data-wallet-coins-come-back]')).toBe('Coins on the chain come back with your recovery phrase.');
    expect(folded($('[data-wallet-coins-come-back]'))).toBe(false);
    const cats = $<HTMLDetailsElement>('[data-wallet-categories]')!;
    expect(cats.open).toBe(false);
    expect(cats.querySelector('summary')!.textContent).toBe('Details');
    for (const sel of ['[data-balance-total]', '[data-balance-lightning]', '[data-balance-onchain]', '[data-wallet-basis]']) {
      expect(cats.querySelector(sel), sel).not.toBeNull();
    }
    const hero = text('[data-wallet-balance]').toLowerCase();
    expect(hero).not.toMatch(/right away|all your money/);
  });

  it('spend now: a missing field, or a box not ready for money, says unknown, never 0; a real 0 is 0', async () => {
    stubHost({ payments_overview: () => ({ ...WALLET, lightning_spendable_sats: null, onchain_spendable_sats: 0 }) });
    await openWallet();
    await vi.waitFor(() => expect($('[data-wallet-spend-unknown]')).not.toBeNull());
    expect(text('[data-wallet-spend-unknown]')).toBe('Spendable amount not known yet.');
    expect(folded($('[data-wallet-spend-unknown]'))).toBe(false);
    expect($('[data-wallet-spend-now]')).toBeNull();
    expect($('[data-wallet-onchain-more]')).toBeNull();
    closeWallet();

    stubHost({
      payments_overview: () => BREAKDOWN,
      node_overview: () => ({ node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 0, e2ee_sessions: 0, pending_deliveries: 0,
        lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), capabilities: [], money_ready: false }),
    });
    await openWallet();
    await vi.waitFor(() => expect($('[data-wallet-spend-unknown]')).not.toBeNull());
    expect($('[data-wallet-spend-now]')).toBeNull();
    expect($('[data-wallet-onchain-more]')).toBeNull();
    closeWallet();

    stubHost({ payments_overview: () => ({ ...WALLET, lightning_spendable_sats: 0 }) });
    await openWallet();
    await vi.waitFor(() => expect($('[data-wallet-spend-now]')).not.toBeNull());
    expect($('[data-wallet-spend-now]')!.getAttribute('data-wallet-spend-now')).toBe('0');
    expect(text('[data-wallet-spend-now]')).toBe('You can spend 0 sats now from your channels.');
  });

  // A restore takes 12 or 24 words (restoreFailure.ts), so the coins line names no number, in either language.
  it.each(['en', 'da'] as const)('the coins line names no word count (%s)', async (lang) => {
    setLanguagePref(lang);
    stubHost({ payments_overview: () => BREAKDOWN });
    await openWallet();
    await vi.waitFor(() => expect($('[data-wallet-coins-come-back]')).not.toBeNull());
    expect(text('[data-wallet-coins-come-back]')).not.toMatch(/\d/);
  });

  it('spend now in Danish', async () => {
    setLanguagePref('da');
    stubHost({ payments_overview: () => BREAKDOWN });
    await openWallet();
    await vi.waitFor(() => expect($('[data-wallet-spend-now]')).not.toBeNull());
    expect(text('[data-wallet-spend-now]').replace(/\s/g, ' ')).toBe('Du kan bruge 4 210 sats nu fra dine kanaler.');
    expect(text('[data-wallet-onchain-more]').replace(/\s/g, ' ')).toBe('12 500 sats mere ligger på kæden; flyt dem til en kanal for at bruge dem her.');
    expect(text('[data-wallet-coins-come-back]')).toBe('Mønter på kæden kommer tilbage med din gendannelsessætning.');
    expect(text('[data-wallet-channel-comes-back]')).toBe('Når en kanal lukkes, kommer din del selv tilbage til din tegnebog; det kan tage tid og et lille gebyr.');
    expect($('[data-wallet-categories] summary')!.textContent).toBe('Detaljer');
    expect(text('[data-wallet-balance]').toLowerCase()).not.toMatch(/med det samme|alle dine penge/);
  });

  it('the review total is the cap in the pay request, rounded up, never the sum of its rounded parts', async () => {
    // 600.5 sats + a 6.005-sat fee: the cap is 606,505 msat, so 607 sats; the parts round to 601 + 7 = 608.
    // The app all-in limit must hold 607 sats, or the check before Confirm says it is used up (as the host would).
    const host = stubHost({
      spend_status: () => open(),
      budget_status: () => ({ ...budget(), ceiling_msat: 1_000_000 }),
      invoice_amount: (args) => ({ amount_msat: 600_500, network: 'signet', payee: PAYEE, expires_at_ms: Date.now() + 3_600_000,
        bolt11: String(args!.bolt11).toLowerCase(), payment_hash: '00'.repeat(32), description: null }),
    });
    await openWallet('send');
    await vi.waitFor(() => expect($('[data-send-amount]')).not.toBeNull());
    type('[data-send-to]', INVOICE);
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(false));
    click('[data-send-review]');
    await vi.waitFor(() => expect($('[data-wallet-review]')).not.toBeNull());
    const shownMax = Number($('[data-wallet-review]')!.getAttribute('data-review-max-msat'));
    expect(text('[data-review-total]').replace(/\s/g, ' ')).toBe('about 607 sats');
    expect(folded($('[data-review-total]'))).toBe(false);
    click('[data-wallet-confirm]');
    await vi.waitFor(() => expect(host.used('payment_pay')).toHaveLength(1));
    const sent = host.used('payment_pay')[0].args!.max_msat as number;
    // The figure shown is ceil(the cap sent / 1000), and that cap is the one the review held.
    expect(sent).toBe(shownMax);
    expect(Math.ceil(sent / 1000)).toBe(607);
  });

  // The fifth backup sentence, word for word: the wallet repeats it next to the channel figure.
  // obBackupWhat lands with the restore-says branch; until then the literal pins below hold the same words.
  const sentence5 = (copy: Record<string, string>, fallback: string) =>
    copy.obBackupWhat === undefined ? fallback : copy.obBackupWhat.split(/(?<=\.)\s+/)[4];

  it('next to the channel figure: channel money does not come back with the words alone, word for word from the backup screen', async () => {
    stubHost({ payments_overview: () => BREAKDOWN });
    await openWallet();
    await vi.waitFor(() => expect($('[data-wallet-channel-words-alone]')).not.toBeNull());
    expect(text('[data-wallet-channel-words-alone]')).toBe(sentence5(onboardingEn as Record<string, string>, 'Channel money does not come back with the phrase alone.'));
    expect(text('[data-wallet-channel-words-alone]')).toBe('Channel money does not come back with the phrase alone.');
    expect(folded($('[data-wallet-channel-words-alone]'))).toBe(false);
    expect(folded($('[data-wallet-channel-comes-back]'))).toBe(false);
    closeWallet();
    setLanguagePref('da');
    stubHost({ payments_overview: () => BREAKDOWN });
    await openWallet();
    await vi.waitFor(() => expect($('[data-wallet-channel-words-alone]')).not.toBeNull());
    expect(text('[data-wallet-channel-words-alone]')).toBe(sentence5(onboardingDa as Record<string, string>, 'Penge i kanaler kommer ikke tilbage med sætningen alene.'));
    expect(text('[data-wallet-channel-words-alone]')).toBe('Penge i kanaler kommer ikke tilbage med sætningen alene.');
    closeWallet();
    stubHost({ payments_overview: () => ({ ...BREAKDOWN, channels: [] }) });
    await openWallet();
    await vi.waitFor(() => expect($('[data-wallet-spend-now]')).not.toBeNull());
    expect($('[data-wallet-channel-words-alone]')).toBeNull();
  });

  it('a wallet reload that fails says unknown, not the last snapshot', async () => {
    let fail = false;
    stubHost({ payments_overview: () => { if (fail) throw { code: 'node_unreachable', message: 'Could not reach your box.' }; return BREAKDOWN; } });
    await openWallet();
    await vi.waitFor(() => expect($('[data-wallet-spend-now]')).not.toBeNull());
    expect($('[data-wallet-onchain-more]')).not.toBeNull();
    fail = true;
    click('[data-wallet-refresh]');
    await vi.waitFor(() => expect($('[data-wallet-spend-unknown]')).not.toBeNull());
    expect($('[data-wallet-spend-now]')).toBeNull();
    expect($('[data-wallet-onchain-more]')).toBeNull();
    expect(text('[data-wallet-balance]')).not.toContain('4 210');
    fail = false;
    click('[data-wallet-refresh]');
    await vi.waitFor(() => expect($('[data-wallet-spend-now]')).not.toBeNull());
  });
});
