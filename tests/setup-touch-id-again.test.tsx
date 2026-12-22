import { render } from 'solid-js/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguagePref } from '../src/i18n';
import { LocalOwnerCeremony, type OwnerApi } from '../src/onboarding/LocalOwnerCeremony';
import { backupRefusal } from '../src/onboarding/backupCheck';
import { onboardingEn as EN, onboardingDa as DA } from '../src/onboarding/onboardingCopy';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// UX-RT 497: Touch ID cancelled (or not usable) at the confirm of the three words. The host
// sent nothing, so the box still holds the phrase: the same words are confirmed again with
// one press, not a new phrase and a new paper.
const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
const pending = (expiresIn = 3600) => ({ ceremony_id: 'c'.repeat(32), node_id: 'a'.repeat(64), mnemonic: phrase, backup_check: [0, 4, 9], expires_at: Date.now() / 1000 + expiresIn });
let dispose: (() => void) | undefined;
beforeEach(() => localStorage.clear());
afterEach(() => { dispose?.(); dispose = undefined; document.body.innerHTML = ''; localStorage.clear(); setLanguagePref('en'); });
const tick = async () => { await new Promise(r => setTimeout(r, 0)); };
const buttons = () => [...document.querySelectorAll('button')];
const press = async (text: string) => { buttons().find(b => b.textContent === text)!.click(); await tick(); await tick(); };
const type = (values: string[]) => document.querySelectorAll<HTMLInputElement>('[data-backup-word]').forEach((input, i) => { input.value = values[i]; input.dispatchEvent(new Event('input', { bubbles: true })); });
const typed = () => [...document.querySelectorAll<HTMLInputElement>('[data-backup-word]')].map(i => i.value);
const alerts = () => [...document.querySelectorAll('[role=alert]')].map(e => e.textContent);
const confirm = () => document.querySelector<HTMLButtonElement>('[data-backup-confirm]');
const WORDS = ['abandon', 'above', 'abuse'];

function mount(overrides: Partial<OwnerApi> = {}, expiresIn = 3600) {
  const complete = vi.fn();
  const api: OwnerApi = { create: vi.fn(async () => pending(expiresIn)), cancel: vi.fn(async () => {}), finalize: vi.fn(async () => {}), reconcile: vi.fn(async () => {}), restore: vi.fn(async () => {}), ...overrides };
  dispose = render(() => <LocalOwnerCeremony api={api} onComplete={complete} />, document.body);
  return { api, complete };
}
async function toWords() {
  await press('Create identity');
  if (buttons().some(b => b.textContent === 'Nobody can see my screen. Show the words')) await press('Nobody can see my screen. Show the words');
  await press('I wrote it down');
  type(WORDS);
}

describe('the host tells a confirm that stopped before the commit by a fixed code', () => {
  it.each(['cancelled', 'unavailable', 'locked', 'refused'] as const)('%s', (why) => {
    expect(backupRefusal(`setup_not_committed:${why}`)).toEqual({ kind: 'notCommitted', why });
  });
  it('never by its words, and nothing else counts', () => {
    expect(backupRefusal('Biometric approval (Touch ID or Face ID) was cancelled. Nothing was approved.')).toBeNull();
    expect(backupRefusal('setup_not_committed:')).toBeNull();
    expect(backupRefusal('setup_not_committed:other')).toBeNull();
    expect(backupRefusal('x setup_not_committed:cancelled')).toBeNull();
  });
});

