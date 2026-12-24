// Setting up this Mac: Cancel asks once, the button says that the words leave the screen, a refused
// Touch ID is said where it was pressed, and the wait after it moves on every page it is shown on.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { setLanguagePref } from '../src/i18n';
import { LocalOwnerCeremony, type OwnerApi } from '../src/onboarding/LocalOwnerCeremony';
import { onboardingDa as DA, onboardingEn as EN } from '../src/onboarding/onboardingCopy';

const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
const WORDS = ['abandon', 'above', 'abuse'];
const ID = 'a1'.repeat(32);
const pending = () => ({ ceremony_id: 'c'.repeat(32), node_id: ID, mnemonic: phrase, backup_check: [0, 4, 9], expires_at: Math.floor(Date.now() / 1000) + 1800 });
let dispose: (() => void) | undefined;
beforeEach(() => { localStorage.clear(); setLanguagePref('en'); });
afterEach(() => { dispose?.(); dispose = undefined; document.body.innerHTML = ''; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); setLanguagePref('en'); });
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const tick = async () => { for (let i = 0; i < 3; i++) await new Promise(r => setTimeout(r, 0)); };
const press = async (s: string) => { $<HTMLButtonElement>(s)!.click(); await tick(); };
const type = () => document.querySelectorAll<HTMLInputElement>('[data-backup-word]').forEach((input, i) => { input.value = WORDS[i]; input.dispatchEvent(new Event('input', { bubbles: true })); });
const typed = () => [...document.querySelectorAll<HTMLInputElement>('[data-backup-word]')].map(i => i.value);

async function words(overrides: Partial<OwnerApi> = {}, touchId = true) {
  const api: OwnerApi = { create: vi.fn(async () => pending()), cancel: vi.fn(async () => {}), finalize: vi.fn(async () => {}), reconcile: vi.fn(async () => {}), restore: vi.fn(async () => {}), ...overrides };
  dispose = render(() => <LocalOwnerCeremony api={api} onComplete={() => {}} touchId={touchId} keychainProtected />, document.body);
  await press('[data-local-owner] button.primary');
  await press('[data-words-show]');
  return api;
}

