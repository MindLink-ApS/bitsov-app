import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { LockedNode } from '../src/onboarding/LockedNode';
import { unlockProblem } from '../src/onboarding/unlockProblem';
import { onboardingDa, onboardingEn } from '../src/onboarding/onboardingCopy';
import { INITIAL_PAIRING, scopeWords, type PairingView } from '../src/onboarding/pairing';
import { Onboarding } from '../src/onboarding/Onboarding';
import { setLanguagePref } from '../src/i18n';
import { readFileSync } from 'node:fs';

// The lock screen says what to do next in the reader's language. The host's own
// sentences for a refused unlock are for a log: one of them reads as a broken pairing.
let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); dispose = undefined; document.body.innerHTML = ''; vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); setLanguagePref('en'); });

const REFUSED = 'remote node refused pairing: ';
const WRONG = REFUSED + 'Unlock failed. No password was retained by the app.';
const NOTHING_SAVED = 'This device has no enrolled unlock password. Use an owner device that already has it.';
const AWAY = 'remote handshake limit or endpoint unavailable';
const on = { saved: false, canType: true, accepted: false, device: 'Mac', biometric: 'Touch ID' };
const button = (root: ParentNode, text: string) => [...root.querySelectorAll('button')].find(b => b.textContent === text);
const type = (root: ParentNode, value: string) => {
  const input = root.querySelector<HTMLInputElement>('#node-unlock-password')!;
  input.value = value; input.dispatchEvent(new Event('input', { bubbles: true }));
  return input;
};
const show = (ui: () => any) => { const mount = document.createElement('div'); document.body.appendChild(mount); dispose = render(ui, mount); return mount; };

describe('the host sentences this page answers are the host’s own', () => {
  // A changed host sentence would silently bring the raw text back: each one is still in the host source.
  const host = ['remote_access.rs', 'home_unlock.rs', 'home_keychain.rs'].map(f => readFileSync(`src-tauri/src/${f}`, 'utf8')).join('\n');
  it.each([
    'remote node refused pairing: {',
    'Unlock failed. No password was retained by the app.',
    'This device is not approved to unlock this node.',
    'Your node is already unlocking. Wait a few seconds.',
    'Unlock is rate limited. Wait before trying again.',
    'The node did not confirm unlock.',
    'remote handshake limit or endpoint unavailable',
    'This device has no enrolled unlock password. Use an owner device that already has it.',
    'The Keychain unlock request stopped.',
    'The biometric password request stopped.',
    'Your node accepted unlock and is still starting. Wait for it to reconnect.',
    'A node connection or unlock is already in progress.',
    'Your home node is not locked.',
    'Your node is already running. Reconnect to it.',
  ])('%s', sentence => expect(host.includes(sentence)).toBe(true));
});

