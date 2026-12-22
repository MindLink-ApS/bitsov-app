import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import { LocalOwnerCeremony, type OwnerApi } from '../src/onboarding/LocalOwnerCeremony';
import { onboardingEn as enCopy, onboardingDa as daCopy } from '../src/onboarding/onboardingCopy';
const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
const pending = () => ({ ceremony_id: 'c'.repeat(32), node_id: 'a'.repeat(64), mnemonic: phrase, backup_check: [0, 4, 9], expires_at: 9999999999 });
let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.innerHTML = ''; });
const tick = async () => { await new Promise(r => setTimeout(r, 0)); };
const type = (values: string[]) => document.querySelectorAll<HTMLInputElement>('[data-backup-word]').forEach((input, i) => { input.value = values[i]; input.dispatchEvent(new Event('input', { bubbles: true })); });
const typed = () => [...document.querySelectorAll<HTMLInputElement>('[data-backup-word]')].map(i => i.value);
const click = async (text: string) => {
  // The three words are asked for before the confirm goes on; a test that is not about them types any.
  if (text.startsWith('Confirm')) type(typed().map(word => word || 'abandon'));
  [...document.querySelectorAll('button')].find(b => b.textContent === text)!.click(); await tick(); };
function mount(overrides: Partial<OwnerApi> = {}, props: { start?: 'create' | 'restore' | null; touchId?: boolean; keychainProtected?: boolean; onStartUsed?: () => void } = {}) {
  const api: OwnerApi = { create: vi.fn(async () => pending()), cancel: vi.fn(async () => {}), finalize: vi.fn(async () => {}), reconcile: vi.fn(async () => {}), restore: vi.fn(async () => {}), ...overrides };
  dispose = render(() => <LocalOwnerCeremony api={api} onComplete={() => {}} {...props} />, document.body);
  return api;
}
it('shows once, removes phrase before asking for three words and clears inputs on submit', async () => {
  let submitted: string[] = [];
  const api = mount({ finalize: vi.fn(async words => { submitted = [...words]; }) });
  await click('Create identity');
  expect(document.body.textContent).toContain('abandon');
  // At backup, before the words are written down: what the phrase brings back, and what waits for channels.
  expect(document.querySelector('[data-phrase-brings-back]')?.textContent).toBe('Your phrase brings back your account and your wallet. Money in open payment channels comes back only after the other side closes each channel. That can take days or longer.');
  await click('I wrote it down');
  expect(document.body.textContent).not.toContain('abandon');
  expect([...document.querySelectorAll('label')].map(l => l.textContent)).toEqual(['Word 1', 'Word 5', 'Word 10']);
  const inputs = [...document.querySelectorAll('input')];
  ['abandon', 'above', 'abuse'].forEach((w, i) => { inputs[i].value = w; inputs[i].dispatchEvent(new Event('input', { bubbles: true })); });
  await click('Confirm with Touch ID');
  expect(submitted).toEqual(['abandon', 'above', 'abuse']);
  expect(document.querySelectorAll('input').length).toBe(0);
});
it('clears phrase on failed cancel but does not claim cancellation', async () => {
  mount({ cancel: vi.fn(async () => { throw 'Cancellation unconfirmed'; }) });
  await click('Create identity'); await click('Cancel setup');
  expect(document.body.textContent).not.toContain('abandon');
  expect(document.body.textContent).toContain('Cancellation unconfirmed');
  expect(document.body.textContent).not.toContain('Setup cancelled');
});
it('a lost finalize is reconciled explicitly, never automatically retried', async () => {
  const api = mount({ finalize: vi.fn(async () => { throw 'Outcome unknown; check the node'; }) });
  await click('Create identity'); await click('I wrote it down');
  await click('Confirm with Touch ID');
  expect(api.finalize).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain('Outcome unknown');
  await click('Check your box and continue');
  expect(api.reconcile).toHaveBeenCalledTimes(1);
  expect(api.finalize).toHaveBeenCalledTimes(1);
});
it('clears the phrase on expiry and on unmount, including a late create response', async () => {
  const api = mount({ create: vi.fn(async () => ({ ...pending(), expires_at: Date.now() / 1000 + 0.05 })) });
  await click('Create identity');
  expect(document.body.textContent).toContain('abandon');
  await new Promise(r => setTimeout(r, 70));
  expect(document.body.textContent).not.toContain('abandon');
  expect(document.body.textContent).toContain('Setup time expired');
  expect(api.finalize).not.toHaveBeenCalled();
  dispose!();
  let resolve!: (value: ReturnType<typeof pending>) => void;
  const late = mount({ create: vi.fn(() => new Promise<ReturnType<typeof pending>>(r => { resolve = r; })) });
  await click('Create identity'); dispose!();
  const response = pending(); resolve(response); await tick();
  expect(response.mnemonic).toBe('');
  expect(late.cancel).toHaveBeenCalledWith('c'.repeat(32));
});
it('a refused restore clears the typed phrase, creates nothing and can go back', async () => {
  const api = mount({ restore: vi.fn(async () => { throw 'The recovery phrase was not accepted. Check that it has all 12 or 24 words, spelled right and in order. Nothing was restored.'; }) });
  (document.querySelector('[data-owner-restore-open]') as HTMLButtonElement).click(); await tick();
  const input = document.querySelector<HTMLInputElement>('input[type=password]')!;
  input.value = phrase; input.dispatchEvent(new Event('input', { bubbles: true }));
  (document.querySelector('[data-owner-restore-submit]') as HTMLButtonElement).click(); await tick(); await tick();
  expect(api.restore).toHaveBeenCalledWith(phrase);
  expect(api.create).not.toHaveBeenCalled();
  expect(document.querySelector<HTMLInputElement>('input[type=password]')!.value).toBe('');
  expect(document.body.textContent).toContain('Nothing was restored');
  expect(document.body.textContent).not.toContain('abandon');
  await click('Cancel');
  expect(document.querySelector('input')).toBeNull();
  expect([...document.querySelectorAll('button')].some(b => b.textContent === 'Create identity')).toBe(true);
});
// UX-RT 193/206 (D7 words): the phrase step names no "identity". It says, truly, that
// nothing is saved before the words are confirmed on the next step: the pending
// identity lives only in the node's memory until finalize (bootstrap.rs create_pending).
it('the phrase step says nothing is saved until the words are confirmed, and its line never says "identity"', async () => {
  mount();
  await click('Create identity');
  expect(document.body.textContent).toContain('abandon');
  expect(document.body.textContent).toContain('Nothing is saved until you confirm the words on the next step.');
  // Product ruling: what the phrase brings back is said once, by obPhraseBringsBack (with the channel
  // caveat). The step has no "identity", and no password the person never chose.
  expect(document.body.textContent).not.toMatch(/password|Keychain protects/i);
  expect(document.body.textContent).not.toContain('Your recovery phrase brings back');
  expect(document.body.textContent).not.toMatch(/\bidentity\b|identitet/i);
  for (const k of ['obRecoveryControlsIdentity', 'obRecoveryControlsIdentityNoTouchId'] as const) {
    expect(enCopy[k].startsWith('Keep your recovery phrase safe.')).toBe(true);
    expect(daCopy[k].startsWith('Pas godt på din sætning.')).toBe(true);
    expect(enCopy[k] + daCopy[k]).not.toMatch(/identit|password|adgangskode|\u2014/i);
  }
  expect(daCopy.obRecoveryShownOnce).toBe('Skriv ordene på papir med deres numre. De vises kun denne ene gang. Intet gemmes, før du har bekræftet ordene på næste trin. Tag ikke et skærmbillede.');
  expect(enCopy.obRecoveryShownOnce + daCopy.obRecoveryShownOnce).not.toMatch(/identit|\u2014/i);
});
it('start="create" with Touch ID creates once on mount and shows the recovery phrase', async () => {
  const api = mount({}, { start: 'create', touchId: true });
  await tick();
  expect(api.create).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain('abandon');
  expect([...document.querySelectorAll('button')].some(b => b.textContent === 'Create identity')).toBe(false);
});
it('start="create" without Touch ID does not auto-create and stays on the start screen', async () => {
  const api = mount({}, { start: 'create', touchId: false });
  await tick();
  expect(api.create).not.toHaveBeenCalled();
  expect(document.querySelector('[data-owner-no-touch-id]')).not.toBeNull();
  expect([...document.querySelectorAll('button')].some(b => b.textContent === 'Create identity')).toBe(true);
});
it('start="restore" opens the restore form directly and never creates', async () => {
  const api = mount({}, { start: 'restore', touchId: true });
  await tick();
  expect(api.create).not.toHaveBeenCalled();
  expect(document.querySelector('input[type=password]')).not.toBeNull();
  expect(document.querySelector('[data-owner-restore-submit]')).not.toBeNull();
  expect(document.querySelector('[data-phrase-brings-back]')?.textContent).toBe('Your phrase brings back your account and your wallet. Money in open payment channels comes back only after the other side closes each channel. That can take days or longer.');
});
it('after Cancel setup from an auto-created phrase, create is not called again until Create identity is pressed', async () => {
  const api = mount({}, { start: 'create', touchId: true });
  await tick();
  expect(api.create).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain('abandon');
  await click('Cancel setup');
  expect(api.cancel).toHaveBeenCalledWith('c'.repeat(32));
  expect(document.body.textContent).not.toContain('abandon');
  expect(document.body.textContent).toContain('Setup cancelled');
  await tick();
  expect(api.create).toHaveBeenCalledTimes(1);
  await click('Create identity');
  expect(api.create).toHaveBeenCalledTimes(2);
  expect(document.body.textContent).toContain('abandon');
});
it('unmounting during auto-create cancels the ceremony and clears the late phrase', async () => {
  let resolve!: (value: ReturnType<typeof pending>) => void;
  const api = mount({ create: vi.fn(() => new Promise<ReturnType<typeof pending>>(r => { resolve = r; })) }, { start: 'create', touchId: true });
  expect(api.create).toHaveBeenCalledTimes(1);
  dispose!();
  const response = pending(); resolve(response); await tick();
  expect(response.mnemonic).toBe('');
  expect(api.cancel).toHaveBeenCalledWith('c'.repeat(32));
});
it('an error during auto-create stays on the start screen without retrying automatically', async () => {
  const api = mount({ create: vi.fn(async () => { throw 'Node busy'; }) }, { start: 'create', touchId: true });
  await tick();
  expect(api.create).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain('Node busy');
  expect([...document.querySelectorAll('button')].some(b => b.textContent === 'Create identity')).toBe(true);
});
it('calls onStartUsed once for create (with or without Touch ID) and restore, and never for null or undefined', async () => {
  const cases: Array<{ props: { start?: 'create' | 'restore' | null; touchId?: boolean }; calls: number }> = [
    { props: { start: 'create', touchId: true }, calls: 1 },
    { props: { start: 'create', touchId: false }, calls: 1 },
    { props: { start: 'restore', touchId: true }, calls: 1 },
    { props: { start: null, touchId: true }, calls: 0 },
    { props: { start: undefined, touchId: true }, calls: 0 },
    { props: { touchId: true }, calls: 0 },
  ];
  for (const { props, calls } of cases) {
    const onStartUsed = vi.fn();
    mount({}, { ...props, onStartUsed });
    await tick();
    expect(onStartUsed).toHaveBeenCalledTimes(calls);
    dispose?.();
    dispose = undefined;
    document.body.innerHTML = '';
  }
});
it('shows the time left on the phrase and word-check steps, capped at 30 minutes, and hides it once the step is over', async () => {
  const timeLeft = () => document.querySelector('[data-setup-time-left]')?.textContent ?? null;
  mount();
  expect(timeLeft()).toBeNull();
  await click('Create identity');
  expect(timeLeft()).toBe('You have 30 minutes to finish this step.');
  expect(document.querySelector('[data-setup-time-left]')!.getAttribute('role')).toBe('timer');
  await click('I wrote it down');
  expect(timeLeft()).toBe('You have 30 minutes to finish this step.');
  await click('Confirm with Touch ID');
  expect(timeLeft()).toBeNull();
});
it('counts down from the host deadline and says when less than a minute is left', async () => {
  mount({ create: vi.fn(async () => ({ ...pending(), expires_at: Date.now() / 1000 + 90 })) });
  await click('Create identity');
  expect(document.querySelector('[data-setup-time-left]')?.textContent).toBe('You have 2 minutes to finish this step.');
  dispose?.(); document.body.innerHTML = '';
  mount({ create: vi.fn(async () => ({ ...pending(), expires_at: Date.now() / 1000 + 30 })) });
  await click('Create identity');
  expect(document.querySelector('[data-setup-time-left]')?.textContent).toBe('Less than a minute left to finish this step.');
});
it('cancelling removes the time left', async () => {
  mount();
  await click('Create identity'); await click('Cancel setup');
  expect(document.querySelector('[data-setup-time-left]')).toBeNull();
});
it('never shows more than the 30-minute limit, even when the clock moves between samples', async () => {
  let t0 = 1_000_000_000_000;
  const now = vi.spyOn(Date, 'now').mockImplementation(() => (t0 += 7));
  try {
    mount({ create: vi.fn(async () => ({ ...pending(), expires_at: Date.now() / 1000 + 3600 })) });
    await click('Create identity');
    expect(document.querySelector('[data-setup-time-left]')?.textContent).toBe('You have 30 minutes to finish this step.');
  } finally { now.mockRestore(); }
});