describe('Cancel setup', () => {
  it('on the words: asks once, keeps everything on "Continue", and drops it only on yes', async () => {
    const api = await words();
    await press('[data-cancel-setup]');
    expect($('[data-cancel-ask] [role=alert]')!.textContent).toBe(EN.obCancelSetupAsk);
    expect(api.cancel).not.toHaveBeenCalled();
    expect(document.querySelectorAll('.recovery-phrase li')).toHaveLength(12);
    // The keyboard stands on the answer that loses nothing.
    expect(document.activeElement).toBe($('[data-cancel-keep]'));
    await press('[data-cancel-keep]');
    expect($('[data-cancel-ask]')).toBeNull();
    expect(document.activeElement).toBe($('[data-cancel-setup]'));
    expect(document.querySelectorAll('.recovery-phrase li')).toHaveLength(12);
    await press('[data-cancel-setup]');
    await press('[data-cancel-yes]');
    expect(api.cancel).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain(EN.obLocalSetupCancelled);
    expect(document.body.textContent).not.toContain('absorb');
  });

  it('on the check: the typed words stay while it asks; a double click never answers; the question ends with the page', async () => {
    const api = await words();
    await press('[data-cancel-setup]');
    await press('[data-words-written]');
    expect($('[data-cancel-ask]')).toBeNull();
    expect(document.activeElement?.id).toBe('backup-0');
    type();
    await press('[data-cancel-setup]');
    expect(typed()).toEqual(WORDS);
    $('[data-cancel-yes]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
    await tick();
    expect(api.cancel).not.toHaveBeenCalled();
    await press('[data-cancel-keep]');
    expect(typed()).toEqual(WORDS);
    await press('[data-backup-confirm]');
    expect(api.finalize).toHaveBeenCalledTimes(1);
  });

  it('an open question does not come back with a refused confirm, nor with a new phrase', async () => {
    await words({ finalize: vi.fn(async () => { throw 'setup_not_committed:cancelled'; }) });
    await press('[data-cancel-setup]');
    await press('[data-cancel-yes]');
    await press('[data-local-owner] button.primary');
    await press('[data-words-show]');
    expect($('[data-cancel-ask]')).toBeNull();
    await press('[data-words-written]');
    type();
    await press('[data-cancel-setup]');
    await press('[data-backup-confirm]');
    expect($('[data-confirm-refused]')).not.toBeNull();
    expect($('[data-cancel-ask]')).toBeNull();
  });

  it('where the outcome is not known, it cancels as before, with no question about a paper', async () => {
    const api = await words({ finalize: vi.fn(async () => { throw 'Outcome unknown; check the node'; }) });
    await press('[data-words-written]');
    type();
    await press('[data-backup-confirm]');
    await press('[data-cancel-setup]');
    expect(api.cancel).toHaveBeenCalledTimes(1);
  });
});

it.each([['en', EN], ['da', DA]] as const)('the words button says that the words leave the screen, and they do (%s)', async (lang, copy) => {
  setLanguagePref(lang);
  await words();
  const button = $('[data-words-written]')!.textContent;
  expect(button).toBe(copy.obWroteItDown);
  expect(button).toMatch(lang === 'en' ? /Clear the words from the screen$/ : /Fjern ordene fra skærmen$/);
  await press('[data-words-written]');
  // Nothing holds them after this: the page cleared them, and the host never kept them.
  expect(document.body.innerHTML).not.toContain('absorb');
});

describe('a refused Touch ID', () => {
  it.each([true, false])('is said right under the button that was pressed, above Cancel, and nowhere else (Touch ID %s)', async (touchId) => {
    await words({ finalize: vi.fn(async () => { throw 'setup_not_committed:cancelled'; }) }, touchId);
    await press('[data-words-written]');
    type();
    await press('[data-backup-confirm]');
    const confirm = $('[data-backup-confirm]')!;
    const said = confirm.nextElementSibling!;
    expect(said.getAttribute('role')).toBe('alert');
    expect(said.textContent).toBe(EN.obTouchIdCancelled);
    expect(document.querySelectorAll('[role=alert]')).toHaveLength(1);
    expect(said.compareDocumentPosition($('[data-cancel-setup]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(confirm.getAttribute('aria-describedby')).toBe(said.id);
    // One press asks again: the keyboard is there, with the same words typed.
    expect(document.activeElement).toBe(confirm);
    expect(typed()).toEqual(WORDS);
  });
});

it('the page after Touch ID has the spinner and says "longer than usual" at the time the setup would, counted from the press', async () => {
  vi.useFakeTimers();
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  let phase: 'words' | 'restarting' = 'words';
  let committed = false;
  const base = { phone_setup: false, connection_error: null, locked: false, ready: false, node_id: null, error: null, keychain_protected: true, network_refusal: 'none' };
  const replies: Record<string, () => unknown> = {
    node_status: () => phase === 'words' ? { ...base, ready: true, node_id: ID, local_owner: true } : { ...base, setup_box_starting: committed },
    pairing_status: () => ({ remote: false, state: phase === 'words' ? 'paired' : 'starting', scopes: ['read', 'receive', 'spend'], short_code: null, reason: null, bootstrap: phase === 'words' ? 'bootstrap' : null }),
    local_owner_create: pending,
    local_owner_finalize: () => new Promise(() => {}),
  };
  vi.stubGlobal('__TAURI_INTERNALS__', { transformCallback: () => 1, invoke: (cmd: string) => { const r = replies[cmd]; return r ? Promise.resolve(r()) : Promise.reject(new Error(`unexpected ${cmd}`)); }, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } });
  dispose = render(() => <App />, document.body);
  const step = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const go = async (s: string) => { $<HTMLButtonElement>(s)!.click(); await step(0); };
  await step(100);
  await go('[data-local-owner] button.primary');
  await go('[data-words-show]');
  await go('[data-words-written]');
  type();
  await go('[data-backup-confirm]');
  await step(6_000);
  expect($('[data-setup-waiting]')).toBeNull();
  phase = 'restarting';
  await step(4_000);
  // 10 s in: the setup's own page is gone, and the wait goes on here.
  expect($('[data-local-owner]')).toBeNull();
  const page = () => $('[data-setup-waiting]')!;
  const line = () => page().querySelector('[role=status]')!.textContent;
  expect(line()).toBe(EN.obLocalSetupFinishing);
  expect(page().querySelector('.spinner')).not.toBeNull();
  await step(9_000);
  expect(line()).toBe(EN.obLocalSetupFinishing);
  await step(1_500);
  expect(line()).toBe(EN.obLocalSetupLonger);
  // Offline is blamed only from 70 s, and only once the host says the box is set up.
  online.mockReturnValue(false); window.dispatchEvent(new Event('offline'));
  await step(52_000);
  expect(line()).toBe(EN.obLocalSetupLonger);
  committed = true;
  await step(3_000);
  expect(line()).toBe(EN.obLocalSetupNoChain);
  expect(page().textContent).not.toMatch(/\d/);
});