describe('unlockProblem', () => {
  it('a wrong password is two words, not a refused pairing', () => {
    expect(unlockProblem(WRONG, on)).toEqual({ kind: 'wrong', text: 'Wrong password.' });
    expect(unlockProblem(WRONG, { ...on, saved: true })!.text).toBe('The saved password did not fit. Type it here.');
    expect(unlockProblem(WRONG, { ...on, saved: true, canType: false })!.text).toBe('The saved password did not fit.');
  });

  it('nothing saved here points at the field, and keeps the host’s advice where there is no field', () => {
    expect(unlockProblem(NOTHING_SAVED, on)).toEqual({ kind: 'nothing-saved', text: 'No password is saved on this Mac. Type it here.' });
    expect(unlockProblem(NOTHING_SAVED, { ...on, canType: false })).toBeNull();
  });

  it('a box that took the unlock is starting, never a failure', () => {
    for (const said of ['Your node accepted unlock and is still starting. Wait for it to reconnect.', 'Your home node is not locked.', 'Your node is already running. Reconnect to it.']) {
      expect(unlockProblem(said, on)!.kind).toBe('starting');
    }
    expect(unlockProblem(AWAY, { ...on, accepted: true })!.kind).toBe('starting');
    expect(unlockProblem(AWAY, on)).toEqual({ kind: 'away', text: 'Your box is not answering right now. Try again shortly.' });
  });

  it('the rest of the known refusals say what to do, and an unknown one is not guessed', () => {
    expect(unlockProblem(REFUSED + 'Unlock is rate limited. Wait before trying again.', on)!.text).toBe('Too many tries. Wait a little, then try again.');
    expect(unlockProblem(REFUSED + 'Your node is already unlocking. Wait a few seconds.', on)!.text).toBe('Your box is unlocking. One moment.');
    expect(unlockProblem(REFUSED + 'This device is not approved to unlock this node.', on)!.text).toBe('This Mac may not unlock your box. Unlock from an approved device.');
    expect(unlockProblem('The Keychain unlock request stopped.', on)!.text).toBe('Touch ID did not finish. Try again, or type the password.');
    expect(unlockProblem(REFUSED + 'something new', on)).toBeNull();
    expect(unlockProblem('Keychain access was cancelled or unavailable (-25300).', on)).toBeNull();
  });

  it('every line exists in Danish and names no pairing', () => {
    setLanguagePref('da');
    const lines = [WRONG, NOTHING_SAVED, AWAY, 'The Keychain unlock request stopped.', REFUSED + 'Unlock is rate limited. Wait before trying again.', REFUSED + 'The node did not confirm unlock.', 'Your home node is not locked.']
      .map(said => unlockProblem(said, on)!.text);
    expect(lines).toEqual([
      'Forkert adgangskode.',
      'Der er ingen adgangskode gemt på denne Mac. Skriv den her.',
      'Din boks svarer ikke lige nu. Prøv igen om lidt.',
      'Touch ID blev ikke gennemført. Prøv igen, eller skriv adgangskoden.',
      'For mange forsøg. Vent lidt, og prøv igen.',
      'Din boks svarede ikke. Prøv igen.',
      'Låst op. Din boks starter, et øjeblik.',
    ]);
    for (const line of lines) expect(line).not.toMatch(/pairing|parring|node|refused/i);
  });
});

