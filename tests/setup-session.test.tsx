import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import {
  localSetupCompletedFor,
  markLocalSetupCompleted,
  resetLocalSetupCompletedForTests,
} from '../src/control/setupSession';
import { setLanguagePref } from '../src/i18n';
import { wordsRecorded } from '../src/control/fundingGate';
import { INITIAL_PAIRING } from '../src/onboarding/pairing';
import { showWords } from './helpers/showWords';

const PHRASE = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
const NODE_A = 'AaBbCcDd' + '1'.repeat(56);
const NODE_B = 'BbCcDdEe' + '2'.repeat(56);
const NODE_REMOTE = 'FfEeDdCc' + '9'.repeat(56);

let dispose: (() => void) | undefined;
let mount: HTMLElement | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  mount?.remove();
  mount = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  resetLocalSetupCompletedForTests();
  setLanguagePref('system');
});

describe('setupSession module state', () => {
  it('starts unset, matches case-insensitively, ignores empty ids, and never persists', () => {
    expect(localSetupCompletedFor(NODE_A)).toBe(false);
    expect(localSetupCompletedFor('')).toBe(false);

    markLocalSetupCompleted('   ');
    expect(localSetupCompletedFor('')).toBe(false);
    expect(localSetupCompletedFor('   ')).toBe(false);

    markLocalSetupCompleted(NODE_A);
    expect(localSetupCompletedFor(NODE_A)).toBe(true);
    expect(localSetupCompletedFor(NODE_A.toLowerCase())).toBe(true);
    expect(localSetupCompletedFor(NODE_A.toUpperCase())).toBe(true);
    expect(localSetupCompletedFor(NODE_B)).toBe(false);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    markLocalSetupCompleted(NODE_B);
    expect(localSetupCompletedFor(NODE_A)).toBe(false);
    expect(localSetupCompletedFor(NODE_B.toLowerCase())).toBe(true);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });
});

function mountFreshLocalMac(options: {
  readyOnSaved?: boolean;
  initialPhase?: 'fresh' | 'saved';
  nodeId?: string;
  /** The box settles at once, but the finalize reply waits for this. */
  finalizeReply?: Promise<void>;
  /** The host applies finalize at once, but the call returns only when this settles. */
  finalizeReturns?: Promise<void>;
} = {}) {
  const host = {
    phase: options.initialPhase ?? ('fresh' as 'fresh' | 'bootstrap' | 'saved'),
    ready: options.initialPhase === 'saved',
    remote: false,
    nodeId: options.nodeId ?? NODE_A,
  };
  const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    switch (cmd) {
      case 'node_status':
        if (host.phase === 'fresh') {
          return { ready: false, node_id: null, error: null, local_setup_needed: true };
        }
        return {
          ready: host.ready,
          node_id: host.ready ? host.nodeId : null,
          error: null,
          local_owner: !host.remote,
          owner_warning: null,
          owner_no_touch_id: false,
        };
      case 'pairing_status':
        if (host.phase === 'fresh') return INITIAL_PAIRING;
        return {
          ...INITIAL_PAIRING,
          state: 'paired',
          remote: host.remote,
          scopes: ['identity'],
          bootstrap: host.phase === 'bootstrap' ? 'bootstrap' : null,
        };
      case 'node_setup_local':
        expect(args).toEqual({ confirmed: true });
        host.phase = 'bootstrap';
        return;
      case 'local_owner_create':
        return {
          ceremony_id: 'c'.repeat(32),
          node_id: host.nodeId,
          mnemonic: PHRASE,
          backup_check: [0, 4, 9],
          expires_at: 9999999999,
        };
      case 'local_owner_finalize':
        host.phase = 'saved';
        if (options.readyOnSaved !== false) host.ready = true;
        await options.finalizeReply;
        if (options.finalizeReturns) await options.finalizeReturns;
        return;
      case 'identity_restore':
        host.phase = 'saved';
        if (options.readyOnSaved !== false) host.ready = true;
        return { node_id: host.nodeId, restart_required: true, restarted: true };
      default:
        throw new Error('unavailable');
    }
  });
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
  mount = document.createElement('div');
  document.body.appendChild(mount);
  dispose = render(() => <App />, mount);
  return { host, invoke };
}

const press = async (find: () => HTMLButtonElement | null) => {
  await vi.waitFor(() => expect(find()).toBeTruthy());
  find()!.click();
};

