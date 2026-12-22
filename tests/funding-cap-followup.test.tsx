/**
 * The funding ceiling, after #957: an invoice that takes the last room stays usable, a gift is
 * checked against the room before it is asked for and then counted like any open invoice, and an
 * on-chain deposit target above the room is refused.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { setLanguagePref, t } from '../src/i18n';
import { setDenom } from '../src/control/prefs';
import { WalletPage } from '../src/control/WalletPage';
import { Fund } from '../src/App';
import {
  addressShown, assumeWordsSavedForTests, BETA_CAP_REACHED, fundingGate, fundingSource, markWordsSaved, openInvoiceMsat, resetSponsorAsks, reconcileFundingHolds, readWallet,
} from '../src/control/fundingGate';
import type { Source } from '../src/control/source';
import type { InvoiceView, WalletOverview } from '../src/control/types';
import { artifactActivity, logActivity, loggedActivity, resetActivityLog } from '../src/control/wallet';

const NODE = 'ef'.repeat(32);
const SPONSOR = '02'.padEnd(66, '3');
const walletOf = (sats: number): WalletOverview => ({ balance_msat: sats * 1000, lightning_outbound_msat: 0, onchain_total_sats: sats, channels: [] });
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

let host: HTMLElement | undefined;
let dispose: (() => void) | undefined;
beforeEach(() => { assumeWordsSavedForTests(false); markWordsSaved(NODE); resetActivityLog(); resetSponsorAsks(); setLanguagePref('en'); });
afterEach(() => { dispose?.(); host?.remove(); dispose = undefined; host = undefined; resetActivityLog(); resetSponsorAsks(); setLanguagePref('en'); });

describe('an invoice that takes the last room', () => {
  it('stays on screen with its QR and copy button after it is logged; only a new request is held back', async () => {
    const wallet: WalletOverview = { balance_msat: 30_000_000, lightning_outbound_msat: 30_000_000, onchain_total_sats: 0,
      channels: [{ channel_id: 'c1', peer_pubkey: '02'.padEnd(66, '1'), capacity_msat: 100_000_000, local_balance_msat: 30_000_000, remote_balance_msat: 0, active: true }] };
    // The wallet action as the app runs it: the invoice becomes an artifact, and the artifact is logged.
    const invoice = vi.fn(async (msat: number) => {
      const value: InvoiceView = { bolt11: 'lnbc200u1lastroom', amount_msat: msat, note: null, expires_at_ms: Date.now() + 600_000 };
      const entry = artifactActivity({ type: 'invoice', invoice: value, at: Date.now() } as never, null);
      logActivity([entry!]);
      return { ok: true as const, value };
    });
    const unused = async (): Promise<never> => { throw new Error('unexpected'); };
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <WalletPage tab="receive" onTab={() => {}} onClose={() => {}}
      wallet={wallet} moneyBlocked={false} spend={null} spendGate={null}
      now={Date.now()} ownId={NODE} histories={[]} threadMessages={[]} nameOf={id => id}
      actions={{ readInvoice: unused, pay: unused, keysend: unused, invoice, approve: unused }}
      reads={{ messages: async () => [], fundingAddress: unused, invoiceStatus: async () => ({ state: 'waiting', amount_msat: null }) }} onRefresh={() => {}}
      fundGate={fundingGate(NODE, wallet, false, 50_000)} />, host);
    await flush();
    const input = host.querySelector<HTMLInputElement>('[data-receive-amount], input[inputmode]')!;
    input.value = '20000';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    host.querySelector<HTMLFormElement>('form.wallet-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(invoice).toHaveBeenCalledWith(20_000_000, '');
    expect(loggedActivity().some((a) => a.bolt11 === 'lnbc200u1lastroom')).toBe(true);
    expect(fundingGate(NODE, wallet, false, 50_000)).toMatchObject({ full: true, openFull: true });
    const shown = host.querySelector('[data-receive-invoice]');
    expect(shown).not.toBeNull();
    expect(shown!.querySelector('[data-bolt11]')!.textContent).toBe('lnbc200u1lastroom');
    expect(shown!.querySelector('svg, img, canvas, .qr')).not.toBeNull();
    expect(shown!.querySelector('button')).not.toBeNull();
    // New requests are held: no create button and no amount field.
    expect(host.querySelector('[data-receive-create]')).toBeNull();
    expect(host.querySelector('[data-fund-cap-open]')).not.toBeNull();
    // "New request" closes it; with no room left the form does not come back.
    host.querySelector<HTMLButtonElement>('[data-receive-new]')!.click();
    await flush();
    expect(host.querySelector('[data-receive-invoice]')).toBeNull();
    expect(host.querySelector('[data-receive-create]')).toBeNull();
  });
});

function sponsorSource(wallet: WalletOverview, giftMsat: number) {
  let n = 0;
  const calls: { request: number; status: string[] } = { request: 0, status: [] };
  const source = {
    wallet: async () => wallet,
    introductionRead: async () => ({ node_id: SPONSOR, starter: { gift_msat: giftMsat, expires_at: 2_000_000_000 } }),
    sponsorRequest: async () => {
      calls.request++;
      n++;
      return { request: `bitsov://fund#${n}`, code: '123456', sponsor: SPONSOR, amount_msat: giftMsat, payment_hash: String(n).padStart(64, 'a'), expires_at: Math.floor(Date.now() / 1000) + 3600 };
    },
    sponsorRequestStatus: async (hash: string) => { calls.status.push(hash); return { payment_hash: hash, state: 'received' as const, amount_msat: giftMsat }; },
  } as unknown as Source;
  return { source, calls, guarded: fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000) };
}

describe('an open invoice the box cannot read', () => {
  it('still takes its share of the room: it may yet be paid', () => {
    const at = Date.now();
    logActivity([{ id: 'i:u', at, kind: 'invoice', direction: 'in', msat: 5_000_000, who: null, status: 'unknown', bolt11: 'lnbc1u', expiresAt: at + 600_000 },
      { id: 'i:p', at, kind: 'invoice', direction: 'in', msat: 7_000_000, who: null, status: 'paid', bolt11: 'lnbc1p', expiresAt: at + 600_000 },
      { id: 'i:f', at, kind: 'invoice', direction: 'in', msat: 9_000_000, who: null, status: 'failed', bolt11: 'lnbc1f', expiresAt: at + 600_000 }] as never);
    expect(openInvoiceMsat()).toBe(5_000_000);
  });
});

describe('a gift (sponsor request) under the ceiling', () => {
  it('a gift larger than the room is refused before any invoice is made, in plain words', async () => {
    const { guarded, calls } = sponsorSource(walletOf(49_000), 20_000_000);
    await expect(guarded.sponsorRequest('bitsov://introduce#x')).rejects.toMatchObject({ code: BETA_CAP_REACHED, message: 'The gift is 20,000 sats. Only 1,000 sats fit under the ceiling.' });
    setLanguagePref('da');
    await expect(guarded.sponsorRequest('bitsov://introduce#x')).rejects.toMatchObject({ message: 'Gaven er 20.000 sats. Loftet giver kun plads til 1.000 sats.' });
    expect(calls.request).toBe(0);
  });

  it('an open gift request takes its share of the room, so repeated requests cannot pass the ceiling', async () => {
    const { guarded, calls } = sponsorSource(walletOf(20_000), 20_000_000);
    await guarded.sponsorRequest('bitsov://introduce#x');
    expect(openInvoiceMsat()).toBe(20_000_000);
    expect(fundingGate(NODE, walletOf(20_000), true, 50_000).roomMsat).toBe(10_000_000);
    await expect(guarded.sponsorRequest('bitsov://introduce#x')).rejects.toMatchObject({ code: BETA_CAP_REACHED });
    expect(calls.request).toBe(1);
    // A normal invoice sees the same reservation.
    expect(fundingGate(NODE, walletOf(20_000), true, 50_000, openInvoiceMsat()).roomMsat).toBe(10_000_000);
  });

  it('once the gift arrives it counts in the balance, not twice as an open request', async () => {
    const { guarded } = sponsorSource(walletOf(20_000), 20_000_000);
    const ask = await guarded.sponsorRequest('bitsov://introduce#x');
    expect(openInvoiceMsat()).toBe(20_000_000);
    await guarded.sponsorRequestStatus(ask.payment_hash);
    // Settled, but a reading asked before may not hold it yet: it counts until a later reading.
    expect(openInvoiceMsat()).toBe(20_000_000);
    await guarded.wallet();
    expect(openInvoiceMsat()).toBe(0);
  });

  it('a gift whose amount cannot be read is not asked for', async () => {
    const { source } = sponsorSource(walletOf(1_000), 1_000_000);
    (source as unknown as { introductionRead: () => Promise<unknown> }).introductionRead = async () => ({ node_id: SPONSOR });
    const calls = { request: 0 };
    (source as unknown as { sponsorRequest: () => Promise<unknown> }).sponsorRequest = async () => { calls.request++; return {}; };
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    await expect(guarded.sponsorRequest('bitsov://introduce#x')).rejects.toBeTruthy();
    expect(calls.request).toBe(0);
  });
});

describe('an on-chain deposit target', () => {
  it('above the room is refused before the box starts it; within the room it goes through', async () => {
    const started: number[] = [];
    const source = { wallet: async () => walletOf(45_000), fundStart: async (sats: number) => { started.push(sats); return null; } } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    await expect(guarded.fundStart(10_000)).rejects.toMatchObject({ code: BETA_CAP_REACHED, message: 'Only 5,000 more sats fit under the ceiling.' });
    await guarded.fundStart(5_000);
    expect(started).toEqual([5_000]);
  });
});

const tick = () => new Promise((r) => setTimeout(r, 0));
const channelWallet = (sats: number): WalletOverview => ({ balance_msat: sats * 1000, lightning_outbound_msat: sats * 1000, onchain_total_sats: 0,
  channels: [{ channel_id: 'c1', peer_pubkey: '02'.padEnd(66, '1'), capacity_msat: 100_000_000, local_balance_msat: sats * 1000, remote_balance_msat: 0, active: true }] as WalletOverview['channels'] });

describe('a gift that arrives after the person left the screen', () => {
  it('is found by the ordinary wallet refresh and stops counting', async () => {
    const { guarded, calls } = sponsorSource(walletOf(20_000), 20_000_000);
    await guarded.sponsorRequest('bitsov://introduce#x');
    expect(openInvoiceMsat()).toBe(20_000_000);
    expect(calls.status).toEqual([]);
    await guarded.wallet();
    await vi.waitFor(() => expect(calls.status).toHaveLength(1));
    await tick();
    expect(openInvoiceMsat()).toBe(20_000_000);
    await guarded.wallet();
    expect(openInvoiceMsat()).toBe(0);
  });

  it('is found on start, by a new session reading saved requests', async () => {
    const first = sponsorSource(walletOf(20_000), 20_000_000);
    await first.guarded.sponsorRequest('bitsov://introduce#x');
    const second = sponsorSource(walletOf(40_000), 20_000_000);
    await reconcileFundingHolds(second.source, NODE);
    expect(openInvoiceMsat()).toBe(20_000_000);
    await second.guarded.wallet();
    expect(openInvoiceMsat()).toBe(0);
    expect(second.calls.status).toHaveLength(1);
  });

  it('a gift still waiting keeps its share', async () => {
    const { source, guarded } = sponsorSource(walletOf(20_000), 20_000_000);
    (source as unknown as { sponsorRequestStatus: (h: string) => Promise<unknown> }).sponsorRequestStatus = async (hash: string) => ({ payment_hash: hash, state: 'waiting', amount_msat: 20_000_000 });
    await guarded.sponsorRequest('bitsov://introduce#x');
    await reconcileFundingHolds(source, NODE);
    expect(openInvoiceMsat()).toBe(20_000_000);
  });
});

describe('requests at the same moment share one room', () => {
  function slowSource(wallet: WalletOverview, giftMsat: number, fail?: unknown) {
    let n = 0;
    const made: { kind: string; msat: number }[] = [];
    const source = {
      wallet: async () => wallet,
      introductionRead: async () => ({ node_id: SPONSOR, starter: { gift_msat: giftMsat, expires_at: 2_000_000_000 } }),
      sponsorRequest: async () => {
        await tick(); await tick();
        if (fail !== undefined) throw fail;
        n++; made.push({ kind: 'gift', msat: giftMsat });
        return { request: `bitsov://fund#${n}`, code: '123456', sponsor: SPONSOR, amount_msat: giftMsat, payment_hash: String(n).padStart(64, 'b'), expires_at: Math.floor(Date.now() / 1000) + 3600 };
      },
      sponsorRequestStatus: async (hash: string) => ({ payment_hash: hash, state: 'waiting', amount_msat: giftMsat }),
      invoiceCreate: async (msat: number) => {
        await tick(); await tick();
        if (fail !== undefined) throw fail;
        n++; made.push({ kind: 'invoice', msat });
        return { bolt11: `lnbc1slow${n}`, amount_msat: msat, note: null, expires_at_ms: Date.now() + 600_000 };
      },
      fundStart: async (sats: number) => { await tick(); await tick(); if (fail !== undefined) throw fail; made.push({ kind: 'deposit', msat: sats * 1000 }); return null; },
    } as unknown as Source;
    return { source, made, guarded: fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000) };
  }

  it('two gift presses at once: one is asked for, the other is refused', async () => {
    const { guarded, made } = slowSource(walletOf(30_000), 15_000_000);
    const results = await Promise.allSettled([guarded.sponsorRequest('bitsov://introduce#x'), guarded.sponsorRequest('bitsov://introduce#x')]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(made).toEqual([{ kind: 'gift', msat: 15_000_000 }]);
  });

  it('an invoice and a gift at once never ask for more than the room together', async () => {
    const { guarded, made } = slowSource(channelWallet(30_000), 15_000_000);
    const results = await Promise.allSettled([guarded.invoiceCreate(15_000_000, 'a'), guarded.sponsorRequest('bitsov://introduce#x')]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(made.reduce((sum, m) => sum + m.msat, 0)).toBeLessThanOrEqual(20_000_000);
    expect(made).toEqual([{ kind: 'invoice', msat: 15_000_000 }]);
  });

  it('two invoices at once: the second is lowered to what the first left', async () => {
    const { guarded, made } = slowSource(channelWallet(30_000), 1);
    await Promise.all([guarded.invoiceCreate(15_000_000, 'a'), guarded.invoiceCreate(15_000_000, 'b')]);
    expect(made).toEqual([{ kind: 'invoice', msat: 15_000_000 }, { kind: 'invoice', msat: 5_000_000 }]);
  });

  it('a deposit and an invoice at once share the room the same way', async () => {
    const { guarded, made } = slowSource(channelWallet(30_000), 1);
    const results = await Promise.allSettled([guarded.fundStart(15_000), guarded.invoiceCreate(15_000_000, 'a')]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(made).toEqual([{ kind: 'deposit', msat: 15_000_000 }, { kind: 'invoice', msat: 5_000_000 }]);
  });

  it('a proven failure gives the room back; an unknown result keeps it', async () => {
    const refused = slowSource(channelWallet(30_000), 1, { code: 'node', message: '/payments/invoice failed (400): amount out of range' });
    await expect(refused.guarded.invoiceCreate(15_000_000, 'a')).rejects.toBeTruthy();
    expect(openInvoiceMsat()).toBe(0);
    resetSponsorAsks();
    const lost = slowSource(channelWallet(30_000), 1, new Error('IPC timeout'));
    await expect(lost.guarded.invoiceCreate(15_000_000, 'a')).rejects.toBeTruthy();
    expect(openInvoiceMsat()).toBe(15_000_000);
  });
});

describe('a hold is released only by a positive answer about that hold and that box', () => {
  const OTHER = '12'.repeat(32);
  const depositSource = (fundState: () => Promise<unknown>) => {
    const source = {
      wallet: async () => walletOf(10_000),
      fundStart: async () => null,
      fundState,
      sponsorRequestStatus: async () => { throw new Error('unexpected'); },
    } as unknown as Source;
    return { source, guarded: fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000) };
  };
  const funded = { current_step: 'done', tier: 'full', funding_address: 'bc1q', funding_amount_sats_required: 5_000, funding_amount_sats_received: 5_000, funding_evidence: null, funded: true };
  const waiting = { ...funded, funded: false, funding_amount_sats_received: 0 };

  it('deposit: a null state just after the start keeps the hold (not visible yet), also through the wallet refresh', async () => {
    const { source, guarded } = depositSource(async () => null);
    await guarded.fundStart(5_000);
    expect(openInvoiceMsat()).toBe(5_000_000);
    await reconcileFundingHolds(source, NODE);
    expect(openInvoiceMsat()).toBe(5_000_000);
    await guarded.wallet();
    await tick(); await tick();
    expect(openInvoiceMsat()).toBe(5_000_000);
  });

  it('deposit: a failed read keeps the hold', async () => {
    const { source, guarded } = depositSource(async () => { throw 'offline'; });
    await guarded.fundStart(5_000);
    await reconcileFundingHolds(source, NODE);
    expect(openInvoiceMsat()).toBe(5_000_000);
  });

  it('deposit: another box saying funded (or nothing) never frees this box\'s hold', async () => {
    const { guarded } = depositSource(async () => null);
    await guarded.fundStart(5_000);
    await reconcileFundingHolds({ fundState: async () => funded, sponsorRequestStatus: async () => { throw new Error('x'); } } as unknown as Source, OTHER);
    await reconcileFundingHolds({ fundState: async () => null, sponsorRequestStatus: async () => { throw new Error('x'); } } as unknown as Source, OTHER);
    expect(openInvoiceMsat()).toBe(5_000_000);
  });

  it('deposit: still waiting keeps it; the box saying funded frees it; an empty answer never ends it, not even after days', async () => {
    let state: unknown = waiting;
    const { source, guarded } = depositSource(async () => state);
    await guarded.fundStart(5_000);
    await reconcileFundingHolds(source, NODE);
    expect(openInvoiceMsat()).toBe(5_000_000);
    state = funded;
    await reconcileFundingHolds(source, NODE);
    expect(openInvoiceMsat()).toBe(5_000_000);
    await readWallet(async () => walletOf(10_000));
    expect(openInvoiceMsat()).toBe(0);
    // A second deposit whose state goes empty: kept until its own expiry.
    state = null;
    await guarded.fundStart(5_000);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // The node waits for a deposit target until it is funded or replaced; nothing else ends it.
      vi.setSystemTime(Date.now() + 3 * 86_400_000);
      await reconcileFundingHolds(source, NODE);
      await readWallet(async () => walletOf(10_000));
      expect(openInvoiceMsat()).toBe(5_000_000);
      state = funded;
      await reconcileFundingHolds(source, NODE);
      await readWallet(async () => walletOf(10_000));
      expect(openInvoiceMsat()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('gift: waiting, a failed read or another box keeps it; received for that hash frees only that one', async () => {
    const { guarded, source } = sponsorSource(walletOf(1_000), 2_000_000);
    const st = source as unknown as { sponsorRequestStatus: (h: string) => Promise<unknown> };
    const asked: string[] = [];
    st.sponsorRequestStatus = async (hash: string) => { asked.push(hash); return { payment_hash: hash, state: 'waiting', amount_msat: 2_000_000 }; };
    const a = await guarded.sponsorRequest('bitsov://introduce#x');
    const b = await guarded.sponsorRequest('bitsov://introduce#x');
    expect(openInvoiceMsat()).toBe(4_000_000);
    await reconcileFundingHolds(source, NODE);
    expect(openInvoiceMsat()).toBe(4_000_000);
    st.sponsorRequestStatus = async () => { throw 'offline'; };
    await reconcileFundingHolds(source, NODE);
    expect(openInvoiceMsat()).toBe(4_000_000);
    // Another box is never asked about this box's gifts.
    asked.length = 0;
    st.sponsorRequestStatus = async (hash: string) => { asked.push(hash); return { payment_hash: hash, state: 'received', amount_msat: 2_000_000 }; };
    await reconcileFundingHolds(source, OTHER);
    expect(asked).toEqual([]);
    expect(openInvoiceMsat()).toBe(4_000_000);
    // A "received" answer about a different hash frees nothing.
    st.sponsorRequestStatus = async (hash: string) => ({ payment_hash: hash === a.payment_hash ? 'f'.repeat(64) : hash, state: hash === a.payment_hash ? 'received' : 'waiting', amount_msat: 2_000_000 });
    await reconcileFundingHolds(source, NODE);
    expect(openInvoiceMsat()).toBe(4_000_000);
    st.sponsorRequestStatus = async (hash: string) => ({ payment_hash: hash, state: hash === b.payment_hash ? 'received' : 'waiting', amount_msat: 2_000_000 });
    await reconcileFundingHolds(source, NODE);
    expect(openInvoiceMsat()).toBe(4_000_000);
    await readWallet(async () => walletOf(3_000));
    expect(openInvoiceMsat()).toBe(2_000_000);
  });

  it('invoice: only the box\'s own paid or failed answer for that invoice stops it counting', () => {
    const at = Date.now();
    logActivity([{ id: 'i:w', at, kind: 'invoice', direction: 'in', msat: 1_000_000, who: null, status: 'waiting', bolt11: 'lnbc1w', expiresAt: at + 600_000 },
      { id: 'i:n', at, kind: 'invoice', direction: 'in', msat: 2_000_000, who: null, bolt11: 'lnbc1n', expiresAt: at + 600_000 },
      { id: 'i:x', at, kind: 'invoice', direction: 'in', msat: 4_000_000, who: null, status: 'paid', bolt11: 'lnbc1x', expiresAt: at + 600_000 }] as never);
    expect(openInvoiceMsat()).toBe(3_000_000);
  });
});

// The rejections the host really sends (src-tauri/src/app.rs: call_api_gated, api_error, decode, decode_act,
// do_invoice_create, fund_start, do_sponsor_request + sponsor_error), serialized as the app receives them.
describe('only a proven "nothing was made" gives reserved room back', () => {
  const kept: [string, 'invoice' | 'deposit' | 'gift', unknown][] = [
    ['invoice transport', 'invoice', { code: 'node', message: '/payments/invoice request failed: error sending request for url' }],
    ['invoice timeout', 'invoice', { code: 'node', message: '/payments/invoice request failed: operation timed out' }],
    ['invoice answer lost', 'invoice', { code: 'node', message: '/payments/invoice response read failed: connection closed before message completed' }],
    ['invoice decode', 'invoice', { code: 'node', message: '/payments/invoice decode failed: missing field `bolt11` at line 1 column 2' }],
    ['invoice server error', 'invoice', { code: 'node', message: '/payments/invoice failed (500): internal error' }],
    ['deposit transport', 'deposit', '/onboarding/start request failed: error sending request for url'],
    ['deposit timeout', 'deposit', '/onboarding/start request failed: operation timed out'],
    ['deposit decode', 'deposit', '/onboarding/start decode failed: invalid type: null, expected a string at line 1 column 30'],
    ['gift transport', 'gift', { code: 'node', message: '/sponsor/request request failed: operation timed out' }],
    ['gift answer not matching the offer', 'gift', { code: 'node', message: '/sponsor/request: the answer does not match this offer' }],
    ['gift decode', 'gift', { code: 'node', message: '/sponsor/request decode failed: missing field `payment_hash`' }],
  ];
  const freed: [string, 'invoice' | 'deposit' | 'gift', unknown][] = [
    ['invoice refused (HTTP 4xx)', 'invoice', { code: 'node', message: '/payments/invoice failed (400): amount out of range' }],
    ['invoice checked before sending', 'invoice', { code: 'invalid', message: 'the amount must be between 1 sat and 1 BTC' }],
    ['invoice: money not ready', 'invoice', { code: 'not_ready', message: 'Money is not ready yet. Your box will retry automatically.' }],
    ['invoice: not sent, authority ended', 'invoice', { code: 'node', message: '/payments/invoice: not sent, its authority ended' }],
    ['deposit refused (HTTP 4xx)', 'deposit', '/onboarding/start failed (409): onboarding already started'],
    ['deposit: not authenticated', 'deposit', 'the node is not authenticated yet'],
    ['gift refused with the node\'s code', 'gift', { code: 'sponsor_purse_exhausted', message: '/sponsor/request failed (409): sponsor_purse_exhausted' }],
    ['gift: node cannot sponsor', 'gift', { code: 'sponsor_unavailable', message: 'Your node cannot run starter-bitcoin kits yet.' }],
  ];
  const attempt = async (kind: 'invoice' | 'deposit' | 'gift', fail: unknown) => {
    const source = {
      wallet: async () => channelWallet(30_000),
      introductionRead: async () => ({ node_id: SPONSOR, starter: { gift_msat: 15_000_000, expires_at: Math.floor(Date.now() / 1000) + 7_200 } }),
      sponsorRequest: async () => { throw fail; },
      invoiceCreate: async () => { throw fail; },
      fundStart: async () => { throw fail; },
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    const call = kind === 'invoice' ? guarded.invoiceCreate(15_000_000, 'a') : kind === 'deposit' ? guarded.fundStart(15_000) : guarded.sponsorRequest('bitsov://introduce#x');
    await expect(call).rejects.toBe(fail);
  };

  it.each(kept)('%s: the room stays taken (the request may exist)', async (_label, kind, fail) => {
    await attempt(kind, fail);
    expect(openInvoiceMsat()).toBe(15_000_000);
    expect(fundingGate(NODE, channelWallet(30_000), true, 50_000).roomMsat).toBe(5_000_000);
  });

  it.each(freed)('%s: the room comes back, and a server error beside it does not', async (_label, kind, fail) => {
    await attempt(kind, fail);
    expect(openInvoiceMsat()).toBe(0);
    await attempt('invoice', { code: 'node', message: '/payments/invoice failed (503): upstream unavailable' });
    expect(openInvoiceMsat()).toBe(15_000_000);
  });

  it('a kept hold ends on its own: an invoice after the hour its invoice lives, a gift when the offer ends; a deposit never does', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const start = Date.now();
      await attempt('invoice', kept[0][2]);
      vi.setSystemTime(start + 3_600_000 + 1);
      expect(openInvoiceMsat()).toBe(15_000_000);
      await readWallet(async () => channelWallet(30_000));
      expect(openInvoiceMsat()).toBe(0);
      vi.setSystemTime(start);
      resetSponsorAsks();
      await attempt('gift', kept[8][2]);
      vi.setSystemTime(start + 7_200_000 - 1_000);
      expect(openInvoiceMsat()).toBe(15_000_000);
      vi.setSystemTime(start + 7_200_000 + 1_000);
      await readWallet(async () => channelWallet(30_000));
      expect(openInvoiceMsat()).toBe(0);
      vi.setSystemTime(start);
      resetSponsorAsks();
      await attempt('deposit', kept[5][2]);
      // The box may still wait for it: it stays until the box shows it funded or not its target.
      vi.setSystemTime(start + 3 * 86_400_000);
      await readWallet(async () => channelWallet(30_000));
      expect(openInvoiceMsat()).toBe(15_000_000);
    } finally { vi.useRealTimers(); }
  });
});

describe('a late answer about an older deposit', () => {
  it('never frees a newer deposit reserved while the read was pending', async () => {
    let answer: (v: unknown) => void = () => {};
    const funded = { current_step: 'done', tier: 'full', funding_address: 'bc1q', funding_amount_sats_required: 5_000, funding_amount_sats_received: 5_000, funding_evidence: null, funded: true };
    const source = {
      wallet: async () => walletOf(10_000),
      fundStart: async () => null,
      fundState: () => new Promise((resolve) => { answer = resolve; }),
      sponsorRequestStatus: async () => { throw new Error('x'); },
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    await guarded.fundStart(5_000);
    const reading = reconcileFundingHolds(source, NODE);
    await tick();
    // A new deposit target replaces the old one while the read is out. The old one still counts until a
    // reading asked after it was replaced: it may have been paid before that.
    await guarded.fundStart(8_000);
    expect(openInvoiceMsat()).toBe(13_000_000);
    answer(funded);
    await reading;
    await readWallet(async () => walletOf(10_000));
    expect(openInvoiceMsat()).toBe(8_000_000);
  });
});

describe('a request that takes all the room and fails without proof', () => {
  it('invoice: its own error stays on screen while its hold keeps the room', async () => {
    const wallet = channelWallet(30_000);
    const source = {
      wallet: async () => wallet,
      invoiceCreate: async () => { throw { code: 'node', message: '/payments/invoice request failed: operation timed out' }; },
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    const invoice = async (msat: number) => {
      try { return { ok: true as const, value: await guarded.invoiceCreate(msat, '') }; }
      catch (e) { return { ok: false as const, error: e as { code: string; message: string } }; }
    };
    const unused = async (): Promise<never> => { throw new Error('unexpected'); };
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <WalletPage tab="receive" onTab={() => {}} onClose={() => {}}
      wallet={wallet} moneyBlocked={false} spend={null} spendGate={null}
      now={Date.now()} ownId={NODE} histories={[]} threadMessages={[]} nameOf={id => id}
      actions={{ readInvoice: unused, pay: unused, keysend: unused, invoice: invoice as never, approve: unused }}
      reads={{ messages: async () => [], fundingAddress: unused, invoiceStatus: async () => ({ state: 'waiting', amount_msat: null }) }} onRefresh={() => {}}
      fundGate={fundingGate(NODE, wallet, false, 50_000)} />, host);
    await flush();
    const input = host.querySelector<HTMLInputElement>('[data-receive-amount], input[inputmode]')!;
    input.value = '20000';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    host.querySelector<HTMLFormElement>('form.wallet-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(openInvoiceMsat()).toBe(20_000_000));
    await flush();
    expect(fundingGate(NODE, wallet, false, 50_000).full).toBe(true);
    expect(host.querySelector('[data-receive-invoice]')).toBeNull();
    const error = host.querySelector('[data-receive-error]');
    expect(error).not.toBeNull();
    expect(error!.textContent).toContain('operation timed out');
  });

  it('deposit: its own address can still be fetched when the box gives none with the deposit', async () => {
    const ADDR = 'bc1qreserveddepositxxxxxxxxxxxxxxxxxxxxxx';
    const started = { current_step: 'awaiting_funding', tier: 'full', funding_address: null,
      funding_amount_sats_required: 10_000, funding_amount_sats_received: 0, funding_evidence: null, funded: false };
    let state: unknown = null;
    const fetched: number[] = [];
    const source = {
      wallet: async () => walletOf(40_000),
      fundState: async () => state,
      fundStart: async () => { state = started; return started; },
      fundingAddress: async () => { fetched.push(1); return { address: ADDR, network: null, note: null }; },
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={guarded} ready={() => true} gate={() => fundingGate(NODE, walletOf(40_000), false, 50_000)} />, host);
    await flush();
    const amount = host.querySelector<HTMLInputElement>('#amount')!;
    amount.value = '10000';
    amount.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector<HTMLFormElement>('form.panel')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(openInvoiceMsat()).toBe(10_000_000));
    expect(fundingGate(NODE, walletOf(40_000), false, 50_000).full).toBe(true);
    await vi.waitFor(() => expect(host!.querySelector('code.address')?.textContent).toBe(ADDR));
    expect(fetched).toHaveLength(1);
    // This box's deposit can arrive only here: another box's room is not taken by it.
    expect(openInvoiceMsat(Date.now(), undefined, '12'.repeat(32))).toBe(0);
    expect(fundingGate('12'.repeat(32), walletOf(40_000), false, 50_000).full).toBe(false);
  });
});

describe('the last invoice under the ceiling', () => {
  it('stays when the unit or the language changes; only a new amount or "New request" clears it', async () => {
    const wallet = channelWallet(30_000);
    const source = {
      wallet: async () => wallet,
      invoiceCreate: async (msat: number) => ({ bolt11: 'lnbc200u1unitstay', amount_msat: msat, note: null, expires_at_ms: Date.now() + 600_000 }),
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    const invoice = async (msat: number) => ({ ok: true as const, value: await guarded.invoiceCreate(msat, '') });
    const unused = async (): Promise<never> => { throw new Error('unexpected'); };
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <WalletPage tab="receive" onTab={() => {}} onClose={() => {}}
      wallet={wallet} moneyBlocked={false} spend={null} spendGate={null}
      now={Date.now()} ownId={NODE} histories={[]} threadMessages={[]} nameOf={id => id}
      actions={{ readInvoice: unused, pay: unused, keysend: unused, invoice: invoice as never, approve: unused }}
      reads={{ messages: async () => [], fundingAddress: unused, invoiceStatus: async () => ({ state: 'waiting', amount_msat: null }) }} onRefresh={() => {}}
      fundGate={fundingGate(NODE, wallet, false, 50_000)} />, host);
    await flush();
    const input = () => host!.querySelector<HTMLInputElement>('[data-receive-amount], input[inputmode]');
    input()!.value = '20000';
    input()!.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    host.querySelector<HTMLFormElement>('form.wallet-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(host!.querySelector('[data-receive-invoice] [data-bolt11]')?.textContent).toBe('lnbc200u1unitstay'));
    // Its hold fills the room under the ceiling: it could not be made again.
    expect(fundingGate(NODE, wallet, false, 50_000).full).toBe(true);
    try {
      setDenom('btc');
      await flush();
      expect(host.querySelector('[data-receive-invoice] [data-bolt11]')?.textContent).toBe('lnbc200u1unitstay');
      setLanguagePref('da');
      await flush();
      expect(host.querySelector('[data-receive-invoice] [data-bolt11]')?.textContent).toBe('lnbc200u1unitstay');
    } finally { setDenom('sats'); setLanguagePref('en'); }
    await flush();
    expect(host.querySelector('[data-receive-invoice]')).not.toBeNull();
    // "New request" clears it (and with no room left, the form stays away).
    host.querySelector<HTMLButtonElement>('[data-receive-new]')!.click();
    await flush();
    expect(host.querySelector('[data-receive-invoice]')).toBeNull();
  });

  it('the invoice stays reachable when the ceiling fills while the on-chain tab is open', async () => {
    const [wallet, setWallet] = createSignal(channelWallet(30_000));
    const source = {
      wallet: async () => wallet(),
      invoiceCreate: async (msat: number) => ({ bolt11: 'lnbc50u1ontab', amount_msat: msat, note: null, expires_at_ms: Date.now() + 600_000 }),
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    const invoice = async (msat: number) => ({ ok: true as const, value: await guarded.invoiceCreate(msat, '') });
    const unused = async (): Promise<never> => { throw new Error('unexpected'); };
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <WalletPage tab="receive" onTab={() => {}} onClose={() => {}}
      wallet={wallet()} moneyBlocked={false} spend={null} spendGate={null}
      now={Date.now()} ownId={NODE} histories={[]} threadMessages={[]} nameOf={id => id}
      actions={{ readInvoice: unused, pay: unused, keysend: unused, invoice: invoice as never, approve: unused }}
      reads={{ messages: async () => [], fundingAddress: async () => ({ address: 'bc1qontab', network: null, note: null }), invoiceStatus: async () => ({ state: 'waiting', amount_msat: null }) }} onRefresh={() => {}}
      fundGate={fundingGate(NODE, wallet(), false, 50_000)} />, host);
    await flush();
    const input = host.querySelector<HTMLInputElement>('[data-receive-amount], input[inputmode]')!;
    input.value = '5000';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    host.querySelector<HTMLFormElement>('form.wallet-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(host!.querySelector('[data-receive-invoice] [data-bolt11]')?.textContent).toBe('lnbc50u1ontab'));
    host.querySelector<HTMLButtonElement>('[data-receive-how="onchain"]')!.click();
    await flush();
    // Money arrives elsewhere and the ceiling fills while the on-chain tab is open.
    setWallet(channelWallet(45_000));
    await flush();
    expect(fundingGate(NODE, wallet(), false, 50_000).full).toBe(true);
    expect(host.querySelector('[data-receive-invoice] [data-bolt11]')?.textContent).toBe('lnbc50u1ontab');
  });

  it('a new amount typed by the person clears the shown invoice', async () => {
    const wallet = channelWallet(10_000);
    const source = {
      wallet: async () => wallet,
      invoiceCreate: async (msat: number) => ({ bolt11: 'lnbc50u1typed', amount_msat: msat, note: null, expires_at_ms: Date.now() + 600_000 }),
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    const invoice = async (msat: number) => ({ ok: true as const, value: await guarded.invoiceCreate(msat, '') });
    const unused = async (): Promise<never> => { throw new Error('unexpected'); };
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <WalletPage tab="receive" onTab={() => {}} onClose={() => {}}
      wallet={wallet} moneyBlocked={false} spend={null} spendGate={null}
      now={Date.now()} ownId={NODE} histories={[]} threadMessages={[]} nameOf={id => id}
      actions={{ readInvoice: unused, pay: unused, keysend: unused, invoice: invoice as never, approve: unused }}
      reads={{ messages: async () => [], fundingAddress: unused, invoiceStatus: async () => ({ state: 'waiting', amount_msat: null }) }} onRefresh={() => {}}
      fundGate={fundingGate(NODE, wallet, false, 50_000)} />, host);
    await flush();
    const input = () => host!.querySelector<HTMLInputElement>('[data-receive-amount], input[inputmode]')!;
    input().value = '5000';
    input().dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    host.querySelector<HTMLFormElement>('form.wallet-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(host!.querySelector('[data-receive-invoice]')).not.toBeNull());
    input().value = '6000';
    input().dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    expect(host.querySelector('[data-receive-invoice]')).toBeNull();
  });
});

describe('a wallet answer that arrives after the box changed', () => {
  it('does nothing at all: no release, no room, no balance to show', async () => {
    const OTHER = 'cd'.repeat(32);
    markWordsSaved(OTHER);
    let box = NODE;
    const answers: (() => void)[] = [];
    const source = {
      wallet: () => new Promise<WalletOverview>((ok) => { answers.push(() => ok(walletOf(10_000))); }),
      invoiceCreate: async (msat: number) => ({ bolt11: 'lnbc1x', amount_msat: msat, note: null, expires_at_ms: Date.now() + 3_600_000 }),
      fundState: async () => null,
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: box, exempt: false }), () => 50_000);
    // An invoice for this box takes its hold; its hour passes, so the next reading of this box would release it.
    const first = guarded.invoiceCreate(20_000_000, '');
    await tick(); answers.shift()!();
    await first;
    expect(openInvoiceMsat()).toBe(20_000_000);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 2 * 3_600_000);
      // A refresh and a funding call ask this box; the box changes while their readings are out.
      const refresh = guarded.wallet();
      const call = guarded.invoiceCreate(5_000_000, '');
      await tick();
      expect(answers).toHaveLength(2);
      box = OTHER;
      for (const answer of answers.splice(0)) answer();
      await expect(refresh).rejects.toMatchObject({ code: 'beta_cap_unread' });
      await expect(call).rejects.toMatchObject({ code: 'beta_cap_unread' });
      expect(openInvoiceMsat()).toBe(20_000_000);
      // A reading of the box that is current now is the one that releases it.
      const next = guarded.wallet();
      await tick(); answers.shift()!();
      await next;
      expect(openInvoiceMsat()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});

describe('two deposit starts', () => {
  it('go one at a time, so an answer only ever retires a target the box worked on before it', async () => {
    const replies: ((v: unknown) => void)[] = [];
    const made: number[] = [];
    const source = {
      wallet: async () => walletOf(0),
      fundStart: (sats: number) => new Promise((ok) => { made.push(sats); replies.push(ok); }),
      invoiceCreate: async (msat: number) => ({ bolt11: `lnbc${msat}`, amount_msat: msat, note: null, expires_at_ms: Date.now() + 3_600_000 }),
      fundState: async () => null,
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 20_000);
    const first = guarded.fundStart(5_000);
    const second = guarded.fundStart(10_000);
    await tick(); await tick();
    // The second is not sent while the first is unanswered: the box cannot work on them out of order.
    expect(made).toEqual([5_000]);
    replies[0]({});
    await first;
    await tick(); await tick();
    expect(made).toEqual([5_000, 10_000]);
    replies[1]({});
    await second;
    await guarded.wallet();
    // The box waits for 10,000 now; that is what stays held, and an invoice gets only the rest.
    expect(openInvoiceMsat()).toBe(10_000_000);
    const invoice = await guarded.invoiceCreate(15_000_000, '') as { amount_msat: number };
    expect(invoice.amount_msat).toBe(10_000_000);
  });

  it.each([[5_000, 10_000, 10_000_000], [10_000, 5_000, 5_000_000]] as const)('a start with no answer (%i sats), then an answered one (%i): held %i msat; the first, if written last, is never shown', async (first, then, held) => {
    let n = 0;
    const source = {
      wallet: async () => walletOf(0),
      fundStart: async () => { n += 1; if (n === 1) throw { code: 'node', message: '/onboarding/start request failed: operation timed out' }; return {}; },
      fundState: async () => null,
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 20_000);
    await expect(guarded.fundStart(first)).rejects.toBeTruthy();
    await guarded.fundStart(then);
    await guarded.wallet();
    // The later one is the box's target; the first, if the box writes it after, has an address no hold carries.
    expect(openInvoiceMsat()).toBe(held);
    expect(addressShown(NODE, 'bc1qwrittenlate', first)).toBe(false);
  });
});

describe('an invoice that has expired', () => {
  it('shows no QR, no invoice text and no copy button: only that it expired, and a new request', async () => {
    const wallet = channelWallet(30_000);
    const source = {
      wallet: async () => wallet,
      invoiceCreate: async (msat: number) => ({ bolt11: 'lnbc50u1expires', amount_msat: msat, note: null, expires_at_ms: Date.now() + 600_000 }),
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    const invoice = async (msat: number) => ({ ok: true as const, value: await guarded.invoiceCreate(msat, '') });
    const unused = async (): Promise<never> => { throw new Error('unexpected'); };
    const [now, setNow] = createSignal(Date.now());
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <WalletPage tab="receive" onTab={() => {}} onClose={() => {}}
      wallet={wallet} moneyBlocked={false} spend={null} spendGate={null}
      now={now()} ownId={NODE} histories={[]} threadMessages={[]} nameOf={id => id}
      actions={{ readInvoice: unused, pay: unused, keysend: unused, invoice: invoice as never, approve: unused }}
      reads={{ messages: async () => [], fundingAddress: unused, invoiceStatus: async () => ({ state: 'waiting', amount_msat: null }) }} onRefresh={() => {}}
      fundGate={fundingGate(NODE, wallet, false, 50_000)} />, host);
    await flush();
    const input = host.querySelector<HTMLInputElement>('[data-receive-amount], input[inputmode]')!;
    input.value = '5000';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    host.querySelector<HTMLFormElement>('form.wallet-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(host!.querySelector('[data-receive-invoice] [data-wallet-qr]')).not.toBeNull());
    setNow(Date.now() + 601_000);
    await flush();
    const shown = host.querySelector('[data-receive-invoice]')!;
    expect(shown.querySelector('[data-wallet-qr]')).toBeNull();
    expect(shown.querySelector('[data-bolt11]')).toBeNull();
    expect(shown.textContent).not.toContain('lnbc50u1expires');
    expect(shown.textContent).not.toContain(t('receiveCopyInvoice'));
    expect(shown.querySelector('[data-receive-state]')?.textContent).toBe(t('extraExpired'));
    expect(shown.querySelector('[data-receive-new]')).not.toBeNull();
  });
});

describe('the line when waiting requests fill the ceiling', () => {
  it('names invoices, gifts and deposits, and says a deposit never expires, in both languages', () => {
    try {
      expect(t('fundCapOpen')).toBe('Invoices, gifts and deposits still waiting fill the ceiling. Invoices and gifts free it when paid or expired, deposits when paid, replaced or never made.');
      setLanguagePref('da');
      expect(t('fundCapOpen')).toBe('Fakturaer, gaver og indbetalinger, der venter, fylder loftet. Fakturaer og gaver frigiver det, når de er betalt eller udløbet, indbetalinger, når de er betalt, erstattet eller aldrig lavet.');
    } finally { setLanguagePref('en'); }
  });
});

describe('a deposit start the box did not answer', () => {
  it('an address the box gives later for a start it let go is never shown; the page offers to try again', async () => {
    let state: unknown = null;
    let n = 0;
    const source = {
      wallet: async () => walletOf(0),
      fundState: async () => state,
      fundStart: async (sats: number) => {
        n += 1;
        if (n === 1) throw { code: 'node', message: '/onboarding/start request failed: operation timed out' };
        return { current_step: 'funding', tier: 'full', funding_address: `bc1qanswered${sats}`, funding_amount_sats_required: sats, funding_amount_sats_received: 0, funding_evidence: null, funded: false };
      },
      fundingAddress: async () => ({ address: 'bc1qfallback', network: null, note: null }),
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    await expect(guarded.fundStart(5_000)).rejects.toBeTruthy();
    await guarded.fundStart(10_000);
    // The box writes the first start last: its address is the target now, and no room is kept for it.
    state = { current_step: 'funding', tier: 'full', funding_address: 'bc1qwrittenlate', funding_amount_sats_required: 5_000, funding_amount_sats_received: 0, funding_evidence: null, funded: false };
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={guarded} ready={() => true} gate={() => fundingGate(NODE, walletOf(0), false, 50_000)} />, host);
    await vi.waitFor(() => expect(host!.querySelector('[data-fund-unanswered]')).not.toBeNull());
    expect(host.textContent).not.toContain('bc1qwrittenlate');
    expect(host.textContent).not.toContain('bc1qfallback');
    expect(host.querySelector('code.address')).toBeNull();
    expect(host.querySelector('[data-fund-again]')!.textContent).toBe('Try again');
  });

  it('says so and offers one press to try again: it lets that start go, and the answer ends the wait', async () => {
    const ADDR = 'bc1qagainxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
    let answer = false;
    let state: unknown = null;
    const asked: number[] = [];
    const source = {
      wallet: async () => walletOf(40_000),
      fundState: async () => state,
      fundStart: async (sats: number) => {
        asked.push(sats);
        if (!answer) throw { code: 'node', message: '/onboarding/start request failed: operation timed out' };
        state = { current_step: 'funding', tier: 'full', funding_address: ADDR, funding_amount_sats_required: sats, funding_amount_sats_received: 0, funding_evidence: null, funded: false };
        return state;
      },
      fundingAddress: async () => ({ address: ADDR, network: null, note: null }),
    } as unknown as Source;
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={guarded} ready={() => true} gate={() => fundingGate(NODE, walletOf(40_000), false, 50_000)} />, host);
    await flush();
    const amount = host.querySelector<HTMLInputElement>('#amount')!;
    amount.value = '10000';
    amount.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector<HTMLFormElement>('form.panel')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(host!.querySelector('[data-fund-unanswered]')).not.toBeNull());
    expect(host.querySelector('[data-fund-unanswered] [role="status"]')!.textContent).toBe('The box did not answer. Try again, so the app knows whether an address was made.');
    expect(host.querySelector('[data-fund-again]')!.textContent).toBe('Try again');
    setLanguagePref('da');
    await flush();
    expect(host.querySelector('[data-fund-unanswered] [role="status"]')!.textContent).toBe('Boksen svarede ikke. Prøv igen, så ved appen, om der blev lavet en adresse.');
    expect(host.querySelector('[data-fund-again]')!.textContent).toBe('Prøv igen');
    // Its room stays taken until the press: the press lets it go and asks again with the same amount.
    expect(fundingGate(NODE, walletOf(40_000), false, 50_000).full).toBe(true);
    answer = true;
    host.querySelector<HTMLButtonElement>('[data-fund-again]')!.click();
    await vi.waitFor(() => expect(asked).toEqual([10_000, 10_000]));
    await vi.waitFor(() => expect(host!.querySelector('[data-fund-unanswered]')).toBeNull());
    await vi.waitFor(() => expect(host!.querySelector('code.address')?.textContent).toBe(ADDR));
    await guarded.wallet();
    expect(openInvoiceMsat(Date.now(), undefined, NODE)).toBe(10_000_000);
  });
});