describe('the lock screen', () => {
  it('says which password is wanted, under the field and tied to it', () => {
    const mount = show(() => <LockedNode typedUnlockSupported onUnlock={async () => {}} onUnlockWithPassword={async () => {}} />);
    const which = mount.querySelector('[data-unlock-which]')!;
    expect(which.textContent).toBe('Chosen when your box was set up. Not this Mac’s password.');
    expect(mount.querySelector('#node-unlock-password')!.getAttribute('aria-describedby')).toBe(which.id);
    // The two other things people try are named one tap away.
    expect(mount.querySelector<HTMLDetailsElement>('[data-locked-why]')!.open).toBe(false);
    expect(mount.querySelector('[data-unlock-not-these]')!.textContent).toBe(onboardingEn.obUnlockNotThese);
    expect(onboardingEn.obUnlockNotThese).toContain('18-character code');
    expect(onboardingDa.obUnlockNotThese).toContain('gendannelsessætningen');
  });

  it('a wrong password: plain words, the tries left, and the caret back in the field', async () => {
    setLanguagePref('da');
    const mount = show(() => <LockedNode typedUnlockSupported attemptsLeft={4} onUnlock={async () => {}} onUnlockWithPassword={async () => { throw WRONG; }} />);
    const input = type(mount, 'not it');
    button(mount, 'Lås op med adgangskode')!.click();
    await vi.waitFor(() => expect(mount.querySelector('[role="alert"]')?.textContent).toBe('Forkert adgangskode.'));
    expect(mount.querySelector('[data-unlock-attempts]')?.textContent).toBe('Du har 4 forsøg tilbage.');
    expect(mount.textContent).not.toMatch(/refused pairing|No password was retained/);
    expect(input.value).toBe('');
    await vi.waitFor(() => expect(document.activeElement).toBe(input));
  });

  it('Touch ID with nothing saved: type it here, and the Touch ID line is gone', async () => {
    setLanguagePref('da');
    const [state, setState] = (await import('solid-js')).createSignal<'ready' | 'no-password'>('ready');
    const mount = show(() => <LockedNode typedUnlockSupported state={state()} onUnlockWithPassword={async () => {}}
      onUnlock={async () => { setState('no-password'); throw NOTHING_SAVED; }} />);
    mount.querySelector<HTMLButtonElement>('[data-unlock-saved-path] button')!.click();
    await vi.waitFor(() => expect(mount.querySelector('[role="alert"]')?.textContent).toBe('Der er ingen adgangskode gemt på denne Mac. Skriv den her.'));
    expect(mount.textContent).not.toContain('ejerenhed');
    expect(mount.querySelector('[data-unlock-saved-path]')).toBeNull();
    expect(mount.querySelector('#node-unlock-password')).not.toBeNull();
  });

  it('a saved password the box refused keeps its tries line and asks for the typed one', async () => {
    localStorage.setItem('bitsov.unlock.remembered.v1', '1');
    const mount = show(() => <LockedNode typedUnlockSupported attemptsLeft={3} onUnlock={async () => { throw WRONG; }} onUnlockWithPassword={async () => {}} />);
    button(mount, 'Unlock with Touch ID')!.click();
    await vi.waitFor(() => expect(mount.querySelector('[role="alert"]')?.textContent).toBe('The saved password did not fit. Type it here.'));
    expect(mount.querySelector('[data-unlock-attempts]')?.textContent).toBe('3 attempts left.');
  });

  it('an accepted unlock is one calm line with a way on: no form, no error, no provider row', async () => {
    const onReconnect = vi.fn(async () => {});
    const mount = show(() => <LockedNode typedUnlockSupported accepted hostError={AWAY} onReconnect={onReconnect} onUnlock={async () => {}} onUnlockWithPassword={async () => {}} />);
    const line = mount.querySelector('[data-unlock-starting]')!;
    expect(line.textContent).toBe('Unlocked. Your box is starting, one moment.');
    expect(line.getAttribute('role')).toBe('status');
    expect(mount.querySelector('[role="alert"]')).toBeNull();
    expect(mount.querySelector('input')).toBeNull();
    expect(mount.querySelector('[data-locked-badge]')).toBeNull();
    expect(mount.querySelector<HTMLElement>('[data-locked-hub]')!.hidden).toBe(true);
    mount.querySelector<HTMLButtonElement>('[data-unlock-reconnect]')!.click();
    await vi.waitFor(() => expect(onReconnect).toHaveBeenCalledOnce());
  });

  it('a box that does not answer before any unlock is still an error, with the form', () => {
    const mount = show(() => <LockedNode typedUnlockSupported hostError={AWAY} onUnlock={async () => {}} onUnlockWithPassword={async () => {}} />);
    expect(mount.querySelector('[role="alert"]')?.textContent).toBe('Your box is not answering right now. Try again shortly.');
    expect(mount.querySelector('[data-unlock-starting]')).toBeNull();
    expect(mount.querySelector('#node-unlock-password')).not.toBeNull();
  });
});

