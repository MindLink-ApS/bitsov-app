import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { setLanguagePref } from '../src/i18n';
import { forgetSeen, lastSeenHere, rememberSeen } from '../src/control/walletSeen';
import { logActivity, resetActivityLog } from '../src/control/wallet';

const ME = 'ab'.repeat(32), MAJA = '1'.repeat(64);
let dispose: (() => void) | undefined;
let status: Record<string, unknown>, pairing: Record<string, unknown>, asked: string[];
beforeEach(() => {
  localStorage.clear(); resetActivityLog(); resetContactsForTests(); setLanguagePref('en'); vi.useFakeTimers();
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
  expect($('[data-phone-stored]')).toBeNull();
  expect($('[data-setup-steps]')?.hidden).toBe(false);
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

// The host names the box in its status only once the box has answered: at a start with the box away, `node_id` is null.
it('shows the last figure this phone read, with its time, though the box has not said who it is', async () => {
  setPetname(MAJA, 'Maja');
  rememberSeen(ME, { sats: 12_345, at: Date.now() - 3_600_000 });
  await start();
  expect(status.node_id).toBeNull();
  $('[data-phone-tab="wallet"]')!.click();
  expect($('[data-phone-stored-wallet] [data-wallet-spend-stored]')?.textContent).toMatch(/^12,345satsLast seen /);
  expect($('[data-sheet]')).toBeNull();
});

it('shows no figure that this phone cannot tie to its box: one kept before the box was named here, or of a box it left', async () => {
  setPetname(MAJA, 'Maja');
  localStorage.setItem(`bitsov.wallet-seen.v1.${ME}`, JSON.stringify([12_345, Date.now() - 3_600_000]));
  expect(lastSeenHere()).toBeNull();
  rememberSeen(MAJA, { sats: 7, at: Date.now() }); forgetSeen(MAJA);
  expect(lastSeenHere(), 'the box that was left takes its figure with it').toBeNull();
  await start();
  $('[data-phone-tab="wallet"]')!.click();
  expect($('[data-phone-stored-wallet]')).toBeNull();
  expect($('[data-sheet]')?.textContent).toContain('Your messages are in your box.');
});

it('the page for the day the box stops can be opened on that day: from the kept figure, and from the sheet when none is kept', async () => {
  setPetname(MAJA, 'Maja');
  await start();
  $('[data-phone-tab="wallet"]')!.click();
  $('[data-sheet] [data-you-row="wallet-broken"]')!.click();
  expect($('[data-sheet]')).toBeNull();
  expect($('[data-phone-stored-broken] .phone-bar h1')?.textContent).toBe('If your box stops working');
  expect($('[data-phone-stored-broken] [data-if-box-breaks]')?.textContent).toContain('Never start a copy of the old disk.');
  $('[data-phone-stored-broken] [data-ios-back]')!.click();
  expect($('[data-phone-stored-broken]')).toBeNull();
  expect($('[data-phone-stored] [data-phone-list] .name')?.textContent).toBe('Maja');
  rememberSeen(ME, { sats: 12_345, at: Date.now() - 3_600_000 });
  dispose!(); document.body.innerHTML = '';
  await start();
  $('[data-phone-tab="wallet"]')!.click();
  $('[data-phone-stored-wallet] [data-you-row="wallet-broken"]')!.click();
  expect($('[data-phone-stored-broken] [data-if-box-breaks]')).not.toBeNull();
  $('[data-phone-stored-broken] [data-ios-back]')!.click();
  expect($('[data-phone-stored-wallet] [data-wallet-spend-stored]')).not.toBeNull();
});

it('does not show the last figure as money when a payment of that box is not final, or left after the figure was read', async () => {
  setPetname(MAJA, 'Maja');
  rememberSeen(ME, { sats: 50_000, at: Date.now() - 3_600_000 });
  const row = { id: 'p:open', at: Date.now() - 1_800_000, kind: 'payment' as const, direction: 'out' as const, msat: 40_000_000, who: null, label: 'Paid an invoice', status: 'pending' };
  logActivity([row], ME);
  await start();
  $('[data-phone-tab="wallet"]')!.click();
  expect($('[data-phone-stored-wallet] [data-wallet-spend-stored]'), 'not the figure from before it').toBeNull();
  expect($('[data-phone-stored-wallet] [data-wallet-spend-held]')?.textContent).toBe('Nothing can be spent from this app until the last payment’s result is known.');
  expect($('[data-phone-stored-wallet] [data-not-done="p:open"]')?.textContent).toMatch(/^Bill for 40,000 sats.*Result not known$/);
  dispose!(); document.body.innerHTML = ''; resetActivityLog();
  logActivity([{ ...row, id: 'p:done', status: 'settled' }], ME);
  await start();
  $('[data-phone-tab="wallet"]')!.click();
  expect($('[data-phone-stored-wallet] [data-wallet-spend-stored]')).toBeNull();
  expect($('[data-phone-stored-wallet] [data-wallet-stored-stale]')?.textContent).toBe('Money left after this figure was read, so it is not shown.');
  dispose!(); document.body.innerHTML = ''; resetActivityLog();
  // A payment of another box, or one before the figure, changes nothing.
  logActivity([{ ...row, id: 'p:other' }], MAJA);
  logActivity([{ ...row, id: 'p:old', status: 'settled', at: Date.now() - 7_200_000 }], ME);
  await start();
  $('[data-phone-tab="wallet"]')!.click();
  expect($('[data-phone-stored-wallet] [data-wallet-spend-stored]')).not.toBeNull();
});
