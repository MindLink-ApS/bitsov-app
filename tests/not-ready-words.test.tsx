import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { MONEY_NOT_READY } from '../src/control/readiness';
import { setLanguagePref } from '../src/i18n';
import { appEn } from '../src/appCopy';

// A box still getting ready answers reads with `not_ready`. That is said in plain
// words instead of a spinner that never ends, never as an error, and with no money
// figure from an older read. A read that succeeds clears the words; any other
// error replaces them.

let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => { dispose?.(); mount?.remove(); setLanguagePref('en'); vi.useRealTimers(); vi.restoreAllMocks(); });
const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
const click = (sel: string) => $<HTMLElement>(sel)!.click();

const EN = 'Your box is still getting ready. This can take a few minutes; nothing needs doing.';
const DA = 'Din boks er ved at gøre sig klar. Det kan tage et par minutter; du behøver ikke gøre noget.';
const notReady = { code: 'not_ready', message: MONEY_NOT_READY };

/** Each read answers from `script` in turn: an object to throw, or 'ok' for the sample's own answer. */
function open(script: { overview?: unknown[]; wallet?: unknown[] }) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  mount = document.createElement('div');
  document.body.appendChild(mount);
  const source = sampleSource({ firstLiveMs: 1e9 });
  const scripted = <T,>(steps: unknown[] | undefined, real: () => Promise<T>) => async (): Promise<T> => {
    const step = steps && steps.length > 1 ? steps.shift() : steps?.[0];
    if (step === undefined || step === 'ok') return real();
    throw step;
  };
  const overview = source.nodeOverview.bind(source);
  // The sample reports no spendable figure; a real box does, and the avatar menu shows only that.
  const sampleWallet = source.wallet.bind(source);
  const wallet = async () => ({ ...(await sampleWallet()), lightning_spendable_sats: 4210 });
  source.nodeOverview = scripted(script.overview, overview);
  source.wallet = scripted(script.wallet, wallet);
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
}

async function openNodePanel() {
  await vi.waitFor(() => expect($('.rail .node-pill')).not.toBeNull());
  click('.rail .node-pill');
  await vi.waitFor(() => expect($('[data-panel="node"]')).not.toBeNull());
}

it('a box still getting ready is said in words in Box settings, not as an error, and a good read clears them', async () => {
  open({ overview: [notReady, 'ok'] });
  await openNodePanel();
  const panel = () => $('[data-panel="node"]')!;
  await vi.waitFor(() => expect(panel().querySelector('[data-box-getting-ready]')?.textContent).toBe(EN));
  expect(panel().querySelector('[data-box-getting-ready]')!.getAttribute('role')).toBe('status');
  expect(panel().querySelector('.err-note, [data-soft-summary], .spinner, [data-delayed-spinner]')).toBeNull();
  expect(panel().querySelector('dl.facts')).toBeNull();
  // The next read succeeds: the words go and the facts come.
  await vi.advanceTimersByTimeAsync(10_000);
  await vi.waitFor(() => expect(panel().querySelector('dl.facts')).not.toBeNull());
  expect(panel().querySelector('[data-box-getting-ready]')).toBeNull();
});

it('a box that was read before drops those figures while it is getting ready again', async () => {
  open({ overview: ['ok', notReady] });
  await openNodePanel();
  const panel = () => $('[data-panel="node"]')!;
  await vi.waitFor(() => expect(panel().querySelector('dl.facts')).not.toBeNull());
  await vi.advanceTimersByTimeAsync(10_000);
  await vi.waitFor(() => expect(panel().querySelector('[data-box-getting-ready]')?.textContent).toBe(EN));
  expect(panel().querySelector('dl.facts')).toBeNull();
});

it('an older box read that answers after a newer not-ready one brings back no facts', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  mount = document.createElement('div');
  document.body.appendChild(mount);
  const source = sampleSource({ firstLiveMs: 1e9 });
  const real = source.nodeOverview.bind(source);
  let release: (() => void) | undefined;
  let reads = 0;
  source.nodeOverview = async () => {
    reads += 1;
    if (reads === 1) return real();
    if (reads === 2) { const value = await real(); await new Promise<void>(r => { release = r; }); return value; }
    throw notReady;
  };
  const [active, setActive] = createSignal(true);
  dispose = render(() => <ControlCenter source={source} active={active()} ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await openNodePanel();
  const panel = () => $('[data-panel="node"]')!;
  await vi.waitFor(() => expect(panel().querySelector('dl.facts')).not.toBeNull());
  // The app comes back to the front twice: the second read is held, the third finds the box getting ready.
  const again = async (n: number) => { setActive(false); setActive(true); await vi.waitFor(() => expect(reads).toBe(n)); };
  await again(2);
  await vi.waitFor(() => expect(release).toBeDefined());
  await again(3);
  await vi.waitFor(() => expect(panel().querySelector('[data-box-getting-ready]')?.textContent).toBe(EN));
  // The held read now answers with facts older than what the box said last.
  release!();
  await vi.advanceTimersByTimeAsync(0);
  await Promise.resolve();
  expect(panel().querySelector('[data-box-getting-ready]')?.textContent).toBe(EN);
  expect(panel().querySelector('dl.facts')).toBeNull();
});

