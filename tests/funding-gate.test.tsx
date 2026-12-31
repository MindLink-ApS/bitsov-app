import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { setLanguagePref } from '../src/i18n';
import { WalletPage } from '../src/control/WalletPage';
import { Fund } from '../src/App';
import { betaFundingCapFlag } from '../vite.config';
import {
  assumeWordsSavedForTests, betaCapSats, wordsRecorded, capInvoiceMsat, fundingGate, fundingSource, heldSats, markWordsSaved, wordsSaved,
  BETA_CAP_REACHED, BETA_CAP_UNREAD, INVOICE_ABOVE_ROOM, INVOICE_NO_AMOUNT, WORDS_NOT_SAVED, fundingRefusal, type FundingGate,
} from '../src/control/fundingGate';
import { asActionError } from '../src/control/state';
import type { Source } from '../src/control/source';
import type { WalletOverview } from '../src/control/types';
import { logActivity, resetActivityLog, type LoggedActivity } from '../src/control/wallet';

const NODE = 'ab'.repeat(32);
// The owner's line, in the app's one name for the words (D7: "gendannelsessætning", never "gendannelsesord").
const WORDS_DA = 'Gem din gendannelsessætning først. Så kan du sætte penge ind.';
const CAP_DA = 'Højst 50.000 sats i boksen. Det er loftet.';
const BUTTON_DA = 'Ja, jeg har skrevet den ned';
const NOTE_DA = 'Uden sætningen kan pengene ikke hentes tilbage, hvis boksen går tabt.';
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
const walletOf = (sats: number, onchain = 0): WalletOverview => ({
  balance_msat: sats * 1000, lightning_outbound_msat: (sats - onchain) * 1000, onchain_total_sats: onchain,
  channels: sats - onchain > 0 ? [{ channel_id: 'c1', peer_pubkey: '02'.padEnd(66, '1'), capacity_msat: 100_000_000, local_balance_msat: (sats - onchain) * 1000, remote_balance_msat: 0, active: true } as WalletOverview['channels'][number]] : [],
});

let host: HTMLElement | undefined;
let dispose: (() => void) | undefined;
beforeEach(() => { assumeWordsSavedForTests(false); setLanguagePref('da'); });
afterEach(() => { dispose?.(); host?.remove(); dispose = undefined; host = undefined; setLanguagePref('en'); vi.unstubAllEnvs(); });

function mountReceive(gate: FundingGate | (() => FundingGate), wallet: WalletOverview, how: 'lightning' | 'onchain' = 'lightning') {
  const fundingAddress = vi.fn(async () => ({ address: 'bc1qexampleaddressxxxxxxxxxxxxxxxxxxxxxx', network: 'bitcoin', note: null }));
  const invoice = vi.fn(async (msat: number) => ({ ok: true as const, value: { bolt11: 'lnbc1example', amount_msat: msat, expires_at_ms: Date.now() + 60_000 } }));
  const unused = async (): Promise<never> => { throw new Error('unexpected'); };
  host = document.createElement('div'); document.body.append(host);
  dispose = render(() => <WalletPage tab="receive" onTab={() => {}} onClose={() => {}}
    wallet={wallet} moneyBlocked={false} spend={null} spendGate={null}
    now={Date.now()} ownId={NODE} histories={[]} threadMessages={[]} nameOf={id => id}
    actions={{ readInvoice: unused, pay: unused, keysend: unused, invoice, approve: unused }}
    reads={{ messages: async () => [], fundingAddress, invoiceStatus: unused }} onRefresh={() => {}}
    fundGate={typeof gate === 'function' ? gate() : gate} />, host);
  if (how === 'onchain') host.querySelector<HTMLButtonElement>('[data-receive-how="onchain"]')?.click();
  return { fundingAddress, invoice };
}

function stubSource(wallet: WalletOverview | null) {
  const calls: Record<string, unknown[][]> = {};
  const hit = (name: string) => (...args: unknown[]) => { (calls[name] ??= []).push(args); return Promise.resolve({ name, args }); };
  const source = {
    wallet: vi.fn(async () => { if (!wallet) throw new Error('no read'); return wallet; }),
    // The box says that no deposit was started.
    fundState: vi.fn(async () => null),
    fundingAddress: hit('fundingAddress'), fundStart: hit('fundStart'), sponsorRequest: hit('sponsorRequest'),
    invoiceCreate: hit('invoiceCreate'), starterRequest: hit('starterRequest'), pay: hit('pay'),
  } as unknown as Source;
  return { source, calls };
}

describe('recovery words gate', () => {
  it('no record (an older box): one line, one note and one button, never an invoice form or address', async () => {
    const { fundingAddress } = mountReceive(() => fundingGate(NODE, walletOf(0), false, null), walletOf(0), 'onchain');
    await flush();
    const gate = host!.querySelector('[data-fund-words]')!;
    expect(gate.textContent).toContain(WORDS_DA);
    expect(gate.textContent).toContain(NOTE_DA);
    expect(gate.querySelectorAll('button')).toHaveLength(1);
    expect(gate.querySelector('button')!.textContent).toBe(BUTTON_DA);
    expect(host!.querySelector('[data-receive-address]')).toBeNull();
    expect(host!.querySelector('[data-receive-create]')).toBeNull();
    expect(fundingAddress).not.toHaveBeenCalled();
  });

  it('no record: pressing the button writes the record and opens funding at once', async () => {
    const { fundingAddress } = mountReceive(() => fundingGate(NODE, walletOf(0), false, null), walletOf(0), 'onchain');
    await flush();
    host!.querySelector<HTMLButtonElement>('[data-fund-words-saved]')!.click();
    await flush();
    expect(localStorage.getItem(`bitsov.words-saved.${NODE}`)).toBe('1');
    expect(wordsRecorded(NODE)).toBe(true);
    expect(host!.querySelector('[data-fund-words]')).toBeNull();
    expect(host!.querySelector('[data-receive-create]')).not.toBeNull();
    host!.querySelector<HTMLButtonElement>('[data-receive-how="onchain"]')!.click();
    await flush();
    expect(fundingAddress).toHaveBeenCalledTimes(1);
    expect(host!.querySelector('[data-receive-address]')).not.toBeNull();
  });

  it('record present (set up after this change): no button at all', async () => {
    markWordsSaved(NODE);
    mountReceive(() => fundingGate(NODE, walletOf(0), false, null), walletOf(0));
    await flush();
    expect(host!.querySelector('[data-fund-words]')).toBeNull();
    expect(host!.querySelector('[data-fund-words-saved]')).toBeNull();
    expect(host!.querySelector('[data-receive-create]')).not.toBeNull();
  });

  it('words not confirmed: every funding call is refused before it reaches the box', async () => {
    const { source, calls } = stubSource(walletOf(0));
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => null);
    for (const call of [() => guarded.fundingAddress(), () => guarded.fundStart(1000), () => guarded.sponsorRequest('link'), () => guarded.invoiceCreate(1000, '')]) {
      await expect(call()).rejects.toMatchObject({ code: WORDS_NOT_SAVED, message: WORDS_DA });
    }
    expect(Object.keys(calls)).toEqual([]);
    // The hub's starter channel is not a deposit: it is never held here.
    await guarded.starterRequest(NODE, 'id');
    expect(calls.starterRequest).toHaveLength(1);
  });

  it('words not confirmed: the deposit panel shows the words line instead of a deposit address', async () => {
    const fundState = vi.fn(async () => ({ current_step: 'awaiting_funding', tier: 'full', funding_address: 'bc1qfromstate', funding_amount_sats_required: 0, funding_amount_sats_received: 0, funding_evidence: null, funded: false }));
    const fundingAddress = vi.fn();
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={{ fundState, fundingAddress, fundStart: vi.fn() } as unknown as Source} ready={() => true}
      gate={() => fundingGate(NODE, walletOf(0), false, null)} />, host);
    await flush();
    expect(host.querySelector('[data-fund-words]')?.textContent).toContain(WORDS_DA);
    expect(host.textContent).not.toContain('bc1qfromstate');
    expect(fundingAddress).not.toHaveBeenCalled();
  });

  it('words confirmed during setup: the receive screen and the calls are unchanged', async () => {
    markWordsSaved(NODE.toUpperCase());
    expect(wordsSaved(NODE)).toBe(true);
    expect(localStorage.getItem(`bitsov.words-saved.${NODE}`)).toBe('1');
    const { fundingAddress } = mountReceive(fundingGate(NODE, walletOf(0), false, null), walletOf(0), 'onchain');
    await flush();
    expect(host!.querySelector('[data-fund-words]')).toBeNull();
    expect(host!.querySelector('[data-fund-cap]')).toBeNull();
    expect(fundingAddress).toHaveBeenCalledTimes(1);
    expect(host!.querySelector('[data-receive-address]')).not.toBeNull();
    const { source, calls } = stubSource(walletOf(0));
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => null);
    await guarded.invoiceCreate(123_000, 'x');
    expect(calls.invoiceCreate).toEqual([[123_000, 'x']]);
    expect(source.wallet).not.toHaveBeenCalled();
  });

  it('a restore from the full phrase counts as saved words', () => {
    markWordsSaved(NODE);
    expect(fundingGate(NODE, null, false, null).words).toBe(true);
  });
});

