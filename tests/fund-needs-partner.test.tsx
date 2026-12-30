/**
 * A box that names nobody it may have a channel with cannot send. Until it names somebody, no
 * page shows a deposit address or makes an invoice: its one line stands there instead. Where the
 * box has not said, money that may be real waits for the answer; test money is not held.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App, { Fund } from '../src/App';
import { copy, setLanguagePref } from '../src/i18n';
import { resetTestMoneyForTests, setMainnetBuild, setMoneyNetwork } from '../src/control/testMoney';
import {
  assumeWordsSavedForTests, fundingGate, fundingRefusal, fundingSource, hubHere, hubRemembered, markWordsSaved, partnerState, rememberHub,
  CHANNEL_PARTNER_UNREAD, NO_CHANNEL_PARTNER, WORDS_NOT_SAVED,
} from '../src/control/fundingGate';
import { hostText } from '../src/control/hostCopy';
import { WelcomeHome } from '../src/control/WelcomeHome';
import { LockedNode } from '../src/onboarding/LockedNode';
import type { Source } from '../src/control/source';
import type { ChannelPartners, NodeOverview, WalletOverview } from '../src/control/types';

const NODE = 'ab'.repeat(32);
const NOBODY = {
  en: 'Your box cannot send messages yet. Do not add money.',
  da: 'Din boks kan ikke sende beskeder endnu. Sæt ikke penge ind.',
} as const;
const NOT_SAID = {
  en: 'Your box has not said whether it can send messages yet. Do not add money.',
  da: 'Din boks har ikke sagt, om den kan sende beskeder endnu. Sæt ikke penge ind.',
} as const;
const ADDRESS = 'bc1qexampleaddressxxxxxxxxxxxxxxxxxxxxxx';
const walletOf = (partners?: ChannelPartners | null): WalletOverview =>
  ({ balance_msat: 0, lightning_outbound_msat: 0, onchain_total_sats: 0, channels: [], ...(partners === undefined ? {} : { channel_partners: partners }) });
const ONE = { named: 1, hub: false };
const NONE = { named: 0, hub: false };
/** As the host says it for a box that is not held to the names it lists: it has a channel already, or it takes one with anyone. */
const NOT_HELD = { named: 0, hub: false, beyond_names: true };
const CHANNEL = { channel_id: 'c1', peer_pubkey: `02${'b'.repeat(64)}`, capacity_msat: 24_000_000, local_balance_msat: 18_000_000, remote_balance_msat: 6_000_000, active: true };

let dispose: (() => void) | undefined;
let host: HTMLElement;
beforeEach(() => { resetTestMoneyForTests(); assumeWordsSavedForTests(false); setLanguagePref('en'); localStorage.clear(); host = document.createElement('div'); document.body.append(host); });
afterEach(() => { dispose?.(); dispose = undefined; host.remove(); vi.unstubAllGlobals(); resetTestMoneyForTests(); assumeWordsSavedForTests(true); setLanguagePref('en'); localStorage.clear(); });
const $ = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);
const settle = () => new Promise((done) => setTimeout(done, 120));

// ---- in the app, connected to a box elsewhere ----

