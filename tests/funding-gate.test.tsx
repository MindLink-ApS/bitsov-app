import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { setLanguagePref } from '../src/i18n';
import { WalletPage } from '../src/control/WalletPage';
import { Fund } from '../src/App';
import { betaFundingCapFlag } from '../vite.config';
import {
  assumeWordsSavedForTests, betaCapSats, wordsRecorded, capInvoiceMsat, fundingGate, fundingSource, heldSats, markWordsSaved, wordsSaved,
  BETA_CAP_REACHED, WORDS_NOT_SAVED, type FundingGate,
} from '../src/control/fundingGate';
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
    await guarded.invoiceCreate(45_000_000, 'big');
    await guarded.invoiceCreate(5_000_000, 'small');
    await guarded.invoiceCreate(0, 'open');
    expect(calls.invoiceCreate).toEqual([[20_000_000, 'big'], [5_000_000, 'small'], [20_000_000, 'open']]);
    expect(capInvoiceMsat(45_000_000, fundingGate(NODE, wallet, true, 50_000))).toBe(20_000_000);
    // Invoices this app made that are still open take their share of what is left.
    logActivity([{ id: 'i:open', at: Date.now(), kind: 'invoice', direction: 'in', msat: 8_000_000, who: null, status: 'waiting', bolt11: 'lnbc1open', expiresAt: Date.now() + 600_000 } as LoggedActivity,
      { id: 'i:old', at: Date.now() - 7_200_000, kind: 'invoice', direction: 'in', msat: 9_000_000, who: null, status: 'waiting', bolt11: 'lnbc1old', expiresAt: Date.now() - 3_600_000 } as LoggedActivity,
      { id: 'i:paid', at: Date.now(), kind: 'invoice', direction: 'in', msat: 7_000_000, who: null, status: 'paid', bolt11: 'lnbc1paid', expiresAt: Date.now() + 600_000 } as LoggedActivity]);
    await guarded.invoiceCreate(45_000_000, 'after');
    expect(calls.invoiceCreate[calls.invoiceCreate.length - 1]).toEqual([12_000_000, 'after']);
    resetActivityLog();
    mountReceive(fundingGate(NODE, wallet, false, 50_000), wallet);
    await flush();
    expect(host!.querySelector('[data-fund-cap]')!.textContent).toBe(CAP_DA);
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

  it('cap words: one ceiling word ("loftet"), no beta, no unproven money promise, no Mac', async () => {
    const { t } = await import('../src/i18n');
    const keys = ['fundWordsNote', 'fundCapLine', 'fundCapReached', 'fundCapOver', 'fundCapClamp', 'fundCapLowered', 'fundCapOnchain'] as const;
    setLanguagePref('da');
    const da = keys.map((k) => t(k, '1.000')).join(' ');
    expect(da).not.toMatch(/beta|grænse|stadig dine|Mac|Faktura/i);
    expect(t('fundCapClamp', '20.000')).toBe('Beløbet sættes ned til højst 20.000 sats på grund af loftet.');
    expect(t('fundCapLowered', '20.000')).toBe('Sat ned til 20.000 sats på grund af loftet.');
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
