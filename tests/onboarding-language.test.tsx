import { afterEach, expect, it } from 'vitest';
import { render } from 'solid-js/web';
import { setLanguagePref } from '../src/i18n';
import { PairSteps } from '../src/onboarding/PairSteps';
import { Onboarding } from '../src/onboarding/Onboarding';
import { INITIAL_PAIRING } from '../src/onboarding/pairing';
import { LockedNode } from '../src/onboarding/LockedNode';

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.replaceChildren(); setLanguagePref('system'); });
const mount = (view: () => ReturnType<typeof PairSteps>) => {
  const root = document.createElement('div');
  document.body.append(root);
  dispose = render(view, root);
  return root;
};
it('updates step labels and accessible names without remounting', () => {
  setLanguagePref('en');
  const root = mount(() => <PairSteps current={1} secondDevice />);
  expect(root.textContent).toContain('Prepare check words');
  setLanguagePref('da');
  expect(root.textContent).toContain('Gør kontrolordene klar');
  expect(root.querySelector('ol')?.getAttribute('aria-label')).toBe('Tilføjelse af en enhed');
  expect(root.querySelector('[aria-current="step"]')?.textContent).toContain('Gør kontrolordene klar');
  setLanguagePref('en');
  expect(root.textContent).toContain('Prepare check words');
});
it('updates onboarding status labels when the language changes', () => {
  setLanguagePref('en');
  const root = mount(() => <Onboarding status={() => ({ ready: false, node_id: null, error: null })}
    pairing={() => INITIAL_PAIRING} trustAck={() => false} onRetry={() => {}} />);
  expect(root.querySelector('[data-step="node"]')?.textContent).toContain('now');
  setLanguagePref('da');
  expect(root.querySelector('[data-step="node"] .step-label')?.textContent).toBe('Start din boks');
  expect(root.querySelector('[data-step="node"] .step-status')?.textContent).toBe('nu');
  expect(root.querySelector('h1')?.textContent).toBe('Hvor skal din boks køre?');
});
it('localizes local ticket validation while preserving host errors', async () => {
  setLanguagePref('da');
  const root = mount(() => <Onboarding formOnly selectedTarget="network"
    initialPairingLink="not-a-ticket" status={() => ({ ready: false, node_id: null, error: null })}
    pairing={() => INITIAL_PAIRING} trustAck={() => false} onRetry={() => {}} />);
  await Promise.resolve();
  expect(root.textContent).toContain('Brug et bitsov://pair/-parringslink fra din boks.');
  dispose?.();
  const message = 'Node rejected request {0}: device id å42';
  const locked = mount(() => <LockedNode onUnlock={async () => {}} hostError={message} />);
  expect(locked.querySelector('[role="alert"]')?.textContent).toBe(message);
});

it.each(['en', 'da'] as const)('shows honest, equal node choices in %s', lang => {
  setLanguagePref(lang);
  const root = mount(() => <Onboarding status={() => ({ ready: false, node_id: null, error: null })}
    pairing={() => INITIAL_PAIRING} trustAck={() => false} onRetry={() => {}} />);
  const local = root.querySelector('[data-target="local"]')!;
  const home = root.querySelector<HTMLButtonElement>('[data-target="network"]')!;
  expect(local.textContent).toContain(lang === 'en' ? 'Only this Mac can use it' : 'Kun denne Mac kan bruge den');
  expect(local.textContent).toContain(lang === 'en' ? 'A phone needs a box that stays on' : 'En telefon skal bruge en boks, der altid er tændt');
  expect(home.textContent).toContain(lang === 'en' ? 'A box at home' : 'En boks derhjemme');
  expect(home.closest('details.node-target-advanced')).not.toBeNull();
  expect(root.querySelector('.node-target-advanced > summary')!.textContent).toBe(lang === 'en' ? 'Advanced' : 'Avanceret');
  home.click();
  // Once chosen, the home box leaves Advanced and stands checked in the one location group.
  const chosen = root.querySelector('[data-target="network"]')!;
  expect(chosen.getAttribute('aria-checked')).toBe('true');
  expect(chosen.closest('details')).toBeNull();
  expect(root.querySelector('[data-remote-access]')).not.toBeNull();
});
it.each(['saved node', 'setup link'])('defaults to the home node for an existing %s', path => {
  const root = mount(() => <Onboarding status={() => ({ ready: false, node_id: null, error: null })}
    pairing={() => ({ ...INITIAL_PAIRING, remote: path === 'saved node' })}
    initialPairingLink={path === 'setup link' ? 'bitsov://pair/example' : undefined}
    trustAck={() => false} onRetry={() => {}} />);
  expect(root.querySelector('[data-target="network"]')!.getAttribute('aria-checked')).toBe('true');
  expect(root.querySelector('[data-remote-access]')).not.toBeNull();
});
