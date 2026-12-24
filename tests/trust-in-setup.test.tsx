import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import config, { trustInSetupFlag } from '../vite.config';
import App from '../src/App';
import { setLanguagePref } from '../src/i18n';
import { LocalOwnerCeremony, type OwnerApi } from '../src/onboarding/LocalOwnerCeremony';
import { INITIAL_PAIRING } from '../src/onboarding/pairing';
import { trustInSetup } from '../src/onboarding/trustInSetup';
import { showWords } from './helpers/showWords';

const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
const CREATED_NODE_ID = 'a1b2c3d4'.repeat(8);
const DIFFERENT_NODE_ID = 'b'.repeat(64);
const PEER_NODE_ID = 'c'.repeat(64);

const pending = (nodeId = CREATED_NODE_ID) => ({
  ceremony_id: 'd'.repeat(32),
  node_id: nodeId,
  mnemonic: phrase,
  backup_check: [0, 4, 9],
  expires_at: 9999999999,
});

let dispose: (() => void) | undefined;
let mount: HTMLElement | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  mount?.remove();
  mount = undefined;
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  setLanguagePref('system');
});

const tick = async () => { await new Promise(r => setTimeout(r, 0)); };
/** Past the page before the words, for tests that are not about it. The three words are asked for before the confirm goes on; tests that are not about them type any. */
const anyWords = (root: HTMLElement) => {
  showWords(root);
  root.querySelectorAll<HTMLInputElement>('[data-backup-word]').forEach((input) => {
    if (input.value) return;
    input.value = 'abandon';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const clickButton = async (root: HTMLElement, text: string) => {
  if (text.startsWith('Confirm')) anyWords(root);
  if (text === 'I wrote it down. Clear the words from the screen' || text === 'Jeg har skrevet den ned. Fjern ordene fra skærmen') showWords(root);
  [...root.querySelectorAll('button')].find(b => b.textContent === text)!.click();
  // Cancel on the words and their check asks first.
  if (text === 'Cancel setup') root.querySelector<HTMLButtonElement>('[data-cancel-yes]')?.click();
  await tick();
};

function mountCeremony(
  overrides: Partial<OwnerApi> = {},
  props: {
    start?: 'create' | 'restore' | null;
    touchId?: boolean;
    onComplete?: () => void;
    onTrustPending?: (nodeId: string) => void;
    onTrustPendingCancelled?: () => void;
    onTrustReadInSetup?: (nodeId: string) => void;
  } = {},
) {
  const api: OwnerApi = {
    create: vi.fn(async () => pending()),
    cancel: vi.fn(async () => {}),
    finalize: vi.fn(async () => {}),
    reconcile: vi.fn(async () => {}),
    restore: vi.fn(async () => {}),
    ...overrides,
  };
  mount = document.createElement('div');
  document.body.appendChild(mount);
  dispose = render(() => <LocalOwnerCeremony api={api} onComplete={props.onComplete ?? (() => {})} {...props} />, mount);
  return api;
}

type TrustResult = 'ok' | 'false' | 'throw';

function mountFreshMacApp(options: {
  noTouchId?: boolean;
  finalizeRejects?: boolean;
  deferFinalize?: boolean;
  reconcileSettles?: boolean;
  trustResult?: TrustResult;
  restartingPolls?: number;
  remote?: boolean;
  createdNodeId?: string;
  settledNodeId?: string;
} = {}) {
  const createdNodeId = options.createdNodeId ?? CREATED_NODE_ID;
  const finalizeControl: { resolve?: () => void; reject?: (err: unknown) => void } = {};
  const state = {
    phase: options.remote ? ('remote_bootstrap' as 'fresh' | 'bootstrap' | 'restarting' | 'settled' | 'remote_bootstrap') : 'fresh',
    restartingLeft: options.restartingPolls ?? 0,
    settledNodeId: options.settledNodeId ?? createdNodeId,
    acceptedNodeId: null as string | null,
    trustResult: options.trustResult ?? ('ok' as TrustResult),
    submitted: [] as string[],
    restored: [] as string[],
  };
  const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    switch (cmd) {
      case 'node_status':
        if (state.phase === 'fresh') {
          return { ready: false, node_id: null, error: null, local_setup_needed: true };
        }
        if (state.phase === 'remote_bootstrap') {
          return { ready: false, node_id: null, error: null, local_owner: false };
        }
        if (state.phase === 'bootstrap') {
          return {
            ready: false,
            node_id: null,
            error: null,
            local_owner: true,
            owner_warning: null,
            owner_no_touch_id: !!options.noTouchId,
          };
        }
        if (state.phase === 'restarting') {
          if (state.restartingLeft > 0) {
            state.restartingLeft--;
            return {
              ready: false,
              node_id: createdNodeId,
              error: null,
              local_owner: false,
              owner_warning: null,
              owner_no_touch_id: !!options.noTouchId,
            };
          }
          state.phase = 'settled';
        }
        return {
          ready: true,
          node_id: state.settledNodeId,
          error: null,
          local_owner: false,
          owner_warning: null,
          owner_no_touch_id: !!options.noTouchId,
        };
      case 'pairing_status':
        if (state.phase === 'fresh') return INITIAL_PAIRING;
        if (state.phase === 'remote_bootstrap') {
          return {
            ...INITIAL_PAIRING,
            state: 'paired',
            remote: true,
            scopes: ['identity'],
            bootstrap: 'bootstrap',
          };
        }
        if (state.phase === 'bootstrap') {
          return {
            ...INITIAL_PAIRING,
            state: 'paired',
            remote: false,
            scopes: ['identity'],
            bootstrap: 'bootstrap',
          };
        }
        if (state.phase === 'restarting') {
          return {
            ...INITIAL_PAIRING,
            state: 'pending',
            remote: false,
            scopes: [],
            bootstrap: null,
          };
        }
        return {
          ...INITIAL_PAIRING,
          state: 'paired',
          remote: false,
          scopes: ['read', 'receive', 'spend'],
          bootstrap: null,
          trust_acknowledged_node_id: state.acceptedNodeId,
        };
      case 'node_setup_local':
        state.phase = 'bootstrap';
        return;
      case 'local_owner_create':
        return pending(createdNodeId);
      case 'local_owner_finalize':
        state.submitted = [...(args?.backup_words as string[])];
        if (options.deferFinalize) {
          return new Promise<void>((resolve, reject) => {
            finalizeControl.resolve = resolve;
            finalizeControl.reject = reject;
          });
        }
        if (options.finalizeRejects) throw new Error('Outcome unknown; check the node');
        state.phase = state.restartingLeft > 0 ? 'restarting' : 'settled';
        return;
      case 'local_owner_reconcile':
        if (options.reconcileSettles) state.phase = 'settled';
        return;
      case 'identity_restore':
        state.restored.push(args?.mnemonic as string);
        state.phase = 'settled';
        return { node_id: state.settledNodeId, restart_required: true, restarted: true };
      case 'trust_acknowledge':
        if (state.trustResult === 'throw') throw new Error('Could not save trust acknowledgement.');
        if (state.trustResult === 'false') return false;
        state.acceptedNodeId = args?.node_id as string;
        return true;
      case 'peers_list':
        return [{ node_id: PEER_NODE_ID, addr: null, label: 'Peer', connected: true }];
      case 'messages_list':
        return [];
      default:
        throw new Error('unavailable');
    }
  });
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
  mount = document.createElement('div');
  document.body.appendChild(mount);
  dispose = render(() => <App />, mount);
  return { state, invoke, finalizeControl };
}

const trustCalls = (invoke: ReturnType<typeof vi.fn>) =>
  invoke.mock.calls.filter(([cmd]) => cmd === 'trust_acknowledge');

const fillBackupWords = (root: ParentNode) => {
  const inputs = [...root.querySelectorAll<HTMLInputElement>('[data-local-owner] input')];
  expect(inputs).toHaveLength(3);
  ['abandon', 'above', 'abuse'].forEach((word, i) => {
    inputs[i].value = word;
    inputs[i].dispatchEvent(new Event('input', { bubbles: true }));
  });
};

describe('VITE_TRUST_IN_SETUP flag helper and Vite build define', () => {
  it.each([undefined, '', '0', 'true', 'yes', '1'])('enables only for exact value "1" (%s)', value => {
    // Without a test network the flag is off, and asking for it stops the build.
    if (value === '1') expect(() => trustInSetupFlag({ VITE_TRUST_IN_SETUP: value })).toThrow(/BITSOV_BUILD_NETWORK/);
    else expect(trustInSetupFlag({ VITE_TRUST_IN_SETUP: value })).toBe('0');
    if (value === undefined) vi.unstubAllEnvs();
    else vi.stubEnv('VITE_TRUST_IN_SETUP', value);
    expect(trustInSetup()).toBe(value === '1');
  });

  it('defines import.meta.env.VITE_TRUST_IN_SETUP from the parent build process', () => {
    expect(config.define?.['import.meta.env.VITE_TRUST_IN_SETUP']).toBe(
      JSON.stringify(trustInSetupFlag(process.env)),
    );
  });
});

describe('LocalOwnerCeremony disclosure and signal rules', () => {
  it.each(['en', 'da'] as const)('renders the local disclosure and Touch ID line above the confirm button when flag is on (%s)', async lang => {
    setLanguagePref(lang);
    vi.stubEnv('VITE_TRUST_IN_SETUP', '1');
    const onTrustReadInSetup = vi.fn();
    mountCeremony({}, { touchId: true, onTrustReadInSetup });

    // Not shown on start or phrase steps.
    expect(mount!.querySelector('[data-gate="g6-local-trust-in-setup"]')).toBeNull();
    await clickButton(mount!, lang === 'en' ? 'Create identity' : 'Opret identitet');
    expect(mount!.querySelector('[data-gate="g6-local-trust-in-setup"]')).toBeNull();

    // Shown on the backup confirm step, above the confirm button.
    await clickButton(mount!, lang === 'en' ? 'I wrote it down. Clear the words from the screen' : 'Jeg har skrevet den ned. Fjern ordene fra skærmen');
    const panel = mount!.querySelector<HTMLElement>('[data-gate="g6-local-trust-in-setup"]');
    expect(panel).not.toBeNull();
    const confirm = mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!;
    expect(panel!.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);

    // Same local disclosure content as IdentityGate + new Touch ID line, 127.0.0.1 only in Details.
    const address = panel!.querySelector('[data-local-trust-address]')!;
    expect(address.querySelector('code')?.textContent).toBe('127.0.0.1');
    for (const p of panel!.querySelectorAll(':scope > p')) expect(p.textContent).not.toContain('127.0.0.1');
    if (lang === 'en') {
      expect(panel!.querySelector('h2')?.textContent).toBe('Before you add money');
      expect(panel!.querySelector(':scope > [data-local-trust-short]')?.textContent).toBe('Any program running as you on this computer can spend from your box and read your messages. Only add money on a computer you control.');
      expect(panel!.textContent).toContain('Your box is only reachable while this Mac is awake and BitSov is open.');
      expect(panel!.textContent).toContain('Your box trusts every program on this computer.');
      expect(panel!.textContent).toContain('Your keys stay in your box.');
      expect(panel!.textContent).toContain('Confirming your recovery phrase with Touch ID means you have read this.');
    } else {
      expect(panel!.querySelector('h2')?.textContent).toBe('Før du sætter penge ind');
      expect(panel!.textContent).toContain('Din boks kan kun nås, mens denne Mac er vågen, og BitSov er åben.');
      expect(panel!.textContent).toContain('Din boks stoler på alle programmer på denne computer.');
      expect(panel!.textContent).toContain('Dine nøgler bliver i din boks.');
      expect(panel!.textContent).toContain('At bekræfte din gendannelsessætning med Touch ID betyder, at du har læst dette.');
    }

    // Confirming calls onTrustReadInSetup once with the created node id, only after finalize resolves.
    expect(onTrustReadInSetup).not.toHaveBeenCalled();
    anyWords(mount!); confirm.click();
    await tick();
    expect(onTrustReadInSetup).toHaveBeenCalledTimes(1);
    expect(onTrustReadInSetup).toHaveBeenCalledWith(CREATED_NODE_ID);
  });

  it('passes exactly the create reply node_id to onTrustReadInSetup, resets across cancel, and skips when missing', async () => {
    vi.stubEnv('VITE_TRUST_IN_SETUP', '1');

    // 1. Mixed-case node_id from create reply is passed verbatim.
    const mixedCaseId = 'AbCd0123'.repeat(8);
    const onMixedTrust = vi.fn();
    mountCeremony(
      { create: vi.fn(async () => pending(mixedCaseId)) },
      { touchId: true, onTrustReadInSetup: onMixedTrust },
    );
    await clickButton(mount!, 'Create identity');
    await clickButton(mount!, 'I wrote it down. Clear the words from the screen');
    await clickButton(mount!, 'Confirm with Touch ID');
    expect(onMixedTrust).toHaveBeenCalledTimes(1);
    expect(onMixedTrust).toHaveBeenCalledWith(mixedCaseId);
    dispose!();
    mount!.remove();

    // 2. Cancelling and starting a new create passes the second reply's node_id, never the first.
    const firstId = '1'.repeat(64);
    const secondId = '2'.repeat(64);
    const onSecondTrust = vi.fn();
    mountCeremony(
      {
        create: vi.fn()
          .mockResolvedValueOnce(pending(firstId))
          .mockResolvedValueOnce(pending(secondId)),
      },
      { touchId: true, onTrustReadInSetup: onSecondTrust },
    );
    await clickButton(mount!, 'Create identity');
    await clickButton(mount!, 'I wrote it down. Clear the words from the screen');
    await clickButton(mount!, 'Cancel setup');
    await clickButton(mount!, 'Create identity');
    await clickButton(mount!, 'I wrote it down. Clear the words from the screen');
    await clickButton(mount!, 'Confirm with Touch ID');
    expect(onSecondTrust).toHaveBeenCalledTimes(1);
    expect(onSecondTrust).toHaveBeenCalledWith(secondId);
    dispose!();
    mount!.remove();

    // 3. When create returns no node_id, onTrustReadInSetup is not called.
    const onEmptyTrust = vi.fn();
    const onComplete = vi.fn();
    mountCeremony(
      { create: vi.fn(async () => pending('')) },
      { touchId: true, onTrustReadInSetup: onEmptyTrust, onComplete },
    );
    await clickButton(mount!, 'Create identity');
    await clickButton(mount!, 'I wrote it down. Clear the words from the screen');
    await clickButton(mount!, 'Confirm with Touch ID');
    expect(onEmptyTrust).not.toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('never calls onTrustReadInSetup on cancel, expiry, or unmount before finalize resolves', async () => {
    vi.stubEnv('VITE_TRUST_IN_SETUP', '1');

    // 1. Cancel from backup step.
    const onCancelTrust = vi.fn();
    mountCeremony({}, { touchId: true, onTrustReadInSetup: onCancelTrust });
    await clickButton(mount!, 'Create identity');
    await clickButton(mount!, 'I wrote it down. Clear the words from the screen');
    expect(mount!.querySelector('[data-gate="g6-local-trust-in-setup"]')).not.toBeNull();
    await clickButton(mount!, 'Cancel setup');
    expect(onCancelTrust).not.toHaveBeenCalled();
    dispose!();
    mount!.remove();

    // 2. Expiry while on backup step.
    const onExpireTrust = vi.fn();
    mountCeremony(
      { create: vi.fn(async () => ({ ...pending(), expires_at: Date.now() / 1000 + 0.05 })) },
      { touchId: true, onTrustReadInSetup: onExpireTrust },
    );
    await clickButton(mount!, 'Create identity');
    await clickButton(mount!, 'I wrote it down. Clear the words from the screen');
    await new Promise(r => setTimeout(r, 70));
    expect(mount!.textContent).toContain('Setup time expired');
    expect(onExpireTrust).not.toHaveBeenCalled();
    dispose!();
    mount!.remove();

    // 3. Unmount while finalize is still pending.
    let resolveFinalize!: () => void;
    const onUnmountTrust = vi.fn();
    const onComplete = vi.fn();
    mountCeremony(
      { finalize: vi.fn(() => new Promise<void>(r => { resolveFinalize = r; })) },
      { touchId: true, onTrustReadInSetup: onUnmountTrust, onComplete },
    );
    await clickButton(mount!, 'Create identity');
    await clickButton(mount!, 'I wrote it down. Clear the words from the screen');
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await tick();
    expect(onUnmountTrust).not.toHaveBeenCalled();
    dispose!();
    dispose = undefined;
    resolveFinalize();
    await tick();
    expect(onUnmountTrust).not.toHaveBeenCalled();
    // The host finished setup: that is still reported once, so the app can count it.
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('signals onTrustPending before finalize resolves, cancels on a reject mounted or not, and stays silent when ineligible', async () => {
    vi.stubEnv('VITE_TRUST_IN_SETUP', '1');

    // 1. Signals onTrustPending before finalize resolves; rejection while mounted calls onTrustPendingCancelled.
    let rejectMounted!: (err: Error) => void;
    const onPendingMounted = vi.fn();
    const onCancelledMounted = vi.fn();
    const onReadMounted = vi.fn();
    mountCeremony(
      { finalize: vi.fn(() => new Promise<void>((_, reject) => { rejectMounted = reject; })) },
      {
        touchId: true,
        onTrustPending: onPendingMounted,
        onTrustPendingCancelled: onCancelledMounted,
        onTrustReadInSetup: onReadMounted,
      },
    );
    await clickButton(mount!, 'Create identity');
    await clickButton(mount!, 'I wrote it down. Clear the words from the screen');
    expect(onPendingMounted).not.toHaveBeenCalled();
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await tick();
    expect(onPendingMounted).toHaveBeenCalledTimes(1);
    expect(onPendingMounted).toHaveBeenCalledWith(CREATED_NODE_ID);
    expect(onCancelledMounted).not.toHaveBeenCalled();
    expect(onReadMounted).not.toHaveBeenCalled();

    rejectMounted(new Error('Outcome unknown; check the node'));
    await tick();
    expect(onCancelledMounted).toHaveBeenCalledTimes(1);
    expect(onReadMounted).not.toHaveBeenCalled();
    dispose!();
    mount!.remove();

    // 2. Unmounted before finalize rejects (a status poll took the screen away):
    //    the pending trust read is still cancelled, exactly once.
    let rejectUnmounted!: (err: Error) => void;
    const onPendingUnmounted = vi.fn();
    const onCancelledUnmounted = vi.fn();
    mountCeremony(
      { finalize: vi.fn(() => new Promise<void>((_, reject) => { rejectUnmounted = reject; })) },
      {
        touchId: true,
        onTrustPending: onPendingUnmounted,
        onTrustPendingCancelled: onCancelledUnmounted,
      },
    );
    await clickButton(mount!, 'Create identity');
    await clickButton(mount!, 'I wrote it down. Clear the words from the screen');
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await tick();
    expect(onPendingUnmounted).toHaveBeenCalledTimes(1);
    dispose!();
    dispose = undefined;
    rejectUnmounted(new Error('Late failure'));
    await tick();
    expect(onCancelledUnmounted).toHaveBeenCalledTimes(1);

    // 2b. Unmounted before finalize resolves: nothing is cancelled.
    let resolveUnmounted!: () => void;
    const onCancelledResolved = vi.fn();
    mountCeremony(
      { finalize: vi.fn(() => new Promise<void>((resolve) => { resolveUnmounted = resolve; })) },
      { touchId: true, onTrustPending: vi.fn(), onTrustPendingCancelled: onCancelledResolved },
    );
    await clickButton(mount!, 'Create identity');
    await clickButton(mount!, 'I wrote it down. Clear the words from the screen');
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await tick();
    dispose!();
    dispose = undefined;
    resolveUnmounted();
    await tick();
    expect(onCancelledResolved).not.toHaveBeenCalled();

    // 3. No Touch ID or missing node_id never calls onTrustPending or onTrustPendingCancelled even if finalize rejects.
    for (const [override, touchId] of [
      [{}, false],
      [{ create: vi.fn(async () => pending('')) }, true],
    ] as const) {
      const onPendingIneligible = vi.fn();
      const onCancelledIneligible = vi.fn();
      mountCeremony(
        { ...override, finalize: vi.fn(async () => { throw new Error('Rejected'); }) },
        {
          touchId,
          onTrustPending: onPendingIneligible,
          onTrustPendingCancelled: onCancelledIneligible,
        },
      );
      await clickButton(mount!, 'Create identity');
      await clickButton(mount!, 'I wrote it down. Clear the words from the screen');
      anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
      await tick();
      expect(onPendingIneligible).not.toHaveBeenCalled();
      expect(onCancelledIneligible).not.toHaveBeenCalled();
      dispose!();
      dispose = undefined;
      mount!.remove();
    }
  });
});

describe('App trust-in-setup end-to-end flow', () => {
  it('a. flag off: no panel in ceremony and trustAcknowledge waits for the trust page button', async () => {
    setLanguagePref('en');
    const { invoke } = mountFreshMacApp();

    await vi.waitFor(() => expect(mount!.querySelector('[data-local-setup-confirm]')).not.toBeNull());
    mount!.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();

    await vi.waitFor(() => expect(showWords(mount!)).toContain('abandon'));
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();

    await vi.waitFor(() => expect(mount!.querySelectorAll('[data-local-owner] input')).toHaveLength(3));
    expect(mount!.querySelector('[data-gate="g6-local-trust-in-setup"]')).toBeNull();
    fillBackupWords(mount!);
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();

    // Status settles to IdentityGate; trust_acknowledge has NOT been called yet.
    await vi.waitFor(() => expect(mount!.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull());
    expect(mount!.querySelector('[data-trust-continue]')).not.toBeNull();
    expect(trustCalls(invoke)).toHaveLength(0);

    // Pressing the separate trust page button acknowledges trust as today.
    mount!.querySelector<HTMLButtonElement>('[data-trust-continue]')!.click();
    await vi.waitFor(() => expect(mount!.querySelector('[data-composer-bar]')).not.toBeNull());
    expect(trustCalls(invoke)).toHaveLength(1);
    expect(trustCalls(invoke)[0][1]).toEqual({ node_id: CREATED_NODE_ID, remote: false, legacy: false });
  });

  it('b. flag on + Touch ID: renders panel, calls trustAcknowledge once with matching settled node id, skips trust button', async () => {
    vi.useFakeTimers();
    setLanguagePref('en');
    vi.stubEnv('VITE_TRUST_IN_SETUP', '1');
    const { invoke } = mountFreshMacApp({ restartingPolls: 1 });

    await vi.advanceTimersByTimeAsync(1);
    mount!.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
    await vi.advanceTimersByTimeAsync(1);

    expect(showWords(mount!)).toContain('abandon');
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);

    const panel = mount!.querySelector('[data-gate="g6-local-trust-in-setup"]');
    expect(panel).not.toBeNull();
    expect(panel!.textContent).toContain('Confirming your recovery phrase with Touch ID means you have read this.');
    expect(trustCalls(invoke)).toHaveLength(0);

    fillBackupWords(mount!);
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);

    // Still restarting (not settled yet): trustAcknowledge must not fire prematurely.
    expect(trustCalls(invoke)).toHaveLength(0);

    // Next poll settles with the same node id created in the ceremony.
    await vi.advanceTimersByTimeAsync(1500);
    expect(trustCalls(invoke)).toHaveLength(1);
    expect(trustCalls(invoke)[0][1]).toEqual({ node_id: CREATED_NODE_ID, remote: false, legacy: false });
    expect(mount!.querySelector('[data-gate="g6-local-trust"]')).toBeNull();
    expect(mount!.querySelector('[data-trust-continue]')).toBeNull();
    expect(mount!.querySelector('[data-composer-bar]')).not.toBeNull();

    // Further polls never repeat trustAcknowledge.
    await vi.advanceTimersByTimeAsync(1500 * 3);
    expect(trustCalls(invoke)).toHaveLength(1);
  });

  it.each([
    {
      label: 'lowercase created, uppercase settled',
      createdNodeId: CREATED_NODE_ID.toLowerCase(),
      settledNodeId: CREATED_NODE_ID.toUpperCase(),
    },
    {
      label: 'uppercase created, lowercase settled',
      createdNodeId: CREATED_NODE_ID.toUpperCase(),
      settledNodeId: CREATED_NODE_ID.toLowerCase(),
    },
  ])(
    'flag on + Touch ID: settled node id equal to created id in different letter case ($label) calls trustAcknowledge once with the settled id',
    async ({ createdNodeId, settledNodeId }) => {
      vi.useFakeTimers();
      setLanguagePref('en');
      vi.stubEnv('VITE_TRUST_IN_SETUP', '1');
      const { invoke } = mountFreshMacApp({ createdNodeId, settledNodeId, restartingPolls: 1 });

      await vi.advanceTimersByTimeAsync(1);
      mount!.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
      await vi.advanceTimersByTimeAsync(1);
      anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
      await vi.advanceTimersByTimeAsync(1);

      fillBackupWords(mount!);
      anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
      await vi.advanceTimersByTimeAsync(1);
      expect(trustCalls(invoke)).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(1500);
      expect(trustCalls(invoke)).toHaveLength(1);
      expect(trustCalls(invoke)[0][1]).toEqual({ node_id: settledNodeId, remote: false, legacy: false });
      expect(mount!.querySelector('[data-gate="g6-local-trust"]')).toBeNull();
      expect(mount!.querySelector('[data-trust-continue]')).toBeNull();
      expect(mount!.querySelector('[data-composer-bar]')).not.toBeNull();

      await vi.advanceTimersByTimeAsync(1500 * 3);
      expect(trustCalls(invoke)).toHaveLength(1);
    },
  );

  it('flag on + Touch ID: settled node id differing from created id never auto-acknowledges, keeps manual trust page, and manual button still works', async () => {
    vi.useFakeTimers();
    setLanguagePref('en');
    vi.stubEnv('VITE_TRUST_IN_SETUP', '1');
    const { invoke } = mountFreshMacApp({
      createdNodeId: CREATED_NODE_ID,
      settledNodeId: DIFFERENT_NODE_ID,
      restartingPolls: 1,
    });

    await vi.advanceTimersByTimeAsync(1);
    mount!.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
    await vi.advanceTimersByTimeAsync(1);
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(mount!.querySelector('[data-gate="g6-local-trust-in-setup"]')).not.toBeNull();

    fillBackupWords(mount!);
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(trustCalls(invoke)).toHaveLength(0);

    // Settles with DIFFERENT_NODE_ID: trustAcknowledge is NOT called automatically.
    await vi.advanceTimersByTimeAsync(1500);
    expect(trustCalls(invoke)).toHaveLength(0);
    expect(mount!.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull();
    expect(mount!.querySelector('[data-trust-continue]')).not.toBeNull();
    expect(mount!.querySelector('[data-composer-bar]')).toBeNull();

    // Further polls still never auto-acknowledge.
    await vi.advanceTimersByTimeAsync(1500 * 3);
    expect(trustCalls(invoke)).toHaveLength(0);

    // Pressing the manual trust button acknowledges the settled node and opens the shell.
    mount!.querySelector<HTMLButtonElement>('[data-trust-continue]')!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(trustCalls(invoke)).toHaveLength(1);
    expect(trustCalls(invoke)[0][1]).toEqual({ node_id: DIFFERENT_NODE_ID, remote: false, legacy: false });
    expect(mount!.querySelector('[data-composer-bar]')).not.toBeNull();
  });

  it('flag on + Touch ID: mismatch clears the signal so a later poll with the created id does not auto-acknowledge', async () => {
    vi.useFakeTimers();
    setLanguagePref('en');
    vi.stubEnv('VITE_TRUST_IN_SETUP', '1');
    const { state, invoke } = mountFreshMacApp({
      createdNodeId: CREATED_NODE_ID,
      settledNodeId: DIFFERENT_NODE_ID,
    });

    await vi.advanceTimersByTimeAsync(1);
    mount!.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
    await vi.advanceTimersByTimeAsync(1);
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);

    fillBackupWords(mount!);
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);

    expect(trustCalls(invoke)).toHaveLength(0);
    expect(mount!.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull();

    // Even if a later poll reports CREATED_NODE_ID, the signal was already cleared.
    state.settledNodeId = CREATED_NODE_ID;
    await vi.advanceTimersByTimeAsync(1500 * 2);
    expect(trustCalls(invoke)).toHaveLength(0);
    expect(mount!.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull();
    expect(mount!.querySelector('[data-trust-continue]')).not.toBeNull();
  });

  it('c. flag on, finalize rejects: no trustAcknowledge (even after manual reconcile)', async () => {
    setLanguagePref('en');
    vi.stubEnv('VITE_TRUST_IN_SETUP', '1');
    const { invoke } = mountFreshMacApp({ finalizeRejects: true, reconcileSettles: true });

    await vi.waitFor(() => expect(mount!.querySelector('[data-local-setup-confirm]')).not.toBeNull());
    mount!.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();

    await vi.waitFor(() => expect(showWords(mount!)).toContain('abandon'));
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();

    await vi.waitFor(() => expect(mount!.querySelector('[data-gate="g6-local-trust-in-setup"]')).not.toBeNull());
    fillBackupWords(mount!);
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();

    await vi.waitFor(() => expect(mount!.textContent).toContain('Outcome unknown'));
    expect(trustCalls(invoke)).toHaveLength(0);

    // Reconciling later still goes through the separate trust page, never auto-acknowledging.
    await clickButton(mount!, 'Check your box and continue');
    await vi.waitFor(() => expect(mount!.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull());
    expect(mount!.querySelector('[data-trust-continue]')).not.toBeNull();
    expect(trustCalls(invoke)).toHaveLength(0);
  });

  it('d. flag on, restore path: no panel in ceremony, trust page shown, trustAcknowledge only after button', async () => {
    setLanguagePref('en');
    vi.stubEnv('VITE_TRUST_IN_SETUP', '1');
    const { invoke } = mountFreshMacApp();

    await vi.waitFor(() => expect(mount!.querySelector('[data-local-setup-restore]')).not.toBeNull());
    mount!.querySelector<HTMLButtonElement>('[data-local-setup-restore]')!.click();

    const input = await vi.waitFor(() => {
      const found = mount!.querySelector<HTMLInputElement>('[data-local-owner] input[type=password]');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(mount!.querySelector('[data-gate="g6-local-trust-in-setup"]')).toBeNull();
    input.value = phrase;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    mount!.querySelector<HTMLButtonElement>('[data-owner-restore-submit]')!.click();

    await vi.waitFor(() => expect(mount!.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull());
    expect(mount!.querySelector('[data-trust-continue]')).not.toBeNull();
    expect(trustCalls(invoke)).toHaveLength(0);

    mount!.querySelector<HTMLButtonElement>('[data-trust-continue]')!.click();
    await vi.waitFor(() => expect(mount!.querySelector('[data-composer-bar]')).not.toBeNull());
    expect(trustCalls(invoke)).toHaveLength(1);
    expect(trustCalls(invoke)[0][1]).toEqual({ node_id: CREATED_NODE_ID, remote: false, legacy: false });
  });

  it('e. flag on, no Touch ID: no panel in ceremony and trust page stays as today', async () => {
    setLanguagePref('en');
    vi.stubEnv('VITE_TRUST_IN_SETUP', '1');
    const { invoke } = mountFreshMacApp({ noTouchId: true });

    await vi.waitFor(() => expect(mount!.querySelector('[data-local-setup-confirm]')).not.toBeNull());
    mount!.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();

    await vi.waitFor(() => expect(mount!.querySelector('[data-owner-no-touch-id]')).not.toBeNull());
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();

    await vi.waitFor(() => expect(showWords(mount!)).toContain('abandon'));
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();

    await vi.waitFor(() => expect(mount!.querySelectorAll('[data-local-owner] input')).toHaveLength(3));
    expect(mount!.querySelector('[data-gate="g6-local-trust-in-setup"]')).toBeNull();
    fillBackupWords(mount!);
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();

    await vi.waitFor(() => expect(mount!.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull());
    expect(mount!.querySelector('[data-trust-continue]')).not.toBeNull();
    expect(trustCalls(invoke)).toHaveLength(0);
  });

  it.each(['false', 'throw'] as const)(
    'f. flag on, trustAcknowledge %s: falls back to trust page with continue button and never loops',
    async trustResult => {
      vi.useFakeTimers();
      setLanguagePref('en');
      vi.stubEnv('VITE_TRUST_IN_SETUP', '1');
      const { state, invoke } = mountFreshMacApp({ trustResult });

      await vi.advanceTimersByTimeAsync(1);
      mount!.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
      await vi.advanceTimersByTimeAsync(1);
      anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
      await vi.advanceTimersByTimeAsync(1);
      expect(mount!.querySelector('[data-gate="g6-local-trust-in-setup"]')).not.toBeNull();

      fillBackupWords(mount!);
      anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
      await vi.advanceTimersByTimeAsync(1);

      // Called once on settle; failure leaves IdentityGate with its manual continue button.
      expect(trustCalls(invoke)).toHaveLength(1);
      expect(trustCalls(invoke)[0][1]).toEqual({ node_id: CREATED_NODE_ID, remote: false, legacy: false });
      expect(mount!.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull();
      expect(mount!.querySelector('[data-trust-continue]')).not.toBeNull();

      // Subsequent polls must not retry in a loop.
      await vi.advanceTimersByTimeAsync(1500 * 4);
      expect(trustCalls(invoke)).toHaveLength(1);
      expect(mount!.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull();

      // The person can still accept by hand once persistence works again.
      state.trustResult = 'ok';
      mount!.querySelector<HTMLButtonElement>('[data-trust-continue]')!.click();
      await vi.advanceTimersByTimeAsync(1);
      expect(trustCalls(invoke)).toHaveLength(2);
      expect(mount!.querySelector('[data-composer-bar]')).not.toBeNull();
    },
  );

  it('flag on keeps remote bootstrap untouched', async () => {
    setLanguagePref('en');
    vi.stubEnv('VITE_TRUST_IN_SETUP', '1');
    const { invoke } = mountFreshMacApp({ remote: true });

    await vi.waitFor(() => expect(mount!.querySelector('[data-remote-owner]')).not.toBeNull());
    expect(mount!.querySelector('[data-local-owner]')).toBeNull();
    expect(mount!.querySelector('[data-gate="g6-local-trust-in-setup"]')).toBeNull();
    expect(trustCalls(invoke)).toHaveLength(0);
  });

  it('flag on keeps phone and sample mode on today’s trust page', async () => {
    setLanguagePref('en');
    vi.stubEnv('VITE_TRUST_IN_SETUP', '1');

    // Phone keeps its own remote trust step.
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android');
    const phoneInvoke = vi.fn(async (cmd: string) => {
      if (cmd === 'node_status') return { phone_setup: false, ready: true, node_id: CREATED_NODE_ID, error: null };
      if (cmd === 'pairing_status') return { ...INITIAL_PAIRING, state: 'paired', remote: true, scopes: ['read', 'receive'] };
      if (cmd === 'device_key_status') return { available: true, delegation_supported: true, state: 'none', fingerprint: null, owner_action: null, expires_at_ms: null };
      throw new Error('unavailable');
    });
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: phoneInvoke });
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect(mount!.querySelector('[data-gate="g6-remote-trust"]')).not.toBeNull());
    expect(mount!.querySelector('[data-gate="g6-local-trust-in-setup"]')).toBeNull();
    expect(trustCalls(phoneInvoke)).toHaveLength(0);
    dispose();
    mount.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();

    // Sample first-run keeps IdentityGate's trust page and continue button.
    const previousUrl = window.location.href;
    window.history.replaceState(null, '', '/?sample=first-run');
    try {
      mount = document.createElement('div');
      document.body.appendChild(mount);
      dispose = render(() => <App />, mount);
      await vi.waitFor(() => expect(mount!.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull());
      expect(mount!.querySelector('[data-gate="g6-local-trust-in-setup"]')).toBeNull();
      expect(mount!.querySelector('[data-trust-continue]')).not.toBeNull();
    } finally {
      dispose?.();
      dispose = undefined;
      mount?.remove();
      mount = undefined;
      window.history.replaceState(null, '', previousUrl);
    }
  });

  it('flag on + Touch ID: poll settling before deferred finalize replies unmounts ceremony and still calls trustAcknowledge once', async () => {
    vi.useFakeTimers();
    setLanguagePref('en');
    vi.stubEnv('VITE_TRUST_IN_SETUP', '1');
    const { state, invoke, finalizeControl } = mountFreshMacApp({ deferFinalize: true });

    await vi.advanceTimersByTimeAsync(1);
    mount!.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
    await vi.advanceTimersByTimeAsync(1);
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(mount!.querySelector('[data-gate="g6-local-trust-in-setup"]')).not.toBeNull();

    fillBackupWords(mount!);
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(finalizeControl.resolve).toBeTypeOf('function');
    expect(mount!.querySelector('[data-local-owner]')).not.toBeNull();
    expect(trustCalls(invoke)).toHaveLength(0);

    // Host publishes settled status with the created node id before local_owner_finalize replies.
    state.phase = 'settled';
    await vi.advanceTimersByTimeAsync(1500);
    expect(mount!.querySelector('[data-local-owner]')).toBeNull();
    expect(trustCalls(invoke)).toHaveLength(1);
    expect(trustCalls(invoke)[0][1]).toEqual({ node_id: CREATED_NODE_ID, remote: false, legacy: false });
    expect(mount!.querySelector('[data-gate="g6-local-trust"]')).toBeNull();
    expect(mount!.querySelector('[data-trust-continue]')).toBeNull();
    expect(mount!.querySelector('[data-composer-bar]')).not.toBeNull();

    // Resolving the deferred finalize after unmount reports the completed setup (one
    // status read to mark it), and nothing else: no second acknowledgement.
    const statusCallsBefore = invoke.mock.calls.filter(([cmd]) => cmd === 'node_status').length;
    finalizeControl.resolve!();
    await vi.advanceTimersByTimeAsync(1);
    expect(invoke.mock.calls.filter(([cmd]) => cmd === 'node_status').length).toBe(statusCallsBefore + 1);
    expect(trustCalls(invoke)).toHaveLength(1);
    expect(mount!.querySelector('[data-composer-bar]')).not.toBeNull();

    await vi.advanceTimersByTimeAsync(1500 * 3);
    expect(trustCalls(invoke)).toHaveLength(1);
  });

  it('flag on + Touch ID: deferred finalize that rejects while mounted clears pending trust and never calls trustAcknowledge', async () => {
    vi.useFakeTimers();
    setLanguagePref('en');
    vi.stubEnv('VITE_TRUST_IN_SETUP', '1');
    const { state, invoke, finalizeControl } = mountFreshMacApp({ deferFinalize: true });

    await vi.advanceTimersByTimeAsync(1);
    mount!.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
    await vi.advanceTimersByTimeAsync(1);
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(mount!.querySelector('[data-gate="g6-local-trust-in-setup"]')).not.toBeNull();

    fillBackupWords(mount!);
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(finalizeControl.reject).toBeTypeOf('function');
    expect(mount!.querySelector('[data-local-owner]')).not.toBeNull();

    // Finalize rejects while the ceremony is still mounted: pending id must be cleared.
    finalizeControl.reject!(new Error('Outcome unknown; check the node'));
    await vi.advanceTimersByTimeAsync(1);
    expect(mount!.querySelector('[data-local-owner]')).not.toBeNull();
    expect(mount!.textContent).toContain('Outcome unknown');
    expect(trustCalls(invoke)).toHaveLength(0);

    // Even if the node later settles with the created node id, no automatic trustAcknowledge fires.
    state.phase = 'settled';
    await vi.advanceTimersByTimeAsync(1500);
    expect(trustCalls(invoke)).toHaveLength(0);
    expect(mount!.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull();
    expect(mount!.querySelector('[data-trust-continue]')).not.toBeNull();
    expect(mount!.querySelector('[data-composer-bar]')).toBeNull();
  });

  it('flag on + Touch ID: deferred finalize where settled status has a different node id never auto-acknowledges and shows manual page', async () => {
    vi.useFakeTimers();
    setLanguagePref('en');
    vi.stubEnv('VITE_TRUST_IN_SETUP', '1');
    const { state, invoke, finalizeControl } = mountFreshMacApp({
      deferFinalize: true,
      createdNodeId: CREATED_NODE_ID,
      settledNodeId: DIFFERENT_NODE_ID,
    });

    await vi.advanceTimersByTimeAsync(1);
    mount!.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
    await vi.advanceTimersByTimeAsync(1);
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);

    fillBackupWords(mount!);
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(finalizeControl.resolve).toBeTypeOf('function');

    // Poll settles with DIFFERENT_NODE_ID before finalize replies.
    state.phase = 'settled';
    await vi.advanceTimersByTimeAsync(1500);
    expect(mount!.querySelector('[data-local-owner]')).toBeNull();
    expect(trustCalls(invoke)).toHaveLength(0);
    expect(mount!.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull();
    expect(mount!.querySelector('[data-trust-continue]')).not.toBeNull();
    expect(mount!.querySelector('[data-composer-bar]')).toBeNull();

    // Resolving the late finalize still never auto-acknowledges.
    finalizeControl.resolve!();
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(1500 * 2);
    expect(trustCalls(invoke)).toHaveLength(0);
    expect(mount!.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull();
    expect(mount!.querySelector('[data-trust-continue]')).not.toBeNull();
  });

  it('flag off with deferred finalize ordering keeps manual trust page until its button is pressed', async () => {
    vi.useFakeTimers();
    setLanguagePref('en');
    const { state, invoke, finalizeControl } = mountFreshMacApp({ deferFinalize: true });

    await vi.advanceTimersByTimeAsync(1);
    mount!.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
    await vi.advanceTimersByTimeAsync(1);
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(mount!.querySelector('[data-gate="g6-local-trust-in-setup"]')).toBeNull();

    fillBackupWords(mount!);
    anyWords(mount!); mount!.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(finalizeControl.resolve).toBeTypeOf('function');

    // Poll settles with CREATED_NODE_ID before finalize replies.
    state.phase = 'settled';
    await vi.advanceTimersByTimeAsync(1500);
    expect(mount!.querySelector('[data-local-owner]')).toBeNull();
    expect(trustCalls(invoke)).toHaveLength(0);
    expect(mount!.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull();
    expect(mount!.querySelector('[data-trust-continue]')).not.toBeNull();
    expect(mount!.querySelector('[data-composer-bar]')).toBeNull();

    // Resolving the deferred finalize still leaves trustAcknowledge uncalled.
    finalizeControl.resolve!();
    await vi.advanceTimersByTimeAsync(1);
    expect(trustCalls(invoke)).toHaveLength(0);

    // Pressing the manual trust button acknowledges trust and opens the shell.
    mount!.querySelector<HTMLButtonElement>('[data-trust-continue]')!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(trustCalls(invoke)).toHaveLength(1);
    expect(trustCalls(invoke)[0][1]).toEqual({ node_id: CREATED_NODE_ID, remote: false, legacy: false });
    expect(mount!.querySelector('[data-composer-bar]')).not.toBeNull();
  });
});
