import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { boxCause, boxCauseLine, causeNeedsReopen, type BoxCause } from '../src/control/boxCause';
import { nodePill } from '../src/control/state';
import { appDa, appEn } from '../src/appCopy';
import { setLanguagePref } from '../src/i18n';
import { START_SLOW_MS, START_STUCK_MS } from '../src/onboarding/BoxStarting';
import type { NodeOverview } from '../src/control/types';

// Every start: somebody who has a box meets its start, never the setup; somebody who has none
// meets the setup, never the calm page. The host says which (`returning`), before it starts anything.

const OWN = '1'.repeat(64);
type Host = { fails?: boolean; status: Record<string, unknown>; pairing: Record<string, unknown> };
const starting: Host = {
  status: { ready: false, node_id: null, error: null, local_setup_needed: false, returning: true, box_slow: false, box_stopped: false },
  pairing: { state: 'starting', scopes: [], short_code: null, code_from_node: false, reason: null, remote: false, bootstrap: null, trust_acknowledged_node_id: null },
};
const ready: Host = {
  status: { ...starting.status, ready: true, node_id: OWN },
  pairing: { ...starting.pairing, state: 'paired', scopes: ['read', 'receive', 'spend'], trust_acknowledged_node_id: OWN },
};

let host: Host;
let calls: string[];
let dispose: (() => void) | undefined;
let mount: HTMLElement;
const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
const shown = (sel: string) => { const el = $(sel); return !!el && !el.closest('[hidden]'); };
const setup = () => shown('.stepper') || shown('.node-target-section');
const calm = () => $('[data-box-starting]')?.getAttribute('data-box-starting') ?? null;
const poll = () => vi.advanceTimersByTimeAsync(1600);