it('says it is an unsigned development build only when the private Keychain is not there', () => {
  const note = 'Development preview: an unsigned app has weaker Keychain protection.';
  mount();
  expect(document.querySelector('[data-owner-unsigned-note]')?.textContent).toBe(note);
  dispose!(); document.body.innerHTML = '';
  mount({}, { keychainProtected: false });
  expect(document.body.textContent).toContain(note);
  dispose!(); document.body.innerHTML = '';
  mount({}, { keychainProtected: true });
  expect(document.querySelector('[data-owner-unsigned-note]')).toBeNull();
  expect(document.body.textContent).not.toContain('unsigned');
});

it('while the confirmed words are being saved, it says the box is being set up, never "not confirmed"', async () => {
  let finish!: () => void;
  mount({ finalize: vi.fn(() => new Promise<void>(r => { finish = r; })) });
  await click('Create identity'); await click('I wrote it down');
  await click('Confirm with Touch ID');
  expect(document.querySelector('[data-owner-finishing]')?.textContent).toBe(enCopy.obLocalSetupFinishing);
  expect(document.querySelector('[data-owner-finishing]')?.getAttribute('role')).toBe('status');
  expect(document.body.textContent).not.toContain(enCopy.obLocalSetupUncertain);
  expect([...document.querySelectorAll('button')].some(b => b.textContent === 'Check your box and continue')).toBe(false);
  finish(); await tick();
  expect(document.querySelector('[data-owner-finishing]')).toBeNull();
});
it('a finalize that fails still ends on "not confirmed" with the check button', async () => {
  mount({ finalize: vi.fn(async () => { throw 'Outcome unknown; check the node'; }) });
  await click('Create identity'); await click('I wrote it down');
  await click('Confirm with Touch ID');
  expect(document.querySelector('[data-owner-finishing]')).toBeNull();
  expect(document.body.textContent).toContain(enCopy.obLocalSetupUncertain);
  expect(daCopy.obLocalSetupFinishing).toBe('Din boks bliver sat op. Det kan tage op til tre minutter. Hold BitSov åben.');
});

