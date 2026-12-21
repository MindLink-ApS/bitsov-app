import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ControlCenter } from '../src/control/Shell';
import { DelayedSpinner } from '../src/control/DelayedSpinner';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { setLanguagePref } from '../src/i18n';
import { controlEn, controlDa } from '../src/controlCopy';

// A spinner that waits more than a moment says, in words, what it waits for.
// Money waits never say the money moved: they name only the read that is awaited.

const WORDS = {
  waitFundWallet: ['Reading your wallet from your box…', 'Læser din tegnebog fra din boks…'],
  waitReceiveAddress: ['Getting an address from your box…', 'Henter en adresse fra din boks…'],
  waitAllowance: ['Reading your spending approval from your box…', 'Læser din godkendelse af forbrug fra din boks…'],
  waitContacts: ['Loading your contacts…', 'Henter dine kontakter…'],
  waitMessages: ['Loading messages…', 'Henter beskeder…'],
  waitRoom: ['Loading the room…', 'Henter rummet…'],
  waitActivity: ['Loading activity…', 'Henter aktivitet…'],
  waitTryAgain: ['Trying again…', 'Prøver igen…'],
} as const;
type Key = keyof typeof WORDS;
const MONEY: Key[] = ['waitFundWallet', 'waitReceiveAddress', 'waitAllowance', 'waitActivity'];
const OUTCOME_EN = /\b(added|sent|paid|done|received|funded|complete[d]?|confirmed|settled|ready|success)\b/i;
const OUTCOME_DA = /(tilføjet|sendt|betalt|færdig|modtaget|gennemført|bekræftet|afregnet|klar|lykkedes|indsat)/i;

let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => { dispose?.(); mount?.remove(); setLanguagePref('en'); vi.useRealTimers(); vi.restoreAllMocks(); });
const $ = (s: string) => mount.querySelector<HTMLElement>(s);
const never = () => new Promise<never>(() => {});

function shell(source: ReturnType<typeof sampleSource>) {
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
}

describe('the words themselves', () => {
  it.each(Object.keys(WORDS) as Key[])('%s reads exactly as agreed, in English and Danish', (key) => {
    expect(controlEn[key]).toBe(WORDS[key][0]);
    expect(controlDa[key]).toBe(WORDS[key][1]);
  });
  it.each(MONEY)('%s (a money wait) names no outcome, in either language', (key) => {
    expect(controlEn[key]).not.toMatch(OUTCOME_EN);
    expect(controlDa[key]).not.toMatch(OUTCOME_DA);
  });
  it('the outcome guard would catch an outcome word', () => {
    expect('Money added to your wallet…').toMatch(OUTCOME_EN);
    expect('Betalt fra din boks…').toMatch(OUTCOME_DA);
  });
});

describe('the spinner with words', () => {
  it('shows nothing for a fast wait, then the spinner and the words, visible and announced', async () => {
    vi.useFakeTimers();
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <DelayedSpinner label="Loading messages…" />, mount);
    expect(mount.textContent).toBe('');
    vi.advanceTimersByTime(599);
    expect(mount.textContent).toBe('');
    vi.advanceTimersByTime(1);
    const words = $('[data-spinner-words]')!;
    expect(words.getAttribute('role')).toBe('status');
    expect(words.textContent).toBe('Loading messages…');
    expect(words.querySelector('.spinner')!.getAttribute('aria-hidden')).toBe('true');
  });
  it('a spinner without words is unchanged: one "Loading" status, no visible text', async () => {
    vi.useFakeTimers();
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <DelayedSpinner />, mount);
    vi.advanceTimersByTime(600);
    expect($('[data-spinner-words]')).toBeNull();
    expect($('[role="status"]')!.getAttribute('aria-label')).toBe('Loading');
    expect(mount.textContent).toBe('');
  });
});

