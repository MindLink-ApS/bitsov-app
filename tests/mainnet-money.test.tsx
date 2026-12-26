/**
 * Real bitcoin is marked from the box's own answer, by the same function as test money
 * (testMoney.tsx `moneyKind`). The build never says "real" by itself: in the mainnet beta it only
 * means that a box that has not answered is said, and never passed over.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { hostText } from '../src/control/hostCopy';
import { setLanguagePref } from '../src/i18n';
import { resetTestMoneyForTests, setMainnetBuild, setMoneyNetwork, TestMoneyMark } from '../src/control/testMoney';
import { MainnetBetaNote } from '../src/onboarding/RegtestTestBuildNote';
import { assumeWordsSavedForTests, wordsRecorded } from '../src/control/fundingGate';

const NODE = 'ab'.repeat(32);
let dispose: (() => void) | undefined;
let host: HTMLElement;
beforeEach(() => { resetTestMoneyForTests(); assumeWordsSavedForTests(false); setLanguagePref('en'); localStorage.clear(); host = document.createElement('div'); document.body.append(host); });
afterEach(() => { dispose?.(); dispose = undefined; host.remove(); vi.unstubAllGlobals(); resetTestMoneyForTests(); assumeWordsSavedForTests(true); setLanguagePref('en'); localStorage.clear(); });
const $ = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);

describe('the mark beside an amount', () => {
  it.each(['bitcoin', 'mainnet'])('%s: "Real bitcoin" and the network, in both languages and any build', (network) => {
    setMoneyNetwork(NODE, network);
    dispose = render(() => <TestMoneyMark />, host);
    for (const beta of [false, true]) {
      setMainnetBuild(beta);
      setLanguagePref('en');
      expect($('[data-real-money]')?.textContent).toBe('Real bitcoin · mainnet');
      setLanguagePref('da');
      expect($('[data-real-money]')?.textContent).toBe('Rigtige bitcoin · mainnet');
      expect(host.children).toHaveLength(1);
    }
  });

  it('the mainnet beta alone never says real: no answer, an unknown name or another box says so', () => {
    setMainnetBuild(true);
    dispose = render(() => <TestMoneyMark />, host);
    for (const [box, network] of [[null, null], [NODE, null], [NODE, ''], [NODE, 'liquid'], [null, 'bitcoin']] as const) {
      setMoneyNetwork(box, network);
      expect($('[data-real-money]')).toBeNull();
      expect($('[data-money-unknown]')?.textContent).toBe('Network not known');
    }
    setLanguagePref('da');
    expect($('[data-money-unknown]')?.textContent).toBe('Netværk ikke kendt');
    // A box that names a test network is another network in this app: it never says "test money".
    setMoneyNetwork(NODE, 'signet');
    expect($('[data-test-money]')).toBeNull();
    expect($('[data-money-other]')?.textContent).toBe('Ikke Bitcoin mainnet');
    expect($('[data-real-money], [data-money-unknown]')).toBeNull();
    expect(host.textContent).not.toMatch(/test/i);
    setLanguagePref('en');
    expect($('[data-money-other]')?.textContent).toBe('Not Bitcoin mainnet');
    // Every other build says what the box says, as before.
    setMainnetBuild(false);
    expect($('[data-test-money]')?.textContent).toBe('Test money');
  });

  it('the first-time sentence about test money is never shown in the app for real bitcoin', async () => {
    const { TestMoneyFirst } = await import('../src/control/testMoney');
    setMoneyNetwork(NODE, 'signet');
    setMainnetBuild(true);
    dispose = render(() => <TestMoneyFirst />, host);
    expect($('[data-test-money-first]')).toBeNull();
    expect(localStorage.getItem(`bitsov.test-money-seen.${NODE}`)).toBeNull();
    setMainnetBuild(false);
    expect($('[data-test-money-first]')).not.toBeNull();
  });

  it('elsewhere an unknown network still has no mark', () => {
    dispose = render(() => <TestMoneyMark />, host);
    setMoneyNetwork(NODE, null);
    expect(host.textContent).toBe('');
  });
});

describe('the line at the top', () => {
  it('follows the box, and never says "test money"', () => {
    setMainnetBuild(true);
    dispose = render(() => <MainnetBetaNote />, host);
    const said = () => [$('[data-mainnet-beta]')?.dataset.mainnetBeta, $('[data-mainnet-beta]')?.textContent];
    expect(said()).toEqual(['unknown', 'This BitSov is for real bitcoin. The network of your box is not confirmed yet.']);
    setMoneyNetwork(NODE, 'bitcoin');
    expect(said()).toEqual(['real', 'Real bitcoin · Bitcoin mainnet. What you send is real money and cannot be taken back.']);
    setLanguagePref('da');
    expect(said()[1]).toBe('Rigtige bitcoin · Bitcoin mainnet. Det, du sender, er rigtige penge og kan ikke hentes tilbage.');
    setMoneyNetwork(NODE, 'signet');
    expect(said()).toEqual(['other', 'Denne BitSov er til rigtige bitcoin, men boksen siger, at den er på et andet netværk. Brug den ikke her.']);
  });
});

it('the host lines of a package that only connects to a box elsewhere name no test version, in Danish too', () => {
  setLanguagePref('da');
  for (const line of ['This BitSov connects only to a box on another computer. It runs no box here.', 'Connect this BitSov to your box on another computer to continue.']) {
    expect(hostText(line)).not.toBe(line);
    expect(hostText(line)).toMatch(/en anden computer/);
    expect(hostText(line)).not.toMatch(/test/i);
  }
  expect(hostText('One payment may cost at most 2\u202f500 sats in this app. Nothing was sent or paid.')).toMatch(/^Én betaling må højst koste 2\D500 sats/);
  expect(hostText('A daily total is between 1 sat and 2\u202f500 sats in this app.')).toMatch(/^Et dagligt beløb er mellem 1 sat og/);
});

// ---- in the app, connected to a box elsewhere ----

type Reply = (args?: Record<string, unknown>) => unknown;
function boxElsewhere(over: Record<string, Reply> = {}, network = 'bitcoin', beta = true) {
  const calls: string[] = [];
  const replies: Record<string, Reply> = {
    node_status: () => ({ ready: true, node_id: NODE, error: null, mainnet_beta: beta }),
    pairing_status: () => ({ state: 'paired', scopes: ['read', 'receive'], short_code: null, code_from_node: false, reason: null, remote: true, bootstrap: null, trust_acknowledged_node_id: null }),
    trust_acknowledge: () => true,
    node_overview: () => ({ node_id: NODE, status: 'ok', version: 'api v2', connected_peers: 0, e2ee_sessions: 0, pending_deliveries: 0, lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), network }),
    peers_list: () => [], rooms_list: () => [], messages_list: () => [], fund_state: () => null, live_link: () => null,
    // The box names one person it may have a channel with, and no hub.
    payments_overview: () => ({ balance_msat: 0, lightning_outbound_msat: 0, onchain_total_sats: 0, channels: [], channel_partners: { named: 1, hub: false } }),
    funding_address: () => ({ address: 'bc1qexampleaddressxxxxxxxxxxxxxxxxxxxxxx', network: 'bitcoin', note: null }),
    'plugin:event|listen': () => 1, 'plugin:event|unlisten': () => null,
    ...over,
  };
  vi.stubGlobal('__TAURI_INTERNALS__', {
    transformCallback: () => 1,
    invoke: async (cmd: string, args?: Record<string, unknown>) => { calls.push(cmd); const r = replies[cmd]; if (!r) throw new Error('unavailable'); return r(args); },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  return { calls };
}
async function openReceive() {
  await vi.waitFor(() => expect($('[data-trust-continue]')).not.toBeNull());
  $<HTMLButtonElement>('[data-trust-continue]')!.click();
  await vi.waitFor(() => expect($<HTMLButtonElement>('[data-profile]')?.disabled).toBe(false));
  $<HTMLButtonElement>('[data-profile]')!.click();
  await vi.waitFor(() => expect($('[data-open-wallet]')).not.toBeNull());
  $<HTMLButtonElement>('[data-open-wallet]')!.click();
  await vi.waitFor(() => expect($('[data-wallet-tab="receive"]')).not.toBeNull());
  $<HTMLButtonElement>('[data-wallet-tab="receive"]')!.click();
  await vi.waitFor(() => expect($('[data-wallet-receive]')).not.toBeNull());
}

it('this Mac is never offered as the box, and a refused box is said to be on another network', async () => {
  boxElsewhere({ node_status: () => ({ ready: false, node_id: null, error: null, mainnet_beta: true, network_refusal: 'not_mainnet' }) });
  dispose = render(() => <App />, host);
  await vi.waitFor(() => { expect($('[data-target="network"]')).not.toBeNull(); expect($('[data-target="local"]')).toBeNull(); });
  expect($('[data-use-local]')).toBeNull();
  expect($('[data-target="network"]')?.textContent).not.toMatch(/signet/i);
  expect($('[data-mainnet-beta]')?.dataset.mainnetBeta).toBe('other');
});

// As the host says it after pairing with a box on another network: the link is saved and connected, the box is not used.
const REFUSED_LINE = 'This BitSov build works only with a box on Bitcoin mainnet.';
function savedBoxNotUsed(over: Record<string, Reply> = {}) {
  return boxElsewhere({
    node_status: () => ({ ready: false, node_id: null, error: REFUSED_LINE, mainnet_beta: true, remote_only: true, network_refusal: 'not_mainnet' }),
    pairing_status: () => ({ state: 'failed', scopes: [], short_code: null, code_from_node: false, reason: REFUSED_LINE, remote: true, bootstrap: null, trust_acknowledged_node_id: null }),
    ...over,
  });
}

it('a saved box this app will not use can be removed on the first page: it asks first, and the host is told that the person said yes', async () => {
  const forgets: unknown[] = [];
  savedBoxNotUsed({ remote_access_forget: (args) => { forgets.push(args ?? null); return null; } });
  dispose = render(() => <App />, host);
  await vi.waitFor(() => expect($('[data-remote-access]')).not.toBeNull());
  await vi.waitFor(() => expect($('[data-first-run] [data-remove-connection]')).not.toBeNull());
  expect($('[data-use-local]')).toBeNull();
  $<HTMLButtonElement>('[data-remove-connection]')!.click();
  await vi.waitFor(() => expect($('[data-remove-connection-asks]')).not.toBeNull());
  expect(forgets).toEqual([]);
  $<HTMLButtonElement>('[data-remove-connection-yes]')!.click();
  await vi.waitFor(() => expect(forgets).toEqual([{ confirmed: true }]));
  await vi.waitFor(() => expect($('[data-first-run] .local-node-switch')?.textContent).toContain('The saved link is removed.'));
});

it('after the removal, a new box\'s first link pasted in the same window is answered with the one step left: quit', async () => {
  savedBoxNotUsed({
    remote_access_forget: () => null,
    remote_access_preview: () => ({ endpoint: 'new:4242', node_id_fingerprint: 'cdcdcdcd…cdcdcdcd', first_run: true }),
    remote_access_connect: () => { throw { kind: 'unclaimed', detail: "This box isn't set up yet. Finish setup on a Mac, then add this phone." }; },
    remote_access_import: () => { throw 'remote access is already active; quit BitSov before replacing its pairing link'; },
  });
  dispose = render(() => <App />, host);
  await vi.waitFor(() => expect($('[data-first-run] [data-remove-connection]')).not.toBeNull());
  $<HTMLButtonElement>('[data-remove-connection]')!.click();
  await vi.waitFor(() => expect($('[data-remove-connection-yes]')).not.toBeNull());
  $<HTMLButtonElement>('[data-remove-connection-yes]')!.click();
  await vi.waitFor(() => expect($('[data-first-run] .local-node-switch')?.textContent).toContain('The saved link is removed.'));
  const input = $<HTMLInputElement>('#remote-pairing-link')!;
  input.value = 'bitsov://pair/a-new-box';
  input.dispatchEvent(new InputEvent('input', { bubbles: true }));
  const form = $<HTMLFormElement>('[data-remote-access]')!;
  form.requestSubmit();
  await vi.waitFor(() => expect(form.querySelector('[data-pairing-preview]')).not.toBeNull());
  form.requestSubmit();
  await vi.waitFor(() => expect(form.querySelector('[data-soft-summary]')?.textContent).toBe('Quit BitSov, open it again, and paste this link.'));
});

it('before any link is saved there is nothing to remove', async () => {
  boxElsewhere({
    node_status: () => ({ ready: false, node_id: null, error: 'Connect this BitSov to your box on another computer to continue.', mainnet_beta: true, remote_only: true }),
    pairing_status: () => ({ state: 'starting', scopes: [], short_code: null, code_from_node: false, reason: null, remote: true, bootstrap: null, trust_acknowledged_node_id: null }),
  });
  dispose = render(() => <App />, host);
  await vi.waitFor(() => expect($('[data-remote-access]')).not.toBeNull());
  expect($('[data-remove-connection]')).toBeNull();
  expect($('[data-use-local]')).toBeNull();
});

it.each([
  ['en', 'This BitSov is connected to another box. Remove that connection, quit BitSov, and paste this link again.'],
  ['da', 'Denne BitSov er forbundet til en anden boks. Fjern den forbindelse, afslut BitSov, og indsæt linket igen.'],
] as const)('the first link of a new box, while another box is connected, is answered with the way on (%s)', async (lang, said) => {
  setLanguagePref(lang);
  const { calls } = savedBoxNotUsed({
    remote_access_preview: () => ({ endpoint: 'new:4242', node_id_fingerprint: 'cdcdcdcd…cdcdcdcd', first_run: true }),
    // The host's two answers, as it gives them: the join path refuses a box that is not set up, and the path for
    // a first link refuses while a connection is live.
    remote_access_connect: () => { throw { kind: 'unclaimed', detail: "This box isn't set up yet. Finish setup on a Mac, then add this phone." }; },
    remote_access_import: () => { throw 'remote access is already active; quit BitSov before replacing its pairing link'; },
  });
  dispose = render(() => <App />, host);
  await vi.waitFor(() => expect($('#remote-pairing-link')).not.toBeNull());
  const input = $<HTMLInputElement>('#remote-pairing-link')!;
  input.value = 'bitsov://pair/a-new-box';
  input.dispatchEvent(new InputEvent('input', { bubbles: true }));
  const form = $<HTMLFormElement>('[data-remote-access]')!;
  form.requestSubmit();
  await vi.waitFor(() => expect(form.querySelector('[data-pairing-preview]')).not.toBeNull());
  form.requestSubmit();
  await vi.waitFor(() => expect(calls).toContain('remote_access_import'));
  await vi.waitFor(() => expect(form.querySelector('[data-soft-summary]')?.textContent).toBe(said));
  expect(form.textContent).not.toMatch(/already active|phone|telefon/i);
  // The step it names is on this page.
  expect($('[data-first-run] [data-remove-connection]')).not.toBeNull();
});

it.each([
  ['no link saved', () => boxElsewhere({
    node_status: () => ({ ready: false, node_id: null, error: 'Connect this BitSov to your box on another computer to continue.', mainnet_beta: true, remote_only: true }),
    pairing_status: () => ({ state: 'starting', scopes: [], short_code: null, code_from_node: false, reason: null, remote: true, bootstrap: null, trust_acknowledged_node_id: null }),
  })],
  ['a box that did not answer', () => boxElsewhere({
    node_status: () => ({ ready: false, node_id: null, error: null, mainnet_beta: true, remote_only: true }),
    pairing_status: () => ({ state: 'failed', scopes: [], short_code: null, code_from_node: false, reason: 'The box did not answer.', remote: true, bootstrap: null, trust_acknowledged_node_id: null }),
  })],
] as const)('the first page of an app that runs no box says nothing of a box it started, of choices it does not have, or of a phone (%s)', async (_name, box) => {
  box();
  dispose = render(() => <App />, host);
  await vi.waitFor(() => expect($('[data-remote-access]')).not.toBeNull());
  await new Promise((r) => setTimeout(r, 50));
  const page = $('[data-first-run]')!.textContent!;
  expect(page).not.toMatch(/this app started|More about these choices|phone|next app start/i);
  expect($('[data-choice-details]')).toBeNull();
});

it('a missed status read never takes the line away', async () => {
  let fail = false;
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    boxElsewhere({ node_status: () => { if (fail) throw new Error('gone'); return { ready: false, node_id: null, error: null, mainnet_beta: true }; } });
    dispose = render(() => <App />, host);
    await vi.waitFor(() => expect($('[data-mainnet-beta]')).not.toBeNull());
    fail = true;
    await vi.advanceTimersByTimeAsync(15_000);
    expect($('[data-mainnet-beta]')).not.toBeNull();
  } finally { vi.useRealTimers(); }
});

it.each(['en', 'da'] as const)('connecting to a box says, before anything else, that the words do not bring back channel money (%s)', async (lang) => {
  setLanguagePref(lang);
  boxElsewhere();
  dispose = render(() => <App />, host);
  await vi.waitFor(() => expect($('[data-gate="g6-remote-trust"] [data-words-not-channels]')?.textContent).toBe(
    lang === 'da' ? 'De 24 ord alene henter ikke penge i betalingskanaler tilbage.' : 'The 24 words alone do not bring back money in payment channels.'));
});

it('a box elsewhere shows no invoice form and no address until the person says the words are on paper', async () => {
  const { calls } = boxElsewhere();
  dispose = render(() => <App />, host);
  await openReceive();
  const held = () => $('[data-wallet-receive] [data-fund-words]');
  await vi.waitFor(() => expect(held()).not.toBeNull());
  expect(held()!.querySelector('[data-fund-words-elsewhere]')?.textContent).toBe(
    'This box is not on this computer, so BitSov cannot see whether its 24 words are written down. Look at your paper before you add money.');
  expect(held()!.querySelector('[data-words-not-channels]')?.textContent).toBe('The 24 words alone do not bring back money in payment channels.');
  expect($('[data-real-money]')).not.toBeNull();
  expect(host.textContent).not.toMatch(/test money|testpenge/i);
  expect(calls).not.toContain('funding_address');
  expect(calls).not.toContain('invoice_create');
  expect(wordsRecorded(NODE)).toBe(false);
  const button = held()!.querySelector<HTMLButtonElement>('[data-fund-words-saved]')!;
  expect(button.textContent).toBe('I have the 24 words on paper');
  button.click();
  await vi.waitFor(() => expect(held()).toBeNull());
  expect(wordsRecorded(NODE)).toBe(true);
});

it('a box elsewhere with test money is not held, as before', async () => {
  boxElsewhere({}, 'signet', false);
  dispose = render(() => <App />, host);
  await openReceive();
  expect($('[data-fund-words]')).toBeNull();
  expect($('[data-words-not-channels]')).toBeNull();
  expect($('[data-mainnet-beta]')).toBeNull();
});

it('in any build a box elsewhere that has not said its network is held like real money: only a known test network is let through', async () => {
  const { calls } = boxElsewhere({
    node_overview: () => ({ node_id: NODE, status: 'ok', version: 'api v2', connected_peers: 0, e2ee_sessions: 0, pending_deliveries: 0, lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now() }),
  }, 'bitcoin', false);
  dispose = render(() => <App />, host);
  await openReceive();
  await vi.waitFor(() => expect($('[data-wallet-receive] [data-fund-words]')).not.toBeNull());
  expect(calls).not.toContain('funding_address');
  expect(calls).not.toContain('invoice_create');
});

it('the words were retyped in this app when it set the box up: the record is made then, for that box', async () => {
  let done = false;
  const phrase = Array.from({ length: 24 }, (_, i) => `word${i}`).join(' ');
  const pairing = { state: 'paired', scopes: ['read'], short_code: null, code_from_node: false, reason: null, remote: true };
  boxElsewhere({
    pairing_status: () => ({ ...pairing, bootstrap: done ? null : 'bootstrap', trust_acknowledged_node_id: null }),
    remote_owner_setup: (args) => {
      const action = ((args?.input ?? args) as { action?: string }).action;
      const expires_at = Date.now() / 1000 + 600;
      if (action === 'create') return { state: 'compare', words: ['a', 'b', 'c', 'd'], expires_at };
      if (action === 'match') return { state: 'backup', mnemonic: phrase, backup_check: [0, 4, 9], expires_at };
      done = true;
      return { state: 'done' };
    },
  });
  dispose = render(() => <App />, host);
  const press = async (words: string) => {
    await vi.waitFor(() => expect([...host.querySelectorAll('button')].some((b) => b.textContent?.includes(words) && !b.disabled)).toBe(true));
    [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(words))!.click();
  };
  await vi.waitFor(() => expect($('#box-password')).not.toBeNull());
  $<HTMLInputElement>('#box-password')!.value = 'chosen password';
  $<HTMLInputElement>('#box-claim')!.value = 'claim';
  await press('Set up this box');
  await press('Match');
  await press('Nobody can see my screen. Show the words');
  await vi.waitFor(() => expect($('[data-remote-owner] [data-words-not-channels]')?.textContent).toBe('The 24 words alone do not bring back money in payment channels.'));
  await press('I wrote it down');
  await vi.waitFor(() => expect(host.querySelectorAll('[data-backup]')).toHaveLength(3));
  expect(wordsRecorded(NODE)).toBe(false);
  await press('Confirm recovery phrase');
  await vi.waitFor(() => expect(wordsRecorded(NODE)).toBe(true));
  expect(wordsRecorded('cd'.repeat(32))).toBe(false);
});

it('words retyped for one box say nothing of another: a link taken before that box was ready leaves the other box unmarked', async () => {
  const OTHER = 'cd'.repeat(32);
  let done = false;
  let other = false;
  const phrase = Array.from({ length: 24 }, (_, i) => `word${i}`).join(' ');
  const pairing = { state: 'paired', scopes: ['read'], short_code: null, code_from_node: false, reason: null, remote: true };
  const { calls } = boxElsewhere({
    // The box that was set up restarts and is not ready; the box of the other link is.
    node_status: () => (other ? { ready: true, node_id: OTHER, error: null, mainnet_beta: true }
      : done ? { ready: false, node_id: null, error: null, mainnet_beta: true }
      : { ready: true, node_id: NODE, error: null, mainnet_beta: true }),
    pairing_status: () => ({ ...pairing, bootstrap: done ? null : 'bootstrap', trust_acknowledged_node_id: null }),
    remote_owner_setup: (args) => {
      const action = ((args?.input ?? args) as { action?: string }).action;
      const expires_at = Date.now() / 1000 + 600;
      if (action === 'create') return { state: 'compare', words: ['a', 'b', 'c', 'd'], expires_at };
      if (action === 'match') return { state: 'backup', mnemonic: phrase, backup_check: [0, 4, 9], expires_at };
      done = true;
      return { state: 'done' };
    },
    remote_access_preview: () => ({ endpoint: 'other:4242', node_id_fingerprint: 'cdcdcdcd…cdcdcdcd' }),
    remote_access_connect: () => { other = true; return { endpoint: 'other:4242', node_id_fingerprint: 'cdcdcdcd…cdcdcdcd', restart_required: false }; },
  });
  dispose = render(() => <App />, host);
  const press = async (words: string) => {
    await vi.waitFor(() => expect([...host.querySelectorAll('button')].some((b) => b.textContent?.includes(words) && !b.disabled)).toBe(true));
    [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(words))!.click();
  };
  await vi.waitFor(() => expect($('#box-password')).not.toBeNull());
  $<HTMLInputElement>('#box-password')!.value = 'chosen password';
  $<HTMLInputElement>('#box-claim')!.value = 'claim';
  await press('Set up this box');
  await press('Match');
  await press('Nobody can see my screen. Show the words');
  await press('I wrote it down');
  await vi.waitFor(() => expect(host.querySelectorAll('[data-backup]')).toHaveLength(3));
  await press('Confirm recovery phrase');
  // The link form of the setup page takes a link for another box.
  await vi.waitFor(() => expect($('#remote-pairing-link')).not.toBeNull(), { timeout: 5000 });
  const input = $<HTMLInputElement>('#remote-pairing-link')!;
  input.value = 'bitsov://pair/another-box';
  input.dispatchEvent(new InputEvent('input', { bubbles: true }));
  const form = $<HTMLFormElement>('[data-remote-access]')!;
  form.requestSubmit();
  await vi.waitFor(() => expect(form.querySelector('[data-pairing-preview]')).not.toBeNull());
  form.requestSubmit();
  await vi.waitFor(() => expect(calls).toContain('remote_access_connect'));
  // The other box is ready and its trust page is shown: nobody was asked about its words.
  await vi.waitFor(() => expect($('[data-trust-continue]')).not.toBeNull(), { timeout: 5000 });
  expect(wordsRecorded(OTHER)).toBe(false);
  expect(wordsRecorded(NODE)).toBe(false);
});

it.each([
  ['en', 'This app cannot close a channel or send all the money out. That is done in the box’s own terminal.'],
  ['da', 'Denne app kan ikke lukke en kanal eller sende alle pengene ud. Det gøres i boksens egen terminal.'],
] as const)('before any address, and beside it, it is said that the way out is at the box (%s)', async (lang, said) => {
  setLanguagePref(lang);
  const { calls } = boxElsewhere();
  dispose = render(() => <App />, host);
  await openReceive();
  await vi.waitFor(() => expect($('[data-wallet-receive] [data-fund-words-elsewhere]')).not.toBeNull());
  expect($('[data-wallet-receive] [data-way-out]')?.textContent).toBe(said);
  expect(calls).not.toContain('funding_address');
  $<HTMLButtonElement>('[data-wallet-receive] [data-fund-words-saved]')!.click();
  await vi.waitFor(() => expect($('[data-wallet-receive] [data-receive-how="onchain"]')).not.toBeNull());
  expect($('[data-wallet-receive] [data-way-out]')?.textContent).toBe(said);
});

it('test money at a box elsewhere says nothing of a way out', async () => {
  boxElsewhere({}, 'signet', false);
  dispose = render(() => <App />, host);
  await openReceive();
  expect($('[data-way-out]')).toBeNull();
});

it('the host is told that the words are on paper with every ask for an address, only in this app', async () => {
  const asked: unknown[] = [];
  boxElsewhere({ funding_address: (args) => { asked.push(args); return { address: 'bc1qexampleaddressxxxxxxxxxxxxxxxxxxxxxx', network: 'bitcoin', note: null }; } });
  dispose = render(() => <App />, host);
  await openReceive();
  await vi.waitFor(() => expect($('[data-wallet-receive] [data-fund-words-saved]')).not.toBeNull());
  $<HTMLButtonElement>('[data-wallet-receive] [data-fund-words-saved]')!.click();
  await vi.waitFor(() => expect($('[data-wallet-receive] [data-receive-how="onchain"]')).not.toBeNull());
  $<HTMLButtonElement>('[data-wallet-receive] [data-receive-how="onchain"]')!.click();
  await vi.waitFor(() => expect($('[data-receive-address]')).not.toBeNull());
  expect(asked[0]).toEqual({ words_confirmed: true });
});

// ---- the ceiling, through the whole app ----

it('with the ceiling in the build: a box that holds money is topped up by what fits, Receive says where the deposit is, and it can be stopped', async () => {
  vi.stubEnv('VITE_BETA_FUNDING_CAP_SATS', '50000');
  try {
    // A box as it answers: it holds 30,000 sats; a start writes the balance to reach, and a read says what it holds.
    const HELD = 30_000;
    let asked: number | null = null;
    const starts: unknown[] = [];
    const record = (received: number) => {
      const seen = asked! > 0 && received >= asked!;
      return { current_step: seen ? 'funding-seen' : 'funding', tier: 'full', funding_address: 'bc1qfromstart', funding_amount_sats_required: asked,
        funding_amount_sats_received: received, funding_evidence: null, funded: seen };
    };
    boxElsewhere({
      payments_overview: () => ({ balance_msat: HELD * 1000, lightning_outbound_msat: 0, onchain_total_sats: HELD, channels: [], channel_partners: { named: 1, hub: false } }),
      fund_state: () => (asked ? record(HELD) : null),
      fund_start: (args) => { starts.push(args); asked = (args as { funding_amount_sats: number }).funding_amount_sats; return record(0); },
    });
    dispose = render(() => <App />, host);
    await vi.waitFor(() => expect($('[data-trust-continue]')).not.toBeNull());
    $<HTMLButtonElement>('[data-trust-continue]')!.click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-profile]')?.disabled).toBe(false));
    $<HTMLButtonElement>('[data-tab="wallet"]')!.click();
    await vi.waitFor(() => expect($('[data-fund-words-saved]')).not.toBeNull());
    $<HTMLButtonElement>('[data-fund-words-saved]')!.click();
    await vi.waitFor(() => expect($<HTMLInputElement>('#amount')?.value).toBe('20000'));
    $<HTMLFormElement>('form.panel')!.requestSubmit();
    // 20,000 more for a box that holds 30,000: the host is asked for the balance to reach, and told the words are on paper.
    await vi.waitFor(() => expect(starts).toEqual([{ funding_amount_sats: 50_000, words_confirmed: true, add_sats: 20_000 }]));
    await vi.waitFor(() => expect($('[data-fund-stop]')).not.toBeNull());
    expect($('.funded')).toBeNull();
    expect($('[data-fund-cap-onchain]')?.textContent).toMatch(/^An address can take in more than the ceiling\. Send at most 20\D000 sats\.$/);

    // Receive: no invoice or address beside it, and where the deposit is.
    $<HTMLButtonElement>('[data-profile]')!.click();
    await vi.waitFor(() => expect($('[data-open-wallet]')).not.toBeNull());
    $<HTMLButtonElement>('[data-open-wallet]')!.click();
    await vi.waitFor(() => expect($('[data-wallet-tab="receive"]')).not.toBeNull());
    $<HTMLButtonElement>('[data-wallet-tab="receive"]')!.click();
    await vi.waitFor(() => expect($('[data-wallet-receive] [data-fund-cap-open]')?.textContent).toBe('A deposit you started takes the rest of the ceiling.'));
    expect($('[data-wallet-receive] [data-fund-deposit-where]')?.textContent).toBe('Its address is in Settings → Wallet. You can stop it there.');
    expect($('[data-wallet-receive] [data-receive-create]')).toBeNull();
    expect($('[data-wallet-receive]')!.textContent).not.toMatch(/on its way/);

    // Stopped: the box is asked to reach nothing, so it waits for nothing.
    $<HTMLButtonElement>('[data-fund-stop]')!.click();
    await vi.waitFor(() => expect(starts[1]).toEqual({ funding_amount_sats: 0, words_confirmed: true, end: true }));
    await vi.waitFor(() => expect($('[data-fund-stop]')).toBeNull());
  } finally { vi.unstubAllEnvs(); }
});

// ---- the open app: this Mac is never offered in place of the box ----

async function openBoxTab() {
  await vi.waitFor(() => expect($('[data-trust-continue]')).not.toBeNull());
  $<HTMLButtonElement>('[data-trust-continue]')!.click();
  // The shell before the trust page is another one: wait for the open one.
  await vi.waitFor(() => expect($<HTMLButtonElement>('[data-profile]')?.disabled).toBe(false));
  $<HTMLButtonElement>('[data-tab="node"]')!.click();
  await vi.waitFor(() => expect($('[data-panel="node"] .local-node-switch')).not.toBeNull());
}

it.each([
  ['the host says so on every read', () => ({ mainnet_beta: true }), false],
  ['the host said so once, and later reads leave it out', (n: number) => (n === 0 ? { mainnet_beta: true } : {}), false],
  ['no read says so: the build itself is for real bitcoin', () => ({}), true],
] as const)('past the trust page the box tab never offers this Mac, and removing the connection asks first (%s)', async (_name, says, compiled) => {
  if (compiled) vi.stubEnv('VITE_MAINNET_BETA', '1');
  try {
    let reads = 0;
    const forgets: unknown[] = [];
    boxElsewhere({
      node_status: () => ({ ready: true, node_id: NODE, error: null, ...says(reads++) }),
      remote_access_forget: (args) => { forgets.push(args); return null; },
    });
    dispose = render(() => <App />, host);
    await openBoxTab();
    const el = (sel: string) => $<HTMLButtonElement>(`[data-panel="node"] ${sel}`);
    expect(el('[data-use-local]')).toBeNull();
    expect($('[data-panel="node"]')!.textContent).not.toMatch(/this Mac instead|box on this Mac/i);
    // No hub is named in a build for real bitcoin: nothing is said about one.
    expect($('[data-panel="node"] [data-hub-trust-info]')).toBeNull();
    expect($('[data-panel="node"]')!.textContent).not.toMatch(/Lightning provider|the hub/i);
    expect(el('[data-remove-connection]')?.textContent).toBe('Remove the connection to your box');
    el('[data-remove-connection]')!.click();
    expect(el('[data-remove-connection-asks]')).not.toBeNull();
    expect(forgets).toEqual([]);
    el('[data-remove-connection-yes]')!.click();
    await vi.waitFor(() => expect(forgets).toEqual([{ confirmed: true }]));
    await vi.waitFor(() => expect($('[data-panel="node"] .local-node-switch')!.textContent).toBe(
      'The saved link is removed. Your money is still on your box. This window stays connected until you quit BitSov (Cmd-Q): quit now.'));
  } finally { vi.unstubAllEnvs(); }
});

it.each([
  ['on every read', () => ({ remote_only: true })],
  ['once, and later reads leave it out', (n: number) => (n === 0 ? { remote_only: true } : {})],
] as const)('a host that says only that it runs no box here (%s): the open app is handed that fact, offers no "this Mac", and removing asks first', async (_name, says) => {
  let reads = 0;
  const forgets: unknown[] = [];
  // Not the app for real bitcoin: nothing else tells the open app that there is no box on this Mac.
  boxElsewhere({
    node_status: () => ({ ready: true, node_id: NODE, error: null, ...says(reads++) }),
    remote_access_forget: (args) => { forgets.push(args ?? null); return null; },
  }, 'signet', false);
  dispose = render(() => <App />, host);
  await openBoxTab();
  const el = (sel: string) => $<HTMLButtonElement>(`[data-panel="node"] ${sel}`);
  expect(el('[data-use-local]')).toBeNull();
  expect($('[data-panel="node"]')!.textContent).not.toMatch(/this Mac instead|box on this Mac/i);
  expect(el('[data-remove-connection]')?.textContent).toBe('Remove the connection to your box');
  el('[data-remove-connection]')!.click();
  expect(el('[data-remove-connection-asks]')).not.toBeNull();
  expect(forgets).toEqual([]);
  el('[data-remove-connection-yes]')!.click();
  await vi.waitFor(() => expect(forgets).toEqual([{ confirmed: true }]));
});

// ---- the box's recovery words are never typed into this Mac ----

it.each([
  ['en', true, 'Read how your box is trusted. An identity you already have is restored at your box, never in this app.'],
  ['da', true, 'Læs, hvordan tilliden omkring din boks fungerer. En identitet, du allerede har, gendannes på din boks, aldrig i denne app.'],
  ['en', false, 'Read how your box is trusted. An identity you already have is restored at your box, never in this app.'],
] as const)('the trust page of a box elsewhere has no form for the recovery words, and says where a restore is done (%s, real-money app: %s)', async (lang, beta, lede) => {
  setLanguagePref(lang);
  const { calls } = boxElsewhere({}, beta ? 'bitcoin' : 'signet', beta);
  dispose = render(() => <App />, host);
  await vi.waitFor(() => expect($('[data-trust-continue]')).not.toBeNull());
  expect($('[data-restore-open]')).toBeNull();
  expect($('#restore-phrase')).toBeNull();
  expect($('[data-ob-head="trust"] .lede')?.textContent).toBe(lede);
  const trust = $('[data-gate="g6-remote-trust"]')!.textContent!;
  expect(trust).not.toMatch(/phrase you type|type to restore|skriver for at gendanne/i);
  expect(trust).toContain(lang === 'da' ? 'Appen gemmer ingen kopi.' : 'The app keeps no copy.');
  expect(host.textContent).not.toMatch(/restore it now|gendanne den nu/i);
  expect(calls).not.toContain('identity_restore');
});

// ---- the first screen after install ----

it.each([
  ['en', 'Connect to your box', 'This BitSov connects to a box on another computer.', 'Make the pairing link at your box, then paste it here.'],
  ['da', 'Forbind til din boks', 'Denne BitSov forbinder til en boks på en anden computer.', 'Lav parringslinket på din boks, og indsæt det her.'],
] as const)('the first screen after install asks for the link from the box, and says nothing failed (%s)', async (lang, title, lede, where) => {
  setLanguagePref(lang);
  const { calls } = boxElsewhere({
    // What the host of an app that runs no box says while no link is saved.
    node_status: () => ({ ready: false, node_id: null, error: 'Connect this BitSov to your box on another computer to continue.', mainnet_beta: true, returning: false }),
    pairing_status: () => ({ state: 'starting', scopes: [], short_code: null, code_from_node: false, reason: null, remote: true, bootstrap: null }),
  });
  dispose = render(() => <App />, host);
  await vi.waitFor(() => expect($('[data-remote-access]')).not.toBeNull());
  expect($('[data-soft-error]')).toBeNull();
  expect($('[data-soft-reconnect]')).toBeNull();
  expect(host.textContent).not.toMatch(/Your box is unavailable|Din boks er ikke tilgængelig|needs attention|kræver handling|Starting your box|Starter din boks/);
  expect($('[data-step="node"]')?.dataset.status).toBe('active');
  expect(host.querySelector('.state.error')).toBeNull();
  expect($('[data-ob-head="node"] h1')?.textContent).toBe(title);
  expect($('[data-ob-head="node"] .lede')?.textContent).toBe(lede);
  expect($('[data-remote-access] [data-link-from-box]')?.textContent).toBe(where);
  expect($('[data-remote-access]')!.textContent).not.toMatch(/Add a device|Tilføj en enhed/);
  expect(calls).not.toContain('pairing_retry');
});

// ---- no advice that this app cannot keep: a phone, or a second owner device ----

it.each(['en', 'da'] as const)('the open app says nothing of a phone or of adding a second owner device (%s)', async (lang) => {
  setLanguagePref(lang);
  boxElsewhere({
    pairing_status: () => ({ state: 'paired', scopes: ['read', 'receive', 'spend'], short_code: null, code_from_node: false, reason: null, remote: true, bootstrap: null, trust_acknowledged_node_id: NODE }),
    device_key_status: () => ({ available: true, state: 'registered', fingerprint: 'AB', owner_device_count: 1 }),
  });
  dispose = render(() => <App />, host);
  await vi.waitFor(() => expect($<HTMLButtonElement>('[data-profile]')?.disabled).toBe(false));
  $<HTMLButtonElement>('[data-tab="devices"]')!.click();
  await vi.waitFor(() => expect($('[data-device-approvals="registered"]')).not.toBeNull());
  expect($('[data-add-device]')).toBeNull();
  expect($('[data-device-approvals]')!.textContent).not.toMatch(/second one|only owner device|eneste ejerenhed|phone|telefon/i);
  $<HTMLButtonElement>('[data-tab="help"]')!.click();
  await vi.waitFor(() => expect($('[data-help-page]')).not.toBeNull());
  expect($('[data-help-page]')!.textContent).not.toMatch(/phone|telefon/i);
  expect($('[data-help-page]')!.textContent).toMatch(lang === 'da' ? /Hvis computeren med din boks/ : /If the computer with your box dies/);
});

it.each([
  ['en', 'Make a new pairing link at your box.'],
  ['da', 'Lav et nyt parringslink på din boks.'],
] as const)('a box that refused this app: the way on is a new link made at the box, not another device’s Settings (%s)', async (lang, how) => {
  setLanguagePref(lang);
  boxElsewhere({
    node_status: () => ({ ready: false, node_id: null, error: null, mainnet_beta: true, returning: true }),
    pairing_status: () => ({ state: 'failed', scopes: [], short_code: null, code_from_node: false, reason: 'refused', remote: true, bootstrap: null, refused: true }),
  });
  dispose = render(() => <App />, host);
  await vi.waitFor(() => expect($('[data-pairing="refused"]')).not.toBeNull());
  expect($('[data-pairing="refused"] .hint')?.textContent).toBe(how);
  expect($('[data-pairing="refused"]')!.textContent).not.toMatch(/Add a device|Tilføj en enhed|for example your Mac|fx din Mac/);
});

it('a payment the app refused by its own limits paid nothing: it is never told as a payment that may have been sent', async () => {
  const { provenUnpaid } = await import('../src/control/paymentOutcome');
  for (const code of ['payment_limit_per_payment', 'payment_limit_daily', 'payment_limit_weekly']) expect(provenUnpaid(code), code).toBe(true);
});

it.each([
  ['en', 'This BitSov build works only with a box on Bitcoin mainnet. This box uses another network, so BitSov will not use it. The pairing link is used: the right app needs a new one.'],
  ['da', 'Denne BitSov-version virker kun med en boks på Bitcoin mainnet. Boksen bruger et andet netværk, så BitSov bruger den ikke. Parringslinket er brugt: den rigtige app skal have et nyt.'],
] as const)('a box on another network: the line never says that nothing changed on the box, for the link is used (%s)', async (lang, said) => {
  setLanguagePref(lang);
  boxElsewhere({ node_status: () => ({ ready: false, node_id: null, error: null, mainnet_beta: true, network_refusal: 'not_mainnet' }) });
  dispose = render(() => <App />, host);
  await vi.waitFor(() => expect($('[data-network-refusal]')?.textContent).toBe(said));
});

it('the line at the top has a class of its own: nothing done to the test-money note can touch it', () => {
  setMainnetBuild(true);
  dispose = render(() => <MainnetBetaNote />, host);
  expect($('[data-mainnet-beta]')!.className).toBe('real-money-banner');
});