async function finishLocalOwnerCreate() {
  await press(() => mount!.querySelector<HTMLButtonElement>('[data-local-setup-confirm]'));
  await vi.waitFor(() => expect(showWords(mount!)).toContain('abandon'));
  await press(() => mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)'));
  await vi.waitFor(() => expect(mount!.querySelectorAll('[data-local-owner] input')).toHaveLength(3));
  const inputs = [...mount!.querySelectorAll<HTMLInputElement>('[data-local-owner] input')];
  ['abandon', 'above', 'abuse'].forEach((word, i) => {
    inputs[i].value = word;
    inputs[i].dispatchEvent(new Event('input', { bubbles: true }));
  });
  await press(() => mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)'));
}

describe('App local owner ceremony marks setupSession', () => {
  it('marks the node id once the post-finalize poll reports a ready local box', async () => {
    setLanguagePref('en');
    mountFreshLocalMac({ readyOnSaved: true, nodeId: NODE_A });
    expect(localSetupCompletedFor(NODE_A)).toBe(false);

    await finishLocalOwnerCreate();
    await vi.waitFor(() => expect(localSetupCompletedFor(NODE_A)).toBe(true));
    expect(wordsRecorded(NODE_A)).toBe(true);
    expect(localSetupCompletedFor(NODE_A.toLowerCase())).toBe(true);
    expect(localSetupCompletedFor(NODE_B)).toBe(false);
  });

  it('marks the node id even when a poll unmounts the ceremony before finalize replies', async () => {
    vi.useFakeTimers();
    setLanguagePref('en');
    let reply!: () => void;
    const finalizeReply = new Promise<void>((r) => { reply = r; });
    const { host } = mountFreshLocalMac({ readyOnSaved: true, nodeId: NODE_A, finalizeReply });
    await vi.advanceTimersByTimeAsync(1);
    mount!.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
    await vi.advanceTimersByTimeAsync(1);
    showWords(mount);
    mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);
    const inputs = [...mount!.querySelectorAll<HTMLInputElement>('[data-local-owner] input')];
    ['abandon', 'above', 'abuse'].forEach((word, i) => {
      inputs[i].value = word;
      inputs[i].dispatchEvent(new Event('input', { bubbles: true }));
    });
    mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);
    // The box is saved and ready; a poll sees it and the ceremony leaves the screen.
    expect(host.phase).toBe('saved');
    await vi.advanceTimersByTimeAsync(3000);
    expect(mount!.querySelector('[data-local-owner]')).toBeNull();
    // (The node may already count here: the host reports it finished, and the
    // ceremony said it was finishing before the call went out.)
    // Then finalize replies: the setup this Mac just did still counts as completed.
    reply();
    await vi.advanceTimersByTimeAsync(3000);
    expect(localSetupCompletedFor(NODE_A)).toBe(true);
  });

  it('waits until the first ready local status has a node id and marks only once', async () => {
    vi.useFakeTimers();
    setLanguagePref('en');
    const { host } = mountFreshLocalMac({ readyOnSaved: false, nodeId: NODE_A });

    await vi.advanceTimersByTimeAsync(1);
    mount!.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(showWords(mount!)).toContain('abandon');
    mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);
    const inputs = [...mount!.querySelectorAll<HTMLInputElement>('[data-local-owner] input')];
    ['abandon', 'above', 'abuse'].forEach((word, i) => {
      inputs[i].value = word;
      inputs[i].dispatchEvent(new Event('input', { bubbles: true }));
    });
    mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);

    // Finalize completed, but the restarted box has not reported ready/node_id yet.
    expect(host.phase).toBe('saved');
    expect(localSetupCompletedFor(NODE_A)).toBe(false);

    // Another still-starting poll does not mark anything.
    await vi.advanceTimersByTimeAsync(1500);
    expect(localSetupCompletedFor(NODE_A)).toBe(false);

    // First ready local status marks NODE_A once.
    host.ready = true;
    await vi.advanceTimersByTimeAsync(1500);
    expect(localSetupCompletedFor(NODE_A)).toBe(true);

    // A later status reporting a different node id must not overwrite the one-shot mark.
    host.nodeId = NODE_B;
    await vi.advanceTimersByTimeAsync(1500);
    expect(localSetupCompletedFor(NODE_A)).toBe(true);
    expect(localSetupCompletedFor(NODE_B)).toBe(false);
  });

  it('marks the node id when a status poll unmounts the ceremony before finalize returns', async () => {
    vi.useFakeTimers();
    setLanguagePref('en');
    let returnFinalize!: () => void;
    const finalizeReturns = new Promise<void>((r) => { returnFinalize = r; });
    mountFreshLocalMac({ readyOnSaved: true, nodeId: NODE_A, finalizeReturns });

    await vi.advanceTimersByTimeAsync(1);
    mount!.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
    await vi.advanceTimersByTimeAsync(1);
    showWords(mount);
    mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);
    const inputs = [...mount!.querySelectorAll<HTMLInputElement>('[data-local-owner] input')];
    ['abandon', 'above', 'abuse'].forEach((word, i) => {
      inputs[i].value = word;
      inputs[i].dispatchEvent(new Event('input', { bubbles: true }));
    });
    mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);

    // The host has finalized; a status poll sees it and the ceremony goes away
    // while its finalize call has not returned yet.
    await vi.advanceTimersByTimeAsync(1500);
    expect(mount!.querySelector('[data-local-owner]')).toBeNull();

    // Finalize returns to an unmounted ceremony: the node still counts as set up.
    returnFinalize();
    await vi.advanceTimersByTimeAsync(1500);
    expect(localSetupCompletedFor(NODE_A)).toBe(true);
  });

  it('a failed finalize marks nothing, even after the node later reports ready', async () => {
    vi.useFakeTimers();
    setLanguagePref('en');
    let failFinalize!: (e: unknown) => void;
    const finalizeReturns = new Promise<void>((_, reject) => { failFinalize = reject; });
    const { host } = mountFreshLocalMac({ readyOnSaved: false, nodeId: NODE_A, finalizeReturns });

    await vi.advanceTimersByTimeAsync(1);
    mount!.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
    await vi.advanceTimersByTimeAsync(1);
    showWords(mount);
    mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);
    const inputs = [...mount!.querySelectorAll<HTMLInputElement>('[data-local-owner] input')];
    ['abandon', 'above', 'abuse'].forEach((word, i) => {
      inputs[i].value = word;
      inputs[i].dispatchEvent(new Event('input', { bubbles: true }));
    });
    mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);
    failFinalize(new Error('Outcome unknown; check the node'));
    await vi.advanceTimersByTimeAsync(1);
    host.ready = true;
    await vi.advanceTimersByTimeAsync(3000);
    expect(localSetupCompletedFor(NODE_A)).toBe(false);
    expect(wordsRecorded(NODE_A)).toBe(false);
  });

  it('marks the node id after a local owner restore completes', async () => {
    setLanguagePref('en');
    mountFreshLocalMac({ readyOnSaved: true, nodeId: NODE_B });
    expect(localSetupCompletedFor(NODE_B)).toBe(false);

    await press(() => mount!.querySelector<HTMLButtonElement>('[data-local-setup-restore]'));
    const input = await vi.waitFor(() => {
      const found = mount!.querySelector<HTMLInputElement>('[data-local-owner] input[type=password]');
      expect(found).not.toBeNull();
      return found!;
    });
    input.value = PHRASE;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await press(() => mount!.querySelector<HTMLButtonElement>('[data-owner-restore-submit]'));

    await vi.waitFor(() => expect(localSetupCompletedFor(NODE_B)).toBe(true));
    expect(wordsRecorded(NODE_B)).toBe(true);
  });

  it('does not mark an already-ready local box launched without the ceremony', async () => {
    vi.useFakeTimers();
    setLanguagePref('en');
    mountFreshLocalMac({ initialPhase: 'saved', nodeId: NODE_A });
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(localSetupCompletedFor(NODE_A)).toBe(false);
    expect(wordsRecorded(NODE_A)).toBe(false);
  });

  it('does not mark a remote node if pairing switches to remote before local becomes ready', async () => {
    vi.useFakeTimers();
    setLanguagePref('en');
    const { host } = mountFreshLocalMac({ readyOnSaved: false, nodeId: NODE_A });

    await vi.advanceTimersByTimeAsync(1);
    mount!.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
    await vi.advanceTimersByTimeAsync(1);
    showWords(mount);
    mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);
    const inputs = [...mount!.querySelectorAll<HTMLInputElement>('[data-local-owner] input')];
    ['abandon', 'above', 'abuse'].forEach((word, i) => {
      inputs[i].value = word;
      inputs[i].dispatchEvent(new Event('input', { bubbles: true }));
    });
    mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);

    host.remote = true;
    host.ready = true;
    host.nodeId = NODE_REMOTE;
    await vi.advanceTimersByTimeAsync(1500);
    expect(localSetupCompletedFor(NODE_REMOTE)).toBe(false);
    expect(wordsRecorded(NODE_REMOTE)).toBe(false);

    // Pending mark was disarmed on remote switch, so a later local box is not marked either.
    host.remote = false;
    host.nodeId = NODE_A;
    await vi.advanceTimersByTimeAsync(1500);
    expect(localSetupCompletedFor(NODE_A)).toBe(false);
  });
});
