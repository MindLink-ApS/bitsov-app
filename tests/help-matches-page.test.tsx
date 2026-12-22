import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { appDa } from '../src/appCopy';
import { currentHelpReport, helpBox, helpOwnBox, helpReport, helpStatusLine, noteHelpOverview } from '../src/control/helpFacts';
import type { NodeOverview } from '../src/control/types';
import { setLanguagePref } from '../src/i18n';
import { START_SLOW_MS } from '../src/onboarding/BoxStarting';

// What Help says about the box, what the copied text says and what the page itself says are
// one answer. Help keeps no copy of its own: every status below goes through the real app.

const OWN = '1'.repeat(64);
const STATUS = { ready: false, node_id: null, error: null, local_setup_needed: false, returning: true, box_slow: false, box_stopped: false };
const PAIRING = { state: 'starting', scopes: [], short_code: null, code_from_node: false, reason: null, remote: false, bootstrap: null, trust_acknowledged_node_id: null };
const PAIRED = { ...PAIRING, state: 'paired', scopes: ['read', 'receive', 'spend'], trust_acknowledged_node_id: OWN };
const READY = { ...STATUS, ready: true, node_id: OWN };

type Read = Record<string, unknown> | Error;
type Case = { name: string; reads: Read[]; pairing?: Record<string, unknown>; phone?: boolean; wait?: number; page: string; help: string };

const CASES: Case[] = [
  { name: 'starting', reads: [STATUS], page: 'starter', help: 'starter' },
  { name: 'slow start', reads: [{ ...STATUS, box_slow: true }], wait: START_SLOW_MS, page: 'traege', help: 'traege' },
  { name: 'ready', reads: [READY], pairing: PAIRED, page: 'koerer', help: 'koerer' },
  // The host keeps ready while a remote link cools down: the page says offline, so must Help.
  { name: 'cooldown', reads: [{ ...READY, retry_after_secs: 20 }], pairing: { ...PAIRED, remote: true }, page: 'svarer_ikke', help: 'svarer_ikke' },
  // A good read, then the read itself throws: nothing may still say the box runs.
  { name: 'thrown read', reads: [READY, new Error('connection refused')], pairing: PAIRED, page: 'svarer_ikke', help: 'svarer_ikke' },
  { name: 'stale (a good read, then no answer)', reads: [READY, new Error('no answer')], pairing: PAIRED, page: 'ikke_koerer', help: 'svarer_ikke' },
  { name: 'stopped', reads: [{ ...STATUS, box_stopped: true }], page: 'stoppet', help: 'stoppet' },
  { name: 'being started again', reads: [{ ...STATUS, box_stopped: true, box_end: 'starting' }], page: 'starter', help: 'starter' },
  { name: 'being started again for a while', reads: [{ ...STATUS, box_stopped: true, box_end: 'again' }], page: 'starter', help: 'starter' },
  { name: 'stopped after the third try', reads: [{ ...STATUS, box_stopped: true, box_end: 'tries' }], page: 'stoppet', help: 'stoppet' },
  { name: 'locked', reads: [{ ...STATUS, locked: true }], pairing: PAIRED, page: 'laast', help: 'laast' },
  { name: 'refused', reads: [{ ...STATUS, returning: false, network_refusal: 'mainnet' }], pairing: { ...PAIRING, remote: true }, page: 'net_afvist', help: 'net_afvist' },
  { name: 'held', phone: true, reads: [{ ...STATUS, returning: null, error: 'Unlock this device and return to BitSov to finish secure setup.' }], page: 'holdt', help: 'telefon_ikke_faerdig' },
  { name: 'box elsewhere, unreachable', reads: [{ ...STATUS, error: 'remote unavailable', retry_after_secs: 42 }], pairing: { ...PAIRED, remote: true }, page: 'svarer_ikke', help: 'svarer_ikke' },
];

const WORDS: Record<string, string> = {
  koerer: appDa.helpBoxRunning, starter: appDa.helpBoxStarting, traege: appDa.helpBoxSlow, stoppet: appDa.helpBoxStopped,
  svarer_ikke: appDa.helpBoxNoAnswer, laast: appDa.helpBoxLocked, net_afvist: appDa.helpBoxNetwork, telefon_ikke_faerdig: appDa.helpBoxHeld,
};

let mount: HTMLElement;
let dispose: (() => void) | undefined;
const visible = (sel: string) => [...mount.querySelectorAll(sel)].find(el => !el.closest('[hidden], [inert], [aria-hidden="true"]'));

