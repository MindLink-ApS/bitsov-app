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
    ['mainnet', true, lang === 'en' ? 'This test version of BitSov works only with signet test nodes.' : 'Denne testversion af BitSov virker kun med signet-testnoder.'],
    ['mainnet', false, lang === 'en' ? 'The node files in this test version are set up for Bitcoin mainnet.' : 'Nodefilerne i denne testversion er sat op til Bitcoin mainnet.'],
    ['unknown', true, lang === 'en' ? 'BitSov could not confirm that this node uses signet' : 'BitSov kunne ikke bekræfte, at noden bruger signet'],
    ['other', true, lang === 'en' ? 'This box uses another network' : 'Boksen bruger et andet netværk'],
    ['other', false, lang === 'en' ? 'BitSov could not confirm that this node uses signet' : 'BitSov kunne ikke bekræfte, at noden bruger signet'],
    ['local_unavailable', false, lang === 'en' ? 'This test version cannot create a node on this computer yet.' : 'Denne testversion kan endnu ikke oprette en node på denne computer.'],
  ] as const;
  for (const [refusal, remote, text] of cases) {
    show(refusal, remote);
    await vi.waitFor(() => expect(root.querySelector('[data-network-refusal]')?.textContent).toContain(text));
    expect(root.querySelector('[data-network-refusal] button')).toBeNull();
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

// A remote box redeems the pairing ticket before it can report its network, so a
// refusal there must not claim nothing changed: it says the link was forgotten
// and where to remove the pairing.
it.each(['en', 'da'] as const)('says a refused remote box keeps this pairing in %s', async lang => {
  setLanguagePref(lang);
  for (const refusal of ['mainnet', 'other'] as const) {
    show(refusal, true);
    await vi.waitFor(() => expect(root.querySelector('[data-network-refusal]')).not.toBeNull());
    const text = root.querySelector('[data-network-refusal]')!.textContent ?? '';
    expect(text).not.toMatch(lang === 'en' ? /Nothing was changed/ : /ikke ændret noget/);
    expect(text).toContain(lang === 'en' ? 'forgot this box' : 'glemt denne boks');
    expect(text).toContain(lang === 'en' ? 'still list this device' : 'stadig vise denne enhed');
    dispose?.(); root.remove();
  }
  // A local or unread network keeps its own wording.
  show('unknown', true);
  await vi.waitFor(() => expect(root.querySelector('[data-network-refusal]')?.textContent).toContain(lang === 'en' ? 'could not confirm' : 'kunne ikke bekræfte'));
});

it.each(['en', 'da'] as const)('says a regtest-test build is a test build in %s', async lang => {
  setLanguagePref(lang);
  show('none', false, { regtest_test_build: true });
  await vi.waitFor(() => expect(root.querySelector('[data-regtest-test-build]')?.textContent).toContain(
    lang === 'en' ? 'Test build for a local regtest network.' : 'Testversion til et lokalt regtest-netværk.'));
  expect(root.querySelector('[data-regtest-test-build]')?.getAttribute('role')).toBe('status');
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
