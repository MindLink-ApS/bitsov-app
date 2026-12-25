import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { resetTestMoneyForTests } from '../src/control/testMoney';
import { resetActivityLog } from '../src/control/wallet';
import type { Source } from '../src/control/source';
import { assumeWordsSavedForTests } from '../src/control/fundingGate';
import { appEn } from '../src/appCopy';
import { copyPlainText } from '../src/assistant/copy';
import { ShareCode } from '../src/control/PhoneWallet';
import { setLanguagePref } from '../src/i18n';

const scanned = vi.hoisted(() => ({ text: '' as string | Error }));
vi.mock('../src/pairingScanner', async (load) => ({ ...await load<object>(), mobileQrScannerAvailable: () => true, scanCode: async () => { if (scanned.text instanceof Error) throw scanned.text; return scanned.text; } }));

vi.mock('../src/assistant/copy', async (load) => { const real = await load<typeof import('../src/assistant/copy')>(); return { ...real, copyPlainText: vi.fn(real.copyPlainText) }; });

let dispose: (() => void) | undefined;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const settle = async () => { for (let i = 0; i < 160; i++) await Promise.resolve(); };
beforeEach(() => { localStorage.clear(); resetActivityLog(); resetTestMoneyForTests(); setLanguagePref('en'); scanned.text = ''; });
afterEach(() => { assumeWordsSavedForTests(true); dispose?.(); document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const BILL = 'lnbc5u1bill', PAYEE = '02' + 'ab'.repeat(32), NODE = '03' + 'cd'.repeat(32);
async function open(where: 'send' | 'receive', { remote = true, network = 'signet', edit = (_: Source) => {} } = {}) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone'); vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  const source = { ...sampleSource({ firstLiveMs: 1e9 }), mode: 'node' as const } as Source;
  const wallet = await source.wallet(), overview = source.nodeOverview, budget = source.budgetStatus;
  source.nodeOverview = async () => ({ ...await overview(), network, node_id: SAMPLE_OWN_ID, money_ready: true });
  source.wallet = async () => ({ ...wallet, lightning_spendable_sats: 12_345 });
  source.budgetStatus = async () => ({ ...await budget(), ceiling_msat: 5_000_000, spent_msat: 0, unsettled_msat: 0, rows: [], node_grant: null });
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600_000, pending: null, window_ms: 600_000 });
  source.invoiceAmount = vi.fn(async (bolt11) => ({ bolt11, amount_msat: 500_000, payee: PAYEE, description: 'Coffee and cake', expires_at_ms: Date.now() + 3_600_000, network, payment_hash: 'ab'.repeat(32) })) as never;
  source.pay = vi.fn(async (bolt11: string, msat: number) => ({ method: 'invoice', amount_msat: msat, fee_paid_msat: 1000, status: 'settled', paid_at_ms: Date.now(), bolt11 })) as never;
  source.keysend = vi.fn(async (_: string, msat: number) => ({ method: 'keysend', amount_msat: msat, fee_paid_msat: 1000, status: 'settled', paid_at_ms: Date.now() })) as never;
  source.invoiceCreate = vi.fn(async (msat: number) => ({ bolt11: 'lnbc20u1mine', amount_msat: msat, note: null, expires_at_ms: new Date().setHours(17, 39, 0, 0) })) as never;
  source.invoiceStatus = vi.fn(async () => ({ state: 'pending' })) as never;
  source.fundingAddress = vi.fn(async () => ({ address: 'tb1qexampleaddress', network, note: null }));
  edit(source);
  dispose = render(() => <ControlCenter source={source} active ready live phone remote={remote} localApproval spendScoped error={null} ownId={SAMPLE_OWN_ID} firstRun={null} onReconnect={async () => {}} />, document.body);
  await settle();
  $('[data-phone-tab="wallet"]')!.click(); await settle();
  $(`[data-wallet-go="${where}"]`)!.click(); await settle();
  return source;
}
const type = async (sel: string, text: string) => { const el = $<HTMLInputElement>(sel)!; el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); await settle(); };
const press = async (sel: string) => { $(sel)!.click(); await settle(); };
const send = async () => { $('[data-send-review]')!.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await settle(); };

