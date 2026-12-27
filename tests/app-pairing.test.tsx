import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import type { PairingView } from '../src/onboarding/pairing';

// The shell against a stubbed host: mock command replies only, no node, no network.

const failed: PairingView = {
  state: 'failed',
  scopes: [],
  short_code: null,
  code_from_node: false,
  reason: 'the node refused /pair/confirm (401): pairing proof did not verify',
  remote: false, bootstrap: null,
};
const paired: PairingView = {
  ...failed,
  state: 'paired',
  scopes: ['read', 'receive'],
  short_code: 'ABCD-EFGH',
  code_from_node: true,
  reason: null,
};

describe('app shell pairing wiring', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement | undefined;

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    mount?.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(['ready', 'locked', 'offline'] as const)('keeps status-driven watches alive from %s startup and stops on app disposal', async initial => {
    vi.useFakeTimers();
    const nodeId = 'ab'.repeat(32);
    localStorage.setItem(`bitsov.trust.v1.local.${nodeId}`, 'accepted');
    let locked = initial === 'locked';
    const observed: { assistant: string; watch: { sample: { locked?: boolean; offline?: boolean }; revision: string | null } }[] = [];
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string, args: any) => {
      if (cmd === 'node_status') return Promise.resolve({ ready: !locked && initial !== 'offline', locked, node_id: nodeId, error: null });
      if (cmd === 'pairing_status') return Promise.resolve(paired);
      if (cmd === 'ai_read' && args.watch) {
        observed.push(args);
        return Promise.resolve({ revision: 'one', notices: [] });
      }
      return Promise.reject(new Error('Unavailable in this fixture'));
    } });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.advanceTimersByTimeAsync(3100);
    expect(observed.some(x => x.assistant === 'node' && x.watch.sample.locked === locked && x.watch.sample.offline === (initial === 'offline'))).toBe(true);
    locked = true;
    await vi.advanceTimersByTimeAsync(3100);
    expect(observed.some(x => x.assistant === 'node' && x.watch.sample.locked === true)).toBe(true);
    dispose(); dispose = undefined;
    const count = observed.length;
    await vi.advanceTimersByTimeAsync(310_000);
    expect(observed).toHaveLength(count);
  });

  it.each([false, true])('queues deep links without unmounting the screen or replacing a review/import (locked=%s)', async (locked) => {
    vi.useFakeTimers();
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android');
    let pending: string | null = 'bitsov://pair/first-ticket';
    const imports: string[] = [];
    let finishImport!: (value: unknown) => void;
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string, args?: { link: string }) => {
      if (cmd === 'pairing_link_take') { const link = pending; pending = null; return Promise.resolve(link); }
      if (cmd === 'node_status') return Promise.resolve({ ready: !locked, locked, node_id: 'fa'.repeat(32), error: null });
      if (cmd === 'pairing_status') return Promise.resolve({ ...paired, remote: true });
      if (cmd === 'remote_access_preview') return Promise.resolve({ endpoint: 'home:4242', node_id_fingerprint: 'ab…cd' });
      if (cmd === 'remote_access_connect') {
        imports.push(args!.link);
        return new Promise(resolve => { finishImport = resolve; });
      }
      return Promise.reject(new Error('not available'));
    } });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.advanceTimersByTimeAsync(100);
    const screen = mount.querySelector('[data-app-screen]');
    expect(screen).not.toBeNull();
    expect(mount.querySelector('[data-pairing-link-banner]')).not.toBeNull();
    const review = () => mount!.querySelector<HTMLButtonElement>('[data-review-pairing]')!;
    review().click();
    await vi.advanceTimersByTimeAsync(1);
    const dialog = mount.querySelector<HTMLElement>('[data-pairing-link-screen]')!;
    expect(dialog.contains(document.activeElement)).toBe(true);
    const input = dialog.querySelector<HTMLInputElement>('input')!;
    expect(mount.querySelectorAll(`[id="${input.id}"]`)).toHaveLength(1);
    expect(input.value).toBe('bitsov://pair/first-ticket');
    const form = mount.querySelector<HTMLFormElement>('[data-pairing-link-screen] form')!;
    form.requestSubmit();
    await vi.advanceTimersByTimeAsync(1);
    expect(mount.querySelector('[data-pairing-preview]')?.textContent).toContain('home:4242');
    expect(imports).toEqual([]);
    pending = 'bitsov://pair/second-ticket';
    await vi.advanceTimersByTimeAsync(750);
    expect(mount.textContent).toContain('queued');
    expect(input.value).toBe('bitsov://pair/first-ticket');
    expect(review().disabled).toBe(true);
    form.requestSubmit();
    await vi.advanceTimersByTimeAsync(1);
    expect(imports).toEqual(['bitsov://pair/first-ticket']);
    expect(mount.querySelector<HTMLButtonElement>('[data-close-pairing]')!.disabled).toBe(true);
    pending = 'bitsov://pair/newest-ticket';
    await vi.advanceTimersByTimeAsync(750);
    finishImport({ endpoint: 'home:4242', node_id_fingerprint: 'ab…cd', restart_required: true });
    await vi.advanceTimersByTimeAsync(1);
    expect(mount.querySelector('[data-import-result]')?.textContent).toContain('home:4242');
    expect(mount.querySelector('[data-app-screen]')).toBe(screen);
    expect(mount.querySelector('[data-pairing-link-screen] input')).toBe(input);
    mount.querySelector<HTMLButtonElement>('[data-close-pairing]')!.click();
    review().click();
    expect(mount.querySelector<HTMLInputElement>('[data-pairing-link-screen] input')!.value).toBe('bitsov://pair/newest-ticket');
    expect(imports).toHaveLength(1);
  });

  it('keeps a mounted owner ceremony and its phrase while a hostile link is queued', async () => {
    vi.useFakeTimers();
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android');
    let pending: string | null = null;
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string) => {
      if (cmd === 'pairing_link_take') { const link = pending; pending = null; return Promise.resolve(link); }
      if (cmd === 'node_status') return Promise.resolve({ ready: false, local_owner: true, node_id: null, error: null });
      if (cmd === 'pairing_status') return Promise.resolve({ ...paired, bootstrap: 'bootstrap' });
      if (cmd === 'local_owner_create') return Promise.resolve({ ceremony_id: 'owner', node_id: 'ab', mnemonic: 'private recovery phrase', backup_check: [0, 1, 2], expires_at: Date.now() / 1000 + 600 });
      return Promise.reject(new Error('not available'));
    } });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.advanceTimersByTimeAsync(100);
    const ceremony = mount.querySelector('[data-local-owner]')!;
    expect(ceremony).not.toBeNull();
    ceremony.querySelector<HTMLButtonElement>('button')!.click();
    await vi.advanceTimersByTimeAsync(1);
    pending = 'bitsov://pair/hostile';
    await vi.advanceTimersByTimeAsync(750);
    expect(mount.querySelector('[data-local-owner]')).toBe(ceremony);
    ceremony.querySelector<HTMLButtonElement>('[data-words-show]')!.click();
    expect([...ceremony.querySelectorAll('.recovery-phrase li')].map((li) => li.textContent)).toEqual(['1. private', '2. recovery', '3. phrase']);
    expect(mount.textContent).toContain('queued');
    expect(mount.querySelector<HTMLButtonElement>('[data-review-pairing]')!.disabled).toBe(true);
    expect(mount.querySelector('[data-pairing-link-screen]')).toBeNull();
  });

  it.each(['paste', 'restore', 'unlock', 'unlock-no-password'] as const)('queues an incoming link until the current %s review closes', async (kind) => {
    vi.useFakeTimers();
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android');
    let pending: string | null = null;
    const locked = kind === 'unlock' || kind === 'unlock-no-password';
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string) => {
      if (cmd === 'pairing_link_take') { const link = pending; pending = null; return Promise.resolve(link); }
      if (cmd === 'node_status') return Promise.resolve({ ready: !locked, locked, typed_unlock_supported: true, unlock_state: kind === 'unlock-no-password' ? 'no-password' : 'ready', node_id: 'fa'.repeat(32), error: null });
      if (cmd === 'pairing_status') return Promise.resolve(paired);
      if (cmd === 'remote_access_preview') return Promise.resolve({ endpoint: 'original:4242', node_id_fingerprint: 'aa…bb' });
      return Promise.reject(new Error('not available'));
    } });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.advanceTimersByTimeAsync(100);
    if (kind === 'restore') mount.querySelector<HTMLButtonElement>('[data-restore-open]')!.click();
    if (kind === 'restore') expect(mount.querySelector('[data-phrase-brings-back]')?.textContent).toBe('Your phrase brings back your account and your wallet. Money in open payment channels needs a helper to run the recovery. That takes days.');
    // Typed password is the default until one is remembered; open it only if collapsed.
    if (kind === 'unlock') mount.querySelector<HTMLButtonElement>('[data-unlock-type-open]')?.click();
    const input = mount.querySelector<HTMLInputElement>(kind === 'paste' ? '#remote-pairing-link' : kind === 'restore' ? '#restore-phrase' : '#node-unlock-password')!;
    input.value = kind === 'paste' ? 'bitsov://pair/original' : 'private input';
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    if (kind === 'paste') {
      input.closest('form')!.requestSubmit();
      await vi.advanceTimersByTimeAsync(1);
    }
    pending = 'bitsov://pair/hostile';
    await vi.advanceTimersByTimeAsync(750);
    expect(mount.textContent).toContain('queued');
    expect(input.isConnected).toBe(true);
    expect(input.value).toBe(kind === 'paste' ? 'bitsov://pair/original' : 'private input');
    const review = () => mount!.querySelector<HTMLButtonElement>('[data-review-pairing]')!;
    expect(review().disabled).toBe(true);
    expect(mount.querySelector('[data-pairing-link-screen]')).toBeNull();
    const cancel = kind === 'paste'
      ? mount.querySelector<HTMLButtonElement>('[data-cancel-pairing-review]')!
      : [...input.closest('form')!.querySelectorAll('button')].find(button => button.textContent === 'Cancel')!;
    cancel.click();
    expect(review().disabled).toBe(false);
    review().click();
    expect(mount.querySelector<HTMLInputElement>('[data-pairing-link-screen] input')!.value).toBe('bitsov://pair/hostile');
  });

  it.each([false, true])('forgetting a remote link requires restart and preserves actual trust (failure=%s)', async (fails) => {
    const calls: string[] = [];
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string) => {
      calls.push(cmd);
      if (cmd === 'node_status') return Promise.resolve({ ready: true, node_id: 'fa'.repeat(32), error: null });
      if (cmd === 'pairing_status') return Promise.resolve({ ...paired, remote: true });
      if (cmd === 'remote_access_forget') return fails ? Promise.reject(new Error('cannot forget remote descriptor')) : Promise.resolve();
      return Promise.reject(new Error('not available'));
    } });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect(mount!.querySelector('[data-use-local]')).not.toBeNull());
    mount.querySelector<HTMLButtonElement>('[data-use-local]')!.click();
    await vi.waitFor(() => expect(mount!.textContent).toContain(fails ? 'cannot forget remote descriptor' : 'Quit BitSov (Cmd-Q) and open it again to use this Mac'));
    expect(calls.filter(c => c === 'remote_access_forget')).toHaveLength(1);
    expect(mount.querySelector('[data-gate="g6-remote-trust"]')).not.toBeNull();
    expect(mount.querySelector('[data-gate="g6-local-trust"]')).toBeNull();
    expect(calls).not.toContain('fund_state');
  });

  it.each(['remote handshake limit or endpoint unavailable', 'remote_handshake_unavailable'])('Retry now recovers an already-paired remote connection: %s', async error => {
    let recovered = false;
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string) => {
      if (cmd === 'node_status') return Promise.resolve({ ready: recovered, node_id: 'ef'.repeat(32), error: recovered ? null : error });
      if (cmd === 'pairing_status') return Promise.resolve({ ...paired, remote: true });
      if (cmd === 'pairing_retry') { recovered = true; return Promise.resolve({ ...paired, remote: true }); }
      return Promise.reject(new Error('not available'));
    } });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect(mount!.querySelector('[data-node-offline]')).not.toBeNull());
    mount.querySelector<HTMLButtonElement>('[data-node-offline] button')!.click();
    await vi.waitFor(() => expect(mount!.querySelector('[data-gate="g6-remote-trust"]')).not.toBeNull());
    expect(mount.querySelector('[data-node-offline]')).toBeNull();
  });

  it('a fresh iPhone build opens the compact flow with secondary options collapsed', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148');
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string) => {
      if (cmd === 'node_status') return Promise.resolve({ phone_setup: true, ready: false, node_id: null, error: null });
      if (cmd === 'pairing_status') return Promise.resolve({ ...failed, state: 'starting', reason: null });
      return Promise.reject(new Error('not available'));
    } });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect(mount!.querySelector('[data-phone-onboarding="start"]')).not.toBeNull());
    expect(mount.querySelector('[data-target="local"]')).toBeNull();
    expect(mount.querySelector('[data-remote-access]')).toBeNull();
    expect(mount.querySelector<HTMLDetailsElement>('.phone-options')!.open).toBe(false);
  });

  it('offline: the setup steps wait behind one choice; Use a different node shows them', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string) => {
      if (cmd === 'node_status') return Promise.resolve({ ready: false, node_id: null, error: 'remote unavailable', retry_after_secs: 20 });
      if (cmd === 'pairing_status') return Promise.resolve({ ...paired, remote: true });
      return Promise.reject(new Error('not available'));
    } });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect(mount!.querySelector('[data-node-offline]')).not.toBeNull());
    // No stepper or setup heading in view under an offline node: it would read as progress.
    const steps = mount.querySelector<HTMLElement>('[data-setup-steps]')!;
    await vi.waitFor(() => expect(steps.hidden).toBe(true));
    // The offline card is the page: exactly one visible h1, its title.
    const visibleH1 = () => [...mount!.querySelectorAll('h1')].filter((h) => !h.closest('[hidden]')).map((h) => h.textContent);
    expect(visibleH1()).toEqual(['Your box is offline']);
    mount.querySelector<HTMLButtonElement>('[data-offline-change]')!.click();
    await vi.waitFor(() => expect(steps.hidden).toBe(false));
    expect(mount.querySelector('[data-ob-head]')).not.toBeNull();
    expect(mount.querySelector('[data-offline-change]')).toBeNull();
    expect(mount.querySelector('[data-node-offline]')).not.toBeNull();
    // With the setup steps back, the card steps down to h2 under the setup's own h1.
    await vi.waitFor(() => expect(mount!.querySelector('[data-node-offline] [data-offline-title]')!.tagName).toBe('H2'));
    expect(visibleH1()).not.toContain('Your box is offline');
  });

  it('a box restarting after setup goes offline for a moment: the ceremony stays mounted, keeps polling, sends no cancel, and completes', async () => {
    let offline = false;
    let online = false;
    const actions: string[] = [];
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string, args?: { input?: { action: string } }) => {
      if (cmd === 'node_status') return Promise.resolve(offline
        ? { ready: false, node_id: null, error: 'remote unavailable', retry_after_secs: 5 }
        : { ready: false, node_id: null, error: null });
      if (cmd === 'pairing_status') return Promise.resolve({ ...paired, remote: true, bootstrap: 'bootstrap' });
      if (cmd === 'remote_owner_setup') {
        const action = args!.input!.action;
        actions.push(action);
        if (action === 'create') return Promise.resolve({ state: 'compare', words: ['noodle', 'gallery', 'demand', 'science'], expires_at: Date.now() / 1000 + 600 });
        if (action === 'match') return Promise.resolve({ state: 'backup', mnemonic: 'one two three four five six seven eight nine ten eleven twelve', backup_check: [0, 1, 2], expires_at: Date.now() / 1000 + 600 });
        if (action === 'finalize') return Promise.resolve({ state: 'starting' });
        if (action === 'poll') return Promise.resolve({ state: online ? 'done' : 'starting' });
        return Promise.resolve({ state: 'words_differ' });
      }
      return Promise.reject(new Error('not available'));
    } });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    const press = (text: string) => [...mount!.querySelectorAll<HTMLButtonElement>('[data-remote-owner] button')].find((b) => b.textContent?.includes(text))!.click();
    await vi.waitFor(() => expect(mount!.querySelector('[data-remote-owner] #box-password')).not.toBeNull(), { timeout: 5000 });
    const ceremony = mount.querySelector('[data-remote-owner]')!;
    mount.querySelector<HTMLInputElement>('#box-password')!.value = 'chosen password';
    mount.querySelector<HTMLInputElement>('#box-claim')!.value = 'physical claim code';
    press('Set up this box');
    await vi.waitFor(() => expect(ceremony.textContent).toContain('Do these match the box page?'));
    press('Match');
    await vi.waitFor(() => expect(ceremony.querySelector('[data-words-show]')).not.toBeNull());
    press('Nobody can see my screen');
    await vi.waitFor(() => expect(ceremony.textContent).toContain('Write down your recovery phrase'));
    press('I wrote it down');
    await vi.waitFor(() => expect(ceremony.querySelectorAll('[data-backup]')).toHaveLength(3));
    ceremony.querySelectorAll<HTMLInputElement>('[data-backup]').forEach((input, i) => { input.value = ['one', 'two', 'three'][i]; });
    press('Confirm recovery phrase');
    // Finalised: the box restarts, and the ceremony polls it.
    await vi.waitFor(() => expect(ceremony.textContent).toContain('Keep this app open while the box restarts'));
    // During the restart a transport cooldown: the offline card shows, the steps are hidden.
    offline = true;
    await vi.waitFor(() => expect(mount!.querySelector('[data-node-offline]')).not.toBeNull(), { timeout: 5000 });
    expect(mount.querySelector<HTMLElement>('[data-setup-steps]')!.hidden).toBe(true);
    const pollsBefore = actions.filter((a) => a === 'poll').length;
    // The ceremony itself is still mounted (the same element) and keeps polling.
    expect(ceremony.isConnected).toBe(true);
    expect(mount.querySelector('[data-remote-owner]')).toBe(ceremony);
    await vi.waitFor(() => expect(actions.filter((a) => a === 'poll').length).toBeGreaterThan(pollsBefore), { timeout: 5000 });
    // Back online: the box answers, the ceremony completes in place.
    offline = false;
    online = true;
    await vi.waitFor(() => expect(mount!.querySelector('[data-node-offline]')).toBeNull(), { timeout: 5000 });
    await vi.waitFor(() => expect(ceremony.textContent).toContain('Your box is ready.'), { timeout: 5000 });
    expect(mount.querySelector('[data-remote-owner]')).toBe(ceremony);
    expect(actions).not.toContain('cancel');
  }, 20_000);

  it('offline never hides a repair prompt', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string) => {
      if (cmd === 'node_status') return Promise.resolve({ ready: false, node_id: null, error: 'remote unavailable', retry_after_secs: 5, initialization_repair: 'required' });
      if (cmd === 'pairing_status') return Promise.resolve({ ...paired, remote: true });
      return Promise.reject(new Error('not available'));
    } });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect(mount!.querySelector('[data-node-offline]')).not.toBeNull());
    expect(mount.querySelector<HTMLElement>('[data-setup-steps]')!.hidden).toBe(false);
    expect(mount.querySelector('[data-offline-change]')).toBeNull();
  });

  it.each(['payment outcome unknown: connection lost', 'pairing proof did not verify'])('preserves a non-transport warning: %s', async error => {
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string) => {
      if (cmd === 'node_status') return Promise.resolve({ ready: false, node_id: null, error });
      if (cmd === 'pairing_status') return Promise.resolve({ ...paired, remote: true });
      return Promise.reject(new Error('not available'));
    } });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect(mount!.textContent).toContain(error));
    expect(mount.querySelector('[data-node-offline]')).toBeNull();
  });

  it('shows the retry banner on a cold start without a node identity', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string) => {
      if (cmd === 'node_status') return Promise.resolve({ ready: false, node_id: null, error: 'remote unavailable', retry_after_secs: 42 });
      if (cmd === 'pairing_status') return Promise.resolve({ ...paired, remote: true });
      return Promise.reject(new Error('not available'));
    } });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect(mount!.querySelector('[data-first-run]')?.textContent).toContain('42'));
    expect(mount.querySelector('[data-node-offline]')?.textContent).toContain('Your box is offline');
    // "Box" is the user-facing word; where it runs can still be any computer or server.
    expect(mount.querySelector('[data-node-offline]')?.textContent).toContain('the computer or server running your box');
    expect(mount.querySelector('[data-node-offline]')?.textContent).not.toMatch(/\bnode\b/i);
    // Only what is true from this device: new sends are blocked, earlier ones may still settle, and no "nothing is paid" claim.
    expect(mount.querySelector('[data-node-offline]')?.textContent).toContain('We can’t reach it right now. BitSov keeps trying. New messages can’t be sent until your box is back; ones already sent may still complete.');
    expect(mount.querySelector('[data-node-offline]')?.textContent).not.toMatch(/nothing is (sent or )?paid/i);
    expect(mount.querySelector('[data-node-offline]')?.textContent).toContain('Last seen: unknown');
    expect(mount.querySelector('[data-node-offline] button')?.textContent).toBe('Retry now');
    expect(mount.textContent).not.toContain('Your box has stopped');
    expect(mount.querySelector('[data-composer-bar]')).toBeNull();
  });

  it('keeps a warm remote composer mounted throughout retry hints and recovery', async () => {
    vi.useFakeTimers();
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android');
    let pendingLink: string | null = null;
    const nodeId = 'ef'.repeat(32);
    const peer = 'ab'.repeat(32);
    let status = { ready: true, node_id: nodeId, error: null as string | null, retry_after_secs: null as number | null };
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string) => {
      if (cmd === 'pairing_link_take') { const link = pendingLink; pendingLink = null; return Promise.resolve(link); }
      if (cmd === 'node_status') return Promise.resolve(status);
      if (cmd === 'pairing_status') return Promise.resolve({ ...paired, remote: true, trust_acknowledged_node_id: nodeId });
      if (cmd === 'peers_list') return Promise.resolve([{ node_id: peer, addr: null, label: 'Peer', connected: true, fingerprint: peer }]);
      if (cmd === 'messages_list') return Promise.resolve([]);
      return Promise.reject(new Error('not available'));
    } });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.advanceTimersByTimeAsync(500);
    const composer = mount.querySelector('[data-composer-bar]');
    expect(composer).not.toBeNull();
    pendingLink = 'bitsov://pair/incoming';
    await vi.advanceTimersByTimeAsync(750);
    mount.querySelector<HTMLButtonElement>('[data-review-pairing]')!.click();
    expect(mount.querySelector('[data-pairing-link-screen]')).not.toBeNull();
    expect(mount.querySelector('[data-composer-bar]')).toBe(composer);
    mount.querySelector<HTMLButtonElement>('[data-close-pairing]')!.click();
    expect(mount.querySelector('[data-composer-bar]')).toBe(composer);
    let onboardingMounted = false;
    const observer = new MutationObserver(() => { onboardingMounted ||= !!mount!.querySelector('[data-ob-head]'); });
    observer.observe(mount, { childList: true, subtree: true });
    try {
      for (const remaining of [42, 40, null]) {
        status = { ...status, ready: remaining === null, retry_after_secs: remaining, error: remaining ? 'remote handshake limit or endpoint unavailable' : null };
        await vi.advanceTimersByTimeAsync(1500);
        expect(mount.querySelector('[data-composer-bar]')).toBe(composer);
        expect(mount.querySelector('[data-ob-head]')).toBeNull();
        expect(mount.textContent).not.toContain('Your box has stopped');
        if (remaining) {
          expect(mount.textContent).toContain(`waiting ${remaining} s`);
          expect(mount.querySelector('[data-node-offline] time')).not.toBeNull();
        } else expect(mount.querySelector('[data-node-offline]')).toBeNull();
      }
      expect(onboardingMounted).toBe(false);
    } finally { observer.disconnect(); }
  });

  it('the status poll keeps its cadence and its offline transitions (the connection card only times it)', async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    let reachable = true;
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string) => {
      calls.push(cmd);
      if (cmd === 'node_status') return Promise.resolve(reachable
        ? { ready: true, node_id: 'ef'.repeat(32), error: null }
        : { ready: false, node_id: null, error: 'connection refused' });
      if (cmd === 'pairing_status') return Promise.resolve({ ...paired, remote: true, trust_acknowledged_node_id: 'ef'.repeat(32) });
      return Promise.reject(new Error('not available'));
    } });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.advanceTimersByTimeAsync(100);
    const reads = () => calls.filter((c) => c === 'node_status').length;
    const pairings = () => calls.filter((c) => c === 'pairing_status').length;
    const start = { reads: reads(), pairings: pairings() };
    expect(start.reads).toBe(1);
    await vi.advanceTimersByTimeAsync(4500);
    // Exactly one status read (and one pairing read) per 1.5 s tick, as before.
    expect(reads() - start.reads).toBe(3);
    expect(pairings() - start.pairings).toBe(3);
    expect(mount.querySelector('[data-node-offline]')).toBeNull();
    reachable = false;
    await vi.advanceTimersByTimeAsync(1500);
    expect(mount.querySelector('[data-node-offline]')).not.toBeNull();
    reachable = true;
    await vi.advanceTimersByTimeAsync(1500);
    expect(mount.querySelector('[data-node-offline]')).toBeNull();
  });

  it.each(['revoked', 'identity changed', 'setup reset'] as const)('returns a warm shell to onboarding when %s', async (change) => {
    vi.useFakeTimers();
    let nodeId = 'ef'.repeat(32);
    let view = { ...paired, remote: true, trust_acknowledged_node_id: nodeId };
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string) => {
      if (cmd === 'node_status') return Promise.resolve({ ready: true, node_id: nodeId, error: null });
      if (cmd === 'pairing_status') return Promise.resolve(view);
      return Promise.reject(new Error('not available'));
    } });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.advanceTimersByTimeAsync(500);
    expect(mount.querySelector('[data-first-run]')).toBeNull();
    if (change === 'revoked') view = { ...view, state: 'failed', reason: 'pairing revoked' };
    if (change === 'identity changed') {
      nodeId = 'cd'.repeat(32);
      localStorage.setItem(`bitsov.trust.v1.remote.${nodeId}`, 'accepted');
    }
    if (change === 'setup reset') view = { ...view, bootstrap: 'identity-free' };
    await vi.advanceTimersByTimeAsync(1500);
    expect(mount.querySelector('[data-ob-head]')).not.toBeNull();
    if (change === 'revoked') expect(mount.querySelector('[data-pairing="failed"]')).not.toBeNull();
  });

  it.each([
    ['different node', 'cd'.repeat(32), false],
    ['different connection mode', 'ab'.repeat(32), true],
  ] as const)('requires a fresh trust disclosure for a %s', async (_case, nodeId, remote) => {
    localStorage.setItem(`bitsov.trust.v1.local.${'ab'.repeat(32)}`, 'accepted');
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string) => {
      if (cmd === 'node_status') return Promise.resolve({ ready: true, node_id: nodeId, error: null });
      if (cmd === 'pairing_status') return Promise.resolve({ ...paired, remote });
      return Promise.reject(new Error('not available'));
    } });
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect(mount!.querySelector(`[data-gate="g6-${remote ? 'remote' : 'local'}-trust"]`)).not.toBeNull());
  });

  it.each([
    ['identity-free', true],
    ['with an identity', false],
] as const)('the first-run surface offers restore only when it can happen (%s)', async (_, bootstrap) => {
    vi.stubGlobal('__TAURI_INTERNALS__', {
      invoke: (cmd: string) => {
        if (cmd === 'node_status') return Promise.resolve({ ready: true, node_id: 'ab'.repeat(33), error: null });
        if (cmd === 'pairing_status') return Promise.resolve({ ...paired, bootstrap: bootstrap ? 'bootstrap' : null });
        return Promise.reject(new Error(`unexpected ${cmd}`));
      },
    });
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    // The whole first-run surface: stage header, pairing panel and the G6 IdentityGate.
    await vi.waitFor(() => expect(mount!.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull());
    expect(mount.querySelector('[data-ob-head="trust"]')).not.toBeNull();
    const text = mount.textContent ?? '';
    if (bootstrap) {
      expect(mount.querySelector('[data-restore-open]')).not.toBeNull();
      expect(text).toContain('Restore from your recovery phrase');
      expect(text).not.toContain('restore it now');
      expect(text).toContain('Restore your existing identity on this Mac');
      expect(text).not.toContain('waiting on a genome release');
      expect(text).not.toContain('I understand — continue');
    } else {
      expect(mount.querySelector('[data-restore-open]')?.textContent).toContain('Restore from your recovery phrase');
      expect(text).toContain('restore it now');
    }
  });

  it.each([false, true])('renders the actual connection and trust boundary (remote=%s)', async (remote) => {
    const calls: string[] = [];
    vi.stubGlobal('__TAURI_INTERNALS__', {
      invoke: (cmd: string) => {
        calls.push(cmd);
        if (cmd === 'node_status') return Promise.resolve({ ready: true, node_id: 'ab'.repeat(33), error: null });
        if (cmd === 'pairing_status') return Promise.resolve({ ...paired, remote });
        return Promise.reject(new Error(`unexpected ${cmd}`));
      },
    });
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect(mount!.querySelector('[data-pairing="paired"]')).not.toBeNull());

    const selected = mount.querySelector('[role="radio"][aria-checked="true"]');
    expect(selected?.getAttribute('data-target')).toBe(remote ? 'network' : 'local');
    const panel = mount.querySelector('[data-pairing="paired"]')!;
    const gate = mount.querySelector(`[data-gate="g6-${remote ? 'remote' : 'local'}-trust"]`)!;
    expect(gate).not.toBeNull();
    if (remote) {
      expect(panel.textContent).toContain('paired with a remote node over a pinned encrypted connection');
      expect(panel.textContent).toContain("local proxy only accepts this app’s credential");
      expect(panel.textContent).not.toContain('Loopback authenticated');
      expect(panel.textContent).not.toContain('file-backed on this Mac');
      expect(gate.textContent).toContain('The keys are on the computer that runs your box');
      expect(gate.textContent).toContain('Anyone who can log in to it can spend what you put in');
      expect(gate.textContent).toContain('Only put money in if you trust whoever runs it');
      expect(mount.querySelector('[data-gate="g6-local-trust"]')).toBeNull();
      // The trust text is this step: the progress line stays on it until it is accepted.
      expect(mount.querySelector('[data-step="identity"]')?.getAttribute('data-status')).toBe('active');
      expect(mount.querySelector('[data-step="fund"]')?.getAttribute('data-status')).toBe('todo');
      expect(mount.textContent).not.toContain('This app connects to the box on this Mac.');
    } else {
      expect(panel.textContent).toContain('Loopback authenticated. Ordinary pairing is file-backed on this Mac.');
      expect(gate.textContent).toContain('Your box trusts every program on this computer.');
      // Plain words for a first-time owner: the loopback address is named only
      // under Details, never in the sentence that states the full-access risk.
      expect(gate.textContent).toContain('can ask it for full access');
      expect(gate.querySelector('[data-local-trust-address] code')?.textContent).toBe('127.0.0.1');
      for (const p of gate.querySelectorAll(':scope > p')) expect(p.textContent).not.toContain('127.0.0.1');
      expect(mount.querySelector('[data-step="identity"]')?.getAttribute('data-status')).toBe('active');
    }
    // Knowing the identity must not bypass the funding disclosure.
    expect(calls).not.toContain('fund_state');
    // Location choices remain interactive after the host selects the running mode.
    mount.querySelector<HTMLButtonElement>('[data-target="network"]')!.click();
    expect(mount.querySelector('[data-target="network"]')?.getAttribute('aria-checked')).toBe('true');
  });

  it.each(['delayed', 'failed'] as const)('withholds trust acceptance while the first pairing reply is %s', async (reply) => {
    let resolvePairing!: (value: PairingView) => void;
    const response = new Promise<PairingView>((resolve) => { resolvePairing = resolve; });
    let requestedPairing = false;
    const calls: string[] = [];
    vi.stubGlobal('__TAURI_INTERNALS__', {
      invoke: (cmd: string) => {
        calls.push(cmd);
        if (cmd === 'node_status') return Promise.resolve({ ready: true, node_id: 'ab'.repeat(33), error: null });
        if (cmd === 'pairing_status') {
          requestedPairing = true;
          return reply === 'delayed' ? response : Promise.reject(new Error('host unavailable'));
        }
        return Promise.reject(new Error(`unexpected ${cmd}`));
      },
    });
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect(requestedPairing).toBe(true));
    expect(mount.querySelector('[data-gate]')).toBeNull();
    expect(mount.textContent).not.toContain('I understand — continue');
    expect(calls).not.toContain('fund_state');

    if (reply === 'delayed') {
      resolvePairing({ ...paired, remote: true });
      await vi.waitFor(() => expect(mount!.querySelector('[data-gate="g6-remote-trust"]')).not.toBeNull());
      expect(mount.querySelector('[data-gate="g6-local-trust"]')).toBeNull();
      expect(calls).not.toContain('fund_state');
    }
  });

  it('does not treat an early local startup snapshot as the final connection mode', async () => {
    let statusReads = 0;
    let pairingReads = 0;
    let resolvePairing!: (value: PairingView) => void;
    const response = new Promise<PairingView>((resolve) => { resolvePairing = resolve; });
    vi.stubGlobal('__TAURI_INTERNALS__', {
      invoke: (cmd: string) => {
        if (cmd === 'node_status') {
          const ready = ++statusReads > 1;
          return Promise.resolve({ ready, node_id: ready ? 'ab'.repeat(33) : null, error: null });
        }
        if (cmd === 'pairing_status') {
          return ++pairingReads === 1 ? Promise.resolve({ ...paired, state: 'starting', remote: false }) : response;
        }
        return Promise.reject(new Error(`unexpected ${cmd}`));
      },
    });
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect(pairingReads).toBe(2), { timeout: 2500 });
    expect(mount.querySelector('[data-gate]')).toBeNull();
    expect(mount.textContent).not.toContain('I understand — continue');
    resolvePairing({ ...paired, remote: true });
    await vi.waitFor(() => expect(mount!.querySelector('[data-gate="g6-remote-trust"]')).not.toBeNull());
  });

  it('shows a pairing failure instead of the start spinner, and retries through the host', async () => {
    let pairing = failed;
    const calls: string[] = [];
    vi.stubGlobal('__TAURI_INTERNALS__', {
      invoke: (cmd: string) => {
        calls.push(cmd);
        if (cmd === 'node_status') return Promise.resolve({ ready: false, node_id: null, error: null });
        if (cmd === 'pairing_status') return Promise.resolve(pairing);
        if (cmd === 'pairing_retry') {
          pairing = paired;
          return Promise.resolve(paired);
        }
        return Promise.reject(new Error(`unexpected ${cmd}`));
      },
    });

    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);

    await vi.waitFor(() => {
      expect(mount!.querySelector('[data-pairing="failed"]')).not.toBeNull();
    });
    expect(mount.textContent).toContain('pairing proof did not verify');
    expect(mount.textContent).not.toContain('Starting your node');

    mount.querySelector<HTMLButtonElement>('[data-pairing="failed"] button')!.click();
    await vi.waitFor(() => {
      expect(mount!.querySelector('[data-pairing="paired"]')).not.toBeNull();
    });
    expect(calls).toContain('pairing_retry');
    expect(calls).not.toContain('fund_state');
  });
});
