import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { setLanguagePref } from '../src/i18n';
import { INITIAL_PAIRING } from '../src/onboarding/pairing';
import { showWords } from './helpers/showWords';

// A first-time Mac owner goes from the first screen to a saved identity on
// the bundled node with clicks only: the app starts the node, writes its own
// config, shows the recovery words once and asks for three of them back.
// No screen on the way names a terminal or a command.
const CLI = /konsensus\s|--op\b|--config\b|terminal|console|konsol|kommandolinje|\bCLI\b|\bcommands?\b|kommando|BITSOV_/i;
const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

let dispose: (() => void) | undefined;
let mount: HTMLElement;
afterEach(() => {
  dispose?.(); mount?.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); setLanguagePref('system');
});

/** Everything a person can read on screen, including labels and form values. */
function onScreen(root: HTMLElement): string {
  return [root.textContent, ...[...root.querySelectorAll('*')].flatMap(element => [
    element.getAttribute('aria-label'), element.getAttribute('title'), element.getAttribute('placeholder'),
    element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.value : '',
  ])].join(' ');
}

function freshMac(mac: {
  noTouchId?: boolean;
  ownerOff?: boolean;
  staleStatusPolls?: number;
  /** Touch ID cannot be used now: a create is refused with the host's fixed code. */
  touchNotReady?: boolean;
  delayStaleStatus?: Promise<void>;
} = {}) {
  let staleLeft = mac.staleStatusPolls ?? 0;
  let staleDelay = mac.delayStaleStatus;
  const host = {
    phase: 'fresh' as 'fresh' | 'bootstrap' | 'saved',
    localOwner: !mac.ownerOff,
    ready: !!mac.ownerOff,
    nodeId: 'a'.repeat(64) as string | null,
    submitted: [] as string[],
    restored: [] as string[],
  };
  const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    switch (cmd) {
      case 'node_status':
        if (host.phase === 'fresh') {
          return { ready: false, node_id: null, error: null, local_setup_needed: true };
        }
        if (staleLeft > 0) {
          staleLeft--;
          if (staleDelay) {
            const wait = staleDelay;
            staleDelay = undefined;
            await wait;
          }
          return {
            ready: false,
            node_id: null,
            error: null,
            local_owner: false,
            owner_warning: null,
            owner_no_touch_id: !!mac.noTouchId,
          };
        }
        return {
          ready: host.ready,
          node_id: host.ready ? host.nodeId : null,
          error: null,
          local_owner: host.localOwner,
          owner_warning: null,
          owner_no_touch_id: !!mac.noTouchId,
        };
      case 'pairing_status':
        return host.phase === 'fresh' ? INITIAL_PAIRING
          : {
              ...INITIAL_PAIRING,
              state: 'paired',
              remote: false,
              scopes: mac.ownerOff ? ['read', 'receive', 'spend'] : ['identity'],
              bootstrap: host.phase === 'bootstrap' ? 'bootstrap' : null,
            };
      case 'node_setup_local':
        // The host records the choice, writes the node's config, keeps the
        // node password in the Keychain and starts the bundled node itself.
        expect(args).toEqual({ confirmed: true });
        host.phase = mac.ownerOff ? 'saved' : 'bootstrap';
        return;
      case 'local_owner_create':
        if (args?.without_touch_id) mac.noTouchId = true;
        else if (mac.touchNotReady && !mac.noTouchId) throw 'touch_id_not_ready';
        return { ceremony_id: 'c'.repeat(32), node_id: 'a'.repeat(64), mnemonic: phrase, backup_check: [0, 4, 9], expires_at: 9999999999 };
      case 'local_owner_finalize':
        host.submitted = [...(args?.backup_words as string[])];
        host.phase = 'saved';
        return;
      case 'identity_restore':
        // With the owner setup on, the host hands the words to the node, which
        // keeps them under this Mac's Keychain password, then restarts it.
        host.restored.push(args?.mnemonic as string);
        host.phase = 'saved';
        return { node_id: 'a'.repeat(64), restart_required: true, restarted: true };
      default:
        throw new Error('unavailable');
    }
  });
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <App />, mount);
  return { host, invoke };
}

const press = async (find: () => HTMLButtonElement | undefined | null) => {
  await vi.waitFor(() => expect(find()).toBeTruthy());
  find()!.click();
};
const button = (text: string) => () => [...mount.querySelectorAll('button')].find(b => b.textContent === text);