describe('beta funding cap', () => {
  it('is off unless the build sets a whole positive number', () => {
    expect(betaCapSats(undefined)).toBeNull();
    expect(betaCapSats('')).toBeNull();
    expect(betaCapSats('0')).toBeNull();
    expect(betaCapSats('5e4')).toBeNull();
    expect(betaCapSats('50000')).toBe(50_000);
    vi.stubEnv('VITE_BETA_FUNDING_CAP_SATS', '');
    expect(betaCapSats()).toBeNull();
    expect(betaFundingCapFlag({})).toBe('');
    expect(betaFundingCapFlag({ VITE_BETA_FUNDING_CAP_SATS: '0' })).toBe('');
    expect(betaFundingCapFlag({ VITE_BETA_FUNDING_CAP_SATS: ' 50000 ' })).toBe('50000');
  });

  it('cap off: no line, no balance read, amounts untouched', async () => {
    markWordsSaved(NODE);
    mountReceive(fundingGate(NODE, walletOf(90_000), false, null), walletOf(90_000));
    await flush();
    expect(host!.querySelector('[data-fund-cap]')).toBeNull();
    expect(host!.querySelector('[data-receive-create]')).not.toBeNull();
    const { source, calls } = stubSource(walletOf(90_000));
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => null);
    await guarded.invoiceCreate(80_000_000, '');
    expect(calls.invoiceCreate).toEqual([[80_000_000, '']]);
    expect(source.wallet).not.toHaveBeenCalled();
  });

  it('cap on and the box at or over it: refused before any address or invoice', async () => {
    markWordsSaved(NODE);
    const { source, calls } = stubSource(walletOf(50_000));
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    for (const call of [() => guarded.fundingAddress(), () => guarded.fundStart(1000), () => guarded.sponsorRequest('link'), () => guarded.invoiceCreate(1000, '')]) {
      await expect(call()).rejects.toMatchObject({ code: BETA_CAP_REACHED });
    }
    expect(Object.keys(calls)).toEqual([]);
    const unread = stubSource(null);
    await expect(fundingSource(() => unread.source, () => ({ nodeId: NODE, exempt: false }), () => 50_000).fundingAddress()).rejects.toBeTruthy();
    expect(unread.calls.fundingAddress).toBeUndefined();
    const { fundingAddress } = mountReceive(fundingGate(NODE, walletOf(50_000), false, 50_000), walletOf(50_000), 'onchain');
    await flush();
    expect(host!.querySelector('[data-fund-cap]')!.textContent).toBe(CAP_DA);
    expect(host!.querySelector('[data-fund-cap-reached]')).not.toBeNull();
    expect(host!.querySelector('[data-receive-address]')).toBeNull();
    expect(fundingAddress).not.toHaveBeenCalled();
  });

  it('cap on: an invoice never asks for more than the cap minus the balance', async () => {
    markWordsSaved(NODE);
    const wallet = walletOf(30_000, 10_000);
    expect(heldSats(wallet)).toBe(30_000);
    const { source, calls } = stubSource(wallet);
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    await expect(guarded.invoiceCreate(45_000_000, 'big')).rejects.toMatchObject({ code: INVOICE_ABOVE_ROOM });
    await expect(guarded.invoiceCreate(20_000_001, 'one over')).rejects.toMatchObject({ code: INVOICE_ABOVE_ROOM });
    await expect(guarded.invoiceCreate(0, 'open')).rejects.toMatchObject({ code: INVOICE_NO_AMOUNT });
    await guarded.invoiceCreate(20_000_000, 'all');
    await guarded.invoiceCreate(5_000_000, 'small');
    expect(calls.invoiceCreate).toEqual([[20_000_000, 'all'], [5_000_000, 'small']]);
    expect(capInvoiceMsat(45_000_000, fundingGate(NODE, wallet, true, 50_000))).toBe(20_000_000);
    // Invoices this app made that are still open take their share of what is left.
    logActivity([{ id: 'i:open', at: Date.now(), kind: 'invoice', direction: 'in', msat: 8_000_000, who: null, status: 'waiting', bolt11: 'lnbc1open', expiresAt: Date.now() + 600_000 } as LoggedActivity,
      { id: 'i:old', at: Date.now() - 7_200_000, kind: 'invoice', direction: 'in', msat: 9_000_000, who: null, status: 'waiting', bolt11: 'lnbc1old', expiresAt: Date.now() - 3_600_000 } as LoggedActivity,
      { id: 'i:paid', at: Date.now(), kind: 'invoice', direction: 'in', msat: 7_000_000, who: null, status: 'paid', bolt11: 'lnbc1paid', expiresAt: Date.now() + 600_000 } as LoggedActivity]);
    await expect(guarded.invoiceCreate(20_000_000, 'after')).rejects.toMatchObject({ code: INVOICE_ABOVE_ROOM });
    await guarded.invoiceCreate(12_000_000, 'after');
    expect(calls.invoiceCreate[calls.invoiceCreate.length - 1]).toEqual([12_000_000, 'after']);
    resetActivityLog();
    mountReceive(fundingGate(NODE, wallet, false, 50_000), wallet);
    await flush();
    expect(host!.querySelector('[data-fund-cap]')!.textContent).toBe(CAP_DA);
  });

  const INVOICE_SAID = [
    ['en', 'No invoice was made. There is room for at most 20,000 sats now.', 'Enter at least 1 sat.', 'The amount is lowered to at most 50,000 sats because of the ceiling.'],
    ['da', 'Der blev ikke lavet en faktura. Der er nu plads til højst 20.000 sats.', 'Indtast mindst 1 sat.', 'Beløbet sættes ned til højst 50.000 sats på grund af loftet.'],
  ] as const;

  it.each(INVOICE_SAID)('%s: an invoice above the room, or of 0, is said and never changed', async (lang, above, nothing) => {
    setLanguagePref(lang);
    markWordsSaved(NODE);
    const { source, calls } = stubSource(walletOf(30_000, 0));
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    const said = async (msat: number) => fundingRefusal(await guarded.invoiceCreate(msat, '').then(() => null, (e: unknown) => e));
    expect(await said(45_000_000)).toBe(above);
    for (const none of [0, -5_000, 999, 1_500.5, NaN]) expect(await said(none)).toBe(nothing);
    expect(calls.invoiceCreate ?? []).toEqual([]);
    // Parts of a sat are an exact amount for an invoice, and pass as they are.
    await guarded.invoiceCreate(1_500, 'exact');
    expect(calls.invoiceCreate).toEqual([[1_500, 'exact']]);
  });

  it.each(INVOICE_SAID)('%s: Receive asks for the amount it said, and room that shrank since is said, not used', async (lang, above, _nothing, lowered) => {
    setLanguagePref(lang);
    markWordsSaved(NODE);
    // The screen still counts an empty box.
    const { invoice } = mountReceive(fundingGate(NODE, walletOf(0, 0), false, 50_000, 0), walletOf(30_000, 0));
    await flush();
    const press = async (typed: string) => {
      const field = host!.querySelector<HTMLInputElement>('[data-receive-amount]')!;
      field.value = typed;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await flush();
      host!.querySelector<HTMLFormElement>('form.wallet-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    };
    await press('0');
    expect(host!.querySelector('[data-amount-invalid]')?.textContent).toBeTruthy();
    expect(invoice).not.toHaveBeenCalled();
    await press('60000');
    expect(invoice.mock.calls).toEqual([[50_000_000, '']]);
    expect(host!.querySelector('[data-receive-invoice]')).not.toBeNull();
    // By now the box itself holds 30,000: its guard answers the same press.
    const { source, calls } = stubSource(walletOf(30_000, 0));
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    invoice.mockImplementation((async (msat: number) => {
      try { return { ok: true, value: await guarded.invoiceCreate(msat, '') }; } catch (e) { return { ok: false, error: asActionError(e) }; }
    }) as never);
    await press('60001');
    await vi.waitFor(() => expect(host!.querySelector('[data-receive-error] [data-soft-summary]')?.textContent).toBe(above));
    expect(host!.querySelector('[data-receive-invoice]')).toBeNull();
    expect(host!.querySelector('[data-fund-cap-clamp]')?.textContent).toBe(lowered);
    expect(calls.invoiceCreate ?? []).toEqual([]);
  });

  it('cap on: the on-chain address shows the line, and a calm note once the box is over', async () => {
    markWordsSaved(NODE);
    const { fundingAddress } = mountReceive(fundingGate(NODE, walletOf(1_000), false, 50_000), walletOf(1_000), 'onchain');
    await flush();
    expect(fundingAddress).toHaveBeenCalledTimes(1);
    expect(host!.querySelector('[data-receive-address]')).not.toBeNull();
    expect(host!.querySelector('[data-fund-cap]')!.textContent).toBe(CAP_DA);
    expect(host!.querySelector('[data-fund-cap-onchain]')!.textContent).toBe('En adresse kan tage imod mere end loftet. Send højst 49.000 sats.');
    dispose!(); host!.remove();
    mountReceive(fundingGate(NODE, walletOf(60_000), false, 50_000), walletOf(60_000), 'onchain');
    await flush();
    expect(host!.querySelector('[data-fund-cap-reached]')!.textContent).toBe('Din boks har nået loftet. Sæt ikke mere ind.');
    expect(host!.querySelector('[data-fund-cap-over]')!.textContent).toBe('Din boks er over loftet.');
    expect(host!.textContent).not.toMatch(/blok|afvis.*betaling/i);
  });

  it('pending on-chain coins are already inside the on-chain total: counted once, not twice', () => {
    // The node's on-chain total includes unconfirmed coins (both backends); the categories overlap.
    const wallet: WalletOverview = { balance_msat: 0, lightning_outbound_msat: 0, onchain_total_sats: 30_000, onchain_pending_sats: 20_000, channels: [] };
    expect(heldSats(wallet)).toBe(30_000);
    expect(fundingGate(NODE, wallet, true, 50_000, 0)).toMatchObject({ full: false, roomMsat: 20_000_000 });
    // A pending figure with no total still counts.
    expect(heldSats({ balance_msat: 0, lightning_outbound_msat: 0, onchain_pending_sats: 7_000, channels: [] })).toBe(7_000);
  });

  it('open invoices that take what is left make the gate full, from the same number as the room, and say why', async () => {
    const wallet = walletOf(30_000, 30_000);
    const gate = fundingGate(NODE, wallet, true, 50_000, 20_000_000);
    expect(gate).toMatchObject({ roomMsat: 0, full: true, openFull: true });
    expect(fundingGate(NODE, walletOf(50_000, 50_000), true, 50_000, 0)).toMatchObject({ roomMsat: 0, full: true, openFull: false });
    markWordsSaved(NODE);
    mountReceive(gate, wallet);
    await flush();
    expect(host!.querySelector('[data-fund-cap-reached]')).toBeNull();
    expect(host!.querySelector('[data-fund-cap-open]')!.textContent).toBe('Åbne fakturaer fylder loftet op. Vent, til de er betalt eller udløbet.');
    expect(host!.querySelector('[data-receive-create]')).toBeNull();
    // The guarded call refuses with the same reason.
    logActivity([{ id: 'i:open', at: Date.now(), kind: 'invoice', direction: 'in', msat: 20_000_000, who: null, status: 'waiting', bolt11: 'lnbc1open', expiresAt: Date.now() + 600_000 } as LoggedActivity]);
    const { source, calls } = stubSource(wallet);
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    await expect(guarded.fundingAddress()).rejects.toMatchObject({ code: BETA_CAP_REACHED, message: 'Åbne fakturaer fylder loftet op. Vent, til de er betalt eller udløbet.' });
    expect(calls.fundingAddress).toBeUndefined();
    resetActivityLog();
  });

  it('room below one sat is no room: nothing passes through, and the room is whole sats', async () => {
    const wallet = walletOf(30_000, 30_000);
    expect(fundingGate(NODE, wallet, true, 50_000, 19_999_001)).toMatchObject({ roomMsat: 0, full: true });
    expect(fundingGate(NODE, wallet, true, 50_000, 19_998_500).roomMsat).toBe(1_000);
    logActivity([{ id: 'i:open', at: Date.now(), kind: 'invoice', direction: 'in', msat: 19_999_500, who: null, status: 'waiting', bolt11: 'lnbc1open', expiresAt: Date.now() + 600_000 } as LoggedActivity]);
    markWordsSaved(NODE);
    const { source, calls } = stubSource(wallet);
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    await expect(guarded.invoiceCreate(0, 'open')).rejects.toMatchObject({ code: BETA_CAP_REACHED });
    await expect(guarded.invoiceCreate(400, 'tiny')).rejects.toMatchObject({ code: BETA_CAP_REACHED });
    expect(calls.invoiceCreate).toBeUndefined();
    resetActivityLog();
  });

  it('at the cap, a deposit already under way keeps its progress and "funding seen"; its address gives way to the line that nothing more is sent', async () => {
    markWordsSaved(NODE);
    const full = () => fundingGate(NODE, walletOf(50_000, 50_000), true, 50_000, 0);
    const state = { current_step: 'awaiting_funding', tier: 'full', funding_address: 'bc1qfromstate', funding_amount_sats_required: 10_000, funding_amount_sats_received: 4_000, funding_evidence: null, funded: false };
    const fundState = vi.fn(async () => state);
    const fundingAddress = vi.fn();
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={{ fundState, fundingAddress, fundStart: vi.fn() } as unknown as Source} ready={() => true} gate={full} />, host);
    await flush();
    // The box holds the ceiling: an address takes any amount, so it is not shown.
    expect(host.textContent).not.toContain('bc1qfromstate');
    expect(host.querySelector('[data-fund-send-nothing]')).not.toBeNull();
    expect(host.querySelector('.progress')).not.toBeNull();
    expect(host.querySelector('[data-fund-cap-reached]')).not.toBeNull();
    dispose(); host.remove();
    // No address in the record: none is asked for, and no start form is offered.
    const noAddress = vi.fn(async () => ({ ...state, funding_address: null }));
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={{ fundState: noAddress, fundingAddress, fundStart: vi.fn() } as unknown as Source} ready={() => true} gate={full} />, host);
    await flush();
    expect(fundingAddress).not.toHaveBeenCalled();
    expect(host.querySelector('.progress')).not.toBeNull();
    dispose(); host.remove();
    const nothing = vi.fn(async () => null);
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={{ fundState: nothing, fundingAddress, fundStart: vi.fn() } as unknown as Source} ready={() => true} gate={full} />, host);
    await flush();
    expect(host.querySelector('[data-fund-start]')).toBeNull();
    dispose(); host.remove();
    const funded = vi.fn(async () => ({ ...state, funded: true, funding_amount_sats_received: 10_000 }));
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={{ fundState: funded, fundingAddress, fundStart: vi.fn() } as unknown as Source} ready={() => true} gate={full} />, host);
    await flush();
    expect(host.querySelector('.funded')).not.toBeNull();
  });

  it.each([
    ['da', 'reached', 'Din boks har nået loftet. Sæt ikke mere ind.'],
    ['en', 'reached', 'Your box has reached the ceiling. Add nothing more.'],
    ['da', 'unread', 'Saldoen er ikke læst endnu. Prøv igen om lidt.'],
    ['en', 'unread', 'The balance is not read yet. Try again soon.'],
  ] as const)('%s, cap %s on a fresh read behind a stale gate: the deposit panel says the real line, never [object Object]', async (lang, why, line) => {
    setLanguagePref(lang);
    markWordsSaved(NODE);
    const stale = () => fundingGate(NODE, walletOf(1_000, 1_000), true, 50_000, 0);
    const fresh = why === 'reached' ? walletOf(50_000, 50_000) : null;
    const mount = (state: unknown) => {
      const { source } = stubSource(fresh);
      const fundState = vi.fn(async () => state);
      const guarded = fundingSource(() => ({ ...source, fundState } as unknown as Source), () => ({ nodeId: NODE, exempt: false }), () => 50_000);
      host = document.createElement('div'); document.body.append(host);
      dispose = render(() => <Fund source={guarded} ready={() => true} gate={stale} />, host);
    };
    // A new deposit: the start is refused at the box's fresh balance.
    mount(null);
    await flush();
    host!.querySelector<HTMLFormElement>('form.panel')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(host!.querySelector('[data-fund-refused]')?.textContent).toBe(line));
    expect(host!.textContent).not.toContain('[object Object]');
    dispose!(); host!.remove();
    // A deposit under way without an address: the fallback address request is refused the same way.
    mount({ current_step: 'awaiting_funding', tier: 'full', funding_address: null, funding_amount_sats_required: 10_000, funding_amount_sats_received: 0, funding_evidence: null, funded: false });
    await vi.waitFor(() => expect(host!.querySelector('[data-fund-refused]')?.textContent).toBe(line));
    expect(host!.textContent).not.toContain('[object Object]');
  });

  it('cap on: a deposit never asks the box to reach more than the ceiling: what it holds, plus at most what is left', async () => {
    markWordsSaved(NODE);
    const wallet = walletOf(30_000, 10_000);
    const { source, calls } = stubSource(wallet);
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    await guarded.fundStart(50_000);
    await guarded.fundStart(4_294_967_295);
    await guarded.fundStart(5_000);
    // The box counts a deposit by its whole balance: 30,000 held and 20,000 more is 50,000 to reach.
    expect(calls.fundStart.map((c) => c[0])).toEqual([50_000, 50_000, 35_000]);
    // The host is told what is added, and sets the number from its own read.
    expect(calls.fundStart.map((c) => c[3])).toEqual([20_000, 20_000, 5_000]);
    // Open invoices take their share here too.
    logActivity([{ id: 'i:open', at: Date.now(), kind: 'invoice', direction: 'in', msat: 8_000_000, who: null, status: 'waiting', bolt11: 'lnbc1open', expiresAt: Date.now() + 600_000 } as LoggedActivity]);
    await guarded.fundStart(50_000);
    expect(calls.fundStart[3][0]).toBe(42_000);
    resetActivityLog();
    // No ceiling in the build: the typed number, as before.
    const open = stubSource(wallet);
    await fundingSource(() => open.source, () => ({ nodeId: NODE, exempt: false }), () => null).fundStart(900_000);
    expect(open.calls.fundStart).toEqual([[900_000]]);
  });

  // A box as it answers about a deposit (read from the box's own handlers): a start writes the balance it is asked to
  // reach in place of any earlier record, with step "funding" and nothing received; a read says what the box holds,
  // and "funding-seen" once it holds what was asked. One that asks for nothing is told as no deposit.
  function boxWithDeposits(first: WalletOverview) {
    let wallet = first;
    let asked: number | null = null;
    // What the box itself counts, when that is less than the page's figure (coins not yet confirmed).
    let counted: number | null = null;
    const record = (received: number) => {
      const seen = asked! > 0 && received >= asked!;
      return { current_step: seen ? 'funding-seen' : 'funding', tier: 'full', funding_address: 'bc1qfromstart', funding_amount_sats_required: asked!,
        funding_amount_sats_received: received, funding_evidence: seen ? 'wallet_balance_observed' : null, funded: seen };
    };
    const { source, calls } = stubSource(first);
    const walletRead = vi.fn(async () => wallet);
    const fundState = vi.fn(async () => (asked ? record(counted ?? heldSats(wallet)!) : null));
    const fundStart = vi.fn(async (sats: number, _words?: boolean, end?: boolean) => {
      if (sats === 0 && !end) throw 'the funding amount must be at least 1 sat';
      asked = sats;
      return record(0);
    });
    const guarded = fundingSource(() => ({ ...source, wallet: walletRead, fundState, fundStart } as unknown as Source), () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    return { guarded, calls, fundStart, fundState, holds: (next: WalletOverview) => { wallet = next; }, counts: (sats: number) => { counted = sats; } };
  }
  const submitDeposit = () => host!.querySelector<HTMLFormElement>('form.panel')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  const DEPOSIT_TAKES_DA = 'En indbetaling, du har startet, optager resten af loftet.';

  it('the deposit form starts at what fits, says when a typed amount is lowered, and asks the box for no more', async () => {
    markWordsSaved(NODE);
    const wallet = walletOf(20_000, 20_000);
    const { guarded, fundStart } = boxWithDeposits(wallet);
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={guarded} ready={() => true} gate={() => fundingGate(NODE, wallet, false, 50_000, 0)} />, host);
    await flush();
    const field = () => host!.querySelector<HTMLInputElement>('#amount')!;
    expect(field().value).toBe('30000');
    expect(host!.querySelector('[data-fund-cap-clamp]')).toBeNull();
    field().value = '45000';
    field().dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    expect(host!.querySelector('[data-fund-cap-clamp]')!.textContent).toBe('Beløbet sættes ned til højst 30.000 sats på grund af loftet.');
    submitDeposit();
    await vi.waitFor(() => expect(fundStart).toHaveBeenCalledTimes(1));
    // 30,000 more for a box that holds 20,000: the box is asked to reach 50,000, never more.
    expect(fundStart.mock.calls[0][0]).toBe(50_000);
    // The deposit is under way: its own panel keeps its address and its words, with the most to send beside the address.
    await vi.waitFor(() => expect(host!.textContent).toContain('bc1qfromstart'));
    expect(host!.querySelector('[data-fund-cap-onchain]')!.textContent).toBe('En adresse kan tage imod mere end loftet. Send højst 30.000 sats.');
    expect(host!.textContent).toContain('Venter på din indbetaling.');
    expect(host!.querySelector('[data-fund-cap-open]')!.textContent).toBe(DEPOSIT_TAKES_DA);
  });

  it.each([[50_000, 10_000, '40000'], [10_000, 0, '10000'], [200_000, 0, '50000'], [null, 0, '50000']] as const)(
    'ceiling %s with %s sats in the box: the deposit field starts at %s', async (cap, held, starts) => {
      markWordsSaved(NODE);
      const wallet = walletOf(held, held);
      host = document.createElement('div'); document.body.append(host);
      dispose = render(() => <Fund source={{ fundState: vi.fn(async () => null), fundingAddress: vi.fn(), fundStart: vi.fn() } as unknown as Source} ready={() => true}
        gate={() => fundingGate(NODE, wallet, false, cap, 0)} />, host);
      await flush();
      expect(host.querySelector<HTMLInputElement>('#amount')!.value).toBe(starts);
    });

  it('a box that holds money is topped up: the box is asked for the balance to reach, and nothing is told as seen before it is', async () => {
    markWordsSaved(NODE);
    const wallet = walletOf(30_000, 30_000);
    const { guarded, fundStart } = boxWithDeposits(wallet);
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={guarded} ready={() => true} gate={() => fundingGate(NODE, wallet, false, 50_000, 0)} />, host);
    await flush();
    expect(host.querySelector<HTMLInputElement>('#amount')!.value).toBe('20000');
    submitDeposit();
    await vi.waitFor(() => expect(fundStart).toHaveBeenCalledTimes(1));
    // 20,000 more for a box that holds 30,000: the box is asked to reach 50,000.
    expect(fundStart.mock.calls[0][0]).toBe(50_000);
    await vi.waitFor(() => expect(host!.textContent).toContain('bc1qfromstart'));
    // Nothing was sent yet: no "seen", the 30,000 the box holds of the 50,000, and 20,000 still to send.
    expect(host!.querySelector('.funded')).toBeNull();
    expect(host!.querySelector('.progress .numbers')!.textContent).toMatch(/^30\D000 sats af 50\D000 sats registreret$/);
    expect(host!.querySelector('[data-fund-cap-onchain]')!.textContent).toBe('En adresse kan tage imod mere end loftet. Send højst 20.000 sats.');
    expect(fundingGate(NODE, wallet, true, 50_000, 0)).toMatchObject({ depositMsat: 20_000_000, roomMsat: 0, depositFull: true });
  });

  it('a deposit that was started is money on its way: it takes room like an open invoice, until it has arrived', async () => {
    markWordsSaved(NODE);
    const wallet = walletOf(10_000, 10_000);
    const box = boxWithDeposits(wallet);
    expect(fundingGate(NODE, wallet, true, 50_000, 0).roomMsat).toBe(40_000_000);
    await box.guarded.fundStart(25_000);
    expect(box.fundStart.mock.calls[0][0]).toBe(35_000);
    await box.guarded.invoiceCreate(15_000_000, 'beside');
    expect(box.calls.invoiceCreate).toEqual([[15_000_000, 'beside']]);
    expect(fundingGate(NODE, wallet, true, 50_000, 0)).toMatchObject({ roomMsat: 15_000_000, full: false, depositMsat: 25_000_000, depositFull: false });
    // What has arrived is in the balance; only the rest is on its way, and the room stays the same.
    const part = walletOf(15_000, 15_000);
    box.holds(part);
    expect(fundingGate(NODE, part, true, 50_000, 0)).toMatchObject({ roomMsat: 15_000_000, depositMsat: 20_000_000 });
    // All of it has arrived: nothing is on its way, though nobody opened the deposit panel again.
    const all = walletOf(35_000, 35_000);
    box.holds(all);
    expect(fundingGate(NODE, all, true, 50_000, 0)).toMatchObject({ roomMsat: 15_000_000, depositMsat: 0, full: false });
    // One that fills the ceiling says so in its own words, with the place of its address, and no invoice or address is made beside it.
    const filled = fundingGate(NODE, wallet, true, 50_000, 0, 40_000_000);
    expect(filled).toMatchObject({ roomMsat: 0, full: true, openFull: true, depositFull: true });
    mountReceive(filled, wallet);
    await flush();
    expect(host!.querySelector('[data-fund-cap-open]')!.textContent).toBe(DEPOSIT_TAKES_DA);
    expect(host!.querySelector('[data-fund-deposit-where]')!.textContent).toBe('Adressen står i Indstillinger → Tegnebog. Der kan du stoppe den.');
    expect(host!.textContent).not.toMatch(/på vej/);
    expect(host!.querySelector('[data-receive-create]')).toBeNull();
  });

  it('the balance read asks the box about a deposit too: one that is seen is not counted after money is spent, and a new page learns of one under way', async () => {
    markWordsSaved(NODE);
    const box = boxWithDeposits(walletOf(0));
    await box.guarded.fundStart(30_000);
    expect(fundingGate(NODE, walletOf(0), true, 50_000, 0)).toMatchObject({ roomMsat: 20_000_000, depositMsat: 30_000_000 });
    // The deposit panel is closed. The money arrives and the box says it is seen; then some of it is spent.
    box.holds(walletOf(30_000, 30_000));
    const reads = box.fundState.mock.calls.length;
    await box.guarded.wallet();
    await flush();
    expect(box.fundState.mock.calls.length).toBe(reads + 1);
    const spent = walletOf(10_000, 10_000);
    box.holds(spent);
    expect(fundingGate(NODE, spent, true, 50_000, 0)).toMatchObject({ roomMsat: 40_000_000, depositMsat: 0, full: false });
    // Seen: later balance reads ask the box nothing more about it.
    await box.guarded.wallet();
    await flush();
    expect(box.fundState.mock.calls.length).toBe(reads + 1);
    // A page that knows nothing yet (the app was opened again) learns of a deposit under way with its first balance read.
    const later = boxWithDeposits(spent);
    await later.guarded.fundStart(40_000);
    assumeWordsSavedForTests(false); markWordsSaved(NODE);
    expect(fundingGate(NODE, spent, true, 50_000, 0).depositMsat).toBe(0);
    await later.guarded.wallet();
    await flush();
    expect(fundingGate(NODE, spent, true, 50_000, 0)).toMatchObject({ depositMsat: 40_000_000, full: true, depositFull: true });
    // No ceiling in the build: the balance read asks nothing else.
    const open = boxWithDeposits(spent);
    const plain = fundingSource(() => ({ wallet: async () => spent, fundState: open.fundState } as unknown as Source), () => ({ nodeId: NODE, exempt: false }), () => null);
    await plain.wallet();
    await flush();
    expect(open.fundState).not.toHaveBeenCalled();
  });

  it('an answer about a deposit that was asked for before a stop never puts the stopped deposit back', async () => {
    markWordsSaved(NODE);
    const held = walletOf(20_000, 20_000);
    const box = boxWithDeposits(held);
    await box.guarded.fundStart(30_000);
    expect(fundingGate(NODE, held, true, 50_000, 0)).toMatchObject({ depositMsat: 30_000_000, full: true });
    // The balance read asks the box about the deposit; that answer is slow.
    const underWay = await box.fundState();
    let late!: (v: typeof underWay) => void;
    box.fundState.mockImplementationOnce(() => new Promise<typeof underWay>((resolve) => { late = resolve; }));
    await box.guarded.wallet();
    await flush();
    expect(late).toBeTypeOf('function');
    // Meanwhile the person stops the deposit.
    await box.guarded.fundStart(0, undefined, true);
    expect(fundingGate(NODE, held, true, 50_000, 0)).toMatchObject({ depositMsat: 0, roomMsat: 30_000_000 });
    // The slow answer still tells of the deposit as it was: it is older than the stop, and changes nothing.
    late(underWay);
    await flush();
    expect(fundingGate(NODE, held, true, 50_000, 0)).toMatchObject({ depositMsat: 0, roomMsat: 30_000_000, full: false });
    // The same for a read by the deposit panel that was out while the stop was answered.
    await box.guarded.fundStart(30_000);
    const again = await box.fundState();
    box.fundState.mockImplementationOnce(() => new Promise<typeof underWay>((resolve) => { late = resolve; }));
    const panelRead = box.guarded.fundState();
    await flush();
    await box.guarded.fundStart(0, undefined, true);
    late(again);
    await panelRead;
    expect(fundingGate(NODE, held, true, 50_000, 0)).toMatchObject({ depositMsat: 0, roomMsat: 30_000_000, full: false });
  });

  it('a deposit can be stopped: part of it arrives, the person sends no more, and an invoice for the rest is made', async () => {
    markWordsSaved(NODE);
    const [wallet, setWallet] = createSignal(walletOf(0));
    const box = boxWithDeposits(wallet());
    const gate = () => fundingGate(NODE, wallet(), false, 50_000, 0);
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={box.guarded} ready={() => true} gate={gate} />, host);
    await flush();
    // One press on the number already in the field: the whole room.
    expect(host.querySelector<HTMLInputElement>('#amount')!.value).toBe('50000');
    submitDeposit();
    await vi.waitFor(() => expect(host!.textContent).toContain('bc1qfromstart'));
    expect(gate()).toMatchObject({ full: true, depositFull: true });
    expect(host!.querySelector('[data-fund-stop]')!.textContent).toBe('Stop indbetalingen');
    // 20,000 arrive, and no more will.
    const part = walletOf(20_000, 20_000);
    box.holds(part); setWallet(part);
    await flush();
    expect(host!.querySelector('[data-fund-cap-onchain]')!.textContent).toBe('En adresse kan tage imod mere end loftet. Send højst 30.000 sats.');
    host!.querySelector<HTMLButtonElement>('[data-fund-stop]')!.click();
    await vi.waitFor(() => expect(box.fundStart).toHaveBeenCalledTimes(2));
    // The box is asked to reach nothing, so it waits for nothing more; the 20,000 that came are in the box, and the form is back.
    expect(box.fundStart.mock.calls[1]).toEqual([0, undefined, true]);
    await vi.waitFor(() => expect(host!.querySelector<HTMLInputElement>('#amount')?.value).toBe('30000'));
    expect(host!.querySelector('[data-fund-stop]')).toBeNull();
    expect(gate()).toMatchObject({ full: false, roomMsat: 30_000_000, depositMsat: 0 });
    await box.guarded.invoiceCreate(30_000_000, 'the rest');
    expect(box.calls.invoiceCreate).toEqual([[30_000_000, 'the rest']]);
  });

  it('a stop asks the box for nothing, whatever the page or the box counts, and needs no read: it never makes the box wait', async () => {
    markWordsSaved(NODE);
    // 20,000 sats are on their way on-chain: the page counts them, the box's own figure is still nothing.
    const wallet = unconfirmed(0, 20_000);
    const box = boxWithDeposits(wallet);
    box.counts(0);
    await box.guarded.fundStart(30_000);
    // They count toward the deposit once they confirm: the box is asked to reach them plus the 30,000.
    expect(box.fundStart.mock.calls[0][0]).toBe(50_000);
    await box.guarded.fundStart(0, undefined, true);
    expect(box.fundStart.mock.calls[1]).toEqual([0, undefined, true]);
    // The box counts part of it, and the box's deposit read fails: the stop still asks for nothing, and reads nothing.
    await box.guarded.fundStart(30_000);
    box.counts(12_000);
    const reads = box.fundState.mock.calls.length;
    box.fundState.mockRejectedValue(new Error('the box link dropped'));
    await box.guarded.fundStart(0, undefined, true);
    expect(box.fundStart.mock.calls[3]).toEqual([0, undefined, true]);
    expect(box.fundState.mock.calls.length).toBe(reads);
  });

  const SEND_NOTHING_DA = 'Send ikke mere til denne adresse.';
  const addressShown = () => !!host!.querySelector('svg.qr') || !!host!.querySelector('code.address') || host!.textContent!.includes('Send bitcoin på kæden til denne adresse');

  it('after a stop the box says "funding" for nothing with a fresh address: no QR, no address, and the form is back', async () => {
    markWordsSaved(NODE);
    const [wallet, setWallet] = createSignal(walletOf(0));
    const box = boxWithDeposits(wallet());
    const gate = () => fundingGate(NODE, wallet(), false, 50_000, 0);
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={box.guarded} ready={() => true} gate={gate} />, host);
    await flush();
    submitDeposit();
    await vi.waitFor(() => expect(host!.textContent).toContain('bc1qfromstart'));
    const part = walletOf(20_000, 20_000);
    box.holds(part); setWallet(part);
    await flush();
    // The box, as it answers after a stop: a fresh record that asks for nothing, with a fresh address.
    const lagging = { current_step: 'funding', tier: 'full', funding_address: 'bc1qafterstop', funding_amount_sats_required: 0,
      funding_amount_sats_received: 0, funding_evidence: null, funded: false };
    const before = { ...lagging, funding_address: 'bc1qfromstart', funding_amount_sats_required: 50_000, funding_amount_sats_received: 20_000 };
    box.fundState.mockImplementation(async () => (box.fundStart.mock.calls.length >= 2 ? lagging : before));
    host!.querySelector<HTMLButtonElement>('[data-fund-stop]')!.click();
    await vi.waitFor(() => expect(box.fundStart).toHaveBeenCalledTimes(2));
    await flush(); await flush();
    expect(host!.textContent).not.toContain('bc1qafterstop');
    expect(addressShown()).toBe(false);
    await vi.waitFor(() => expect(host!.querySelector('#amount')).not.toBeNull());
  });

  it('under a ceiling, a deposit under way that the box already holds shows no address to send more to', async () => {
    markWordsSaved(NODE);
    const wallet = walletOf(20_000, 20_000);
    const fund = { current_step: 'funding', tier: 'full', funding_address: 'bc1qfromstart', funding_amount_sats_required: 20_000,
      funding_amount_sats_received: 0, funding_evidence: null, funded: false };
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={{ fundState: vi.fn(async () => fund), fundingAddress: vi.fn(), fundStart: vi.fn() } as unknown as Source}
      ready={() => true} gate={() => fundingGate(NODE, wallet, false, 50_000, 0)} />, host);
    await vi.waitFor(() => expect(host!.querySelector('.progress')).not.toBeNull());
    expect(addressShown()).toBe(false);
    expect(host!.querySelector('[data-fund-send-nothing]')?.textContent).toBe(SEND_NOTHING_DA);
  });

  // A box with an anchor channel keeps 25,000 sats on-chain as a reserve: the page counts them (onchain_total), the
  // box's own count (balance_msat, the figure its deposit poll compares) does not.
  const anchored = (boxSats: number, onchain: number): WalletOverview => ({
    balance_msat: boxSats * 1000, lightning_outbound_msat: 0, onchain_total_sats: onchain, anchor_reserve_sats: 25_000, channels: [],
  } as WalletOverview);
  const funding = (required: number, received: number, address = 'bc1qfromstart') => ({ current_step: 'funding', tier: 'full', funding_address: address,
    funding_amount_sats_required: required, funding_amount_sats_received: received, funding_evidence: null, funded: false });

  it('a deposit asks the box to reach its own count plus the amount, never the page count that holds an anchor reserve', async () => {
    markWordsSaved(NODE);
    // The box counts 19,900; the page counts 44,800 (25,000 reserve and 19,900 in a channel). 5,200 fit under the ceiling.
    const wallet = { ...anchored(19_900, 25_000), channels: [{ channel_id: 'c1', peer_pubkey: '02'.padEnd(66, '1'), capacity_msat: 50_000_000,
      local_balance_msat: 19_800_000, remote_balance_msat: 0, active: true }] } as WalletOverview;
    const { source, calls } = stubSource(wallet);
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    expect(fundingGate(NODE, wallet, true, 50_000, 0).roomMsat).toBe(5_200_000);
    await guarded.fundStart(5_200);
    expect(calls.fundStart.map((c) => c[0])).toEqual([25_100]);
  });

  it('Stop stays while the box itself has not counted the deposit, also when the page counts it all', async () => {
    markWordsSaved(NODE);
    // The page counts 45,000 (reserve included), above the 30,000 asked; the box counts 20,000.
    const wallet = anchored(20_000, 45_000);
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={{ fundState: vi.fn(async () => funding(30_000, 20_000)), fundingAddress: vi.fn(), fundStart: vi.fn() } as unknown as Source}
      ready={() => true} gate={() => fundingGate(NODE, wallet, false, 50_000, 0)} />, host);
    await vi.waitFor(() => expect(host!.querySelector('.progress')).not.toBeNull());
    expect(host!.querySelector('[data-fund-stop]')).not.toBeNull();
  });

  it('a record the box rewrote for a friend it joined is no deposit: it takes no room', async () => {
    markWordsSaved(NODE);
    const wallet = walletOf(44_000, 44_000);
    const { source } = stubSource(wallet);
    const joined = { ...funding(50_000, 50_000, 'bc1qold'), current_step: 'connecting' };
    const guarded = fundingSource(() => ({ ...source, fundState: vi.fn(async () => joined) } as unknown as Source), () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    await guarded.fundState();
    expect(fundingGate(NODE, wallet, true, 50_000, 0)).toMatchObject({ depositMsat: 0, roomMsat: 6_000_000, full: false });
  });

  it('after a stop the form is back, and a deposit started after it, anywhere, shows its address', async () => {
    markWordsSaved(NODE);
    const wallet = walletOf(20_000, 20_000);
    let record: ReturnType<typeof funding> | null = funding(50_000, 20_000);
    const fundStart = vi.fn(async (_sats: number, _w?: boolean, end?: boolean) => (end ? { ...funding(0, 0), funding_address: null } : funding(50_000, 0)));
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={{ fundState: vi.fn(async () => record), fundingAddress: vi.fn(), fundStart } as unknown as Source}
      ready={() => true} gate={() => fundingGate(NODE, wallet, false, 50_000, 0)} />, host);
    await vi.waitFor(() => expect(host!.querySelector('[data-fund-stop]')).not.toBeNull());
    record = { ...funding(0, 0, 'bc1qafterstop') };
    host!.querySelector<HTMLButtonElement>('[data-fund-stop]')!.click();
    await vi.waitFor(() => expect(fundStart).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(host!.querySelector('#amount')).not.toBeNull());
    expect(addressShown()).toBe(false);
    // A deposit started elsewhere (another window, or Receive) takes its place: its address is shown.
    record = funding(40_000, 15_000, 'bc1qnewdeposit');
    await new Promise((r) => setTimeout(r, 3_200));
    await flush();
    expect(host!.textContent).toContain('bc1qnewdeposit');
  }, 10_000);

  // Coins on their way on-chain, as a real box tells them: in onchain_total, not yet in its own balance figure.
  const unconfirmed = (boxSats: number, onchain: number): WalletOverview => ({
    balance_msat: boxSats * 1000, lightning_outbound_msat: 0, onchain_total_sats: onchain, anchor_reserve_sats: 0, channels: [],
  } as WalletOverview);

  it('a deposit beside coins still on their way asks the box to reach them plus the whole amount, and says to send that amount', async () => {
    markWordsSaved(NODE);
    // 20,000 are on their way: the box's own figure is still 0.
    const wallet = unconfirmed(0, 20_000);
    const box = boxWithDeposits(wallet);
    box.counts(0);
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={box.guarded} ready={() => true} gate={() => fundingGate(NODE, wallet, false, 50_000, 0)} />, host);
    await flush();
    expect(host.querySelector<HTMLInputElement>('#amount')!.value).toBe('30000');
    submitDeposit();
    await vi.waitFor(() => expect(box.fundStart).toHaveBeenCalledTimes(1));
    expect(box.fundStart.mock.calls[0][0]).toBe(50_000);
    await vi.waitFor(() => expect(host!.querySelector('[data-fund-cap-onchain]')?.textContent).toBe('En adresse kan tage imod mere end loftet. Send højst 30.000 sats.'));
  });

  it('Stop ends a deposit by asking the box for nothing, and a panel opened again after it shows the form, not the address', async () => {
    markWordsSaved(NODE);
    const box = boxWithDeposits(walletOf(20_000));
    const gate = () => fundingGate(NODE, walletOf(19_979), false, 50_000, 0);
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={box.guarded} ready={() => true} gate={() => fundingGate(NODE, walletOf(20_000), false, 50_000, 0)} />, host);
    await flush();
    submitDeposit();
    await vi.waitFor(() => expect(host!.querySelector('[data-fund-stop]')).not.toBeNull());
    host!.querySelector<HTMLButtonElement>('[data-fund-stop]')!.click();
    await vi.waitFor(() => expect(box.fundStart).toHaveBeenCalledTimes(2));
    expect(box.fundStart.mock.calls[1]).toEqual([0, undefined, true]);
    // A paid message goes out before the box looks again, and the panel is opened again.
    box.holds(walletOf(19_979));
    dispose(); host.remove();
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={box.guarded} ready={() => true} gate={gate} />, host);
    await vi.waitFor(() => expect(host!.querySelector('#amount')).not.toBeNull());
    expect(addressShown()).toBe(false);
    expect(host!.querySelector('[data-fund-stop]')).toBeNull();
  });

  it('a start tells the host the amount itself, so the host sets the number from its own read', async () => {
    markWordsSaved(NODE);
    const { source, calls } = stubSource(walletOf(30_000, 10_000));
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    await guarded.fundStart(45_000);
    // 20,000 fit: the box is asked to reach 50,000, and the host is told the 20,000 added.
    expect(calls.fundStart[0][0]).toBe(50_000);
    expect(calls.fundStart[0][3]).toBe(20_000);
  });

  it('after a stop the form says the old address still takes coins, also when the panel is opened again; a new start clears it', async () => {
    markWordsSaved(NODE);
    const box = boxWithDeposits(walletOf(20_000));
    const gate = () => fundingGate(NODE, walletOf(20_000), false, 50_000, 0);
    const OLD_DA = 'Den gamle adresse tager stadig imod penge. Send ikke mere til den.';
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={box.guarded} ready={() => true} gate={gate} />, host);
    await flush();
    submitDeposit();
    await vi.waitFor(() => expect(host!.querySelector('[data-fund-stop]')).not.toBeNull());
    host!.querySelector<HTMLButtonElement>('[data-fund-stop]')!.click();
    await vi.waitFor(() => expect(host!.querySelector('#amount')).not.toBeNull());
    expect(host!.querySelector('[data-fund-stopped-old]')?.textContent).toBe(OLD_DA);
    dispose(); host.remove();
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={box.guarded} ready={() => true} gate={gate} />, host);
    await vi.waitFor(() => expect(host!.querySelector('#amount')).not.toBeNull());
    expect(host!.querySelector('[data-fund-stopped-old]')?.textContent).toBe(OLD_DA);
    submitDeposit();
    await vi.waitFor(() => expect(host!.querySelector('[data-fund-stop]')).not.toBeNull());
    expect(host!.querySelector('[data-fund-stopped-old]')).toBeNull();
  });

  it('when the host sees coins that may be this deposit, one line asks the person to end it; it never says the money is in', async () => {
    markWordsSaved(NODE);
    const wallet = walletOf(20_000, 20_000);
    const fund = { ...funding(50_000, 20_000), coins_seen: true };
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={{ fundState: vi.fn(async () => fund), fundingAddress: vi.fn(), fundStart: vi.fn() } as unknown as Source}
      ready={() => true} gate={() => fundingGate(NODE, wallet, false, 50_000, 0)} />, host);
    await vi.waitFor(() => expect(host!.querySelector('[data-fund-coins-seen]')?.textContent).toBe('Ser dine penge ud til at være kommet? Tryk Afslut indbetaling.'));
    expect(host!.querySelector('[data-fund-stop]')?.textContent).toBe('Afslut indbetaling');
    expect(host!.querySelector('.funded')).toBeNull();
  });

  it('a deposit of which nothing was sent is stopped, and the form is back with the whole room', async () => {
    markWordsSaved(NODE);
    const wallet = walletOf(0);
    const box = boxWithDeposits(wallet);
    const gate = () => fundingGate(NODE, wallet, false, 50_000, 0);
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={box.guarded} ready={() => true} gate={gate} />, host);
    await flush();
    submitDeposit();
    await vi.waitFor(() => expect(host!.querySelector('[data-fund-stop]')).not.toBeNull());
    expect(gate().full).toBe(true);
    host!.querySelector<HTMLButtonElement>('[data-fund-stop]')!.click();
    await vi.waitFor(() => expect(box.fundStart).toHaveBeenCalledTimes(2));
    expect(box.fundStart.mock.calls[1]).toEqual([0, undefined, true]);
    await vi.waitFor(() => expect(host!.querySelector<HTMLInputElement>('#amount')?.value).toBe('50000'));
    expect(host!.querySelector('[data-fund-stop]')).toBeNull();
    expect(gate()).toMatchObject({ full: false, roomMsat: 50_000_000, depositMsat: 0 });
    // Without a ceiling in the build a deposit closes nothing, and nothing is offered to stop.
    dispose!(); host!.remove();
    const open = { current_step: 'funding', tier: 'full', funding_address: 'bc1qfromstate', funding_amount_sats_required: 50_000, funding_amount_sats_received: 0, funding_evidence: null, funded: false };
    host = document.createElement('div'); document.body.append(host);
    dispose = render(() => <Fund source={{ fundState: vi.fn(async () => open), fundingAddress: vi.fn(), fundStart: vi.fn() } as unknown as Source} ready={() => true}
      gate={() => fundingGate(NODE, wallet, false, null)} />, host);
    await flush();
    expect(host!.textContent).toContain('bc1qfromstate');
    expect(host!.querySelector('[data-fund-stop]')).toBeNull();
  });

  it('cap on: when the box does not say whether a deposit is under way, no invoice or address is made', async () => {
    markWordsSaved(NODE);
    const { source, calls } = stubSource(walletOf(10_000, 10_000));
    const silent = { ...source, fundState: vi.fn(async () => { throw new Error('502'); }) } as unknown as Source;
    const guarded = fundingSource(() => silent, () => ({ nodeId: NODE, exempt: false }), () => 50_000);
    for (const call of [() => guarded.invoiceCreate(50_000_000, ''), () => guarded.fundingAddress(), () => guarded.sponsorRequest('link')]) {
      await expect(call()).rejects.toMatchObject({ code: BETA_CAP_UNREAD, message: 'Saldoen er ikke læst endnu. Prøv igen om lidt.' });
    }
    expect(Object.keys(calls)).toEqual([]);
  });

  it('the on-chain QR never asks for more than what is left: the amount in it is lowered, and the line says the same number', async () => {
    markWordsSaved(NODE);
    const wallet = walletOf(30_000, 30_000);
    // 8,000 sats of open invoices: 12,000 left.
    mountReceive(fundingGate(NODE, wallet, false, 50_000, 8_000_000), wallet, 'onchain');
    await flush();
    const uri = () => host!.querySelector<HTMLElement>('[data-receive-address]')!.dataset.receiveUri;
    expect(host!.querySelector('[data-fund-cap-onchain]')!.textContent).toBe('En adresse kan tage imod mere end loftet. Send højst 12.000 sats.');
    expect(uri()).toBe('bitcoin:bc1qexampleaddressxxxxxxxxxxxxxxxxxxxxxx');
    const input = host!.querySelector<HTMLInputElement>('[data-receive-amount], input[inputmode]')!;
    const type = async (sats: string) => { input.value = sats; input.dispatchEvent(new Event('input', { bubbles: true })); await flush(); };
    await type('45000');
    expect(uri()).toBe('bitcoin:bc1qexampleaddressxxxxxxxxxxxxxxxxxxxxxx?amount=0.00012');
    expect(host!.querySelector('[data-fund-cap-clamp]')!.textContent).toBe('Beløbet sættes ned til højst 12.000 sats på grund af loftet.');
    await type('5000');
    expect(uri()).toBe('bitcoin:bc1qexampleaddressxxxxxxxxxxxxxxxxxxxxxx?amount=0.00005');
    expect(host!.querySelector('[data-fund-cap-clamp]')).toBeNull();
  });

  it('cap words: one ceiling word ("loftet"), no beta, no unproven money promise, no Mac', async () => {
    const { t } = await import('../src/i18n');
    const keys = ['fundWordsNote', 'fundCapLine', 'fundCapReached', 'fundCapOver', 'fundCapClamp', 'fundCapOnchain'] as const;
    setLanguagePref('da');
    const da = keys.map((k) => t(k, '1.000')).join(' ');
    expect(da).not.toMatch(/beta|grænse|stadig dine|Mac|Faktura/i);
    expect(t('fundCapClamp', '20.000')).toBe('Beløbet sættes ned til højst 20.000 sats på grund af loftet.');
    setLanguagePref('en');
    const en = keys.map((k) => t(k, '1,000')).join(' ');
    expect(en).not.toMatch(/beta|still yours|Mac|invoice asks/i);
  });

  it('a typed amount above what is left says it is lowered, before the invoice is made', async () => {
    markWordsSaved(NODE);
    const wallet = walletOf(30_000, 10_000);
    mountReceive(fundingGate(NODE, wallet, false, 50_000), wallet);
    await flush();
    const input = host!.querySelector<HTMLInputElement>('[data-receive-amount], input[inputmode]');
    expect(input).not.toBeNull();
    input!.value = '45000';
    input!.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    expect(host!.querySelector('[data-fund-cap-clamp]')!.textContent).toBe('Beløbet sættes ned til højst 20.000 sats på grund af loftet.');
  });
});
