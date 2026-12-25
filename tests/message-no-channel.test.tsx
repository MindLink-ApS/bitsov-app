/**
 * A box with no channel cannot pay for a message. The press on Send stops there, before Touch ID
 * is asked, as Ring already does for a call. Nothing is stopped while the wallet is not read, or
 * while the app itself is fetching the first channel, or on a box whose kind of wallet lists no
 * channels at all. The press never ends without a word.
 */
import { waitFor } from './helpers/fake-clock';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { setLanguagePref } from '../src/i18n';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { SAMPLE_PRESETS } from '../src/control/sample';
import { noteStarterWait } from '../src/control/starterWait';
import { resetTestMoneyForTests } from '../src/control/testMoney';
import { WelcomeHome } from '../src/control/WelcomeHome';
import type { BudgetView, SpendView } from '../src/control/types';

const OWN = '1'.repeat(64);
const A = 'a'.repeat(64);
const DAY = 86_400_000;
const NO_CHANNEL = { balance_msat: 0, lightning_outbound_msat: 0, onchain_total_sats: 0, channels: [] };
const ONE_CHANNEL = {
  balance_msat: 20_000_000, lightning_outbound_msat: 18_000_000, onchain_total_sats: 0,
  channels: [{ channel_id: 'c1', peer_pubkey: `02${'b'.repeat(64)}`, capacity_msat: 24_000_000, local_balance_msat: 18_000_000, remote_balance_msat: 6_000_000, active: true }],
};
const SAID = {
  en: ['The message was not sent and nothing was paid. Your box is not open for payments yet.', 'See what is missing'],
  da: ['Beskeden er ikke sendt, og intet er betalt. Din boks er ikke åbnet for betalinger endnu.', 'Se hvad der mangler'],
} as const;

const spendView = (state: SpendView['state'], extra: Partial<SpendView> = {}): SpendView =>
  ({ state, basis: null, open_until_ms: null, pending: null, window_ms: 600_000, granted_op: null, armed_by_request: null, ...extra });
const budget = (): BudgetView => ({
  paused: false, autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null }, waiting_for_owner: false, armed_by_request: null,
  preset: 'careful', ceiling_msat: 500_000, spent_msat: 0, unsettled_msat: 0, rows: [{ target: A, room: false, limit_msat: 50_000, spent_msat: 0 }],
  presets: SAMPLE_PRESETS, window_ms: DAY, max_daily_msat: 100_000_000, node_grant: null,
});