it('sending: one field and one button, and no word for a machine', async () => {
  for (const lang of ['en', 'da'] as const) {
    setLanguagePref(lang); await open('send');
    const page = $('[data-wallet-send]')!;
    expect(page.querySelectorAll('input, textarea')).toHaveLength(1);
    expect($<HTMLTextAreaElement>('[data-send-to]')!.placeholder).toBe(lang === 'da' ? 'Indsæt en regning' : 'Paste a bill');
    expect(page.textContent + $<HTMLTextAreaElement>('[data-send-to]')!.placeholder).not.toMatch(/node|lightning|invoice|faktura/i);
    expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(true);
    dispose!(); dispose = undefined; document.body.innerHTML = '';
  }
});

it('a bill: what it asks for, then one press that pays it once, capped at the number on the button', async () => {
  const source = await open('send');
  await type('[data-send-to]', BILL);
  expect($('[data-send-invoice]')!.textContent).toBe('Bill for 500 satsThe bill says: “Coffee and cake”');
  await send();
  const review = $('[data-wallet-review]')!;
  expect(review.querySelector('[data-review-amount]')!.textContent).toBe('500sats');
  expect(review.querySelector('[data-review-fee]')!.textContent).toBe('and at most 5 sats in fees');
  expect(review.textContent).toContain('We can’t see who gets the money.');
  // The key the approval names stands behind Technical details.
  const details = $<HTMLDetailsElement>('[data-review-technical]')!;
  expect(details.open).toBe(false); expect(details.textContent).toContain('02abab');
  const pay = $<HTMLButtonElement>('[data-wallet-confirm]')!;
  expect(pay.textContent).toBe('Pay at most 505 sats');
  expect(source.pay).not.toHaveBeenCalled();
  pay.click(); pay.click(); await settle();
  expect(source.pay).toHaveBeenCalledTimes(1);
  expect(vi.mocked(source.pay).mock.calls[0].slice(0, 3)).toEqual([BILL, 500_000, 505_000]);
  expect($('[data-send-result="ok"]')).not.toBeNull();
});

it('Back leads from the bill to the field, then to the wallet, and pays nothing', async () => {
  const source = await open('send');
  await type('[data-send-to]', BILL); await send();
  await press('[data-ios-back="wallet"]');
  expect($('[data-wallet-review]')).toBeNull();
  expect($<HTMLTextAreaElement>('[data-send-to]')!.value).toBe(BILL);
  await press('[data-ios-back="wallet"]');
  expect($('[data-wallet-recent], [data-wallet-spend-now]')).not.toBeNull();
  expect(source.pay).not.toHaveBeenCalled();
});

it('another bill takes its own amount, never the one before', async () => {
  const source = await open('send');
  await type('[data-send-to]', BILL);
  vi.mocked(source.invoiceAmount).mockImplementation(async (bolt11) => ({ bolt11, amount_msat: 70_000, payee: PAYEE, description: null, expires_at_ms: Date.now() + 3_600_000, network: 'signet', payment_hash: 'cd'.repeat(32) }) as never);
  await type('[data-send-to]', 'lnbc70n1other'); await send();
  expect($('[data-wallet-review]')!.dataset.reviewMsat).toBe('70000');
  await press('[data-wallet-confirm]');
  expect(vi.mocked(source.pay).mock.calls[0].slice(0, 2)).toEqual(['lnbc70n1other', 70_000]);
});

it('the same bill pasted or scanned again can be paid as the first time', async () => {
  scanned.text = BILL;
  const source = await open('send');
  await type('[data-send-to]', BILL);
  expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(false);
  $('[data-send-scan]')!.click(); await settle();
  expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(false);
  await type('[data-send-to]', BILL);
  await send();
  expect($('[data-wallet-review]')!.dataset.reviewMsat).toBe('500000');
  expect(source.pay).not.toHaveBeenCalled();
});

it('a scanned code goes in the field; it pays nothing, and one that cannot be read says so', async () => {
  const source = await open('send');
  scanned.text = BILL; await press('[data-send-scan]');
  expect($<HTMLTextAreaElement>('[data-send-to]')!.value).toBe(BILL);
  expect($('[data-wallet-review]')).toBeNull();
  expect(source.pay).not.toHaveBeenCalled();
  scanned.text = new Error('NSCameraError 12'); await press('[data-send-scan]');
  expect($('[data-send-scan-error]')!.textContent).toBe('The code could not be read. Try again.');
  expect($('[data-wallet-send]')!.textContent).not.toContain('NSCamera');
});