describe.each(['en', 'da'] as const)('setting up this Mac with no terminal step (%s)', lang => {
  it('walks from the first screen to a saved identity with clicks and typed words only', async () => {
    setLanguagePref(lang);
    const { host, invoke } = freshMac();
    const seen: string[] = [];
    const look = () => { seen.push(onScreen(mount)); };

    // 1. Where: this Mac, then the single confirm.
    await vi.waitFor(() => expect(mount.querySelector('[data-local-setup]')).not.toBeNull());
    look();
    await press(() => mount.querySelector<HTMLButtonElement>('[data-local-setup-confirm]'));

    // 2. The app-run box is up and shows the recovery words once, without pressing "Create identity".
    await vi.waitFor(() => expect(showWords(mount)).toContain('abandon'));
    look();
    expect(button(lang === 'en' ? 'Create identity' : 'Opret identitet')()).toBeUndefined();
    expect(invoke.mock.calls.filter(([cmd]) => cmd === 'local_owner_create')).toHaveLength(1);
    await press(() => mount.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)'));

    // 3. Three words back, then Touch ID. The words never stay on screen.
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-local-owner] input')).toHaveLength(3));
    expect(mount.textContent).not.toContain('abandon');
    look();
    const inputs = [...mount.querySelectorAll<HTMLInputElement>('[data-local-owner] input')];
    ['abandon', 'above', 'abuse'].forEach((word, i) => {
      inputs[i].value = word; inputs[i].dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press(() => mount.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)'));
    await vi.waitFor(() => expect(host.submitted).toEqual(['abandon', 'above', 'abuse']));
    look();

    const commands = invoke.mock.calls.map(([cmd]) => cmd);
    expect(commands.filter(cmd => cmd === 'node_setup_local')).toHaveLength(1);
    expect(commands.filter(cmd => cmd === 'local_owner_create')).toHaveLength(1);
    expect(commands.filter(cmd => cmd === 'local_owner_finalize')).toHaveLength(1);
    for (const screen of seen) {
      expect(screen).not.toMatch(CLI);
      expect(screen).not.toMatch(/\bseed\b|\bfrø/i);
    }
    expect(mount.querySelectorAll('input').length).toBe(0);
  });
});

describe.each(['en', 'da'] as const)('a Mac without Touch ID (%s)', lang => {
  it('is told before setup that it cannot approve spending, and still keeps its recovery phrase', async () => {
    setLanguagePref(lang);
    const { host, invoke } = freshMac({ noTouchId: true });
    await press(() => mount.querySelector<HTMLButtonElement>('[data-local-setup-confirm]'));
    // The note is on screen before any recovery words are made.
    await vi.waitFor(() => expect(mount.querySelector('[data-owner-no-touch-id]')).not.toBeNull());
    expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('local_owner_create');
    const before = onScreen(mount);
    expect(before).not.toMatch(CLI);
    expect(mount.querySelector('[data-local-owner]')!.textContent).not.toMatch(/Touch ID (for|til) /);
    await press(() => mount.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)'));
    await vi.waitFor(() => expect(showWords(mount)).toContain('abandon'));
    expect(invoke.mock.calls.filter(([cmd]) => cmd === 'local_owner_create')).toHaveLength(1);
    await press(() => mount.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)'));
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-local-owner] input')).toHaveLength(3));
    const inputs = [...mount.querySelectorAll<HTMLInputElement>('[data-local-owner] input')];
    ['abandon', 'above', 'abuse'].forEach((word, i) => {
      inputs[i].value = word; inputs[i].dispatchEvent(new Event('input', { bubbles: true }));
    });
    const confirm = mount.querySelector<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!;
    // No Touch ID prompt is promised on a Mac that has none.
    expect(confirm.textContent).not.toContain('Touch ID');
    confirm.click();
    await vi.waitFor(() => expect(host.submitted).toEqual(['abandon', 'above', 'abuse']));
    expect(onScreen(mount)).not.toMatch(/\bseed\b|\bfrø/i);
  });
});