describe('each wait in place', () => {
  it.each(['en', 'da'] as const)('%s: contacts still being read say so', async (lang) => {
    setLanguagePref(lang);
    const source = sampleSource({ firstLiveMs: 1e9 });
    source.peers = vi.fn(() => never());
    shell(source);
    await vi.waitFor(() => expect($('.empty-track [data-spinner-words]')?.textContent).toBe(WORDS.waitContacts[lang === 'en' ? 0 : 1]), { timeout: 3000 });
  });

  it.each(['en', 'da'] as const)('%s: a chat whose messages are being read says so', async (lang) => {
    setLanguagePref(lang);
    const source = sampleSource({ firstLiveMs: 1e9 });
    source.messages = vi.fn(() => never());
    shell(source);
    await vi.waitFor(() => expect($('[data-thread-loading] [data-spinner-words]')?.textContent).toBe(WORDS.waitMessages[lang === 'en' ? 0 : 1]), { timeout: 3000 });
  });

  it('a chat read the box answers with not ready ends the wait: no "Loading messages…" left', async () => {
    const source = sampleSource({ firstLiveMs: 1e9 });
    source.messages = vi.fn(() => Promise.reject({ code: 'not_ready', message: 'not ready' }));
    shell(source);
    await vi.waitFor(() => expect($('[data-track][aria-current="true"]')).not.toBeNull());
    await new Promise((r) => setTimeout(r, 800));
    expect(mount.textContent).not.toContain(WORDS.waitMessages[0]);
  });

  it.each(['en', 'da'] as const)('%s: wallet activity being read says so', async (lang) => {
    setLanguagePref(lang);
    const source = sampleSource({ firstLiveMs: 1e9 });
    source.messages = vi.fn(() => never());
    shell(source);
    await vi.waitFor(() => expect($('[data-profile]')).not.toBeNull());
    $('[data-profile]')!.click(); $('[data-open-wallet]')!.click();
    await vi.waitFor(() => expect($('[data-wallet-page] [data-spinner-words]')?.textContent).toBe(WORDS.waitActivity[lang === 'en' ? 0 : 1]), { timeout: 3000 });
  });

  it.each(['en', 'da'] as const)('%s: an on-chain address being fetched says so', async (lang) => {
    setLanguagePref(lang);
    const source = sampleSource({ firstLiveMs: 1e9 });
    source.fundingAddress = vi.fn(() => never());
    shell(source);
    await vi.waitFor(() => expect($('[data-profile]')).not.toBeNull());
    $('[data-profile]')!.click(); $('[data-open-wallet]')!.click();
    await vi.waitFor(() => expect($('[data-wallet-tab="receive"]')).not.toBeNull());
    $('[data-wallet-tab="receive"]')!.click();
    await vi.waitFor(() => expect($('[data-receive-how="onchain"]')).not.toBeNull());
    $('[data-receive-how="onchain"]')!.click();
    await vi.waitFor(() => expect($('[data-wallet-page] [data-spinner-words]')?.textContent).toBe(WORDS.waitReceiveAddress[lang === 'en' ? 0 : 1]), { timeout: 3000 });
  });
});

describe('every one of the eight spinners carries its words (source)', () => {
  const src = (f: string) => readFileSync(join(__dirname, '..', 'src', f), 'utf8');
  it.each([
    ['App.tsx', "fallback={<Show when={!error()}><DelayedSpinner label={t('waitFundWallet')} /></Show>}>"],
    ['control/Shell.tsx', "<Show when={errors.peers} fallback={<DelayedSpinner label={tr('waitContacts')} />}>"],
    ['control/Shell.tsx', "<Match when={props.read === 'pending'}><div class=\"empty-track\" data-thread-loading><DelayedSpinner label={tr('waitMessages')} /></div></Match>"],
    ['control/RoomPanel.tsx', "<div class=\"empty-track\" data-thread-loading><DelayedSpinner label={tr('waitRoom')} /></div>"],
    ['control/Shell.tsx', "fallback={<p class=\"err-note\">{props.error}</p>}><DelayedSpinner label={tr('waitAllowance')} /></Show>}>"],
    ['control/Shell.tsx', "{trying() ? <DelayedSpinner label={tr('waitTryAgain')} /> : tr('uiBoxTryNow')}"],
    ['control/WalletPage.tsx', "fallback={<DelayedSpinner label={tr('waitActivity')} />}>"],
    ['control/WalletPage.tsx', "<Show when={addressError()} fallback={<DelayedSpinner label={tr('waitReceiveAddress')} />}>"],
  ])('%s: %s', (file, line) => {
    expect(src(file)).toContain(line);
  });
  it('the receive address wait is behind the not-ready line: money not ready wins', () => {
    expect(src('control/WalletPage.tsx')).toMatch(/<Show when=\{!props\.moneyBlocked\} fallback=\{<p class="hint">\{t\('receiveNotReady'\)\}<\/p>\}>\s*<Show when=\{addressError\(\)\} fallback=\{<DelayedSpinner label=\{tr\('waitReceiveAddress'\)\} \/>\}>/);
  });
});
