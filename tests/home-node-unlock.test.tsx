import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { LockedNode, RememberUnlock } from '../src/onboarding/LockedNode';

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.innerHTML = ''; vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.removeItem(REMEMBERED); });
// The Touch ID-first layout is for a device that has a password remembered.
const REMEMBERED = 'bitsov.unlock.remembered.v1';
const rememberedDevice = () => localStorage.setItem(REMEMBERED, '1');
const buttonNamed = (root: ParentNode, text: string) =>
  [...root.querySelectorAll('button')].find(b => b.textContent === text);
const typePassword = (root: ParentNode, value: string) => {
  const input = root.querySelector<HTMLInputElement>('#node-unlock-password')!;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return input;
};
it('shows a locked node without onboarding or money controls, and unlocks only on a click', async () => {
  rememberedDevice();
  let locked = true;
  const calls: string[] = [];
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string) => {
    calls.push(cmd);
    if (cmd === 'node_status') return Promise.resolve({ ready: !locked, node_id: 'ab'.repeat(32), error: null, locked, typed_unlock_supported: true, remember_offer: !locked });
    if (cmd === 'pairing_status') return Promise.resolve({ state: 'paired', remote: true, scopes: ['read'], bootstrap: null });
    if (cmd === 'node_unlock') { locked = false; return Promise.resolve(); }
    return Promise.reject('unavailable');
  }});
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <App />, mount);
  await vi.waitFor(() => expect(mount.textContent).toContain('Locked after a restart. Unlock to receive.'));
  expect(mount.textContent).toContain('While locked, payments to you fail and open channels are not watched. Unlock within a day.');
  expect(mount.querySelector('input[type="password"]')).toBeNull();
  expect(calls).not.toContain('node_unlock');
  expect(calls).not.toContain('device_key_status');
  const button = [...mount.querySelectorAll('button')].find(b => b.textContent === 'Unlock with Touch ID')!;
  button.click();
  await vi.waitFor(() => expect(mount.querySelector('[data-node-locked]')).toBeNull());
  expect(calls.filter(c => c === 'node_unlock')).toHaveLength(1);
});

it('shows passive host failures on a locked node without requesting credentials', async () => {
  const calls: string[] = [];
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string) => {
    calls.push(cmd);
    if (cmd === 'node_status') return Promise.resolve({ ready: false, node_id: 'ab'.repeat(32), error: 'Your node is still starting.', locked: true });
    if (cmd === 'pairing_status') return Promise.resolve({ state: 'paired', remote: true, scopes: ['read'], bootstrap: null });
    return Promise.reject('unavailable');
  }});
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <App />, mount);
  await vi.waitFor(() => expect(mount.querySelector('[role="alert"]')?.textContent).toContain('still starting'));
  expect(calls).not.toContain('node_unlock');
});

it('shows the locked badge and biometric unlock action on mobile', () => {
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <LockedNode mobile typedUnlockSupported onUnlock={async () => {}} />, mount);
  expect(mount.querySelector('[data-locked-badge]')?.textContent).toBe('Box locked');
  expect([...mount.querySelectorAll('button')].some(
    button => button.textContent === 'Unlock with fingerprint or face',
  )).toBe(true);
  expect(mount.querySelector('input[type="password"]')).toBeNull();
});

it('does not offer typing without the host capability', () => {
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <LockedNode onUnlock={async () => {}} onUnlockWithPassword={async () => {}} />, mount);
  expect(buttonNamed(mount, 'Type your box password instead')).toBeUndefined();
  expect(mount.querySelector('input[type="password"]')).toBeNull();
  expect(mount.textContent).not.toContain('Remember on this phone');
});

it('lets an Android owner type the node password, then clears the field', async () => {
  rememberedDevice();
  const typed: string[] = [];
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <LockedNode mobile typedUnlockSupported onUnlock={async () => {}} onUnlockWithPassword={async (password) => { typed.push(password); }} />, mount);
  expect(mount.querySelector('input[type="password"]')).toBeNull();
  buttonNamed(mount, 'Type your box password instead')!.click();
  const input = typePassword(mount, 'correct horse');
  expect(input.type).toBe('password');
  expect(mount.textContent).toContain('Your box checks it. This phone keeps it only in memory, unless you then choose to remember it here behind fingerprint or face.');
  buttonNamed(mount, 'Unlock with password')!.click();
  await vi.waitFor(() => expect(typed).toEqual(['correct horse']));
  expect(input.value).toBe('');
});