type Options = { wallet?: () => unknown; network?: string; mainnet?: boolean; backend?: string };
/** The app for real bitcoin, paired with a box on another computer: one contact, and a wallet as the box reports it. */
function boxElsewhere(opts: Options = {}) {
  resetContactsForTests();
  setPetname(A, 'Robin');
  const calls: { cmd: string; args: Record<string, unknown> | undefined }[] = [];
  const state = { spend: spendView('locked') };
  const price = 2000;
  const network = opts.network ?? 'bitcoin';
  const replies: Record<string, (args?: Record<string, unknown>) => unknown> = {
    node_status: () => ({ ready: true, node_id: OWN, error: null, mainnet_beta: opts.mainnet ?? true }),
    trust_acknowledge: () => true,
    pairing_status: () => ({ state: 'paired', scopes: ['read', 'receive'], short_code: 'ABCD-EFGH', code_from_node: true, reason: null, remote: true, bootstrap: null }),
    node_overview: () => ({
      node_id: OWN, network, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 1, pending_deliveries: 0, lightning_available: true,
      block_height: 1, uptime_secs: 1, lightning_backend: opts.backend ?? 'ldk', chain_backend: 'esplora', read_at: Date.now(), capabilities: [],
    }),
    peers_list: () => [{ node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null }],
    rooms_list: () => [],
    messages_list: () => [],
    price_quote: () => ({ kind: 0, own_msat: 0, peer_msat: price, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
    first_contact_quote: (args) => ({
      recipient: args!.peer as string, admission_msat: price, message_msat: price, max_routing_fee_msat: 0, total_msat: 2 * price,
      expires_at: Math.floor(Date.now() / 1000) + 60,
    }),
    payments_overview: () => (opts.wallet ? opts.wallet() : NO_CHANNEL),
    fund_state: () => null,
    device_key_status: () => ({ available: true, state: 'registered', fingerprint: 'AB', owner_action: null, expires_at_ms: null }),
    owner_device_keys: () => ({ device_keys: [{ fingerprint: 'AB', active: true }], cooldown_until: null }),
    owner_approvals_pending: () => [],
    spend_status: () => state.spend,
    budget_status: () => budget(),
    relation_approve: () => {
      state.spend = spendView('open', { basis: 'node_grant', open_until_ms: Date.now() + 600_000, granted_op: 'cd34', envelope_id: 'env-1' });
      return state.spend;
    },
    live_link: () => null,
    'plugin:event|listen': () => 1,
    'plugin:event|unlisten': () => null,
  };
  vi.stubGlobal('__TAURI_INTERNALS__', {
    transformCallback: () => 1,
    invoke: (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      const reply = replies[cmd];
      if (!reply) return Promise.reject(new Error(`unexpected ${cmd}`));
      try { return Promise.resolve(reply(args)); } catch (e) { return Promise.reject(e); }
    },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  return { used: (cmd: string) => calls.filter((c) => c.cmd === cmd) };
}

let dispose: (() => void) | undefined;
let mount: HTMLElement;
beforeEach(() => { vi.useFakeTimers(); resetTestMoneyForTests(); noteStarterWait(null); setLanguagePref('en'); });
afterEach(() => {
  dispose?.(); dispose = undefined; mount?.remove();
  noteStarterWait(null); resetTestMoneyForTests(); setLanguagePref('en');
  vi.unstubAllGlobals(); vi.useRealTimers();
});
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => mount.querySelector<T>(sel);

/** Opens the app in the chat with Robin and types a message. */
async function typed(words = 'gm Robin') {
  mount = document.createElement('div');
  document.body.appendChild(mount);
  dispose = render(() => <App />, mount);
  const confirm = (b: Element) => /I understand|Jeg forstår/.test(b.textContent ?? '');
  await waitFor(() => expect([...mount.querySelectorAll('button')].some(confirm)).toBe(true));
  [...mount.querySelectorAll<HTMLButtonElement>('button')].find(confirm)!.click();
  await waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
  const box = $<HTMLTextAreaElement>('[data-composer] textarea')!;
  box.value = words;
  box.dispatchEvent(new Event('input', { bubbles: true }));
  await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
}

it.each(['en', 'da'] as const)('no channel, text typed, Send: Touch ID is not asked, and one line says why (%s)', async (lang) => {
  setLanguagePref(lang);
  const host = boxElsewhere();
  await typed();
  await waitFor(() => expect(host.used('payments_overview').length).toBeGreaterThan(0));
  await vi.advanceTimersByTimeAsync(200);
  $('[data-send]')!.click();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(host.used('relation_approve')).toHaveLength(0);
  expect($('[data-message-no-channel] p')?.textContent).toBe(SAID[lang][0]);
  expect($('[data-message-no-channel-see]')?.textContent).toBe(SAID[lang][1]);
  // Nothing by the field promises a Touch ID that is not asked, and the words stay in the field.
  expect($('[data-composer]')!.textContent).not.toMatch(/Touch ID/);
  expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('gm Robin');
  expect(host.used('message_send')).toHaveLength(0);
  // The new lines name no channel: that word stays behind an info mark.
  expect(mount.querySelector('[data-message-no-channel]')!.textContent).not.toMatch(/kanal|channel/i);
  expect(mount.textContent).not.toMatch(/test money|testpenge/i);
  $('[data-message-no-channel-see]')!.click();
  await waitFor(() => expect($('[data-wallet-receive]')).not.toBeNull());
});

it('a box with a channel asks for Touch ID as before', async () => {
  const host = boxElsewhere({ wallet: () => ONE_CHANNEL });
  await typed();
  await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve with Touch ID'));
  $('[data-send]')!.click();
  await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));
  expect($('[data-message-no-channel]')).toBeNull();
});

it('a wallet that could not be read stops nothing: unknown is not empty', async () => {
  const host = boxElsewhere({ wallet: () => { throw { code: 'node_unreachable', message: 'The wallet could not be read.' }; } });
  await typed();
  await waitFor(() => expect(host.used('payments_overview').length).toBeGreaterThan(0));
  await vi.advanceTimersByTimeAsync(200);
  $('[data-send]')!.click();
  await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));
  expect($('[data-message-no-channel]')).toBeNull();
});

it.each(['shared_mock', 'mock', 'lnbits'])('a box whose kind of wallet lists no channels at all (%s) sends as before: its empty list says nothing', async (backend) => {
  // Such a box pays without any channel of its own to list; the host sums "outbound" from that same empty list.
  const host = boxElsewhere({ backend, network: 'regtest', mainnet: false, wallet: () => ({ ...NO_CHANNEL, balance_msat: 20_000_000 }) });
  await typed();
  await waitFor(() => expect(host.used('payments_overview').length).toBeGreaterThan(0));
  await vi.advanceTimersByTimeAsync(200);
  $('[data-send]')!.click();
  await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));
  expect($('[data-message-no-channel]')).toBeNull();
});