/** What the page itself says about the box, from its own marks. */
function pageSays(): string | null {
  if (visible('[data-node-locked]')) return 'laast';
  if (visible('[data-network-refusal]')) return 'net_afvist';
  if (visible('[data-secure-setup-held]')) return 'holdt';
  if (visible('[data-node-offline]')) return 'svarer_ikke';
  const start = visible('[data-box-starting]')?.getAttribute('data-box-starting');
  if (start) return ({ starting: 'starter', slow: 'traege', failed: 'stoppet' } as Record<string, string>)[start] ?? start;
  const pill = visible('[data-pill]')?.getAttribute('data-pill');
  if (pill) return pill === 'ok' ? 'koerer' : 'ikke_koerer';
  return null;
}
const copiedState = () => /box_tilstand: (\S+)/.exec(currentHelpReport())?.[1];
const copiedPeers = () => /kontakter_forbundet: (\S+)/.exec(currentHelpReport())?.[1];

beforeEach(() => { vi.useFakeTimers(); setLanguagePref('da'); });
afterEach(() => {
  dispose?.(); dispose = undefined; mount?.remove();
  noteHelpOverview(null); localStorage.clear();
  vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); setLanguagePref('en');
});

describe('Help, the copied text and the page say the same about the box', () => {
  it.each(CASES)('$name', async c => {
    if (c.phone) vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148');
    localStorage.setItem(`bitsov.trust.v1.${c.pairing?.remote ? 'remote' : 'local'}.${OWN}`, 'accepted');
    let n = 0;
    vi.stubGlobal('__TAURI_INTERNALS__', {
      transformCallback: () => 1,
      invoke: async (cmd: string) => {
        if (cmd === 'node_status') { const read = c.reads[Math.min(n++, c.reads.length - 1)]; if (read instanceof Error) throw read; return read; }
        if (cmd === 'pairing_status' || cmd === 'pairing_retry') return c.pairing ?? PAIRING;
        throw new Error(`unavailable ${cmd}`);
      },
    });
    vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    // An overview from when the box answered: a count of contacts is never carried past it.
    noteHelpOverview({ node_id: OWN, connected_peers: 3 } as NodeOverview);
    await vi.advanceTimersByTimeAsync(10);
    for (let i = 1; i < c.reads.length; i++) await vi.advanceTimersByTimeAsync(1600);
    if (c.wait) await vi.advanceTimersByTimeAsync(c.wait);
    // The pill waits out one missed read before it says so.
    if (c.page === 'ikke_koerer') await vi.advanceTimersByTimeAsync(8000);

    expect(pageSays()).toBe(c.page);
    expect(copiedState()).toBe(c.help);
    expect(helpStatusLine().endsWith(` · ${WORDS[c.help]}`), helpStatusLine()).toBe(true);
    const shown = visible('[data-help-status-line]');
    if (shown) expect(shown.textContent).toBe(helpStatusLine());
    expect(copiedPeers()).toBe(c.help === 'koerer' ? '3' : 'ukendt');
  });
});

// The bundled box version is said only on the host's positive fact that the box connected now is
// the one this app started itself. A pairing that has not been read says remote: false too, as
// does a saved link that cannot be read; neither is that fact.
type Own = { name: string; status: Record<string, unknown> | null; pairing: Record<string, unknown> | null; own: boolean };
const OWN_CASES: Own[] = [
  { name: 'before attach (nothing answered yet)', status: null, pairing: null, own: false },
  { name: 'a saved link that cannot be read', status: { ...STATUS, link_unreadable: true }, pairing: PAIRING, own: false },
  { name: 'a box elsewhere, imported and running', status: { ...READY, local_owner: false }, pairing: { ...PAIRED, remote: true }, own: false },
  { name: 'own box running', status: { ...READY, local_owner: true }, pairing: PAIRED, own: true },
  { name: 'own box stopped', status: { ...STATUS, local_owner: true, box_stopped: true }, pairing: PAIRED, own: false },
];

describe('the copied box version names the bundled build only for this app\'s own connected box', () => {
  it.each(OWN_CASES)('$name', async c => {
    vi.stubGlobal('__TAURI_INTERNALS__', {
      transformCallback: () => 1,
      invoke: (cmd: string) => {
        // Before attach: the host has not answered either read.
        if (cmd === 'node_status') return c.status ? Promise.resolve(c.status) : new Promise(() => {});
        if (cmd === 'pairing_status' || cmd === 'pairing_retry') return c.pairing ? Promise.resolve(c.pairing) : new Promise(() => {});
        return Promise.reject(new Error(`unavailable ${cmd}`));
      },
    });
    vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.advanceTimersByTimeAsync(1700);
    expect(helpOwnBox()).toBe(c.own);
    // As a release would copy it (vitest builds are development ones).
    const copied = helpReport({ box: helpBox(), overview: null, released: true, version: '0.1.4', bundled: 'v0.3.0-rc25', ownBox: helpOwnBox() });
    expect(copied).toContain(c.own ? 'box_version: v0.3.0-rc25 medfoelgende' : 'box_version: ukendt');
    expect(currentHelpReport()).toContain('box_version: ukendt');
  });
});