type Reply = (args?: Record<string, unknown>) => unknown;
/** The app, paired with a box on another computer whose wallet read says `partners` (left out: the box did not say). */
function boxElsewhere(partners: ChannelPartners | undefined, network = 'bitcoin', beta = true, over: Record<string, Reply> = {}) {
  const calls: string[] = [];
  const replies: Record<string, Reply> = {
    node_status: () => ({ ready: true, node_id: NODE, error: null, mainnet_beta: beta }),
    pairing_status: () => ({ state: 'paired', scopes: ['read', 'receive'], short_code: null, code_from_node: false, reason: null, remote: true, bootstrap: null, trust_acknowledged_node_id: null }),
    trust_acknowledge: () => true,
    node_overview: () => ({ node_id: NODE, status: 'ok', version: 'api v2', connected_peers: 0, e2ee_sessions: 0, pending_deliveries: 0, lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), network }),
    peers_list: () => [], rooms_list: () => [], messages_list: () => [], fund_state: () => null, live_link: () => null,
    payments_overview: () => walletOf(partners),
    funding_address: () => ({ address: ADDRESS, network, note: null }),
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
async function openApp() {
  dispose = render(() => <App />, host);
  await vi.waitFor(() => expect($('[data-trust-continue]')).not.toBeNull());
  $<HTMLButtonElement>('[data-trust-continue]')!.click();
  await vi.waitFor(() => expect($<HTMLButtonElement>('[data-profile]')?.disabled).toBe(false));
}
/** Wallet, Receive, and the on-chain way where it is offered. */
async function openReceive() {
  await openApp();
  $<HTMLButtonElement>('[data-profile]')!.click();
  await vi.waitFor(() => expect($('[data-open-wallet]')).not.toBeNull());
  $<HTMLButtonElement>('[data-open-wallet]')!.click();
  await vi.waitFor(() => expect($('[data-wallet-tab="receive"]')).not.toBeNull());
  $<HTMLButtonElement>('[data-wallet-tab="receive"]')!.click();
  await vi.waitFor(() => expect($('[data-wallet-receive]')).not.toBeNull());
  await settle();
  $<HTMLButtonElement>('[data-wallet-receive] [data-receive-how="onchain"]')?.click();
  await settle();
}

describe('the app for real bitcoin, its box on another computer', () => {
  it.each(['en', 'da'] as const)('a box that names nobody: no QR code and no address, one line instead (%s)', async (lang) => {
    setLanguagePref(lang);
    markWordsSaved(NODE);
    const { calls } = boxElsewhere(NONE);
    await openReceive();
    expect($('[data-wallet-qr]')).toBeNull();
    expect($('[data-receive-address]')).toBeNull();
    expect(calls).not.toContain('funding_address');
    expect(calls).not.toContain('invoice_create');
    expect($('[data-wallet-receive] [data-fund-no-partner="none"]')?.textContent).toBe(NOBODY[lang]);
    // Nothing to choose or fill in, and nothing about test money, a hub or a channel.
    expect($('[data-receive-how], [data-receive-amount], [data-receive-create], [data-fund-words]')).toBeNull();
    expect($('[data-wallet-receive]')!.textContent).not.toMatch(/test money|testpenge|hub|kanal|channel/i);
  });

  it('a box that names one person, and no hub: the address and its QR code as before', async () => {
    markWordsSaved(NODE);
    const { calls } = boxElsewhere(ONE);
    await openReceive();
    await vi.waitFor(() => expect($('[data-receive-address]')?.getAttribute('data-receive-address')).toBe(ADDRESS));
    expect($('[data-wallet-qr]')).not.toBeNull();
    expect($('[data-fund-no-partner]')).toBeNull();
    expect(calls.filter((c) => c === 'funding_address')).toHaveLength(1);
  });

  it('a box that has not said (an older box): a plain sentence, never an address or a spinner, and one button asks again', async () => {
    markWordsSaved(NODE);
    let said: ChannelPartners | undefined;
    const { calls } = boxElsewhere(undefined, 'bitcoin', true, { payments_overview: () => walletOf(said) });
    await openReceive();
    expect($('[data-wallet-receive] [data-fund-no-partner="unread"] p')?.textContent).toBe(NOT_SAID.en);
    expect($('[data-wallet-qr], [data-receive-address], [data-receive-how], .spinner, [data-spinner]')).toBeNull();
    expect(calls).not.toContain('funding_address');
    setLanguagePref('da');
    expect($('[data-fund-no-partner] p')?.textContent).toBe(NOT_SAID.da);
    // The box answers the next read: the form is there.
    said = ONE;
    const reads = calls.filter((c) => c === 'payments_overview').length;
    $<HTMLButtonElement>('[data-fund-partner-again]')!.click();
    await vi.waitFor(() => expect($('[data-wallet-receive] [data-receive-how="onchain"]')).not.toBeNull());
    expect(calls.filter((c) => c === 'payments_overview').length).toBe(reads + 1);
  });

  it('a box that names nobody but already has a channel is not told that it cannot send: the address as before', async () => {
    markWordsSaved(NODE);
    const { calls } = boxElsewhere(undefined, 'bitcoin', true, { payments_overview: () => ({ ...walletOf(NOT_HELD), balance_msat: 18_000_000, lightning_outbound_msat: 18_000_000, channels: [CHANNEL] }) });
    await openReceive();
    await vi.waitFor(() => expect($('[data-receive-address]')?.getAttribute('data-receive-address')).toBe(ADDRESS));
    expect($('[data-fund-no-partner]')).toBeNull();
    expect(host.textContent).not.toContain(NOBODY.en);
    expect(calls.filter((c) => c === 'funding_address')).toHaveLength(1);
  });

  it('Welcome does not ask for money either: "Add money" is off, with the same line', async () => {
    boxElsewhere(NONE);
    await openApp();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-welcome] button.money')?.disabled).toBe(true));
    expect($('[data-welcome] button.money')!.closest('article')!.querySelector('.hint')!.textContent).toBe(NOBODY.en);
  });
});

