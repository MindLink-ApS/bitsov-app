import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { setLanguagePref } from '../src/i18n';
import { INITIAL_PAIRING } from '../src/onboarding/pairing';

let dispose: (() => void) | undefined;
let root: HTMLElement;
afterEach(() => { dispose?.(); root?.remove(); vi.unstubAllGlobals(); localStorage.clear(); setLanguagePref('en'); });

function show(refusal: string, remote = true, extra: Record<string, unknown> = {}) {
  const invoke = vi.fn(async (cmd: string) => {
    if (cmd === 'node_status') return { ready: false, node_id: null, error: null, network_refusal: refusal, ...extra };
    if (cmd === 'pairing_status') return { ...INITIAL_PAIRING, remote };
    throw new Error('unavailable');
  });
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
  root = document.createElement('div'); document.body.appendChild(root);
  dispose = render(() => <App />, root);
  return invoke;
}

it.each(['en', 'da'] as const)('renders each beta refusal in %s without a conversion action', async lang => {
  setLanguagePref(lang);
  const cases = [
    ['mainnet', true, lang === 'en' ? 'This test version of BitSov works only with signet test nodes.' : 'Denne version af BitSov kan ikke bruges med rigtige penge endnu, så den stoppede uden at ændre noget i din boks.'],
    ['mainnet', false, lang === 'en' ? 'The node files in this test version are set up for Bitcoin mainnet.' : 'Denne version af BitSov kan ikke bruges med rigtige penge endnu, så den starter ikke din boks og ændrer intet.'],
    ['unknown', true, lang === 'en' ? 'BitSov could not confirm that this node uses signet' : 'BitSov kunne ikke bekræfte, at noden bruger signet'],
    ['other', true, lang === 'en' ? 'BitSov could not confirm that this node uses signet' : 'BitSov kunne ikke bekræfte, at noden bruger signet'],
    ['local_unavailable', false, lang === 'en' ? 'This test version cannot create a node on this computer yet.' : 'Denne testversion kan endnu ikke oprette en node på denne computer.'],
  ] as const;
  for (const [refusal, remote, text] of cases) {
    show(refusal, remote);
    await vi.waitFor(() => expect(root.querySelector('[data-network-refusal]')?.textContent).toContain(text));
    expect(root.querySelector('[data-network-refusal] button')).toBeNull();
    // Beside the refusal: only the way to Help, never a way round it.
    expect([...root.querySelectorAll('[data-network-refusal-help] button')].map(b => b.hasAttribute('data-help-open'))).toEqual([true]);
    expect(root.querySelector('[data-identity-gate]')).toBeNull();
    dispose?.(); root.remove();
  }
});

it.each(['en', 'da'] as const)('offers signet pairing and hides local creation when unavailable in %s', async lang => {
  setLanguagePref(lang);
  const invoke = show('local_unavailable', false);
  await vi.waitFor(() => expect(root.querySelector('[data-network-refusal]')).not.toBeNull());
  expect(root.querySelector('[data-target="local"]')).toBeNull();
  expect(root.querySelector('[data-local-setup-confirm]')).toBeNull();
  expect(root.querySelector('[data-target="network"]')?.textContent).toContain(lang === 'en' ? 'Connect to a signet node' : 'Forbind til en signet-node');
  expect(root.querySelector('[data-remote-access]')).not.toBeNull();
  expect(invoke.mock.calls.filter(([cmd]) => cmd === 'node_setup_local')).toHaveLength(0);
});

it('does not show a refusal for the product status', async () => {
  show('none', false);
  await vi.waitFor(() => expect(root.querySelector('[data-target="local"]')).not.toBeNull());
  expect(root.querySelector('[data-network-refusal]')).toBeNull();
});

it.each(['en', 'da'] as const)('says a regtest-test build is a test build in %s', async lang => {
  setLanguagePref(lang);
  show('none', false, { regtest_test_build: true });
  // One thin line on every screen; what it means, and the network's name, behind a tap.
  await vi.waitFor(() => expect(root.querySelector('[data-regtest-test-build]')?.textContent).toBe(lang === 'en' ? 'Test money' : 'Testpenge'));
  root.querySelector<HTMLButtonElement>('[data-regtest-test-build]')!.click();
  const sheet = document.querySelector('[data-sheet]')!;
  expect(sheet.textContent).toContain(lang === 'en' ? 'This is a test version. It cannot use real money.' : 'Det her er en testversion. Den kan ikke bruge rigtige penge.');
  expect(sheet.querySelector('details:not([open]) [data-regtest-test-build-more]')?.textContent).toContain(lang === 'en' ? 'Test build for a local regtest network.' : 'Testversion til et lokalt regtest-netværk.');
  sheet.querySelector<HTMLButtonElement>('[data-sheet-close]')!.click();
  expect(document.querySelector('[data-sheet]')).toBeNull();
  expect(root.querySelector('[data-network-refusal]')).toBeNull();
  // The root reserves a row for the note while it is shown (styles.css).
  expect(document.documentElement.dataset.regtestNote).toBe('true');
  dispose?.(); dispose = undefined;
  expect(document.documentElement.dataset.regtestNote).toBeUndefined();
});

it('shows no test-build note for the product status', async () => {
  show('none', false, { regtest_test_build: false });
  await vi.waitFor(() => expect(root.querySelector('[data-target="local"]')).not.toBeNull());
  expect(root.querySelector('[data-regtest-test-build]')).toBeNull();
  dispose?.(); root.remove();
  show('none', false);
  await vi.waitFor(() => expect(root.querySelector('[data-target="local"]')).not.toBeNull());
  expect(root.querySelector('[data-regtest-test-build]')).toBeNull();
  expect(document.documentElement.dataset.regtestNote).toBeUndefined();
});