it('what is no bill says so; a pasted address of a box still asks for an amount, and names the key in sight', async () => {
  const source = await open('send');
  await type('[data-send-to]', 'hello');
  expect($('[data-send-hint]')!.textContent).toBe('This is not a bill BitSov can pay.');
  await type('[data-send-to]', NODE);
  await type('[data-send-amount]', '20'); await send();
  expect($('[data-review-payee]')!.textContent).toContain('03cdcd');
  await press('[data-wallet-confirm]');
  expect(vi.mocked(source.keysend).mock.calls[0].slice(0, 2)).toEqual([NODE, 20_000]);
});

it('a bill the app knows cannot be paid keeps its sum and says why, with nothing to press', async () => {
  await open('send', { edit: (s) => { const w = s.wallet; s.wallet = async () => ({ ...await w(), lightning_spendable_sats: 100 }); } });
  await type('[data-send-to]', BILL);
  expect($('[data-send-invoice]')!.textContent).toContain('Bill for 500 sats');
  expect($('[data-send-precheck]')).not.toBeNull();
  expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(true);
});

it('getting: an amount, then the code with how long it works, and Received only when the box says paid', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const source = await open('receive');
  const page = $('[data-wallet-receive]')!;
  expect(page.querySelectorAll('input, textarea')).toHaveLength(1);
  await type('[data-receive-amount]', '2000');
  page.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await settle();
  expect(vi.mocked(source.invoiceCreate).mock.calls[0]).toEqual([2_000_000, '']);
  const code = $('[data-receive-invoice]')!;
  expect(code.querySelector('[data-wallet-qr]')).not.toBeNull();
  expect(code.textContent).toContain('2,000'); expect(code.textContent).toContain('The code works until 17:39');
  expect($('[data-receive-state]')!.classList.contains('ok')).toBe(false);
  await press('[data-ios-back="wallet"]');
  expect($<HTMLInputElement>('[data-receive-amount]')!.value).toBe('2000');
});

it('the other way in is one row away, and Back leads out of it again', async () => {
  const source = await open('receive');
  expect(source.fundingAddress).not.toHaveBeenCalled();
  await press('[data-you-row="receive-other"]');
  expect($('[data-receive-address]')!.dataset.receiveAddress).toBe('tb1qexampleaddress');
  expect($('[data-wallet-receive]')!.textContent).not.toMatch(/\bnode\b/i);
  await press('[data-ios-back="wallet"]');
  expect($('[data-receive-amount]')).not.toBeNull();
});

it('no code and no address before the words are saved, where this phone can know it', async () => {
  assumeWordsSavedForTests(false);
  const source = await open('receive', { remote: false });
  expect($('[data-fund-words]')).not.toBeNull();
  expect($('[data-receive-amount], [data-receive-create], [data-you-row="receive-other"], [data-wallet-qr]')).toBeNull();
  expect(source.fundingAddress).not.toHaveBeenCalled();
  await press('[data-fund-words-saved]');
  expect($('[data-receive-amount]')).not.toBeNull();
});

/**
 * Money in a channel does not come back with the words alone. That must be said before the first address or code
 * where the money may be real. The sentence comes with the real-money build (`wordsNotChannels`), inside the two
 * parts this page already shows first (`WordsFirst`, `CapLines`). So nobody has to remember these tests: the
 * first fails if a real-money build is here without the sentence, and the second starts by itself once it is.
 */
const SENTENCE = 'wordsNotChannels';
it('a real-money build never comes without the sentence about channels and the words', () => {
  const build = ['src/App.tsx', 'src/control/testMoney.tsx', 'src/control/fundingGate.ts', 'src-tauri/src/app.rs'].map((f) => readFileSync(f, 'utf8')).join('\n');
  if (/VITE_MAINNET_BETA|mainnet_beta/.test(build)) expect(Object.keys(appEn)).toContain(SENTENCE);
});
it.runIf(SENTENCE in appEn)('real money: the sentence stands on the phone’s page before the first code and the first address', async () => {
  assumeWordsSavedForTests(false);
  const source = await open('receive', { network: 'bitcoin' });
  const words = (appEn as Record<string, string>)[SENTENCE];
  expect($('[data-wallet-receive]')!.textContent).toContain(words);
  expect($('[data-receive-amount], [data-receive-create], [data-you-row="receive-other"], [data-wallet-qr]')).toBeNull();
  expect(source.fundingAddress).not.toHaveBeenCalled();
});