it('refuses an empty typed password without calling the host', async () => {
  rememberedDevice();
  const onUnlockWithPassword = vi.fn(async () => {});
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <LockedNode mobile typedUnlockSupported onUnlock={async () => {}} onUnlockWithPassword={onUnlockWithPassword} />, mount);
  buttonNamed(mount, 'Type your box password instead')!.click();
  buttonNamed(mount, 'Unlock with password')!.click();
  await vi.waitFor(() => expect(mount.querySelector('[role="alert"]')?.textContent).toBe('Type the password you chose for your box.'));
  expect(onUnlockWithPassword).not.toHaveBeenCalled();
});

it('opens the typed password form after a failed biometric unlock on Android', async () => {
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <LockedNode mobile typedUnlockSupported onUnlock={() => Promise.reject('Android encrypted storage refused the home-node item: device key is not valid on this device')} onUnlockWithPassword={async () => {}} />, mount);
  buttonNamed(mount, 'Unlock with fingerprint or face')!.click();
  await vi.waitFor(() => expect(mount.querySelector('#node-unlock-password')).not.toBeNull());
  expect(mount.querySelector('[role="alert"]')?.textContent).toContain('device key is not valid');
});

it('offers to remember the accepted password behind biometrics, once', async () => {
  const choices: boolean[] = [];
  const onDone = vi.fn();
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <RememberUnlock mobile onChoose={async (remember) => { choices.push(remember); }} onDone={onDone} />, mount);
  expect(mount.textContent).toContain('Use fingerprint or face next time?');
  expect(mount.textContent).toContain('If you say yes, your password is saved on this phone, protected by fingerprint or face.');
  expect(mount.textContent).toContain('If you change the fingerprints or faces on this phone, it is no longer approved: unlock from another approved device or at the box, then set up approvals again in Settings.');
  expect(mount.textContent).not.toContain('type the password again');
  expect(mount.querySelector('input')).toBeNull();
  buttonNamed(mount, 'Use fingerprint or face')!.click();
  await vi.waitFor(() => expect(mount.querySelector('[data-remember-saved]')?.textContent).toBe('Saved on this phone. Next time, unlock with fingerprint or face.'));
  expect(choices).toEqual([true]);
  expect(onDone).not.toHaveBeenCalled();
  buttonNamed(mount, 'Close')!.click();
  expect(onDone).toHaveBeenCalledOnce();
});

it('keeps the offer after a cancelled biometric check and closes on Not now', async () => {
  const choices: boolean[] = [];
  const onDone = vi.fn();
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <RememberUnlock mobile onChoose={async (remember) => {
    choices.push(remember);
    if (remember) throw 'Android encrypted storage refused the home-node item: device key approval was cancelled';
  }} onDone={onDone} />, mount);
  buttonNamed(mount, 'Use fingerprint or face')!.click();
  await vi.waitFor(() => expect(mount.querySelector('[role="alert"]')?.textContent).toContain('cancelled'));
  expect(buttonNamed(mount, 'Use fingerprint or face')).toBeDefined();
  buttonNamed(mount, 'Not now')!.click();
  await vi.waitFor(() => expect(onDone).toHaveBeenCalledOnce());
  expect(choices).toEqual([true, false]);
});