async function open(first: Host) {
  host = first;
  calls = [];
  vi.stubGlobal('__TAURI_INTERNALS__', {
    transformCallback: () => 1,
    invoke: async (cmd: string) => {
      calls.push(cmd);
      if (cmd === 'node_status') { if (host.fails) throw new Error('no answer'); return host.status; }
      if (cmd === 'pairing_status' || cmd === 'pairing_retry') return host.pairing;
      if (cmd === 'app_quit') return null;
      throw new Error(`unexpected ${cmd}`);
    },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  mount = document.createElement('div');
  document.body.appendChild(mount);
  dispose = render(() => <App />, mount);
  await vi.advanceTimersByTimeAsync(10);
}

beforeEach(() => { vi.useFakeTimers(); setLanguagePref('da'); });
afterEach(() => { dispose?.(); dispose = undefined; mount?.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); setLanguagePref('en'); });

describe('the start of the app', () => {
  it('a returning owner: the calm page, then slow, then the app, with the setup never in sight', async () => {
    await open(starting);
    expect(calm()).toBe('starting');
    expect(setup()).toBe(false);
    expect($('[data-box-starting]')!.textContent).toContain('Din boks starter');
    expect($('[data-box-starting]')!.textContent).toContain('Dine beskeder og kontakter er her om lidt.');
    expect($('[data-box-starting] button')).toBeNull();
    await vi.advanceTimersByTimeAsync(START_SLOW_MS);
    expect(calm()).toBe('slow');
    expect($('[data-box-starting] [role="status"]')!.textContent).toBe(appDa.startSlow);
    expect($('[data-app-quit]'), 'nothing to press while waiting is all there is').toBeNull();
    // The host waited a full minute; the box still runs.
    host = { ...starting, status: { ...starting.status, box_slow: true } };
    await poll();
    expect($('[data-box-starting] [role="status"]')!.textContent).toBe(appDa.startVerySlow);
    expect($('[data-app-quit]')).not.toBeNull();
    host = ready;
    await poll();
    expect($('[data-box-starting]')).toBeNull();
    expect(setup()).toBe(false);
    expect($('.cc.no-context')).toBeNull();
  });

  it('somebody with no box meets the setup, and never the calm page', async () => {
    await open({ ...starting, status: { ...starting.status, returning: false, local_setup_needed: true } });
    for (let i = 0; i < 3; i++) { expect(calm()).toBeNull(); expect(setup()).toBe(true); await poll(); }
  });

  it('a setup that was begun but has no identity is still the setup', async () => {
    await open({ ...starting, status: { ...starting.status, returning: false } });
    expect(calm()).toBeNull();
    expect(setup()).toBe(true);
  });

  it('before the host has looked, neither page is guessed', async () => {
    await open({ ...starting, status: { ...starting.status, returning: null } });
    expect(calm()).toBeNull();
    expect(setup()).toBe(false);
    host = starting;
    await poll();
    expect(calm()).toBe('starting');
  });

  it('nothing is guessed from a first read that has not come, or failed, and a way out comes in time', async () => {
    let answer!: (v: unknown) => void;
    await open({ ...starting, status: new Promise((r) => { answer = r; }) as never });
    expect([calm(), setup()]).toEqual([null, false]);
    answer(starting.status);
    await vi.advanceTimersByTimeAsync(10);
    expect(calm()).toBe('starting');
    dispose!(); mount.remove();
    await open({ ...starting, fails: true });
    for (let i = 0; i < 3; i++) { expect([calm(), setup()]).toEqual([null, false]); await poll(); }
    expect($('[data-app-quit]')).toBeNull();
    await vi.advanceTimersByTimeAsync(START_SLOW_MS);
    expect([calm(), setup()]).toEqual([null, false]);
    expect($('[data-start-unknown] [data-app-quit]')).not.toBeNull();
    host = { ...starting, status: { ...starting.status, returning: false, local_setup_needed: true } };
    await poll();
    expect([calm(), setup(), $('[data-start-unknown]')]).toEqual([null, true, null]);
  });

  it('a read that fails later changes nothing of what is known', async () => {
    await open(starting);
    host = { ...starting, fails: true };
    for (let i = 0; i < 3; i++) { await poll(); expect([calm(), setup()]).toEqual(['starting', false]); }
    // Nor does a read that says less than an earlier one.
    host = { ...starting, status: { ...starting.status, returning: null } };
    await poll();
    expect([calm(), setup()]).toEqual(['starting', false]);
    dispose!(); mount.remove();
    await open({ ...starting, status: { ...starting.status, returning: false, local_setup_needed: true } });
    host = { ...host, fails: true };
    await poll();
    expect([calm(), setup()]).toEqual([null, true]);
  });

  it('a saved link that cannot be read: said as that, with a retry and a new link, and no box offered here', async () => {
    await open({ ...starting, status: { ...starting.status, link_unreadable: true, error: 'the remote access descriptor is corrupt' } });
    expect(calm()).toBe('failed');
    expect($('[data-box-starting] [role="status"]')!.textContent).toBe(appDa.startLinkUnreadable);
    expect($('[data-start-retry]')).not.toBeNull();
    $<HTMLButtonElement>('[data-start-change]')!.click();
    await poll();
    expect(shown('#remote-pairing-link')).toBe(true);
    for (const local of ['[data-target="local"]', '[data-use-local]', '[data-local-setup]']) expect($(local), local).toBeNull();
  });

  it('an older host that says nothing keeps today’s page', async () => {
    const { returning: _, ...status } = starting.status;
    await open({ ...starting, status });
    expect(calm()).toBeNull();
    expect(setup()).toBe(true);
  });

  it('a box that did not start: said once, one button, the host’s words under Details', async () => {
    await open({ ...starting, status: { ...starting.status, box_stopped: true, error: 'node sidecar terminated before becoming healthy' } });
    expect(calm()).toBe('failed');
    expect(setup()).toBe(false);
    expect($('[data-box-starting] h1')!.textContent).toBe('Din boks startede ikke');
    expect($('[data-box-starting]')!.querySelectorAll('button')).toHaveLength(1);
    expect($('[data-start-detail]')!.textContent).toContain('terminated');
    $<HTMLButtonElement>('[data-app-quit]')!.click();
    await vi.advanceTimersByTimeAsync(10);
    expect(calls.filter((c) => c === 'app_quit')).toHaveLength(1);
  });

  it('a box that runs but would not sign this app in: try again, which asks for it', async () => {
    await open({ ...starting, pairing: { ...starting.pairing, state: 'failed', reason: 'pairing refused' } });
    expect(calm()).toBe('sign-in');
    expect($('[data-app-quit]')).toBeNull();
    host = ready;
    $<HTMLButtonElement>('[data-start-retry]')!.click();
    await vi.advanceTimersByTimeAsync(20);
    expect(calls).toContain('pairing_retry');
    expect($('[data-box-starting]')).toBeNull();
  });

  it('a returning owner with a step left (terms not accepted) gets that step', async () => {
    await open({ ...ready, pairing: { ...ready.pairing, trust_acknowledged_node_id: null } });
    expect(calm()).toBeNull();
    expect(setup()).toBe(true);
  });

  it('a repair that needs a yes keeps its own page', async () => {
    await open({ ...starting, status: { ...starting.status, initialization_repair: 'required' } });
    expect(calm()).toBeNull();
    expect($('.stepper')).toBeNull();
  });
});

describe('every state of pairing and box ends in a page with a way on', () => {
  const pairings = ['starting', 'pending', 'paired', 'failed', 'fallback'];
  const secure = { kind: 'secure_storage_unavailable', detail: 'kept' };
  const wall = 'this app\'s pairing was refused; pair again from an enrolled device';
  type Row = [what: string, remote: boolean, state: string, pairing: object, status: object, page: string, action: string];
  const rows: Row[] = [
    // A box elsewhere: waiting is never the only choice for long, and a no is met with a new link.
    ...pairings.filter((s) => s !== 'failed').map((s): Row => [`elsewhere, ${s}, no answer`, true, s, {}, {}, 'slow', '[data-start-change]']),
    ['elsewhere, sign-in failed', true, 'failed', { reason: 'transport failed' }, {}, 'failed', '[data-start-retry]'],
    ['elsewhere, sign-in failed, another box', true, 'failed', { reason: 'transport failed' }, {}, 'failed', '[data-start-change]'],
    ['elsewhere, not reached yet', true, 'pending', {}, { error: 'Tap Try again to confirm it\'s you and reconnect.' }, 'failed', '[data-start-retry]'],
    ['elsewhere, refused', true, 'failed', { refused: true, reason: wall }, {}, 'setup', '[data-pair-again]'],
    ['elsewhere, refused, forget it', true, 'failed', { refused: true, reason: wall }, {}, 'setup', '[data-use-local]'],
    ['elsewhere, refused, with an error', true, 'failed', { refused: true, reason: wall }, { error: wall }, 'setup', '[data-pair-again]'],
    ['elsewhere, no place for the key', true, 'failed', { reason: 'x' }, { error: 'x', connection_error: secure }, 'setup', '[data-use-local]'],
    ['elsewhere, offline', true, 'failed', { reason: 'x' }, { error: 'connection refused' }, 'offline', '[data-offline-change]'],
    ['elsewhere, waiting to retry', true, 'pending', {}, { retry_after_secs: 9 }, 'offline', '[data-offline-change]'],
    // The box on this computer.
    ...pairings.filter((s) => s !== 'failed').map((s): Row => [`here, ${s}, no answer`, false, s, {}, {}, 'slow', '[data-app-quit]']),
    ['here, slow', false, 'starting', {}, { box_slow: true }, 'slow', '[data-app-quit]'],
    ['here, sign-in failed', false, 'failed', { reason: 'x' }, {}, 'sign-in', '[data-start-retry]'],
    ...pairings.map((s): Row => [`here, ${s}, ended`, false, s, {}, { box_stopped: true }, 'failed', '[data-app-quit]']),
    ['here, could not start', false, 'starting', {}, { error: 'node start failed' }, 'failed', '[data-app-quit]'],
    ['here, repair', false, 'starting', {}, { initialization_repair: 'required', error: 'x' }, 'setup', 'button'],
  ];
  it.each(rows)('%s', async (_what, remote, state, pairing, status, page, action) => {
    await open({ status: { ...starting.status, ...status }, pairing: { ...starting.pairing, remote, state, ...pairing } });
    await vi.advanceTimersByTimeAsync(START_STUCK_MS);
    expect(calm() ?? (shown('[data-node-offline]') ? 'offline' : shown('[data-setup-steps]') ? 'setup' : 'nothing')).toBe(page);
    const way = [...mount.querySelectorAll<HTMLButtonElement>(action)].filter((b) => !b.closest('[hidden]') && !b.disabled);
    expect(way, action).not.toHaveLength(0);
  });

  it('another box: the calm page gives way to the link field, and stays away while a link is entered', async () => {
    await open({ ...starting, pairing: { ...starting.pairing, remote: true, state: 'failed', reason: 'transport failed' } });
    $<HTMLButtonElement>('[data-start-change]')!.click();
    await poll();
    expect(calm()).toBeNull();
    expect(shown('#remote-pairing-link')).toBe(true);
    host = { ...host, pairing: { ...host.pairing, state: 'pending', reason: null } };
    await poll();
    expect(calm()).toBeNull();
    expect(shown('#remote-pairing-link')).toBe(true);
  });
});

describe('why the box cannot send now', () => {
  const overview = (state?: string) => ({ money_ready: false, readiness: state ? { state } : null }) as unknown as NodeOverview;
  const live = { live: true, ready: true };
  it.each([
    [{ ...live, stopped: true, overview: overview('synchronizing') }, 'stopped'],
    [{ live: false, ready: false, overview: null }, 'starting'],
    [{ live: false, ready: true, retryAfterSecs: 8, overview: null }, 'link'],
    [{ live: false, ready: false, remote: true, overview: null }, 'link'],
    [{ ...live, overview: overview('synchronizing') }, 'catching-up'],
    [{ ...live, overview: overview('offline') }, 'offline'],
    [{ ...live, overview: overview('retrying') }, 'offline'],
    [{ ...live, overview: overview('failed') }, 'held'],
    [{ ...live, overview: overview('stopped') }, 'held'],
    [{ ...live, overview: overview('a new state') }, 'not-ready'],
    [{ ...live, overview: null }, 'not-ready'],
  ] as const)('%o is %s', (state, cause) => expect(boxCause(state)).toBe(cause));

  it('promises another try only where the box or the app does try again', () => {
    const again = /prøver igen|keeps trying|automati/i;
    for (const lang of ['en', 'da'] as const) {
      setLanguagePref(lang);
      const says = (['stopped', 'starting', 'link', 'catching-up', 'offline', 'held', 'not-ready'] as BoxCause[]).filter((c) => again.test(boxCauseLine(c)) || again.test(boxCauseLine(c, true)));
      expect(says).toEqual(['link', 'offline']);
    }
    const all = { ...appDa } as Record<string, string>;
    for (const key of ['moneyNotReady', 'firstSpendOffline']) expect(all[key]).not.toMatch(/automatisk|prøver igen|node|Opret forbindelse/);
  });

  it('asks for a restart only where that ends it, and by quitting only on the box’s own computer', () => {
    expect((['stopped', 'starting', 'link', 'catching-up', 'offline', 'held', 'not-ready'] as BoxCause[]).filter((c) => causeNeedsReopen(c))).toEqual(['stopped', 'held']);
    expect(causeNeedsReopen('held', true)).toBe(false);
  });

  it('the pill says stopped at once, whatever the last good read said', () => {
    const good = { money_ready: true, read_at: 1000 } as unknown as NodeOverview;
    setLanguagePref('en');
    expect(nodePill({ ready: true, error: null, overview: good, link: 'open', nowMs: 1000 }).tone).toBe('ok');
    expect(nodePill({ stopped: true, ready: false, error: null, overview: good, link: 'open', nowMs: 1000 })).toMatchObject({ tone: 'err', text: appEn.uiNodeStopped, stuck: true });
  });
});
