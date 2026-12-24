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
/** Cancel on the words and their check asks first; a test that is not about that answers yes. */
const press = async (text: string) => { buttons().find(b => b.textContent === text)!.click(); if (text === 'Cancel setup') document.querySelector<HTMLButtonElement>('[data-cancel-yes]')?.click(); await tick(); await tick(); };
const type = (values: string[]) => document.querySelectorAll<HTMLInputElement>('[data-backup-word]').forEach((input, i) => { input.value = values[i]; input.dispatchEvent(new Event('input', { bubbles: true })); });
const typed = () => [...document.querySelectorAll<HTMLInputElement>('[data-backup-word]')].map(i => i.value);
const alerts = () => [...document.querySelectorAll('[role=alert]')].map(e => e.textContent);
const confirm = () => document.querySelector<HTMLButtonElement>('[data-backup-confirm]');
const WORDS = ['abandon', 'above', 'abuse'];

/** `host`: what the host says of this computer; by default no box and no identity here. */
function mount(overrides: Partial<OwnerApi> = {}, expiresIn = 3600, host: { noBoxHere?: boolean; boxCommitted?: boolean } = { noBoxHere: true }) {
  const complete = vi.fn();
  const api: OwnerApi = { create: vi.fn(async () => pending(expiresIn)), cancel: vi.fn(async () => {}), finalize: vi.fn(async () => {}), reconcile: vi.fn(async () => {}), restore: vi.fn(async () => {}), ...overrides };
  dispose = render(() => <LocalOwnerCeremony api={api} onComplete={complete} noBoxHere={host.noBoxHere} boxCommitted={host.boxCommitted} />, document.body);
  return { api, complete };
}
async function toWords() {
  await press('Create identity');
  if (buttons().some(b => b.textContent === 'Nobody can see my screen. Show the words')) await press('Nobody can see my screen. Show the words');
  await press('I wrote it down. Clear the words from the screen');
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

  it.each(['setup_not_committed:cancelled', 'setup_not_committed:locked'])('%s as the time runs out: only the expired page with its one button', async (code) => {
    let release!: () => void;
    const { api } = mount({ finalize: vi.fn(() => new Promise<void>((_, reject) => { release = () => reject(code); })) }, 0.15);
    await toWords();
    await press('Confirm with Touch ID');
    await new Promise(r => setTimeout(r, 200));
    release(); await tick(); await tick();
    expect(alerts()).toEqual([EN.obLocalSetupExpired]);
    expect(document.querySelectorAll('[data-backup-word]')).toHaveLength(0);
    // Nothing was set up: never "not confirmed yet, press Check" beside "expired, create a new one".
    expect(document.body.textContent).not.toContain(EN.obLocalSetupUncertain);
    expect(buttons().map(b => b.textContent)).toEqual([EN.obCancelSetup]);
    await press(EN.obCancelSetup);
    expect(api.cancel).toHaveBeenCalledTimes(1);
    expect(alerts()).toEqual([EN.obLocalSetupCancelled]);
    expect(buttons().some(b => b.textContent === 'Create identity')).toBe(true);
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
  const quit = () => { dispose!(); dispose = undefined; document.body.innerHTML = ''; };
  const line = () => document.querySelector('[data-setup-begun-before]');

  // UX-RT 504: from the moment the words are sent they may be the TRUE paper. The line says a
  // paper is worthless only when that is known, and in doubt says nothing.
  it.each([
    ['the box is still starting at the end (180 s)', 'setup_box_start_timeout'],
    ['the box died after the identity was written', 'The box stopped before it was ready.'],
    ['an answer that says nothing', 'Outcome unknown; check the node'],
  ])('finalize fails after the commit (%s): the line never shows', async (_why, error) => {
    mount({ finalize: vi.fn(async () => { throw error; }) });
    await toWords();
    await press('Confirm with Touch ID');
    expect(localStorage.getItem('bitsov.setupBegun')).toBeNull();
    quit(); mount();
    expect(line()).toBeNull();
  });

  it('a quit between "identity on disk" and ready, or a slow start: the line never shows', async () => {
    mount({ finalize: vi.fn(() => new Promise<void>(() => {})) });
    await toWords();
    await press('Confirm with Touch ID');
    // Sent: from here the words may be valid.
    expect(localStorage.getItem('bitsov.setupBegun')).toBeNull();
    quit();
    for (const host of [{ noBoxHere: true }, { noBoxHere: false }, { noBoxHere: true, boxCommitted: true }, {}]) {
      mount({}, 3600, host);
      expect(line()).toBeNull();
      quit();
    }
  });

  it('never while the host has a box or an identity here, or has not said: the flag alone is not enough', () => {
    for (const host of [{ noBoxHere: false }, { noBoxHere: true, boxCommitted: true }, {}]) {
      localStorage.setItem('bitsov.setupBegun', '1');
      mount({}, 3600, host);
      expect(line()).toBeNull();
      quit();
    }
  });

  it('Touch ID cancelled before the words were used, then a quit: the line shows once', async () => {
    mount({ finalize: vi.fn(async () => { throw 'setup_not_committed:cancelled'; }) });
    await toWords();
    await press('Confirm with Touch ID');
    // The host proved nothing was sent: the words fit nothing if the set-up stops here.
    expect(localStorage.getItem('bitsov.setupBegun')).toBe('1');
    quit(); mount();
    expect(line()!.textContent).toBe(EN.obSetupBegunBefore);
    quit(); mount();
    expect(line()).toBeNull();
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
    // The host's own answer: a box or an identity on this computer makes `returning` true.
    expect(readFileSync(join(__dirname, '../src/App.tsx'), 'utf8')).toContain('noBoxHere={returning() === false}');
    expect(DA.obSetupBegunBefore).toBe('Ordene fra dengang hører til en opsætning, der ikke blev færdig. Smid papiret ud.');
    expect(EN.obSetupBegunBefore).toBe('The words from back then belong to a setup that was not finished. Throw that paper away.');
  });
});
