import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID, SAMPLE_PEERS } from '../src/control/sample';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { resetTestMoneyForTests, setTestStripShown } from '../src/control/testMoney';
import { resetActivityLog } from '../src/control/wallet';
import type { Source } from '../src/control/source';
import { setLanguagePref } from '../src/i18n';
import { RegtestTestBuildNote } from '../src/onboarding/RegtestTestBuildNote';

type Wallet = Awaited<ReturnType<Source['wallet']>>;
let dispose: (() => void) | undefined;
const PEER = SAMPLE_PEERS[0].node_id, OTHER = SAMPLE_PEERS[1].node_id;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const settle = async () => { for (let i = 0; i < 120; i++) await Promise.resolve(); };
beforeEach(() => { localStorage.clear(); resetContactsForTests(); resetActivityLog(); resetTestMoneyForTests(); setLanguagePref('en'); });
afterEach(() => { dispose?.(); document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function wallet({ change = (w: Wallet): Wallet => w, source: edit = (_: Source) => {}, network = 'signet' } = {}) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone'); vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  const source = sampleSource({ firstLiveMs: 1e9 });
  const base = await source.wallet(), overview = source.nodeOverview;
  source.nodeOverview = async () => ({ ...await overview(), network, node_id: SAMPLE_OWN_ID });
  source.wallet = async () => change({ ...base, lightning_spendable_sats: 12_345 });
  source.messages = async (peer) => peer.toLowerCase() !== PEER ? [] : [1, 2, 3, 4, 5].map((n) => ({ id: `m${n}`, kind: 0, sender: n % 2 ? SAMPLE_OWN_ID : PEER, recipient: n % 2 ? PEER : SAMPLE_OWN_ID, timestamp: Date.now() - (5 - n) * 86_400_000, plaintext: 'x', payment_amount_msat: 2000 }));
  edit(source);
  const [live, setLive] = createSignal(true);
  dispose = render(() => <ControlCenter source={source} active ready live={live()} phone remote localApproval spendScoped error={null} ownId={SAMPLE_OWN_ID} firstRun={null} onReconnect={async () => {}} />, document.body);
  await settle();
  $('[data-phone-tab="wallet"]')!.click(); await settle();
  return { source, setLive };
}
const page = () => $('[data-wallet-page]')!;
const title = (where = '[data-wallet-page]') => $(`${where} .phone-bar h1`)?.textContent ?? null;

it('one figure, two buttons, the latest four and two rows; no tabs, no second way to send or get', async () => {
  await wallet();
  expect($('[data-wallet-spend-now]')?.textContent?.replace(/\s/g, ' ')).toBe('12,345satscan be used now');
  expect([...page().querySelectorAll('[data-wallet-go]')].map((b) => b.textContent)).toEqual(['Send money', 'Get money']);
  expect(page().querySelectorAll('[data-wallet-recent] li')).toHaveLength(4);
  expect([...page().querySelectorAll('.phone-row')].map((r) => (r as HTMLElement).dataset.youRow)).toEqual(['wallet-limits', 'wallet-broken']);
  expect(page().querySelector('[role="tablist"], [data-wallet-tab], [data-wallet-refresh], [data-phone-add-sats]')).toBeNull();
});

it('a figure that is not known is words, never 0', async () => {
  const cases: [string, (w: Wallet) => Wallet, string][] = [
    ['no field', (w) => ({ ...w, lightning_spendable_sats: null }), '[data-wallet-spend-unknown]'],
    ['a read that failed', () => { throw { code: 'node_unreachable', message: 'Could not reach your box.' }; }, '[data-error], .soft-error, [data-wallet-spend-unknown]'],
    ['a box getting ready', () => { throw { code: 'not_ready', message: 'x' }; }, '[data-money-not-ready]'],
  ];
  for (const [name, change, shows] of cases) {
    await wallet({ change });
    expect($('[data-wallet-spend-now], [data-wallet-spend-stored], .phone-figure'), name).toBeNull();
    expect(page().querySelector(shows), name).not.toBeNull();
    dispose!(); dispose = undefined; document.body.innerHTML = '';
  }
  await wallet({ change: (w) => ({ ...w, lightning_spendable_sats: 0, channels: [] }) });
  expect($('[data-wallet-spend-now]')?.dataset.walletSpendNow).toBe('0');
});

it('with the box away: the last figure with its time, and nothing that can be sent or asked for', async () => {
  const { setLive } = await wallet();
  setLive(false); await settle();
  expect($('[data-wallet-spend-now]')).toBeNull();
  expect($('[data-wallet-spend-stored]')?.textContent).toMatch(/^12,345satsLast seen today at \d\d:\d\d$/);
  expect([...page().querySelectorAll<HTMLButtonElement>('[data-wallet-go]')].every((b) => b.disabled)).toBe(true);
});

it('every page behind it has its name and its way back', async () => {
  await wallet();
  for (const [press, name, holds] of [['[data-wallet-go="send"]', 'Send money', '[data-wallet-send]'], ['[data-wallet-go="receive"]', 'Get money', '[data-wallet-receive]'], ['[data-wallet-all]', 'Money in and out', '[data-activity-list]'], ['[data-you-row="wallet-broken"]', 'If your box stops working', '[data-if-box-breaks]']]) {
    $(press)!.click(); await settle();
    expect(title()).toBe(name);
    expect(page().querySelector(holds), name).not.toBeNull();
    expect($('[data-wallet-recent], .phone-figure'), name).toBeNull();
    $('[data-ios-back="wallet"]')!.click(); await settle();
    expect(title()).toBeNull();
    expect($('[data-wallet-recent]'), name).not.toBeNull();
  }
  $('[data-you-row="wallet-limits"]')!.click(); await settle();
  expect(title('[data-settings]')).toBe('Spending limits');
});

it('says in sight that the saved words do not bring everything back, whenever there is a channel', async () => {
  const line = 'Your saved words don’t bring everything back';
  const { setLive } = await wallet();
  expect($('[data-you-row="wallet-broken"]')!.textContent).toContain(line);
  setLive(false); await settle();
  expect($('[data-you-row="wallet-broken"]')!.textContent).toContain(line);
  dispose!(); document.body.innerHTML = '';
  await wallet({ change: (w) => ({ ...w, channels: [] }) });
  expect($('[data-you-row="wallet-broken"]')!.textContent).not.toContain(line);
});

it('the page about a broken box: four things first, what comes back, what does not, and the channels behind details', async () => {
  for (const lang of ['en', 'da'] as const) {
    setLanguagePref(lang);
    await wallet(); $('[data-you-row="wallet-broken"]')!.click(); await settle();
    const guide = $('[data-if-box-breaks]')!;
    expect(guide.querySelectorAll('ol > li')).toHaveLength(4);
    expect(guide.textContent).toContain(lang === 'da' ? 'Start aldrig en kopi af den gamle disk.' : 'Never start a copy of the old disk.');
    expect(guide.textContent).not.toMatch(/node|STUN|Lightning|commitment|backup/i);
    const details = $<HTMLDetailsElement>('[data-wallet-technical]')!;
    expect(details.open).toBe(false);
    for (const inside of ['[data-wallet-channels]', '[data-wallet-channel-words-alone]', '[data-wallet-categories]']) expect(details.querySelector(inside), inside).not.toBeNull();
    dispose!(); dispose = undefined; document.body.innerHTML = '';
  }
});

it('names people as the lists do, and never calls a payment that failed or is not known paid', async () => {
  const { logActivity } = await import('../src/control/wallet');
  await wallet({ source: (s) => { s.messages = async (id) => id.toLowerCase() !== PEER && id.toLowerCase() !== OTHER ? [] : [{ id: `m${id}`, kind: 0, sender: id, recipient: SAMPLE_OWN_ID, timestamp: Date.now() - 1000, plaintext: 'x', payment_amount_msat: 1000 }]; } });
  resetContactsForTests(); setPetname(PEER, 'Maja');
  logActivity([
    { id: 'failed', at: Date.now() - 200, kind: 'payment', direction: 'out', msat: 5_000_000, who: null, label: 'Paid an invoice', status: 'failed' },
    { id: 'open', at: Date.now() - 100, kind: 'payment', direction: 'out', msat: 7_000_000, who: null, label: 'Paid an invoice', status: 'pending' },
  ], SAMPLE_OWN_ID);
  await settle();
  const row = (id: string) => $(`[data-wallet-recent] [data-activity-id="${id}"], [data-not-done="${id}"]`)!.textContent!;
  expect(row('failed')).toContain('Nothing was paid');
  // The box holds nothing open here: such a row says that its result is not known, and never "do not pay again".
  expect(row('open')).toContain('Result not known');
  expect(row('open')).not.toMatch(/Maybe paid|Do not pay/);
  // It kept neither its ledger id nor its bill: nothing can ask about it again, so it stands in the list, not above it.
  expect($('[data-not-done="open"]')).toBeNull();
  for (const id of ['failed', 'open']) expect(row(id)).not.toMatch(/−|Paid an invoice/);
  const names = [...document.querySelectorAll('[data-wallet-recent] li strong')].map((n) => n.textContent);
  expect(names).toContain('Maja');
  expect(names).toContain(`~${SAMPLE_PEERS[1].label}`);
});

it('says test money once where the line above says it, and everywhere where no line does', async () => {
  await wallet();
  expect(page().querySelector('[data-test-money]')).not.toBeNull();
  dispose!(); document.body.innerHTML = ''; resetTestMoneyForTests();
  const strip = document.body.appendChild(document.createElement('div'));
  const gone = render(() => <RegtestTestBuildNote />, strip);
  await wallet({ network: 'regtest' });
  for (const press of [null, '[data-wallet-go="send"]', '[data-ios-back="wallet"]', '[data-wallet-go="receive"]']) {
    if (press) { $(press)!.click(); await settle(); }
    expect(page().querySelector('[data-test-money], [data-test-money-first]'), String(press)).toBeNull();
  }
  gone(); setTestStripShown(false); await settle();
  expect(page().querySelector('[data-test-money]')).not.toBeNull();
});
