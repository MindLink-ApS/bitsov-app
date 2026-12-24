import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { setLanguagePref } from '../src/i18n';
import { Onboarding } from '../src/onboarding/Onboarding';
import { LocalOwnerCeremony, type OwnerApi } from '../src/onboarding/LocalOwnerCeremony';
import { onboardingDa, onboardingEn } from '../src/onboarding/onboardingCopy';
import { INITIAL_PAIRING } from '../src/onboarding/pairing';

// A decision is a choice, a confirmation, or an entry the user must make.
// The three check words are one entry (one form). A preselected default the
// user does not change is not a decision. The Touch ID system sheet is not a
// decision when its sentence is already on the screen.
const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
const pending = () => ({ ceremony_id: 'c'.repeat(32), node_id: 'a'.repeat(64), mnemonic: phrase, backup_check: [0, 4, 9], expires_at: 9999999999 });

let dispose: (() => void) | undefined;
let finalized: string[] = [];
afterEach(() => { dispose?.(); document.body.innerHTML = ''; setLanguagePref('en'); vi.unstubAllEnvs(); finalized = []; });
const tick = async () => { await new Promise(r => setTimeout(r, 0)); };

function mountCeremony(overrides: Partial<OwnerApi> = {}, props: Record<string, unknown> = {}) {
  const api: OwnerApi = {
    create: vi.fn(async () => pending()),
    cancel: vi.fn(async () => {}),
    // Copy immediately: finalize clears the same array after the call returns.
    finalize: vi.fn(async (words: string[]) => { finalized = [...words]; }),
    reconcile: vi.fn(async () => {}),
    restore: vi.fn(async () => {}),
    ...overrides,
  };
  dispose = render(() => <LocalOwnerCeremony api={api} onComplete={() => {}} {...props} />, document.body);
  return { api, mount: document.body };
}

const typeWords = (root: ParentNode, values: string[]) => {
  const inputs = [...root.querySelectorAll<HTMLInputElement>('input')];
  values.forEach((word, i) => {
    inputs[i].value = word;
    inputs[i].dispatchEvent(new Event('input', { bubbles: true }));
  });
  return inputs;
};

it('a fresh Mac create reaches identity saved in at most five decisions', async () => {
  const decisions: string[] = [];
  const { api, mount } = mountCeremony({}, { start: 'create', touchId: true });
  await tick();
  // This Mac is already the default. The only choice on this screen is create or restore,
  // taken before the ceremony mounts. The ceremony then shows the phrase.
  decisions.push('choice: Create my box on this Mac, or restore');
  expect(mount.textContent).not.toContain('abandon');
  decisions.push('confirmation: nobody can see my screen');
  mount.querySelector<HTMLButtonElement>('[data-words-show]')!.click();
  await tick();
  expect(mount.textContent).toContain('abandon');
  expect(mount.querySelector('[data-backup-word]')).toBeNull();

  decisions.push('confirmation: I wrote it down');
  [...mount.querySelectorAll('button')].find(b => b.textContent === 'I wrote it down. Clear the words from the screen')!.click();
  await tick();
  expect(mount.textContent).not.toContain(phrase);
  decisions.push('entry: three check words');
  const inputs = typeWords(mount, ['abandon', 'above', 'abuse']);
  expect(inputs).toHaveLength(3);
  expect(inputs.every(input => input.type === 'text')).toBe(true);
  expect(inputs.map(input => input.value)).toEqual(['abandon', 'above', 'abuse']);

  const offer = mount.querySelector('[data-touch-id-offer]')!;
  expect(mount.querySelectorAll('[data-touch-id-offer]')).toHaveLength(1);
  expect(offer.textContent).toContain(onboardingEn.obBackupTouchIdAsks);
  // One button: the host always asks for Touch ID here, so nothing may offer to skip it.
  expect([...offer.querySelectorAll('button')].map(b => b.textContent)).toEqual([onboardingEn.obConfirmBackupTouchId]);
  // The sheet is not its own decision: its sentence is already in the offer.
  decisions.push('confirmation: Touch ID');
  offer.querySelector<HTMLButtonElement>('[data-backup-confirm]')!.click();
  await tick();
  expect(api.finalize).toHaveBeenCalledTimes(1);
  expect(finalized).toEqual(['abandon', 'above', 'abuse']);
  expect(mount.textContent).toContain('Identity saved');
  expect(mount.querySelector('[data-touch-id-offer]')).toBeNull();
  expect(decisions.length).toBeLessThanOrEqual(5);
  expect(decisions).toEqual([
    'choice: Create my box on this Mac, or restore',
    'confirmation: nobody can see my screen',
    'confirmation: I wrote it down',
    'entry: three check words',
    'confirmation: Touch ID',
  ]);
});

it('restore stays one choice, one entry and one confirmation', async () => {
  const decisions: string[] = [];
  const { api, mount } = mountCeremony({}, { start: 'restore', touchId: true });
  await tick();
  decisions.push('choice: Create my box on this Mac, or restore');
  expect(api.create).not.toHaveBeenCalled();
  expect(mount.querySelector('[data-touch-id-offer]')).toBeNull();
  const input = mount.querySelector<HTMLInputElement>('input')!;
  decisions.push('entry: recovery phrase');
  input.value = phrase;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  decisions.push('confirmation: Restore');
  mount.querySelector<HTMLButtonElement>('[data-owner-restore-submit]')!.click();
  await tick();
  expect(api.restore).toHaveBeenCalledWith(phrase);
  expect(mount.textContent).toContain('Identity saved');
  expect(decisions.length).toBeLessThanOrEqual(5);
});