describe.each(['en', 'da'] as const)('restoring on a fresh Mac with the owner setup on (%s)', lang => {
  it('offers restore from a recovery phrase in the app, sends it once and clears it', async () => {
    setLanguagePref(lang);
    const { host, invoke } = freshMac();
    await press(() => mount.querySelector<HTMLButtonElement>('[data-local-setup-restore]'));
    const input = await vi.waitFor(() => {
      const found = mount.querySelector<HTMLInputElement>('[data-local-owner] input[type=password]');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(onScreen(mount)).not.toMatch(CLI);
    expect(onScreen(mount)).not.toMatch(/\bseed\b|\bfrø/i);
    input.value = phrase; input.dispatchEvent(new Event('input', { bubbles: true }));
    await press(() => mount.querySelector<HTMLButtonElement>('[data-owner-restore-submit]'));
    await vi.waitFor(() => expect(host.restored).toEqual([phrase]));
    expect(invoke.mock.calls.filter(([cmd]) => cmd === 'identity_restore')).toHaveLength(1);
    expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('local_owner_create');
    await vi.waitFor(() => expect(mount.querySelector('[data-local-owner] input')).toBeNull());
    expect(mount.textContent).not.toContain('abandon');
  });
});

describe.each(['en', 'da'] as const)('owner setup off (%s)', lang => {
  it('opens the restore form directly without pressing data-restore-open and submits once', async () => {
    setLanguagePref(lang);
    const { host, invoke } = freshMac({ ownerOff: true });
    await press(() => mount.querySelector<HTMLButtonElement>('[data-local-setup-restore]'));
    const input = await vi.waitFor(() => {
      const found = mount.querySelector<HTMLInputElement>('#restore-phrase');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(mount.querySelector('[data-restore-open]')).toBeNull();
    expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('local_owner_create');
    input.value = phrase; input.dispatchEvent(new Event('input', { bubbles: true }));
    await press(() => mount.querySelector<HTMLButtonElement>('form.restore button[type="submit"]'));
    await vi.waitFor(() => expect(host.restored).toEqual([phrase]));
    expect(invoke.mock.calls.filter(([cmd]) => cmd === 'identity_restore')).toHaveLength(1);
    expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('local_owner_create');
    await vi.waitFor(() => expect(mount.querySelector('#restore-phrase')).toBeNull());
    expect(mount.textContent).not.toContain('abandon');
  });

  it('shows the trust page with the restore form closed when creating a new box', async () => {
    setLanguagePref(lang);
    const { invoke } = freshMac({ ownerOff: true });
    await press(() => mount.querySelector<HTMLButtonElement>('[data-local-setup-confirm]'));
    await vi.waitFor(() => expect(mount.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull());
    expect(mount.querySelector('[data-restore-open]')).not.toBeNull();
    expect(mount.querySelector('#restore-phrase')).toBeNull();
    expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('local_owner_create');
  });
});

it('IdentityGate consumes both restore and create intents once when settled', async () => {
  vi.useFakeTimers();
  setLanguagePref('en');

  // Restore intent is consumed once: a remount after a brief status blip does not reopen the form.
  const first = freshMac({ ownerOff: true });
  await vi.advanceTimersByTimeAsync(1);
  mount.querySelector<HTMLButtonElement>('[data-local-setup-restore]')!.click();
  await vi.advanceTimersByTimeAsync(1);
  expect(mount.querySelector('#restore-phrase')).not.toBeNull();
  first.host.ready = false;
  await vi.advanceTimersByTimeAsync(1500);
  expect(mount.querySelector('[data-gate="g6-local-trust"]')).toBeNull();
  first.host.ready = true;
  await vi.advanceTimersByTimeAsync(1500);
  expect(mount.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull();
  expect(mount.querySelector('#restore-phrase')).toBeNull();
  expect(mount.querySelector('[data-restore-open]')).not.toBeNull();

  dispose?.(); mount.remove();

  // Create intent is also cleared once IdentityGate settles so it cannot linger into a later ceremony.
  const second = freshMac({ ownerOff: true });
  await vi.advanceTimersByTimeAsync(1);
  mount.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
  await vi.advanceTimersByTimeAsync(1);
  expect(mount.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull();
  second.host.localOwner = true;
  second.host.phase = 'bootstrap';
  await vi.advanceTimersByTimeAsync(1500);
  expect(mount.querySelector('[data-local-owner]')).not.toBeNull();
  expect(second.invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('local_owner_create');
  button('Create identity')()!.click();
  await vi.advanceTimersByTimeAsync(1);
  expect(second.invoke.mock.calls.filter(([cmd]) => cmd === 'local_owner_create')).toHaveLength(1);
});

it('already-mounted IdentityGate waits until node_id settles before acting on restore intent once', async () => {
  vi.useFakeTimers();
  setLanguagePref('en');
  const { host, invoke } = freshMac({ ownerOff: true });
  host.nodeId = null;
  await vi.advanceTimersByTimeAsync(1);
  mount.querySelector<HTMLButtonElement>('[data-local-setup-restore]')!.click();
  await vi.advanceTimersByTimeAsync(1);

  expect(mount.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull();
  expect(mount.querySelector('#restore-phrase')).toBeNull();

  host.nodeId = 'a'.repeat(64);
  await vi.advanceTimersByTimeAsync(1500);
  expect(mount.querySelector('#restore-phrase')).not.toBeNull();
  expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('local_owner_create');

  host.ready = false;
  await vi.advanceTimersByTimeAsync(1500);
  host.ready = true;
  await vi.advanceTimersByTimeAsync(1500);
  expect(mount.querySelector('#restore-phrase')).toBeNull();
  expect(mount.querySelector('[data-restore-open]')).not.toBeNull();
});

it('preserves create intent across a stale non-owner status read before local_owner settles', async () => {
  vi.useFakeTimers();
  setLanguagePref('en');
  const { invoke } = freshMac({ staleStatusPolls: 1 });
  await vi.advanceTimersByTimeAsync(1);
  mount.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
  await vi.advanceTimersByTimeAsync(1);

  expect(mount.querySelector('[data-local-owner]')).toBeNull();
  expect(mount.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull();
  expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('local_owner_create');

  await vi.advanceTimersByTimeAsync(1500);
  expect(mount.querySelector('[data-local-owner]')).not.toBeNull();
  expect(showWords(mount)).toContain('abandon');
  expect(button('Create identity')()).toBeUndefined();
  expect(invoke.mock.calls.filter(([cmd]) => cmd === 'local_owner_create')).toHaveLength(1);
});

it('preserves restore intent across a stale non-owner status read before local_owner settles', async () => {
  vi.useFakeTimers();
  setLanguagePref('en');
  const { invoke } = freshMac({ staleStatusPolls: 1 });
  await vi.advanceTimersByTimeAsync(1);
  mount.querySelector<HTMLButtonElement>('[data-local-setup-restore]')!.click();
  await vi.advanceTimersByTimeAsync(1);

  expect(mount.querySelector('[data-local-owner]')).toBeNull();
  expect(mount.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull();
  expect(mount.querySelector('#restore-phrase')).toBeNull();

  await vi.advanceTimersByTimeAsync(1500);
  expect(mount.querySelector('[data-local-owner] input[type=password]')).not.toBeNull();
  expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('local_owner_create');
});

it('preserves create intent when a delayed stale status reply resolves after bootstrap pairing', async () => {
  vi.useFakeTimers();
  setLanguagePref('en');
  let releaseStaleStatus!: () => void;
  const delayStaleStatus = new Promise<void>(resolve => { releaseStaleStatus = resolve; });
  const { invoke } = freshMac({ staleStatusPolls: 2, delayStaleStatus });
  await vi.advanceTimersByTimeAsync(1);
  mount.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
  await vi.advanceTimersByTimeAsync(1);

  // The post-setup status read is still in flight; the next poll receives bootstrap pairing first.
  expect(mount.querySelector('[data-gate="g6-local-trust"]')).toBeNull();
  expect(mount.querySelector('[data-local-owner]')).toBeNull();
  await vi.advanceTimersByTimeAsync(1500);
  expect(mount.querySelector('[data-local-owner]')).toBeNull();
  expect(mount.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull();
  expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('local_owner_create');

  // Now the earlier stale status promise resolves after bootstrap pairing is already active.
  releaseStaleStatus();
  await vi.advanceTimersByTimeAsync(1);
  expect(mount.querySelector('[data-local-owner]')).toBeNull();
  expect(mount.querySelector('[data-gate="g6-local-trust"]')).not.toBeNull();
  expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('local_owner_create');

  // Next poll delivers local_owner: true and the ceremony consumes the preserved create intent.
  await vi.advanceTimersByTimeAsync(1500);
  expect(mount.querySelector('[data-local-owner]')).not.toBeNull();
  expect(showWords(mount)).toContain('abandon');
  expect(button('Create identity')()).toBeUndefined();
  expect(invoke.mock.calls.filter(([cmd]) => cmd === 'local_owner_create')).toHaveLength(1);
});

it('remounting LocalOwnerCeremony after a brief status blip does not auto-create a second identity', async () => {
  vi.useFakeTimers();
  setLanguagePref('en');
  const { host, invoke } = freshMac();
  await vi.advanceTimersByTimeAsync(1);
  mount.querySelector<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
  await vi.advanceTimersByTimeAsync(1);

  expect(mount.querySelector('[data-local-owner]')).not.toBeNull();
  expect(showWords(mount)).toContain('abandon');
  expect(invoke.mock.calls.filter(([cmd]) => cmd === 'local_owner_create')).toHaveLength(1);

  // One poll briefly flips local_owner off, unmounting the ceremony, then restores it.
  host.localOwner = false;
  await vi.advanceTimersByTimeAsync(1500);
  expect(mount.querySelector('[data-local-owner]')).toBeNull();

  host.localOwner = true;
  await vi.advanceTimersByTimeAsync(1500);
  expect(mount.querySelector('[data-local-owner]')).not.toBeNull();
  expect(invoke.mock.calls.filter(([cmd]) => cmd === 'local_owner_create')).toHaveLength(1);
  expect(button('Create identity')()).toBeTruthy();
  expect(mount.textContent).not.toContain('abandon');
});

describe('Touch ID cannot be used at the first start', () => {
  const start = async (lang: 'da' | 'en' = 'da') => {
    setLanguagePref(lang);
    const mac = { touchNotReady: true } as { touchNotReady: boolean; noTouchId?: boolean };
    const { host, invoke } = freshMac(mac);
    await press(() => mount.querySelector<HTMLButtonElement>('[data-local-setup-confirm]'));
    await vi.waitFor(() => expect(mount.querySelector('[data-touch-not-ready]')).not.toBeNull());
    const creates = () => invoke.mock.calls.filter(([cmd]) => cmd === 'local_owner_create').map(([, args]) => args);
    const click = (sel: string) => mount.querySelector<HTMLButtonElement>(sel)!.click();
    return { mac, host, creates, click };
  };

  it('says the steps, guesses no reason, and never goes on by itself', async () => {
    const { mac, creates, click } = await start();
    expect(mount.querySelector('[data-touch-not-ready] [role="alert"]')!.textContent).toBe('Mac’en kan ikke bruge Touch ID lige nu. Åbn låget, lås Mac’en op med din adgangskode, og se, at der er et fingeraftryk i Systemindstillinger. Tryk så Prøv igen.');
    expect(mount.textContent).not.toMatch(/Mac har ikke Touch ID\. /);
    expect(mount.querySelector('[data-words-cover]')).toBeNull();
    const asked = creates().length;
    await new Promise((r) => setTimeout(r, 30));
    expect(creates()).toHaveLength(asked);
    // The lid is open now: the same press makes the words, for a Mac that is enrolled.
    mac.touchNotReady = false;
    click('[data-touch-try-again]');
    await vi.waitFor(() => expect(showWords(mount)).toContain('abandon'));
    expect(creates().slice(-1)[0]?.without_touch_id).toBeUndefined();
  });

  it('a Mac without Touch ID is the person\'s own word, after the truth about such a box', async () => {
    const { creates, click } = await start();
    const asked = creates().length;
    click('[data-touch-none]');
    expect(mount.querySelector('[data-touch-none-ask] [role="alert"]')!.textContent).toBe('Uden Touch ID kan boksen kun modtage beskeder og penge. Du kan ikke skrive, ringe, besvare opkald eller betale fra den, og det kan ikke laves om senere på denne boks.');
    expect(creates()).toHaveLength(asked);
    click('[data-touch-back]');
    expect(mount.querySelector('[data-touch-not-ready]')).not.toBeNull();
    click('[data-touch-none]');
    // The second press of a double click never decides it.
    mount.querySelector('[data-touch-go-on]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
    expect(creates()).toHaveLength(asked);
    click('[data-touch-go-on]');
    await vi.waitFor(() => expect(showWords(mount)).toContain('abandon'));
    expect(creates().slice(-1)[0]).toEqual({ without_touch_id: true });
  });

  it('a restore stays on offer meanwhile: it needs no Touch ID', async () => {
    await start('en');
    expect(mount.querySelector('[data-owner-restore-open]')).not.toBeNull();
  });
});

describe('the Mac package sets up its node in the app', () => {
  it('a package with the bundled node is built with the in-app owner setup', () => {
    const script = read('scripts/package-mac.sh');
    expect(script).toMatch(/if \[ "\$NO_NODE" != 1 \]; then\n\s+FEATURES\+=\(local-owner-ceremony\)/);
    expect(script).toMatch(/NO_NODE=0\nif \[ "\$REMOTE_ONLY" = 1 \] \|\| \[ "\$MAINNET" = 1 \]; then\n\s+NO_NODE=1/);
  });

  it('the host runs the setup without a variable typed in a terminal first', () => {
    const owner = read('src-tauri/src/local_owner.rs');
    expect(owner).not.toContain('std::env::var("BITSOV_LOCAL_OWNER_CEREMONY").as_deref() == Ok("1")');
    expect(owner).toContain('runtime_opt_in(runtime.as_deref())');
  });
});
