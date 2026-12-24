import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { setLanguagePref } from '../src/i18n';
import { INITIAL_PAIRING } from '../src/onboarding/pairing';

// The app is opened while the box it knows is gone: "Brug en anden boks" leads to the same flow as
// "Par en anden boks", never to the setup form with its dotted field.
const scanner = vi.hoisted(() => ({ scan: vi.fn(async () => ({ content: 'bitsov://pair/new-box-secret' })), cancel: vi.fn(async () => {}), checkPermissions: vi.fn(async () => 'granted'), requestPermissions: vi.fn(async () => 'granted') }));
vi.mock('@tauri-apps/plugin-barcode-scanner', () => ({ Format: { QRCode: 'QR_CODE' }, ...scanner }));

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); setLanguagePref('system'); });
const tick = async () => { for (let i = 0; i < 90; i++) await Promise.resolve(); };
const OLD = 'aa'.repeat(32), NEW = 'bb'.repeat(32);

it('a phone whose box is away scans a new code and reaches the new box', async () => {
  vi.useFakeTimers();
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148');
  setLanguagePref('da');
  let switched = false;
  const connect = vi.fn();
  vi.stubGlobal('__TAURI_INTERNALS__', { transformCallback: () => 1, invoke: async (cmd: string, args?: unknown) => {
    if (cmd === 'node_status') return switched ? { phone_setup: false, ready: true, node_id: NEW, error: null }
      : { phone_setup: false, ready: false, node_id: OLD, error: 'Remote node unavailable: timed out', retry_after_secs: 18 };
    if (cmd === 'pairing_status') return { ...INITIAL_PAIRING, remote: true, state: 'paired', scopes: ['read'], trust_acknowledged_node_id: OLD };
    if (cmd === 'pairing_link_take') return null;
    if (cmd === 'remote_access_preview') return { first_run: false, second_device: false, endpoint: 'new-box:443', node_id_fingerprint: 'bbbb…bbbb' };
    if (cmd === 'remote_access_connect') { connect(args); switched = true; return { restart_required: false, endpoint: 'new-box:443', node_id_fingerprint: 'bbbb…bbbb' }; }
    if (cmd === 'device_key_status') return { available: true, delegation_supported: true, second_device: false, state: 'off' };
    if (cmd === 'join_device') return { state: 'idle', second_device: false };
    throw new Error('unavailable');
  } });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  const root = document.createElement('div'); document.body.append(root);
  dispose = render(() => <App />, root);
  await tick(); await vi.advanceTimersByTimeAsync(1500); await tick();
  const screen = () => document.querySelector('[data-phone-onboarding]')?.getAttribute('data-phone-onboarding');
  const press = async (text: string) => { [...document.querySelectorAll('button')].find(b => b.textContent === text && !b.closest('[inert]'))!.click(); await tick(); };
  await press('Brug en anden boks');
  expect(screen()).toBe('start');
  expect([...document.querySelectorAll('input')].filter(i => !i.closest('[hidden], [inert]'))).toEqual([]);
  await press('Scan koden med kameraet');
  expect(screen()).toBe('replace');
  expect(connect).not.toHaveBeenCalled();
  await press('Skift boks');
  expect(screen()).toBe('fingerprint');
  await press('De er ens');
  await vi.advanceTimersByTimeAsync(3000); await tick();
  expect(connect).toHaveBeenCalledTimes(1);
  expect(screen()).toBe('done');
});