it('says it in Danish too', async () => {
  setLanguagePref('da');
  open({ overview: [notReady] });
  await openNodePanel();
  await vi.waitFor(() => expect($('[data-panel="node"] [data-box-getting-ready]')?.textContent).toBe(DA));
});

it('shows no money figure from an older read while the box is getting ready', async () => {
  open({ wallet: ['ok', notReady] });
  await vi.waitFor(() => expect($('[data-tab="wallet"]')).not.toBeNull());
  click('[data-tab="wallet"]');
  const panel = () => $('[data-panel="wallet"]')!;
  await vi.waitFor(() => expect(panel().querySelector('.big-balance')).not.toBeNull());
  // Not ready: the figure goes, the wallet's own readiness words come, and nothing reads as an error.
  await vi.advanceTimersByTimeAsync(20_000);
  await vi.waitFor(() => expect(panel().querySelector('[data-money-not-ready]')?.textContent).toBe(appEn.moneyNotReady));
  expect(panel().querySelector('.big-balance')).toBeNull();
  expect(panel().querySelector('.err-note, [data-soft-summary], [data-delayed-spinner]')).toBeNull();
});

it('on the wallet page: words while not ready, no older figure (hero or channels), and another error replaces the words', async () => {
  // The mount reads a figure; opening the page reads again and finds the box not ready.
  open({ wallet: ['ok', notReady, { code: 'spend_unknown', message: 'The wallet read failed.' }] });
  await vi.waitFor(() => expect($<HTMLButtonElement>('[data-profile]')?.disabled).toBe(false));
  click('[data-profile]');
  await vi.waitFor(() => expect($('[data-open-wallet]')).not.toBeNull());
  click('[data-open-wallet]');
  await vi.waitFor(() => expect($('[data-wallet-page]')).not.toBeNull());
  const hero = () => $('[data-wallet-balance]')!;
  await vi.waitFor(() => expect(hero().querySelector('[data-money-not-ready]')?.textContent).toBe(appEn.moneyNotReady));
  expect(hero().querySelector('[data-balance-total]')).toBeNull();
  expect(hero().querySelector('[data-soft-summary]')).toBeNull();
  click('[data-wallet-tab="channels"]');
  await vi.waitFor(() => expect($('[data-wallet-channels] [data-money-not-ready]')?.textContent).toBe(appEn.moneyNotReady));
  expect($('[data-channels-summary]')).toBeNull();
  await vi.advanceTimersByTimeAsync(20_000);
  await vi.waitFor(() => expect($('[data-wallet-channels] [data-money-not-ready]')).toBeNull());
  expect(hero().querySelector('[data-money-not-ready]')).toBeNull();
  // The other error ends the words, but brings back no figure: the last good read was before
  // the box got ready again, so nothing is known to show.
  expect(hero().querySelector('[data-balance-total]')).toBeNull();
});

it('an older wallet read that answers after a newer not-ready one puts no figure back', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  mount = document.createElement('div');
  document.body.appendChild(mount);
  const source = sampleSource({ firstLiveMs: 1e9 });
  const real = source.wallet.bind(source);
  let release: (() => void) | undefined;
  let reads = 0;
  source.wallet = async () => {
    reads += 1;
    if (reads === 1) { const value = await real(); await new Promise<void>(r => { release = r; }); return value; }
    throw notReady;
  };
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  await vi.waitFor(() => expect(release).toBeDefined());
  await vi.waitFor(() => expect($('[data-tab="wallet"]')).not.toBeNull());
  click('[data-tab="wallet"]');
  const panel = () => $('[data-panel="wallet"]')!;
  // A newer read finds the box getting ready while the first is still out.
  await vi.waitFor(async () => { await vi.advanceTimersByTimeAsync(5_000); expect(reads).toBeGreaterThan(1); });
  await vi.waitFor(() => expect(panel().querySelector('[data-money-not-ready]')?.textContent).toBe(appEn.moneyNotReady));
  // The first read now answers with figures: they are older than what the box said last.
  release!();
  await vi.advanceTimersByTimeAsync(0);
  await Promise.resolve();
  expect(panel().querySelector('[data-money-not-ready]')?.textContent).toBe(appEn.moneyNotReady);
  expect(panel().querySelector('.big-balance')).toBeNull();
});

it('drops the header balance when a later read finds the box not ready', async () => {
  open({ wallet: ['ok', notReady] });
  await vi.waitFor(() => expect($<HTMLButtonElement>('[data-profile]')?.disabled).toBe(false));
  click('[data-profile]');
  await vi.waitFor(() => expect($('[data-avatar-balance]')).not.toBeNull());
  // The next wallet read finds the box getting ready: the old balance is not shown meanwhile.
  await vi.advanceTimersByTimeAsync(20_000);
  await vi.waitFor(() => expect($('[data-avatar-balance]')).toBeNull());
  expect($('[data-avatar-menu]')).not.toBeNull();
});