describe('test money', () => {
  it('a box that has not said is not held: as before', async () => {
    const { calls } = boxElsewhere(undefined, 'signet', false);
    await openReceive();
    await vi.waitFor(() => expect($('[data-receive-address]')).not.toBeNull());
    expect($('[data-fund-no-partner]')).toBeNull();
    expect(calls).toContain('funding_address');
  });

  it('a box with a starter hub: the address as before', async () => {
    const { calls } = boxElsewhere({ named: 1, hub: true }, 'signet', false);
    await openReceive();
    await vi.waitFor(() => expect($('[data-receive-address]')).not.toBeNull());
    expect($('[data-fund-no-partner]')).toBeNull();
    expect(calls).toContain('funding_address');
  });

  it('a box that takes a channel with anyone (a starter hub, or a test box set up that way) is not held: the address as before', async () => {
    const { calls } = boxElsewhere(NOT_HELD, 'signet', false);
    await openReceive();
    await vi.waitFor(() => expect($('[data-receive-address]')).not.toBeNull());
    expect($('[data-fund-no-partner]')).toBeNull();
    expect(calls).toContain('funding_address');
  });

  it('a box that says it names nobody is held there too: its money could not be used either', async () => {
    const { calls } = boxElsewhere(NONE, 'regtest', false);
    await openReceive();
    expect($('[data-wallet-receive] [data-fund-no-partner="none"]')?.textContent).toBe(NOBODY.en);
    expect(calls).not.toContain('funding_address');
  });
});

