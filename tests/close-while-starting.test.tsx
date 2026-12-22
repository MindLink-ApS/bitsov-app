// The Mac window closed while the box is still starting: nothing to end, the window hides and
// the start goes on. The one notice survives the change from the start page to the app.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { setLanguagePref } from '../src/i18n';
import { START_SLOW_MS } from '../src/onboarding/BoxStarting';

const OWN = '1'.repeat(64);
const status = { ready: false, node_id: null as string | null, error: null, local_setup_needed: false, returning: true, box_slow: false, box_stopped: false };
const pairing = { state: 'starting', scopes: [] as string[], short_code: null, code_from_node: false, reason: null, remote: false, bootstrap: null, trust_acknowledged_node_id: null as string | null };
let host: { status: typeof status; pairing: typeof pairing };
let calls: string[];
let hides: unknown[];
let callbacks: Map<number, (event: unknown) => void>;
let closers: Map<number, number>;
let dispose: (() => void) | undefined;
let mount: HTMLElement;
const $ = (sel: string) => mount.querySelector<HTMLElement>(sel);

async function open() {
  calls = []; hides = []; callbacks = new Map(); closers = new Map();
  let next = 1;
  vi.stubGlobal('isTauri', true);
  vi.stubGlobal('__TAURI_INTERNALS__', {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
    transformCallback: (callback: (event: unknown) => void) => { callbacks.set(next, callback); return next++; },
    unregisterCallback: (id: number) => callbacks.delete(id),
    invoke: async (cmd: string, args: { event?: string; handler?: number; eventId?: number }) => {
      calls.push(cmd);
      if (cmd === 'plugin:event|listen') { if (args.event === 'tauri://close-requested') closers.set(args.handler!, args.handler!); return args.handler; }
      if (cmd === 'plugin:event|unlisten') { closers.delete(args.eventId!); return null; }
      if (cmd === 'node_status') return host.status;
      if (cmd === 'pairing_status' || cmd === 'pairing_retry') return host.pairing;
      if (cmd === 'window_hide') { hides.push(args); return false; }
      if (cmd === 'app_quit') return null;
      throw new Error(`unexpected ${cmd}`);
    },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: (_event: string, id: number) => { closers.delete(id); } });
  mount = document.createElement('div');
  document.body.appendChild(mount);
  dispose = render(() => <App />, mount);
  await vi.advanceTimersByTimeAsync(10);
}
/** The red dot: every page still listening is asked. */
const close = async () => {
  expect(closers.size, 'one guard decides').toBe(1);
  for (const id of closers.keys()) callbacks.get(id)!({ event: 'tauri://close-requested', id, payload: null });
  await vi.advanceTimersByTimeAsync(10);
};

beforeEach(() => {
  vi.useFakeTimers(); localStorage.clear(); setLanguagePref('da');
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
  host = { status, pairing };
});
afterEach(() => { dispose?.(); dispose = undefined; mount?.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); setLanguagePref('en'); });

it('hides without a question, the start goes on, and the notice waits in the app, once', async () => {
  await open();
  await vi.advanceTimersByTimeAsync(START_SLOW_MS);
  expect($('[data-box-starting]')?.dataset.boxStarting).toBe('slow');
  await close();
  expect(hides).toEqual([{ noticesAllowed: false }]);
  expect(document.querySelector('[data-quit-confirm]')).toBeNull();
  expect(calls).not.toContain('plugin:window|destroy');
  expect(calls).not.toContain('app_quit');
  expect($('[data-box-starting]')?.dataset.boxStarting, 'still starting').toBe('slow');

  host = { status: { ...status, ready: true, node_id: OWN }, pairing: { ...pairing, state: 'paired', scopes: ['read', 'receive', 'spend'], trust_acknowledged_node_id: OWN } };
  await vi.advanceTimersByTimeAsync(1600);
  expect($('[data-box-starting]')).toBeNull();
  expect(mount.querySelectorAll('[data-close-notice]')).toHaveLength(1);
  $('[data-close-notice-ok]')!.click();
  await close();
  expect(hides).toHaveLength(2);
  expect($('[data-close-notice]'), 'read once is enough').toBeNull();
});

it('Quit during a very slow start asks the host to quit and hides nothing', async () => {
  host = { status: { ...status, box_slow: true }, pairing };
  await open();
  $('[data-app-quit]')!.click();
  await vi.advanceTimersByTimeAsync(10);
  expect(calls.filter((c) => c === 'app_quit')).toHaveLength(1);
  expect(hides).toEqual([]);
});