it('no channel, and the box cannot be asked again at the press: the line still says why, and the next press asks for no Touch ID either', async () => {
  let reachable = true;
  const host = boxElsewhere({ wallet: () => { if (!reachable) throw { code: 'node_unreachable', message: 'The wallet could not be read.' }; return NO_CHANNEL; } });
  await typed();
  await waitFor(() => expect(host.used('payments_overview').length).toBeGreaterThan(0));
  await vi.advanceTimersByTimeAsync(200);
  reachable = false;
  for (const press of [1, 2]) {
    const read = host.used('payments_overview').length;
    $('[data-send]')!.click();
    await vi.advanceTimersByTimeAsync(1_000);
    // The box was asked again at the press, and its last answer stands when it does not answer.
    expect(host.used('payments_overview').length, `press ${press}`).toBeGreaterThan(read);
    expect(host.used('relation_approve'), `press ${press}`).toHaveLength(0);
    expect($('[data-message-no-channel] p')?.textContent, `press ${press}`).toBe(SAID.en[0]);
    expect($('[data-send]')!.textContent, `press ${press}`).toBe('Send');
    expect($('[data-composer]')!.textContent, `press ${press}`).not.toMatch(/Touch ID/);
  }
  expect(host.used('message_send')).toHaveLength(0);
  expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('gm Robin');
});

it('a first channel that came since the last read: nothing is sent on that press, one line says Send changed, and the next press asks as usual', async () => {
  let wallet: unknown = NO_CHANNEL;
  const host = boxElsewhere({ wallet: () => wallet });
  await typed();
  await waitFor(() => expect(host.used('payments_overview').length).toBeGreaterThan(0));
  await vi.advanceTimersByTimeAsync(200);
  expect($('[data-send]')!.textContent).toBe('Send');
  wallet = ONE_CHANNEL;
  $('[data-send]')!.click();
  await vi.advanceTimersByTimeAsync(1_000);
  // The press saw neither a price nor an approval: it asks for none and sends nothing, and says so.
  expect(host.used('relation_approve')).toHaveLength(0);
  expect(host.used('message_send')).toHaveLength(0);
  expect($('[data-message-no-channel]')).toBeNull();
  expect($('[data-composer-note]')?.textContent).toBe('Send changed after you pressed, so nothing was sent. Check it and press Send.');
  expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('gm Robin');
  await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve with Touch ID'));
  $('[data-send]')!.click();
  await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));
});

it('the line answers one press: after a channel came and went again, it is not said by itself', async () => {
  let wallet: unknown = NO_CHANNEL;
  const host = boxElsewhere({ wallet: () => wallet });
  await typed();
  await waitFor(() => expect(host.used('payments_overview').length).toBeGreaterThan(0));
  await vi.advanceTimersByTimeAsync(200);
  $('[data-send]')!.click();
  await vi.advanceTimersByTimeAsync(1_000);
  expect($('[data-message-no-channel] p')?.textContent).toBe(SAID.en[0]);
  // The channel opens: the wallet's own poll learns of it, and the line goes.
  wallet = ONE_CHANNEL;
  await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve with Touch ID'), { timeout: 60_000 });
  expect($('[data-message-no-channel]')).toBeNull();
  // Later the channel is closed, and the wallet lists none again.
  wallet = NO_CHANNEL;
  await waitFor(() => expect($('[data-send]')!.textContent).toBe('Send'), { timeout: 60_000 });
  await vi.advanceTimersByTimeAsync(1_000);
  expect($('[data-message-no-channel]')).toBeNull();
  // The next press says it again.
  $('[data-send]')!.click();
  await vi.advanceTimersByTimeAsync(1_000);
  expect($('[data-message-no-channel] p')?.textContent).toBe(SAID.en[0]);
  expect(host.used('relation_approve')).toHaveLength(0);
});

it('test money while the app itself fetches the first channel: as before, the starter line and no new stop', async () => {
  const host = boxElsewhere({ network: 'signet', mainnet: false });
  noteStarterWait({ nodeId: OWN, word: 'venter', late: false });
  await typed();
  await waitFor(() => expect(host.used('payments_overview').length).toBeGreaterThan(0));
  await waitFor(() => expect($('[data-starter-wait]')).not.toBeNull());
  $('[data-send]')!.click();
  await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));
  expect($('[data-message-no-channel]')).toBeNull();
});

it.each([[true, false], [false, true]] as const)('"I have a code" is offered only where the box takes one (taken only on the box’s own computer: %s)', (onTheBoxOnly, offered) => {
  mount = document.createElement('div');
  document.body.appendChild(mount);
  dispose = render(() => <WelcomeHome overview={null} moneyBlocked={false} walletReady onShare={() => {}} onMeet={() => {}} onAddContact={() => {}}
    onAddSats={() => {}} invitesOnTheBoxOnly={onTheBoxOnly} />, mount);
  expect($('[data-welcome-meet="added"]')).not.toBeNull();
  expect($('[data-welcome-meet="paste"]') !== null).toBe(offered);
});