describe('after the unlock', () => {
  const ID = 'fa'.repeat(32);
  const paired: PairingView = { ...INITIAL_PAIRING, state: 'paired', remote: true, scopes: ['read', 'wallet_read', 'messages_read', 'receive'] };
  function start(status: Record<string, unknown>) {
    const host = { status: { phone_setup: false, ready: false, node_id: ID, error: null, locked: true, typed_unlock_supported: true, unlock_state: 'ready', ...status } };
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh');
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string) => {
      if (cmd === 'node_status') return Promise.resolve({ ...host.status });
      if (cmd === 'pairing_status') return Promise.resolve(paired);
      if (cmd === 'device_key_status') return Promise.resolve({ available: true, delegation_supported: true, state: 'registered', fingerprint: null, owner_action: null, expires_at_ms: null });
      return Promise.reject(new Error('not available'));
    } });
    const mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    return { mount, host };
  }

  it('the remember question waits until the box is open', async () => {
    vi.useFakeTimers();
    try {
      const { mount, host } = start({ remember_offer: true });
      await vi.waitFor(() => expect(mount.querySelector('[data-unlock-starting]')).not.toBeNull());
      expect(document.querySelector('[data-remember-unlock]')).toBeNull();
      host.status = { ...host.status, locked: false, ready: true };
      await vi.advanceTimersByTimeAsync(1600);
      await vi.waitFor(() => expect(document.querySelector('[data-remember-unlock] [role="dialog"]')).not.toBeNull());
      expect(mount.querySelector('[data-node-locked]')).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('a paired owner sees the trust text and its button first; choosing another box is one closed row below', async () => {
    setLanguagePref('da');
    const { mount } = start({ locked: false, ready: true });
    await vi.waitFor(() => expect(mount.querySelector('[data-gate="g6-remote-trust"]')).not.toBeNull());
    expect(mount.querySelector('[data-ob-head="trust"] h1')?.textContent).toBe('Næsten færdig');
    expect(mount.querySelector('[data-ob-head="trust"] .lede')?.textContent).toBe('Læs dette, før du sætter penge ind.');
    expect(mount.querySelector('[data-step="identity"]')?.getAttribute('data-status')).toBe('active');
    expect(mount.querySelector('[data-step="fund"]')?.getAttribute('data-status')).toBe('todo');
    // The consent is still there to be read and pressed.
    expect(mount.querySelector('[data-remote-trust-short]')?.textContent).toContain('Sæt kun penge ind, hvis du stoler på den, der driver den.');
    const go = mount.querySelector<HTMLButtonElement>('[data-trust-continue]')!;
    expect(go.textContent?.trim()).toBe('Jeg forstår — fortsæt');
    expect(go.disabled).toBe(false);
    // Where the box runs, "use this Mac instead" and the pairing link: one closed row, after the button.
    const row = mount.querySelector<HTMLDetailsElement>('[data-change-box]')!;
    expect(row.open).toBe(false);
    expect(row.querySelector('summary')!.textContent).toBe('Brug en anden boks');
    expect(go.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const inside of ['.node-target-section', '[data-remote-access]']) {
      expect(mount.querySelectorAll(inside).length, inside).toBe(1);
      expect(row.contains(mount.querySelector(inside)), inside).toBe(true);
    }
    expect(mount.querySelector('.pairing-access')?.textContent).toBe('Denne app kan: læse, se din tegnebog, læse dine beskeder og modtage');
    // No restore advice for an identity the owner already has, and no word for a box that is not "box".
    expect(mount.querySelector('[data-ob-head="trust"]')!.textContent).not.toMatch(/BitSov-identitet|gendan/i);
    expect(mount.querySelector('[data-gate="g6-remote-trust"]')!.textContent).not.toMatch(/node/i);
  });
});

describe('the "Use a different box" row', () => {
  const ready = { phone_setup: false, ready: true, node_id: 'fa'.repeat(32), error: null };
  const paired: PairingView = { ...INITIAL_PAIRING, state: 'paired', remote: true, scopes: ['read', 'receive'] };
  const open = (link?: string) => show(() => <Onboarding status={() => ready} pairing={() => paired} trustAck={() => false} onRetry={() => {}} initialPairingLink={link} />)
    .querySelector<HTMLDetailsElement>('[data-change-box]')!;

  it('is closed until asked for, and ends the section when the page gives it no place', () => {
    const row = open();
    expect(row.open).toBe(false);
    expect(row.parentElement!.lastElementChild).toBe(row);
  });

  it('is open when a pairing link is in hand, so its review is never out of sight', () => {
    const row = open('bitsov://pair/not-a-real-ticket');
    expect(row.open).toBe(true);
    expect(row.querySelector('[data-remote-access]')).not.toBeNull();
  });
});

describe('scopeWords', () => {
  it('reads the wallet and message scopes as words, and still shows an unknown one as it is', () => {
    expect(scopeWords(['read', 'wallet_read', 'messages_read', 'receive'])).toBe('read, see your wallet, read your messages and receive');
    expect(scopeWords(['read', 'future_scope'])).toContain('future_scope');
  });
});