it.each(['Android', 'Mac'])('on %s, unlocks with a typed password and asks to remember it after the node unlocks', async (platform) => {
  const mobile = platform === 'Android';
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(mobile ? 'Mozilla/5.0 (Linux; Android 15)' : 'Mozilla/5.0 (Macintosh)');
  let locked = true;
  const calls: Array<[string, unknown]> = [];
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string, args?: unknown) => {
    calls.push([cmd, args]);
    if (cmd === 'node_status') return Promise.resolve({ ready: !locked, node_id: 'ab'.repeat(32), error: null, locked, typed_unlock_supported: true, remember_offer: !locked });
    if (cmd === 'pairing_status') return Promise.resolve({ state: 'paired', remote: true, scopes: ['read'], bootstrap: null });
    if (cmd === 'node_unlock_password') { locked = false; return Promise.resolve(); }
    if (cmd === 'node_unlock_remember') return Promise.resolve();
    return Promise.reject('unavailable');
  }});
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <App />, mount);
  // Nothing remembered here yet: the password form is open at once.
  await vi.waitFor(() => expect(mount.querySelector('#node-unlock-password')).not.toBeNull());
  typePassword(mount, 'correct horse');
  buttonNamed(mount, 'Unlock with password')!.click();
  await vi.waitFor(() => expect(mount.querySelector('[data-node-locked]')).toBeNull());
  expect(calls.filter(([cmd]) => cmd === 'node_unlock_password').map(([, args]) => args)).toEqual([{ password: 'correct horse' }]);
  expect(calls.map(([cmd]) => cmd)).not.toContain('node_unlock');
  expect(calls.map(([cmd]) => cmd)).not.toContain('node_unlock_remember');
  buttonNamed(mount, mobile ? 'Use fingerprint or face' : 'Use Touch ID')!.click();
  await vi.waitFor(() => expect(mount.querySelector('[data-remember-saved]')).not.toBeNull());
  const remembered = calls.filter(([cmd]) => cmd === 'node_unlock_remember').map(([, args]) => args);
  expect(remembered).toEqual([{ remember: true }]);
  expect(JSON.stringify(remembered)).not.toContain('correct horse');
});

/** A locked box whose host offers to remember after every typed unlock, as the real host does. `touchId`: what a biometric unlock comes to. */
const lockedBox = (touchId: (box: { tries: number }) => Promise<void>) => {
  const box = { locked: true, tries: 5 };
  const calls: string[] = [];
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string) => {
    calls.push(cmd);
    if (cmd === 'node_status') return Promise.resolve({ ready: !box.locked, node_id: 'ab'.repeat(32), error: null, locked: box.locked, typed_unlock_supported: true, attempts_left: box.locked ? box.tries : null, remember_offer: !box.locked });
    if (cmd === 'pairing_status') return Promise.resolve({ state: 'paired', remote: true, scopes: ['read'], bootstrap: null });
    if (cmd === 'node_unlock') return touchId(box);
    if (cmd === 'node_unlock_password') { box.locked = false; return Promise.resolve(); }
    if (cmd === 'node_unlock_remember') return Promise.resolve();
    return Promise.reject('unavailable');
  }});
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <App />, mount);
  const typedUnlock = async () => {
    typePassword(mount, 'correct horse');
    buttonNamed(mount, 'Unlock with password')!.click();
    await vi.waitFor(() => expect(mount.querySelector('[data-node-locked]')).toBeNull());
  };
  return { mount, calls, typedUnlock };
};

it.each(['Android', 'Mac'])('on %s, a device that already holds the password is not asked after a typed unlock: a no there would leave it saved', async (platform) => {
  rememberedDevice();
  const mobile = platform === 'Android';
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(mobile ? 'Mozilla/5.0 (Linux; Android 15)' : 'Mozilla/5.0 (Macintosh)');
  const { mount, calls, typedUnlock } = lockedBox(async () => {});
  await vi.waitFor(() => expect(buttonNamed(mount, mobile ? 'Unlock with fingerprint or face' : 'Unlock with Touch ID')).toBeDefined());
  buttonNamed(mount, 'Type your box password instead')!.click();
  await typedUnlock();
  expect(mount.querySelector('[data-remember-unlock]')).toBeNull();
  expect(calls).not.toContain('node_unlock_remember');
  expect(localStorage.getItem(REMEMBERED)).toBe('1');
});

it('a Touch ID the person cancelled is no word about the saved password: still not asked after the typed unlock', async () => {
  rememberedDevice();
  const { mount, typedUnlock } = lockedBox(() => Promise.reject('Touch ID was cancelled.'));
  await vi.waitFor(() => expect(buttonNamed(mount, 'Unlock with Touch ID')).toBeDefined());
  buttonNamed(mount, 'Unlock with Touch ID')!.click();
  await vi.waitFor(() => expect(mount.querySelector('#node-unlock-password')).not.toBeNull());
  expect(localStorage.getItem(REMEMBERED)).toBe('1');
  await typedUnlock();
  expect(mount.querySelector('[data-remember-unlock]')).toBeNull();
});

