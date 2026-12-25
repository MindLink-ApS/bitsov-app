import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import { WaitingMoney } from '../src/control/PhoneWallet';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { logActivity, readRecipient, resetActivityLog, type LoggedActivity } from '../src/control/wallet';
import type { Source } from '../src/control/source';
import { setLanguagePref } from '../src/i18n';

type Wallet = Awaited<ReturnType<Source['wallet']>>;
let dispose: (() => void) | undefined;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const settle = async () => { for (let i = 0; i < 120; i++) await Promise.resolve(); };
const HOUR = 3_600_000;
beforeEach(() => { localStorage.clear(); resetContactsForTests(); resetActivityLog(); setLanguagePref('en'); });
afterEach(() => { dispose?.(); dispose = undefined; document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function wallet(change: (w: Wallet) => Wallet = (w) => w, edit: (s: Source) => void = () => {}) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone'); vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  const source = sampleSource({ firstLiveMs: 1e9 });
  const base = await source.wallet(), overview = source.nodeOverview;
  source.nodeOverview = async () => ({ ...await overview(), network: 'signet', node_id: SAMPLE_OWN_ID });
  source.wallet = async () => change({ ...base, lightning_spendable_sats: 12_345 });
  source.messages = async () => [];
  edit(source);
  dispose = render(() => <ControlCenter source={source} active ready live phone remote localApproval spendScoped error={null} ownId={SAMPLE_OWN_ID} firstRun={null} onReconnect={async () => {}} />, document.body);
  await settle();
  $('[data-phone-tab="wallet"]')!.click(); await settle();
}
const again = () => { dispose!(); dispose = undefined; document.body.innerHTML = ''; };

const request = (id: string, more: Partial<LoggedActivity>): LoggedActivity => ({ id, at: Date.now() - 3 * HOUR, kind: 'invoice', direction: 'in', msat: 2_000_000, who: null, label: 'Invoice', status: 'waiting', expiresAt: Date.now() - 2 * HOUR, readLate: Date.now() - HOUR, ...more });

it('a request nobody paid has no plus and is not drawn as money that came; one that was paid has both', async () => {
  logActivity([request('unpaid', {}), request('paid', { status: 'paid', at: Date.now() - 4 * HOUR })], SAMPLE_OWN_ID);
  await wallet();
  const sum = (id: string) => $(`[data-wallet-recent] [data-activity-id="${id}"] .phone-recent-money > strong`)!;
  expect(sum('unpaid').textContent).toBe('2,000 sats');
  expect(sum('unpaid').classList.contains('not-moved')).toBe(true);
  expect(sum('paid').textContent).toBe('+2,000 sats');
  expect(sum('paid').classList.contains('not-moved')).toBe(false);
  expect(readFileSync('src/styles.css', 'utf8')).toMatch(/\.phone-recent-money > strong\.not-moved\s*\{[^}]*font-weight:\s*400/);
});

it('money that is waiting or held back has one quiet line under the figure, and its parts one press away', async () => {
  await wallet((w) => ({ ...w, channels: w.channels.filter((c) => c.active), onchain_pending_sats: 4_000, closing_sats: 30_000, anchor_reserve_sats: 0, contested_sats: null }));
  const line = $<HTMLButtonElement>('[data-wallet-balance] [data-wallet-waiting-line]')!;
  expect(line.textContent).toBe('Some money is waiting or held back.');
  expect(document.querySelectorAll('[data-wallet-waiting-line]')).toHaveLength(1);
  line.click(); await settle();
  expect($('[data-wallet-page] .phone-bar h1')!.textContent).toBe('Waiting or held back');
  const parts = [...document.querySelectorAll<HTMLElement>('[data-wallet-waiting] [data-waiting]')].map((n) => [n.dataset.waiting, n.textContent!.replace(/\s+/g, ' ')]);
  expect(parts).toEqual([['pending', 'Waiting on the chain4,000 sats'], ['closing', 'In a channel that is closing30,000 sats']]);
  expect($('[data-wallet-spend-now]'), 'a page of its own').toBeNull();
  $('[data-ios-back="wallet"]')!.click(); await settle();
  expect($('[data-wallet-spend-now]')).not.toBeNull();
});

it('that line is not there when nothing waits, when the box does not say, or while the figure is not from now', async () => {
  for (const change of [(w: Wallet) => w, (w: Wallet) => ({ ...w, onchain_pending_sats: 0, closing_sats: 0, anchor_reserve_sats: null }), (): Wallet => { throw { code: 'node_unreachable', message: 'Could not reach your box.' }; }]) {
    await wallet((w) => change({ ...w, channels: w.channels.filter((c) => c.active), onchain_pending_sats: null, closing_sats: null, anchor_reserve_sats: null, contested_sats: null }));
    expect($('[data-wallet-waiting-line]')).toBeNull();
    again();
  }
  setLanguagePref('da');
  await wallet((w) => ({ ...w, channels: w.channels.filter((c) => c.active), anchor_reserve_sats: 25_000 }));
  expect($('[data-wallet-waiting-line]')!.textContent).toBe('Nogle penge venter eller holdes tilbage.');
  $<HTMLButtonElement>('[data-wallet-waiting-line]')!.click(); await settle();
  expect($('[data-waiting="reserve"]')!.textContent).toMatch(/^Holdt tilbage til kanalgebyrer25\.000 sats$/);
});

it('the saved words do not bring everything back is also said for money in a channel that is closing', async () => {
  const line = 'Your saved words don’t bring everything back';
  await wallet((w) => ({ ...w, channels: [], closing_sats: 30_000 }));
  expect($('[data-you-row="wallet-broken"]')!.textContent).toContain(line);
  again();
  await wallet((w) => ({ ...w, channels: [], closing_sats: 0, contested_sats: 12 }));
  expect($('[data-you-row="wallet-broken"]')!.textContent).toContain(line);
  again();
  await wallet((w) => ({ ...w, channels: [], closing_sats: 0, contested_sats: null }));
  expect($('[data-you-row="wallet-broken"]')!.textContent).not.toContain(line);
});

it('the page about a broken box says of channel money only what the recovery account holds: no time, no other way, no addresses', async () => {
  // The only account of the box's recovery in this repository.
  expect(readFileSync('docs/NODE_RC14_UPGRADE.md', 'utf8')).toContain('An unreachable hub has no backup force-close fallback.');
  const says = { en: 'If that box cannot be reached, the recovery has no other way to fetch this money.', da: 'Hvis den boks ikke kan nås, har gendannelsen ingen anden vej til de penge.' };
  for (const lang of ['en', 'da'] as const) {
    setLanguagePref(lang);
    await wallet(); $('[data-you-row="wallet-broken"]')!.click(); await settle();
    const guide = $('[data-if-box-breaks]')!.textContent!;
    expect(guide).toContain(says[lang]);
    expect(guide).not.toMatch(/weeks|uger|run again|køres .* igen|address/i);
    again();
  }
});

it('spending limits tell two people without a name of your own apart, on the row and on the field that changes the limit', async () => {
  const A = 'a1'.repeat(32), B = 'b2'.repeat(32), MAJA = 'c3'.repeat(32);
  setPetname(MAJA, 'Maja');
  await wallet((w) => w, (s) => {
    const budget = s.budgetStatus;
    s.budgetStatus = async () => ({ ...await budget(), rows: [A, B, MAJA].map((target) => ({ target, room: false, limit_msat: 2_500_000, spent_msat: 1000, unsettled_msat: 0 })) });
  });
  $('[data-you-row="wallet-limits"]')!.click(); await settle();
  const names = [...document.querySelectorAll<HTMLElement>('[data-budget-row] .who')].map((n) => n.textContent);
  expect(names).toEqual(['New contact · a1a1a1a1…a1a1a1a1', 'New contact · b2b2b2b2…b2b2b2b2', 'Maja']);
  $<HTMLButtonElement>(`[data-budget-row="${B}"] [data-budget-edit]`)!.click(); await settle();
  expect($(`[data-budget-row="${B}"] [data-budget-input]`)!.getAttribute('aria-label')).toBe('Sats a day for New contact · b2b2b2b2…b2b2b2b2');
});

it('a code that carries both an address on the chain and a bill is read as the bill', () => {
  const bill = 'lnbc10u1p3unifiedbillxyz';
  expect(readRecipient(`bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?amount=0.00001&lightning=${bill}`)).toEqual({ kind: 'invoice', text: bill });
  expect(readRecipient(`BITCOIN:BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4?LIGHTNING=${bill.toUpperCase()}`)).toEqual({ kind: 'invoice', text: bill.toUpperCase() });
  // Without a bill, or with something there that is no bill, it is still an address on the chain.
  expect(readRecipient('bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?amount=0.00001')).toEqual({ kind: 'onchain' });
  expect(readRecipient('bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?lightning=')).toEqual({ kind: 'onchain' });
  expect(readRecipient('bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?lightning=https://x.example/pay')).toEqual({ kind: 'onchain' });
});

it('the page of waiting money holds only its parts: no movements and no sums of money in and out', async () => {
  await wallet((w) => ({ ...w, onchain_pending_sats: 4_000, closing_sats: null, anchor_reserve_sats: null, contested_sats: null }));
  $<HTMLButtonElement>('[data-wallet-waiting-line]')!.click(); await settle();
  expect($('[data-wallet-waiting]')).not.toBeNull();
  expect($('[data-wallet-activity]'), 'the list of movements is a page of its own').toBeNull();
});

it('the parts say they can be the same money, a disputed claim is not told as money on its way, and a channel that cannot be used now is one of them', async () => {
  const channel = (id: string, active: boolean, local: number) => ({ channel_id: id, peer_pubkey: '03' + id.repeat(32).slice(0, 64), capacity_msat: 900_000_000, local_balance_msat: local, remote_balance_msat: 0, active });
  await wallet((w) => ({ ...w, lightning_spendable_sats: 0, onchain_pending_sats: 30_000, closing_sats: 30_000, anchor_reserve_sats: null, contested_sats: 7_000,
    channels: [channel('a', false, 500_000_000), channel('b', false, 250_500), channel('c', true, 100_000_000)] }));
  $<HTMLButtonElement>('[data-wallet-waiting-line]')!.click(); await settle();
  const parts = [...document.querySelectorAll<HTMLElement>('[data-wallet-waiting] [data-waiting]')].map((n) => n.dataset.waiting);
  expect(parts).toEqual(['pending', 'closing', 'channel']);
  expect($('[data-waiting="channel"]')!.textContent).toBe('In a channel that cannot be used now500,250 sats');
  expect($('[data-wallet-waiting] [data-waiting-overlap]')!.textContent).toBe('These can be the same money. Do not add them up.');
  again();
  // A channel that cannot be used now lights the line on its own.
  await wallet((w) => ({ ...w, lightning_spendable_sats: 0, onchain_pending_sats: null, closing_sats: null, anchor_reserve_sats: null, contested_sats: null, channels: [channel('a', false, 500_000_000)] }));
  expect($('[data-wallet-waiting-line]')).not.toBeNull();
});

it('the page of waiting money says why its parts are gone when the box stops answering', async () => {
  const source = sampleSource({ firstLiveMs: 1e9 });
  const w = { ...await source.wallet(), onchain_pending_sats: 4_000 };
  const [blocked, setBlocked] = createSignal(false);
  dispose = render(() => <WaitingMoney wallet={w} blocked={blocked()} />, document.body);
  expect($('[data-waiting="pending"]')).not.toBeNull();
  expect($('[data-waiting-away]')).toBeNull();
  setBlocked(true);
  expect($('[data-waiting="pending"]')).toBeNull();
  expect($('[data-waiting-away]')!.textContent).toBe('Your box is not answering, so this is not known now.');
});