describe('the guard itself', () => {
  it('reads the wallet answer: somebody, nobody, or not said', () => {
    expect(partnerState(walletOf(ONE))).toBe('named');
    expect(partnerState(walletOf({ named: 3, hub: true }))).toBe('named');
    expect(partnerState(walletOf(NONE))).toBe('none');
    for (const silent of [null, undefined, walletOf(), walletOf(null), walletOf({ named: Number.NaN, hub: false }), walletOf({ named: -1, hub: false })]) {
      expect(partnerState(silent)).toBe('unread');
    }
  });

  it('a box that lists a channel, or is not held to its names, is never read as naming nobody', () => {
    const withChannel = { ...walletOf(NONE), channels: [CHANNEL] };
    expect(partnerState(withChannel)).toBe('named');
    expect(partnerState(walletOf(NOT_HELD))).toBe('named');
    for (const wallet of [withChannel, walletOf(NOT_HELD)]) {
      expect(fundingGate(NODE, wallet, true, null).partnerHeld).toBe(false);
      setMainnetBuild(true);
      expect(fundingGate(NODE, wallet, true, null).partnerHeld).toBe(false);
      setMainnetBuild(false);
    }
    // A channel does not turn an answer the box never gave into one.
    expect(partnerState({ ...walletOf(), channels: [CHANNEL] })).toBe('unread');
  });

  it('holds a known nobody everywhere, and an unknown answer only where money may be real', () => {
    const gate = (w: WalletOverview | null) => { const g = fundingGate(NODE, w, true, null); return [g.partner, g.partnerHeld]; };
    expect(gate(walletOf(NONE))).toEqual(['none', true]);
    expect(gate(walletOf(ONE))).toEqual(['named', false]);
    expect(gate(walletOf())).toEqual(['unread', false]);
    expect(gate(null)).toEqual(['unread', false]);
    setMoneyNetwork(NODE, 'bitcoin');
    expect(gate(walletOf())).toEqual(['unread', true]);
    expect(gate(walletOf(ONE))).toEqual(['named', false]);
    setMoneyNetwork(NODE, 'signet');
    expect(gate(walletOf())).toEqual(['unread', false]);
    setMainnetBuild(true);
    expect(gate(null)).toEqual(['unread', true]);
  });

  it('every call that makes a way for money to come in is refused with the line, before the box is asked for anything', async () => {
    const calls: string[] = [];
    const hit = (name: string) => async () => { calls.push(name); return name; };
    const source = { wallet: hit('wallet'), fundingAddress: hit('fundingAddress'), fundStart: hit('fundStart'), sponsorRequest: hit('sponsorRequest'),
      invoiceCreate: hit('invoiceCreate'), starterRequest: hit('starterRequest') } as unknown as Source;
    let wallet: WalletOverview | null = walletOf(NONE);
    const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false, wallet }), () => null);
    const asks = [() => guarded.fundingAddress(), () => guarded.fundStart(1), () => guarded.sponsorRequest('x'), () => guarded.invoiceCreate(1000, '')];
    for (const ask of asks) {
      const refused = await ask().catch((e: unknown) => e);
      expect(refused).toMatchObject({ code: NO_CHANNEL_PARTNER, message: NOBODY.en });
      expect(fundingRefusal(refused)).toBe(NOBODY.en);
    }
    setMainnetBuild(true);
    wallet = null;
    for (const ask of asks) expect(await ask().catch((e: unknown) => e)).toMatchObject({ code: CHANNEL_PARTNER_UNREAD, message: NOT_SAID.en });
    expect(calls).toEqual([]);
    // The hub's starter channel is no deposit: never held here.
    await guarded.starterRequest(NODE, 'id');
    // Somebody is named: the words come next, as before, and then the box is asked.
    wallet = walletOf(ONE);
    expect(await guarded.fundingAddress().catch((e: unknown) => e)).toMatchObject({ code: WORDS_NOT_SAVED });
    markWordsSaved(NODE);
    await guarded.fundingAddress();
    expect(calls).toEqual(['starterRequest', 'fundingAddress']);
  });

  it('ending a deposit under way is never held for a channel partner: it lets no more money in', async () => {
    const calls: unknown[][] = [];
    const source = { wallet: async () => walletOf(NONE), fundState: async () => null,
      fundStart: async (...args: unknown[]) => { calls.push(args); return null; } } as unknown as Source;
    setMainnetBuild(true);
    markWordsSaved(NODE);
    for (const wallet of [walletOf(NONE), null]) {
      const guarded = fundingSource(() => source, () => ({ nodeId: NODE, exempt: false, wallet }), () => null);
      // A new deposit is held, whether the box names nobody or has not said.
      expect(await guarded.fundStart(1).catch((e: unknown) => e)).toMatchObject({ code: wallet ? NO_CHANNEL_PARTNER : CHANNEL_PARTNER_UNREAD });
      // The stop reaches the box.
      await guarded.fundStart(0, undefined, true);
    }
    expect(calls).toEqual([[0, true, true], [0, true, true]]);
  });

  it('the deposit panel: no form and no address while the box names nobody; a deposit already seen stays in view', async () => {
    assumeWordsSavedForTests(true);
    const deposit = (step: string) => ({ current_step: step, tier: 'full', funding_address: 'bc1qfromstate', funding_amount_sats_required: 26_000,
      funding_amount_sats_received: step === 'funding_seen' ? 26_000 : 0, funding_evidence: null, funded: step === 'funding_seen' });
    let state: ReturnType<typeof deposit> | null = null;
    const fundStart = vi.fn();
    const fundingAddress = vi.fn();
    dispose = render(() => <Fund source={{ fundState: async () => state, fundingAddress, fundStart } as unknown as Source} ready={() => true}
      gate={() => fundingGate(NODE, walletOf(NONE), false, null)} />, host);
    await settle();
    expect($('[data-fund-no-partner="none"]')?.textContent).toBe(NOBODY.en);
    expect($('[data-fund-start], #amount')).toBeNull();
    dispose(); host.replaceChildren();
    state = deposit('awaiting_funding');
    dispose = render(() => <Fund source={{ fundState: async () => state, fundingAddress, fundStart } as unknown as Source} ready={() => true}
      gate={() => fundingGate(NODE, walletOf(NONE), false, null)} />, host);
    await settle();
    expect($('[data-fund-no-partner="none"]')?.textContent).toBe(NOBODY.en);
    expect(host.textContent).not.toContain('bc1qfromstate');
    expect($('svg.qr')).toBeNull();
    expect(fundStart).not.toHaveBeenCalled();
    expect(fundingAddress).not.toHaveBeenCalled();
    dispose(); host.replaceChildren();
    state = deposit('funding_seen');
    dispose = render(() => <Fund source={{ fundState: async () => state, fundingAddress, fundStart } as unknown as Source} ready={() => true}
      gate={() => fundingGate(NODE, walletOf(ONE), false, null)} />, host);
    await settle();
    // What used to promise a next step the app does not have.
    expect($('.funded .hint')?.textContent?.replace(/\s/g, ' ')).toBe('Your box observed 26 000 sats. The money is in your box.');
    setLanguagePref('da');
    expect($('.funded .hint')?.textContent?.replace(/\s/g, ' ')).toBe('Din boks har registreret 26 000 sats. Pengene er i din boks.');
  });

  it('Welcome: the card says the line and its button is off', () => {
    const overview = { lightning_available: true, capabilities: [] } as unknown as NodeOverview;
    dispose = render(() => <WelcomeHome overview={overview} moneyBlocked={false} walletReady onShare={() => {}} onMeet={() => {}} onAddContact={() => {}}
      onAddSats={() => {}} fundHeld={NOBODY.en} />, host);
    expect($<HTMLButtonElement>('button.money')!.disabled).toBe(true);
    expect($('button.money')!.closest('article')!.querySelector('.hint')!.textContent).toBe(NOBODY.en);
  });
});