it('a saved password the box counted a try against no longer counts as remembered, and the typed unlock asks again', async () => {
  rememberedDevice();
  const { mount, typedUnlock } = lockedBox((box) => { box.tries--; return Promise.reject('Your box refused the unlock.'); });
  await vi.waitFor(() => expect(buttonNamed(mount, 'Unlock with Touch ID')).toBeDefined());
  buttonNamed(mount, 'Unlock with Touch ID')!.click();
  await vi.waitFor(() => expect(mount.querySelector('#node-unlock-password')).not.toBeNull());
  expect(localStorage.getItem(REMEMBERED)).toBeNull();
  expect(mount.querySelector('[data-unlock-saved-path]')).not.toBeNull();
  await typedUnlock();
  expect(buttonNamed(mount, 'Use Touch ID')).toBeDefined();
});

it.each(['saved', 'cancelled'])('keeps Remember mounted across a status poll while a save is pending and then %s', async (outcome) => {
  let hostOffer = true;
  let tick: (() => void) | undefined;
  vi.spyOn(window, 'setInterval').mockImplementation((handler) => {
    tick = handler as () => void;
    return 1 as unknown as ReturnType<typeof setInterval>;
  });
  let finishSave!: () => void;
  const save = new Promise<void>((resolve, reject) => {
    finishSave = () => {
      if (outcome === 'saved') resolve();
      else { hostOffer = true; reject('Touch ID was cancelled.'); }
    };
  });
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string) => {
    if (cmd === 'node_status') return Promise.resolve({ ready: true, node_id: 'ab'.repeat(32), error: null, remember_offer: hostOffer });
    if (cmd === 'pairing_status') return Promise.resolve({ state: 'paired', remote: true, scopes: ['read'], bootstrap: null });
    if (cmd === 'node_unlock_remember') { hostOffer = false; return save; }
    return Promise.reject('unavailable');
  }});
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <App />, mount);
  await vi.waitFor(() => expect(buttonNamed(mount, 'Use Touch ID')).toBeDefined());
  const dialog = mount.querySelector('[data-remember-unlock]');
  buttonNamed(mount, 'Use Touch ID')!.click();
  tick!();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(mount.querySelector('[data-remember-unlock]')).toBe(dialog);
  finishSave();
  await vi.waitFor(() => expect(mount.textContent).toContain(outcome === 'saved' ? 'Saved on this Mac' : 'Touch ID was cancelled.'));
  tick!();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(mount.querySelector('[data-remember-unlock]')).toBe(dialog);
  if (outcome === 'saved') {
    buttonNamed(mount, 'Close')!.click();
    expect(mount.querySelector('[data-remember-unlock]')).toBeNull();
  }
});

it('dismisses an idle Remember offer when the host expires it', async () => {
  let hostOffer = true;
  let tick: (() => void) | undefined;
  vi.spyOn(window, 'setInterval').mockImplementation((handler) => { tick = handler as () => void; return 1 as unknown as ReturnType<typeof setInterval>; });
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (cmd: string) => {
    if (cmd === 'node_status') return Promise.resolve({ ready: true, node_id: 'ab'.repeat(32), error: null, remember_offer: hostOffer });
    if (cmd === 'pairing_status') return Promise.resolve({ state: 'paired', remote: true, scopes: ['read'], bootstrap: null });
    return Promise.reject('unavailable');
  }});
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <App />, mount);
  await vi.waitFor(() => expect(mount.querySelector('[data-remember-unlock]')).not.toBeNull());
  hostOffer = false;
  tick!();
  await vi.waitFor(() => expect(mount.querySelector('[data-remember-unlock]')).toBeNull());
});


it('offers typed unlock on a capable Mac, clears a wrong password and shows the reported budget', async () => {
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <LockedNode typedUnlockSupported state="no-password" attemptsLeft={17}
    onUnlock={async () => {}} onUnlockWithPassword={async () => { throw 'Unlock failed.'; }} />, mount);
  const input = typePassword(mount, 'wrong password');
  buttonNamed(mount, 'Unlock with password')!.click();
  await vi.waitFor(() => expect(mount.querySelector('[role="alert"]')?.textContent).toContain('Unlock failed'));
  expect(input.value).toBe('');
  expect(mount.textContent).toContain('17 attempts left');
  expect(mount.textContent).toContain('only in memory');
  expect(mount.textContent).not.toContain('phone');
});