it('each step of sending and getting begins at its top, not where the last one was scrolled to', async () => {
  await open('send'); const body = $('.wallet-body')!;
  const box = $<HTMLTextAreaElement>('[data-send-to]')!; box.value = BILL; box.dispatchEvent(new Event('input', { bubbles: true })); await settle();
  body.scrollTop = 120; $('[data-send-review]')!.click(); await settle();
  expect($('[data-wallet-review]')).not.toBeNull(); expect(body.scrollTop).toBe(0);
  body.scrollTop = 90; $('[data-ios-back="wallet"]')!.click(); await settle();
  expect($('[data-wallet-review]')).toBeNull(); expect(body.scrollTop).toBe(0);
  dispose!(); document.body.innerHTML = '';
  await open('receive'); const page = $('.wallet-body')!;
  page.scrollTop = 80; $('[data-you-row="receive-other"]')!.click(); await settle();
  expect(page.scrollTop).toBe(0);
});

it('says of a share that failed that it could not be shared, and of a copy that it could not be copied', async () => {
  let why = Object.assign(new Error('no'), { name: 'NotAllowedError' });
  vi.mocked(copyPlainText).mockRejectedValueOnce(new Error('no'));
  Object.defineProperty(navigator, 'share', { value: async () => { throw why; }, configurable: true });
  dispose = render(() => <ShareCode text="lnbc1" />, document.body);
  $('[data-code-share]')!.click(); await settle();
  expect($('[data-code-share]')!.textContent).toBe('Could not share');
  expect($('[data-wallet-copy]')!.textContent).toBe('Copy the code');
  why = Object.assign(new Error('closed'), { name: 'AbortError' }); dispose(); document.body.innerHTML = '';
  dispose = render(() => <ShareCode text="lnbc1" />, document.body);
  $('[data-code-share]')!.click(); await settle();
  expect($('[data-code-share]')!.textContent).toBe('Share the code');
  $('[data-wallet-copy]')!.click(); await settle();
  expect($('[data-wallet-copy]')!.textContent).toBe('Could not copy');
  delete (navigator as { share?: unknown }).share;
});

it('Back while it pays stays on the page: a refusal is told there, and no other bill can be put in meanwhile', async () => {
  let refuse!: (e: unknown) => void;
  await open('send', { edit: (s) => { s.pay = (() => new Promise((_, no) => { refuse = no; })) as never; } });
  await type('[data-send-to]', BILL); await send(); await press('[data-wallet-confirm]');
  expect($('[data-send-paying]')).not.toBeNull();
  expect($('[data-send-wait]')).toBeNull();
  await press('[data-ios-back="wallet"]');
  expect($('[data-wallet-send]'), 'the page stays while it pays').not.toBeNull();
  expect($('[data-send-paying]')).not.toBeNull();
  expect($('[data-send-wait]')!.textContent, 'a press that is held says why').toBe('Its answer comes here. Wait for it.');
  expect($<HTMLTextAreaElement>('[data-send-to]')!.disabled).toBe(true);
  expect($<HTMLButtonElement>('[data-send-scan]')!.disabled).toBe(true);
  refuse({ code: 'pay_refused', message: 'No route was found.' }); await settle();
  expect($('[data-send-result="failed"]')!.textContent).toContain('No route was found.');
  expect($<HTMLTextAreaElement>('[data-send-to]')!.disabled).toBe(false);
  await press('[data-ios-back="wallet"]');
  expect($('[data-wallet-send]'), 'once it has answered, Back leaves').toBeNull();
});

it('the starter link does not take the page away while it pays', async () => {
  vi.stubEnv('VITE_STARTER_BALANCE', '1');
  let refuse!: (e: unknown) => void;
  await open('send', { edit: (s) => {
    const overview = s.nodeOverview;
    s.nodeOverview = async () => ({ ...await overview(), capabilities: [...((await overview()).capabilities ?? []), 'starter_channel_request_v1'] });
    s.starterCurrent = async () => ({ state: 'not_requested', hub_configured: true });
    s.pay = (() => new Promise((_, no) => { refuse = no; })) as never;
  } });
  await type('[data-send-to]', BILL); await send(); await press('[data-wallet-confirm]');
  expect($('[data-starter-entry]'), 'the link stands on this page').not.toBeNull();
  await press('[data-starter-entry]');
  expect($('[data-send-paying]'), 'the page that waits for the answer stays').not.toBeNull();
  refuse({ code: 'pay_refused', message: 'No route was found.' }); await settle();
  expect($('[data-send-result="failed"]')!.textContent).toContain('No route was found.');
  vi.unstubAllEnvs();
});