describe('text about a hub stands only where there is one', () => {
  it('the box says so; not said keeps it with test money and drops it where money may be real', () => {
    expect(hubHere(walletOf({ named: 1, hub: true }))).toBe(true);
    expect(hubHere(walletOf(ONE))).toBe(false);
    expect(hubHere(walletOf(NONE))).toBe(false);
    expect(hubHere(walletOf())).toBe(true);
    expect(hubHere(null)).toBe(true);
    setMainnetBuild(true);
    expect(hubHere(null)).toBe(false);
    expect(hubHere(walletOf({ named: 1, hub: true }))).toBe(true);
  });

  it('a locked box cannot be asked: what it said last is kept for its locked screen', () => {
    expect(hubRemembered(NODE)).toBe(true);
    rememberHub(NODE, walletOf());
    expect(hubRemembered(NODE)).toBe(true);
    rememberHub(NODE.toUpperCase(), walletOf(ONE));
    expect(hubRemembered(NODE)).toBe(false);
    expect(hubRemembered('cd'.repeat(32))).toBe(true);
    rememberHub(NODE, walletOf({ named: 1, hub: true }));
    setMainnetBuild(true);
    expect(hubRemembered(NODE)).toBe(true);
    expect(hubRemembered('cd'.repeat(32))).toBe(false);
    expect(hubRemembered(null)).toBe(false);
  });

  it.each([[false, false], [true, true], [undefined, true]] as const)('the locked screen (hub %s): shown %s', (hub, shown) => {
    dispose = render(() => <LockedNode onUnlock={async () => {}} hub={hub} />, host);
    expect($('[data-node-locked]')).not.toBeNull();
    expect($('[data-hub-trust-info]') !== null).toBe(shown);
  });
});

describe('the sentences that promised a step the app does not have', () => {
  it('are gone, in both languages', () => {
    for (const lang of ['en', 'da'] as const) {
      const all = Object.values(copy[lang]).join('\n');
      expect(all).not.toMatch(/owner action|ejerhandling/i);
      expect(all).not.toMatch(/come next|Næste skridt er at åbne/);
      expect(all).not.toMatch(/move (them|it) into a channel|flyt (dem|den) til en kanal/);
    }
    expect(copy.en.walletOnchainMore).toBe('{0} sats stay put in the box.');
    expect(copy.da.walletOnchainMore).toBe('{0} sats bliver liggende i boksen.');
    expect(copy.en.walletOnchainMoreOne).toBe('1 sat stays put in the box.');
    expect(copy.da.walletOnchainMoreOne).toBe('1 sat bliver liggende i boksen.');
  });

  it('the host says the same lines, and they are put in Danish', () => {
    setLanguagePref('da');
    expect(hostText(NOBODY.en)).toBe(NOBODY.da);
    expect(hostText(NOT_SAID.en)).toBe(NOT_SAID.da);
  });
});