it('can cancel a password form that was opened by choice, and the field is empty when it opens again', async () => {
  rememberedDevice();
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <LockedNode typedUnlockSupported state="ready" onUnlock={async () => {}} onUnlockWithPassword={async () => {}} />, mount);
  buttonNamed(mount, 'Type your box password instead')!.click();
  typePassword(mount, 'clear on cancel');
  buttonNamed(mount, 'Cancel')!.click();
  expect(mount.querySelector('input[type="password"]')).toBeNull();
  buttonNamed(mount, 'Type your box password instead')!.click();
  expect(mount.querySelector<HTMLInputElement>('input')!.value).toBe('');
});

it('where typing is the way in, Cancel shows once something is typed and clears it', () => {
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <LockedNode typedUnlockSupported state="no-password" onUnlock={async () => {}} onUnlockWithPassword={async () => {}} />, mount);
  expect(mount.querySelector('#node-unlock-password')).not.toBeNull();
  // An untouched form has no button that does nothing.
  expect(buttonNamed(mount, 'Cancel')).toBeUndefined();
  typePassword(mount, 'clear on cancel');
  buttonNamed(mount, 'Cancel')!.click();
  expect(mount.querySelector('input[type="password"]')).toBeNull();
  buttonNamed(mount, 'Type your box password instead')!.click();
  expect(mount.querySelector<HTMLInputElement>('input')!.value).toBe('');
});

it('opens the Mac password form after a missing or invalidated Keychain item', async () => {
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <LockedNode typedUnlockSupported state="ready" onUnlock={async () => { throw 'Keychain access was cancelled or unavailable (-25300).'; }} onUnlockWithPassword={async () => {}} />, mount);
  buttonNamed(mount, 'Unlock with Touch ID')!.click();
  await vi.waitFor(() => expect(mount.querySelector('#node-unlock-password')).not.toBeNull());
  expect(mount.textContent).not.toContain('attempts left');
});

it('explains enrollment before unlock without offering a password bypass', () => {
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <LockedNode typedUnlockSupported state="not-enrolled" onUnlock={async () => {}} onUnlockWithPassword={async () => {}} />, mount);
  expect(mount.textContent).toContain('This Mac is not an approved owner device yet');
  expect(mount.textContent).toContain('Open BitSov on a device that is already approved as an owner');
  expect(mount.textContent).toContain('ask whoever set up the box to unlock it');
  expect(mount.querySelector('summary')?.textContent).toBe('What does this mean?');
  // One thing to do; what comes after waits behind the row, and no button that cannot be pressed.
  expect(mount.querySelector('h2')?.textContent).toBe('This Mac is not an approved owner device yet.');
  expect(mount.querySelector<HTMLDetailsElement>('[data-not-owner-why]')?.open).toBe(false);
  expect(mount.querySelector('[data-not-owner-why]')?.textContent).toContain('Set up Touch ID approvals');
  expect(mount.querySelector('[data-node-locked] button:not(.link)')).toBeNull();
  expect(buttonNamed(mount, 'Unlock with Touch ID')).toBeUndefined();
  expect(mount.querySelector('input')).toBeNull();
});

it('shows the pending fingerprint, both finish paths, and Cancel', async () => {
  const cancel = vi.fn(async () => {});
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <LockedNode state="pending-approval" pending={{ fingerprint: 'AB-CD', owner_action: 'konsensus device approve --op ab12' }} onCancel={cancel} onUnlock={async () => {}} />, mount);
  expect(mount.textContent).toContain('AB-CD');
  expect(mount.textContent).toContain('At the box');
  expect(mount.textContent).toContain('Ask whoever set up the box to help approve this device');
  expect(mount.textContent).not.toContain('konsensus ');
  expect(mount.textContent).toContain('From another owner device');
  expect(mount.textContent).toContain('unlocked');
  buttonNamed(mount, 'Cancel')!.click();
  await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
});