it('a long wait for the box: a spinner, words that change at 20 s and 70 s, and no counter', async () => {
  vi.useFakeTimers();
  try {
    const { createSignal } = await import('solid-js');
    const [committed, setCommitted] = createSignal(false);
    const api: OwnerApi = { create: vi.fn(async () => pending()), cancel: vi.fn(async () => {}), finalize: vi.fn(() => new Promise<void>(() => {})), reconcile: vi.fn(async () => {}), restore: vi.fn(async () => {}) };
    dispose = render(() => <LocalOwnerCeremony api={api} onComplete={() => {}} boxCommitted={committed()} />, document.body);
    const step = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); };
    const press = async (text: string) => { [...document.querySelectorAll('button')].find(b => b.textContent === text)!.click(); await step(0); };
    await press('Create identity'); await press('I wrote it down');
    type(['abandon', 'above', 'abuse']);
    await press('Confirm with Touch ID');
    const line = () => document.querySelector('[data-owner-finishing]')?.textContent;
    expect(line()).toBe(enCopy.obLocalSetupFinishing);
    await step(1_000);
    expect(document.querySelector('[data-owner-waiting] [data-delayed-spinner], [data-owner-waiting] .spinner')).not.toBeNull();
    await step(18_500);
    expect(line()).toBe(enCopy.obLocalSetupFinishing);
    await step(1_000);
    expect(line()).toBe(enCopy.obLocalSetupLonger);
    await step(55_000);
    // Not known to be set up: never said so.
    expect(line()).toBe(enCopy.obLocalSetupLonger);
    setCommitted(true); await step(0);
    expect(line()).toBe(enCopy.obLocalSetupNoChain);
    expect(document.querySelector('[data-owner-waiting]')?.textContent).not.toMatch(/\d/);
    expect(document.body.textContent).not.toContain(enCopy.obLocalSetupUncertain);
  } finally { vi.useRealTimers(); }
});
it('the setup limit running out while the box is being set up does not say to make new words', async () => {
  let finish!: (e: unknown) => void;
  const api = mount({ create: vi.fn(async () => ({ ...pending(), expires_at: Date.now() / 1000 + 0.05 })), finalize: vi.fn(() => new Promise<void>((_, no) => { finish = no; })) });
  await click('Create identity'); await click('I wrote it down');
  type(['abandon', 'above', 'abuse']);
  await click('Confirm with Touch ID');
  expect(api.finalize).toHaveBeenCalledTimes(1);
  await new Promise(r => setTimeout(r, 80));
  expect(document.body.textContent).not.toContain('Setup time expired');
  expect(document.querySelector('[data-owner-finishing]')?.textContent).toBe(enCopy.obLocalSetupFinishing);
  finish('Outcome unknown'); await tick();
  expect(document.body.textContent).not.toContain('Setup time expired');
});
it('"not confirmed" never tells anybody to make a new phrase; only the expired setup does', () => {
  for (const copy of [enCopy, daCopy]) {
    expect(copy.obLocalSetupUncertain).not.toMatch(/new phrase|ny sætning|new recovery|ny gendannelses/i);
  }
  expect(enCopy.obLocalSetupUncertain).toBe('Setup is not confirmed yet. Press “Check your box and continue”. Cancel only if that keeps failing.');
  expect(daCopy.obLocalSetupUncertain).toBe('Opsætningen er ikke bekræftet endnu. Tryk på »Tjek din boks, og fortsæt«. Annuller først, hvis det bliver ved.');
  expect(daCopy.obLocalSetupLonger).toBe('Det tager lidt længere end normalt. Det er ikke gået galt; BitSov venter stadig.');
  expect(daCopy.obLocalSetupNoChain).toBe('Din boks er sat op, men får ikke fat i Bitcoin-nettet endnu. Tjek, at computeren er på nettet. Du behøver ikke gøre noget; den prøver igen af sig selv.');
});
const alerts = () => [...document.querySelectorAll('[role=alert]')].map(e => e.textContent);
it('numbers the words, and asks for them by the same numbers', async () => {
  mount();
  await click('Create identity');
  expect([...document.querySelectorAll('.recovery-phrase li')].map(li => li.textContent)).toEqual(phrase.split(' ').map((word, i) => `${i + 1}. ${word}`));
  await click('I wrote it down');
  expect(document.querySelector('.recovery-phrase')).toBeNull();
});
it('a missing word is named by its number, and nothing is sent', async () => {
  const api = mount();
  await click('Create identity'); await click('I wrote it down');
  type(['abandon', ' ', '']);
  document.querySelector<HTMLButtonElement>('[data-backup-confirm]')!.click(); await tick();
  expect(alerts()).toEqual(['Word 5 is missing.', 'Word 10 is missing.']);
  expect(api.finalize).not.toHaveBeenCalled();
});
it.each([
  ['a misspelt word is named', 'backup_word_misspelt:0,2', ['Word 1 looks misspelled. Compare it with your paper.', 'Word 10 looks misspelled. Compare it with your paper.']],
  ['a real word that is not the one', 'Local owner setup refused (HTTP 400, backup_check_failed). No completion is confirmed. Check the node or cancel this attempt before starting again.', [enCopy.obWordsNotMatching]],
])('%s: said on the same page, and the words can be confirmed again', async (_name, refusal, said) => {
  let refuse = true;
  const failed = vi.fn(), complete = vi.fn();
  const api = mount({ finalize: vi.fn(async () => { if (refuse) { refuse = false; throw refusal; } }) }, { onFinishFailed: failed, onComplete: complete } as object);
  await click('Create identity'); await click('I wrote it down');
  type(['abandun', 'above', 'abuze']);
  await click('Confirm with Touch ID'); await tick();
  expect(alerts()).toEqual(said);
  expect(document.body.textContent).not.toMatch(/HTTP|backup_|not confirmed/);
  expect(typed()).toEqual(['abandun', 'above', 'abuze']);
  expect(failed).toHaveBeenCalledTimes(1);
  expect(api.create).toHaveBeenCalledTimes(1);
  type(['abandon', 'above', 'abuse']);
  await click('Confirm with Touch ID'); await tick();
  expect(api.finalize).toHaveBeenCalledTimes(2);
  expect(complete).toHaveBeenCalledTimes(1);
  expect(document.querySelectorAll('input')).toHaveLength(0);
});
it('a phrase the box no longer holds says so and starts again, with nothing left of it', async () => {
  mount({ finalize: vi.fn(async () => { throw 'Local owner setup refused (HTTP 410, ceremony_lost). No completion is confirmed. Check the node or cancel this attempt before starting again.'; }) });
  await click('Create identity'); await click('I wrote it down');
  await click('Confirm with Touch ID'); await tick();
  expect(alerts()).toEqual([enCopy.obPhraseGone]);
  expect(document.querySelector('[data-setup-time-left]')).toBeNull();
  expect([...document.querySelectorAll('button')].some(b => b.textContent === 'Create identity')).toBe(true);
});
it('tells the page when it needs all of it, and gives it back', async () => {
  const whole: boolean[] = [];
  mount({}, { onWholePage: (on: boolean) => { if (whole[whole.length - 1] !== on) whole.push(on); } } as object);
  expect(whole).toEqual([false]);
  await click('Create identity');
  expect(whole).toEqual([false, true]);
  await click('Cancel setup');
  expect(whole[whole.length - 1]).toBe(false);
  await click('Create identity');
  expect(whole[whole.length - 1]).toBe(true);
  dispose!();
  expect(whole[whole.length - 1]).toBe(false);
});