describe('Touch ID at the confirm of the three words', () => {
  it.each([
    ['cancelled', EN.obTouchIdCancelled],
    ['unavailable', EN.obTouchIdUnavailable],
    ['locked', EN.obTouchIdLocked],
    ['refused', EN.obTouchIdKeyNotSaved],
  ] as const)('%s: back to the three words with what was typed, one line, the button works at once', async (why, line) => {
    let first = true;
    const failed = vi.fn();
    // The page wipes the array it sent once the call is over: keep a copy of what came.
    const sent: string[][] = [];
    const api: Partial<OwnerApi> = { finalize: vi.fn(async (words: string[]) => { sent.push([...words]); if (first) { first = false; throw `setup_not_committed:${why}`; } }) };
    const { api: called, complete } = mount(api);
    dispose?.(); document.body.innerHTML = '';
    dispose = render(() => <LocalOwnerCeremony api={called} onComplete={complete} onFinishFailed={failed} />, document.body);
    await toWords();
    await press('Confirm with Touch ID');
    expect(alerts()).toEqual([line]);
    expect(typed()).toEqual(WORDS);
    expect(document.body.textContent).not.toMatch(/setup_not_committed|not confirmed|ikke bekræftet/);
    expect(document.querySelector('[data-paper-wrong]')).toBeNull();
    expect(confirm()!.disabled).toBe(false);
    expect(document.querySelector('[data-setup-time-left]')).not.toBeNull();
    expect(failed).toHaveBeenCalledTimes(1);
    await press('Confirm with Touch ID');
    expect(called.finalize).toHaveBeenCalledTimes(2);
    expect(sent).toEqual([WORDS, WORDS]);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(called.create).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('input')).toHaveLength(0);
  });

  it('cancelled twice, then Touch ID passes: the SAME words go through, no new phrase', async () => {
    let tries = 0;
    const sent: string[][] = [];
    const { api, complete } = mount({ finalize: vi.fn(async (words: string[]) => { sent.push([...words]); if (++tries <= 2) throw 'setup_not_committed:cancelled'; }) });
    await toWords();
    await press('Confirm with Touch ID');
    expect(alerts()).toEqual([EN.obTouchIdCancelled]);
    expect(typed()).toEqual(WORDS);
    await press('Confirm with Touch ID');
    expect(alerts()).toEqual([EN.obTouchIdCancelled]);
    expect(typed()).toEqual(WORDS);
    // Two Touch ID refusals are not a wrong paper.
    expect(document.querySelector('[data-paper-wrong]')).toBeNull();
    await press('Confirm with Touch ID');
    expect(sent).toEqual([WORDS, WORDS, WORDS]);
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.cancel).not.toHaveBeenCalled();
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('the Danish line', async () => {
    setLanguagePref('da');
    mount({ finalize: vi.fn(async () => { throw 'setup_not_committed:cancelled'; }) });
    await press('Opret identitet');
    const show = buttons().find(b => b.textContent === 'Ingen kan se min skærm. Vis ordene');
    if (show) await press(show.textContent!);
    await press(DA.obWroteItDown);
    type(WORDS);
    document.querySelector<HTMLButtonElement>('[data-backup-confirm]')!.click(); await tick(); await tick();
    expect(alerts()).toEqual(['Touch ID blev annulleret. Intet er sat op endnu. Prøv igen.']);
  });

  it('cancelled as the time runs out: nothing was set up and the time is over, so it says so', async () => {
    let release!: () => void;
    mount({ finalize: vi.fn(() => new Promise<void>((_, reject) => { release = () => reject('setup_not_committed:cancelled'); })) }, 0.15);
    await toWords();
    await press('Confirm with Touch ID');
    await new Promise(r => setTimeout(r, 200));
    release(); await tick(); await tick();
    expect(alerts()).toEqual([EN.obLocalSetupExpired]);
    expect(document.querySelectorAll('[data-backup-word]')).toHaveLength(0);
  });

  it('commit unknown: the check page as today, never back to the words', async () => {
    const { api } = mount({ finalize: vi.fn(async () => { throw 'Outcome unknown; check the node'; }) });
    await toWords();
    await press('Confirm with Touch ID');
    expect(document.querySelectorAll('[data-backup-word]')).toHaveLength(0);
    expect(document.body.textContent).toContain(EN.obLocalSetupUncertain);
    expect(buttons().some(b => b.textContent === 'Check your box and continue')).toBe(true);
    expect(api.finalize).toHaveBeenCalledTimes(1);
  });
});

describe('a set-up begun here and not finished', () => {
  it('after a quit in the middle, the start page says the old paper is worthless', async () => {
    mount();
    await press('Create identity');
    expect(localStorage.getItem('bitsov.setupBegun')).toBe('1');
    // The app quits here: the box held the words in memory only.
    dispose!(); dispose = undefined; document.body.innerHTML = '';
    mount();
    expect(document.querySelector('[data-setup-begun-before]')!.textContent).toBe(EN.obSetupBegunBefore);
    // A new start makes new words: the line goes.
    await press('Create identity');
    expect(document.querySelector('[data-setup-begun-before]')).toBeNull();
  });
  it('a finished, cancelled or lost set-up leaves no line', async () => {
    mount(); await toWords(); await press('Confirm with Touch ID');
    expect(localStorage.getItem('bitsov.setupBegun')).toBeNull();
    dispose!(); document.body.innerHTML = '';
    mount(); await press('Create identity'); await press('Cancel setup');
    expect(localStorage.getItem('bitsov.setupBegun')).toBeNull();
    expect(document.querySelector('[data-setup-begun-before]')).toBeNull();
  });
  it('no line on a first start', () => {
    mount();
    expect(document.querySelector('[data-setup-begun-before]')).toBeNull();
  });
  it('keeps only a flag: never a word, an id or a count', async () => {
    mount(); await press('Create identity');
    expect(Object.keys(localStorage)).toEqual(['bitsov.setupBegun']);
    expect(localStorage.getItem('bitsov.setupBegun')).toBe('1');
    const src = readFileSync(join(__dirname, '../src/onboarding/setupBegun.ts'), 'utf8');
    expect(src.match(/localStorage\.setItem\([^)]*\)/g)).toEqual(["localStorage.setItem(KEY, '1')"]);
    expect(DA.obSetupBegunBefore).toBe('En opsætning blev startet her og ikke gjort færdig. Ordene, du skrev ned dengang, virker ikke længere. Smid det papir ud.');
  });
});