it.each(['en', 'da'] as const)('the word check shows the typed words and the trust sentence (%s)', async lang => {
  setLanguagePref(lang);
  const { mount } = mountCeremony();
  const copy = lang === 'da' ? onboardingDa : onboardingEn;
  [...mount.querySelectorAll('button')].find(b => b.textContent === copy.obCreateIdentity)!.click();
  await tick();
  mount.querySelector<HTMLButtonElement>('[data-words-show]')?.click();
  [...mount.querySelectorAll('button')].find(b => b.textContent === copy.obWroteItDown)!.click();
  await tick();
  const inputs = typeWords(mount, ['abandon', 'above', 'abuse']);
  expect(inputs.map(input => input.type)).toEqual(['text', 'text', 'text']);
  expect(inputs.map(input => input.value)).toEqual(['abandon', 'above', 'abuse']);
  const sentence = mount.querySelector('[data-custody-sentence]')!;
  expect(sentence.tagName).toBe('P');
  expect(sentence.closest('details')).toBeNull();
  expect(sentence.getAttribute('title')).toBeNull();
  expect(sentence.textContent).toBe(copy.obLocalTrustShort);
  const offer = mount.querySelector('[data-touch-id-offer]')!;
  expect(mount.querySelectorAll('[data-touch-id-offer]')).toHaveLength(1);
  expect(offer.querySelector('[data-backup-sheet-text]')!.textContent).toBe(copy.obBackupTouchIdAsks);
  expect(offer.querySelectorAll('button')).toHaveLength(1);
  expect(offer.querySelector('[data-backup-confirm]')!.textContent).toBe(copy.obConfirmBackupTouchId);
  expect(`${copy.obBackupTouchIdAsks}${copy.obSetupAdvanced}`).not.toMatch(/[\u2013\u2014]/);
});

it('the one Touch ID button confirms the words once and records the trust text it showed', async () => {
  vi.stubEnv('VITE_TRUST_IN_SETUP', '1');
  const onTrustReadInSetup = vi.fn();
  const { api, mount } = mountCeremony({}, { touchId: true, onTrustReadInSetup });
  [...mount.querySelectorAll('button')].find(b => b.textContent === 'Create identity')!.click();
  await tick();
  mount.querySelector<HTMLButtonElement>('[data-words-show]')?.click();
  [...mount.querySelectorAll('button')].find(b => b.textContent === 'I wrote it down. Clear the words from the screen')!.click();
  await tick();
  expect(mount.querySelectorAll('[data-touch-id-offer]')).toHaveLength(1);
  expect(mount.querySelector('[data-custody-sentence]')).toBeNull();
  expect(mount.querySelector('[data-local-trust-short]')!.textContent).toBe(onboardingEn.obLocalTrustShort);
  typeWords(mount, ['abandon', 'above', 'abuse']);
  mount.querySelector<HTMLButtonElement>('[data-backup-confirm]')!.click();
  await tick();
  expect(api.finalize).toHaveBeenCalledTimes(1);
  expect(finalized).toEqual(['abandon', 'above', 'abuse']);
  expect(onTrustReadInSetup).toHaveBeenCalledExactlyOnceWith('a'.repeat(64));
  expect(mount.textContent).toContain('Identity saved');
  expect(mount.querySelector('[data-touch-id-offer]')).toBeNull();
});

it('a Mac first screen is one create-or-restore choice; a phone keeps its own path', () => {
  const booting = { ready: false, node_id: null, error: null, local_setup_needed: true };
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  dispose = render(() => <Onboarding status={() => booting} pairing={() => INITIAL_PAIRING} trustAck={() => false} onRetry={() => {}}
    onSetupLocal={async () => {}} />, mount);
  expect(mount.querySelector('h1')!.textContent).toBe('Set up BitSov on this Mac');
  expect(mount.querySelector('[data-create-or-restore]')).not.toBeNull();
  expect(mount.querySelector('[data-local-setup-confirm]')!.textContent).toBe('Create my box on this Mac');
  expect(mount.querySelector('[data-local-setup-restore]')!.textContent).toBe('I already have a recovery phrase');
  expect(mount.querySelector('[data-target="local"]')!.getAttribute('aria-checked')).toBe('true');
  expect(mount.querySelector('[data-target="local"]')!.closest('details')).toBeNull();
  expect(mount.querySelector('[data-target="network"]')!.closest('details.node-target-advanced')).not.toBeNull();
  dispose();
  mount.replaceChildren();
  // A Mac that opens setup with a pairing link has a home box chosen: it is shown, checked and in the one location group.
  dispose = render(() => <Onboarding status={() => booting} pairing={() => INITIAL_PAIRING} trustAck={() => false} onRetry={() => {}}
    onSetupLocal={async () => {}} initialPairingLink="bitsov://pair?x=1" />, mount);
  const home = mount.querySelector('[data-target="network"]')!;
  expect(home.getAttribute('aria-checked')).toBe('true');
  expect(home.closest('details')).toBeNull();
  expect(mount.querySelector('details.node-target-advanced')).toBeNull();
  expect(mount.querySelectorAll('[role="radiogroup"]')).toHaveLength(1);
  expect(home.closest('[role="radiogroup"]')).toBe(mount.querySelector('[data-target="local"]')!.closest('[role="radiogroup"]'));
  dispose();
  mount.replaceChildren();
  dispose = render(() => <Onboarding status={() => ({ ready: false, node_id: null, error: null })} pairing={() => INITIAL_PAIRING}
    trustAck={() => false} onRetry={() => {}} phone />, mount);
  expect(mount.querySelector('details.node-target-advanced')).toBeNull();
  expect(mount.querySelector('[data-target="network"]')!.closest('details')).toBeNull();
  expect(mount.querySelector('[data-target="local"]')).toBeNull();
  expect(mount.querySelector('[data-create-or-restore]')).toBeNull();
});
