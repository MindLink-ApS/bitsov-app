import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { setLanguagePref } from '../src/i18n';

const ME = 'ab'.repeat(32), MAJA = '1'.repeat(64);
let dispose: (() => void) | undefined;
let status: Record<string, unknown>, pairing: Record<string, unknown>, asked: string[];
beforeEach(() => {
  localStorage.clear(); resetContactsForTests(); setLanguagePref('en'); vi.useFakeTimers();
  status = { ready: false, node_id: null, error: 'Remote node unavailable: timed out', retry_after_secs: 18, phone_setup: false };
  pairing = { remote: true, state: 'pending', scopes: [], short_code: null, code_from_node: false, reason: null, bootstrap: null, trust_acknowledged_node_id: null };
  asked = [];
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone');
  vi.stubGlobal('__TAURI_INTERNALS__', { transformCallback: () => 1, invoke: (command: string) => {
    asked.push(command);
    return command === 'node_status' ? Promise.resolve({ ...status }) : command === 'pairing_status' || command === 'pairing_retry' ? Promise.resolve({ ...pairing }) : Promise.reject('unavailable');
  } });
});
afterEach(() => { dispose?.(); document.body.innerHTML = ''; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const start = async () => { dispose = render(() => <App />, document.body); await vi.advanceTimersByTimeAsync(3_000); };

it('shows the people this phone has names for, and reads nothing but the box’s state', async () => {
  setPetname(MAJA, 'Maja');
  await start();
  expect($('[data-phone-stored] [data-phone-list] .name')?.textContent).toBe('Maja');
  expect($('[data-node-offline], [data-first-run]')).toBeNull();
  expect($('[data-phone-link-state]')?.textContent).toBe('Connecting…');
  await vi.advanceTimersByTimeAsync(31_000);
  expect($('[data-phone-link]')?.textContent).toBe('Box not answering');
  // The shell and its trust gate are closed: no contacts, message, wallet or live feed is asked for.
  // (`pairing_link_take`: whether a pairing link opened the app, as on every start.)
  expect([...new Set(asked)].sort()).toEqual(['node_status', 'pairing_link_take', 'pairing_status']);
});

it('says where the messages are when a person or another tab is pressed, with Retry and a way to another box', async () => {
  setPetname(MAJA, 'Maja');
  await start();
  for (const press of [`[data-track="peer:${MAJA}"]`, '[data-phone-tab="wallet"]']) {
    $(press)!.click();
    expect($('[data-sheet]')?.textContent).toContain('Your messages are in your box.');
    $('[data-sheet-close]')!.click();
  }
  $('[data-phone-tab="you"]')!.click();
  asked = []; $('[data-sheet] [data-offline-retry]')!.click(); await vi.advanceTimersByTimeAsync(0);
  expect(asked).toContain('pairing_retry');
  $('[data-sheet] [data-offline-change]')!.click(); await vi.advanceTimersByTimeAsync(0);
  // The one pairing flow, with nothing left open over it; Cancel gives the list back.
  expect($('[data-switch-box]')?.hidden).toBe(false);
  expect($('[data-phone-stored], [data-sheet]')).toBeNull();
  expect(asked).not.toContain('remote_access_connect');
  [...document.querySelectorAll<HTMLButtonElement>('[data-switch-box] button')].find((b) => b.textContent === 'Cancel')!.click(); await vi.advanceTimersByTimeAsync(0);
  expect($('[data-switch-box]')).toBeNull();
  expect($('[data-phone-stored]')).not.toBeNull();
});

it.each([
  ['nobody has a name here', () => resetContactsForTests()],
  ['the setup is not done', () => { status.phone_setup = true; }],
  ['the box said no to this phone', () => { pairing.refused = true; pairing.state = 'failed'; }],
  ['the link is being claimed', () => { pairing.bootstrap = 'bootstrap'; }],
  ['the box is locked', () => { status.locked = true; }],
  ['the box is on a network this app refuses', () => { status.network_refusal = 'mainnet'; }],
])('gives way to its own page when %s', async (_why, change) => {
  setPetname(MAJA, 'Maja'); change();
  await start();
  expect($('[data-phone-stored]')).toBeNull();
});

it('opens nothing by itself when a box that was never accepted answers', async () => {
  setPetname(MAJA, 'Maja');
  await start();
  Object.assign(status, { ready: true, node_id: ME, error: null, retry_after_secs: null }); pairing.state = 'paired';
  await vi.advanceTimersByTimeAsync(6_000);
  expect($('[data-phone-stored]')).toBeNull();
  expect($('[data-phone-tabs]')).toBeNull();
  expect(asked).not.toContain('peers_list');
});
