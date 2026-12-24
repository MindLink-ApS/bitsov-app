import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRoot, createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { createPhoneLink } from '../src/control/phoneLink';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import type { Source } from '../src/control/source';
import { setLanguagePref } from '../src/i18n';

let dispose: (() => void) | undefined;
const OTHER = '7'.repeat(64);
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const settle = async () => { for (let i = 0; i < 120; i++) await Promise.resolve(); };
beforeEach(() => { localStorage.clear(); setLanguagePref('en'); });
afterEach(() => { dispose?.(); document.body.innerHTML = ''; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

type Wallet = Awaited<ReturnType<Source['wallet']>>;
async function wallet() {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone'); vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  const source = sampleSource({ firstLiveMs: 1e9 });
  const base = await source.wallet();
  const holds = (sats: number): Wallet => ({ ...base, lightning_spendable_sats: sats });
  const read = vi.fn(async () => holds(12_345));
  source.wallet = read; source.remoteAccessForget = vi.fn(async () => {});
  const [box, setBox] = createSignal<string | null>(SAMPLE_OWN_ID);
  const [live, setLive] = createSignal(true);
  dispose = render(() => <ControlCenter source={source} active ready live={live()} phone remote localApproval spendScoped error={null} ownId={box()} firstRun={null} onReconnect={async () => {}} />, document.body);
  await settle();
  $('[data-phone-tab="wallet"]')!.click(); await settle();
  await vi.waitFor(() => expect($('[data-wallet-spend-now="12345"]')).not.toBeNull());
  return { read, holds, setBox, setLive };
}
const page = () => $('[data-wallet-page]')!.textContent!.replace(/[\s.,]/g, '');

it('another box never shows the old box’s money, not as now, not as last seen, not under what’s inside', async () => {
  const { read, setBox, setLive } = await wallet();
  read.mockImplementation(() => new Promise(() => {}));
  setBox(OTHER); await settle();
  expect(page()).not.toContain('12345');
  expect($('[data-wallet-spend-now], [data-wallet-spend-stored]')).toBeNull();
  setLive(false); await settle();
  expect(page()).not.toContain('12345');
  expect($('[data-wallet-page]')!.textContent).not.toMatch(/What’s inside|What's inside/);
});

it('a read of the old box that answers after the change is not the new box’s money', async () => {
  const { read, holds, setBox } = await wallet();
  let late!: (w: Wallet) => void;
  read.mockImplementationOnce(() => new Promise<Wallet>((r) => { late = r; })).mockImplementation(async () => holds(7));
  $('[data-phone-tab="chats"]')!.click(); await settle();
  document.dispatchEvent(new Event('visibilitychange'));
  setBox(OTHER); await settle();
  late?.(holds(99_999)); await settle();
  $('[data-phone-tab="wallet"]')!.click(); await settle();
  expect(page()).not.toContain('99999');
  expect(page()).not.toContain('12345');
});

it('a box that names itself a moment late keeps the figures it gave', async () => {
  const { setBox } = await wallet();
  setBox(null); await settle(); setBox(SAMPLE_OWN_ID); await settle();
  expect(page()).toContain('12345');
});

it('once its connection is removed and it no longer answers, nothing of its money stays', async () => {
  const { setLive } = await wallet();
  $('[data-phone-tab="you"]')!.click(); await settle();
  for (const row of ['box', 'technical', 'remove']) { $(`[data-you-row="${row}"]`)!.click(); await settle(); }
  $('[data-remove-box-yes]')!.click(); await settle();
  setLive(false); await settle();
  $('[data-phone-tab="wallet"]')!.click(); await settle();
  expect(page()).not.toContain('12345');
  expect($('[data-wallet-spend-stored]')).toBeNull();
});

const ok = { tone: 'ok', text: '' } as never;
function link(answers = true) {
  vi.useFakeTimers();
  const [answering, setAnswering] = createSignal(answers);
  let state!: ReturnType<typeof createPhoneLink>;
  dispose = createRoot((d) => { state = createPhoneLink({ shown: () => true, pill: () => ok, answering, paused: () => false, paired: () => true }); return d; });
  return { state: () => state(), setAnswering, run: (ms: number) => vi.advanceTimersByTimeAsync(ms), sleep: (ms: number) => vi.setSystemTime(Date.now() + ms) };
}

it('awake, a box is silent after 30 seconds and not before', async () => {
  const { state, setAnswering, run } = link();
  await run(60_000); setAnswering(false); await run(29_000);
  expect(state()).toBe('connecting');
  await run(1000);
  expect(state()).toBe('silent');
  setAnswering(true); expect(state()).toBeNull();
  await run(1000); setAnswering(false); await run(1000);
  expect(state()).toBe('connecting');
});

it('a phone that wakes after hours says within two seconds that the box does not answer', async () => {
  // Gone while asleep: known only once the first question after waking fails.
  const a = link();
  await a.run(5000); a.sleep(3 * 3_600_000); await a.run(3000); a.setAnswering(false); await a.run(0);
  expect(a.state()).toBe('silent');
  dispose?.();
  // Already on its way when the phone slept: the wait does not begin again.
  const b = link();
  await b.run(5000); b.setAnswering(false); await b.run(4000); b.sleep(3 * 3_600_000); await b.run(1000);
  expect(b.state()).toBe('connecting');
  await b.run(3000);
  expect(b.state()).toBe('silent');
});

it('a phone that wakes and gets its answer in time never calls the box silent', async () => {
  const { state, setAnswering, run, sleep } = link();
  await run(5000); sleep(3 * 3_600_000); setAnswering(false); await run(1500);
  expect(state()).toBe('connecting');
  setAnswering(true); await run(20_000);
  expect(state()).toBeNull();
  // And the next silence is a new one, with its whole wait.
  setAnswering(false); await run(20_000);
  expect(state()).toBe('connecting');
});