it('offers Remember on this Mac only as an explicit choice', async () => {
  const choices: boolean[] = [];
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <RememberUnlock onChoose={async choice => { choices.push(choice); }} onDone={() => {}} />, mount);
  expect(choices).toEqual([]);
  expect(mount.textContent).not.toContain('phone');
  buttonNamed(mount, 'Use Touch ID')!.click();
  await vi.waitFor(() => expect(choices).toEqual([true]));
  expect(mount.querySelector('[data-remember-saved]')?.textContent).toContain('Saved on this Mac');
});

it('defaults to the typed password until a password is remembered on this device', () => {
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <LockedNode typedUnlockSupported state="ready" onUnlock={async () => {}} onUnlockWithPassword={async () => {}} />, mount);
  // The form is open and is the primary path; Touch ID is only a secondary link.
  expect(mount.querySelector('#node-unlock-password')).not.toBeNull();
  expect(buttonNamed(mount, 'Unlock with password')?.className).toContain('primary');
  const saved = mount.querySelector('[data-unlock-saved-path]')!;
  expect(saved.textContent).toContain('Password saved on this Mac?');
  expect(saved.querySelector('button')?.className).toBe('link');
  expect([...mount.querySelectorAll('button')].filter((b) => b.textContent === 'Unlock with Touch ID')).toHaveLength(1);
});

it('keeps Touch ID first only on a device with a remembered password', () => {
  rememberedDevice();
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <LockedNode typedUnlockSupported state="ready" onUnlock={async () => {}} onUnlockWithPassword={async () => {}} />, mount);
  expect(mount.querySelector('#node-unlock-password')).toBeNull();
  expect(mount.querySelector('[data-unlock-saved-path]')).toBeNull();
  expect(buttonNamed(mount, 'Unlock with Touch ID')).toBeDefined();
});

it('learns: Remember or a working Touch ID unlock marks the device, no-password clears it', async () => {
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <RememberUnlock onChoose={async () => {}} onDone={() => {}} />, mount);
  buttonNamed(mount, 'Use Touch ID')!.click();
  await vi.waitFor(() => expect(localStorage.getItem(REMEMBERED)).toBe('1'));
  dispose?.(); mount.remove();

  const locked = document.createElement('div'); document.body.appendChild(locked);
  dispose = render(() => <LockedNode typedUnlockSupported state="no-password" onUnlock={async () => {}} onUnlockWithPassword={async () => {}} />, locked);
  expect(localStorage.getItem(REMEMBERED)).toBeNull();
  dispose?.(); locked.remove();

  const again = document.createElement('div'); document.body.appendChild(again);
  dispose = render(() => <LockedNode typedUnlockSupported state="ready" onUnlock={async () => {}} onUnlockWithPassword={async () => {}} />, again);
  again.querySelector<HTMLButtonElement>('[data-unlock-saved-path] button')!.click();
  await vi.waitFor(() => expect(localStorage.getItem(REMEMBERED)).toBe('1'));
});

it('an older host without typed unlock keeps the single Touch ID button', () => {
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <LockedNode onUnlock={async () => {}} />, mount);
  expect(buttonNamed(mount, 'Unlock with Touch ID')).toBeDefined();
  expect(mount.querySelector('[data-unlock-saved-path]')).toBeNull();
});

it('on an iPhone, remembering says this iPhone and Face ID, never this Mac', async () => {
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <RememberUnlock platform="ios" onChoose={async () => {}} onDone={() => {}} />, mount);
  expect(mount.textContent).toContain('Use Face ID next time?');
  expect(mount.textContent).not.toMatch(/this Mac|Keychain/);
  buttonNamed(mount, 'Use Face ID')!.click();
  await vi.waitFor(() => expect(mount.querySelector('[data-remember-saved]')?.textContent).toBe('Saved on this iPhone. Next time, unlock with Face ID.'));
});

it('a locked node on an iPhone unlocks with Face ID', () => {
  rememberedDevice();
  const mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <LockedNode platform="ios" onUnlock={async () => {}} />, mount);
  expect(buttonNamed(mount, 'Unlock with Face ID')).toBeDefined();
  expect(mount.textContent).not.toContain('Touch ID is available');
});
