import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { waitFor } from './helpers/fake-clock';
import App from '../src/App';
import { setLanguagePref } from '../src/i18n';
import { setDenom } from '../src/control/prefs';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { ENVELOPE_BUDGET_MSAT, contactTermsText, envelopePerAct } from '../src/control/contactTerms';
import { TouchApproval } from '../src/control/Shell';
import { RELATION_ENVELOPE_ID_CAPABILITY } from '../src/control/ownerApproval';
import { SAMPLE_PRESETS } from '../src/control/sample';
import type { PairingView } from '../src/onboarding/pairing';
import type { BudgetView, NodeOverview, Peer, PriceQuote, SendReceipt, SpendView } from '../src/control/types';

interface FixtureCase {
  name: string;
  peer: string;
  quoted_msat: number | null;
  budget_msat?: number | null;
  sentence: string;
}

const FIXTURE_CASES: FixtureCase[] = JSON.parse(
  readFileSync(join(__dirname, 'fixtures/contact-intent-terms.json'), 'utf8'),
);

const OWN = '1'.repeat(64);
const DAY = 86_400_000;

const paired: PairingView = {
  state: 'paired',
  scopes: ['read', 'receive'],
  short_code: 'ABCD-EFGH',
  code_from_node: true,
  reason: null,
  remote: true,
  bootstrap: null,
};

const spendView = (state: SpendView['state'], extra: Partial<SpendView> = {}): SpendView => ({
  state,
  basis: null,
  open_until_ms: null,
  pending: null,
  window_ms: 600_000,
  granted_op: null,
  armed_by_request: null,
  ...extra,
});

const baseBudget = (peer: string, extra: Partial<BudgetView> = {}): BudgetView => ({
  paused: false,
  autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null },
  waiting_for_owner: false,
  armed_by_request: null,
  preset: 'careful',
  ceiling_msat: 500_000,
  spent_msat: 0,
  unsettled_msat: 0,
  rows: [{ target: peer, room: false, limit_msat: 50_000, spent_msat: 0 }],
  presets: SAMPLE_PRESETS,
  window_ms: DAY,
  max_daily_msat: 100_000_000,
  node_grant: null,
  ...extra,
});

const baseOverview = (nodeId: string, capabilities: string[]): NodeOverview => ({
  node_id: nodeId,
  status: 'ok',
  version: 'api v2',
  connected_peers: 1,
  e2ee_sessions: 1,
  pending_deliveries: 0,
  lightning_available: true,
  block_height: 1,
  uptime_secs: 1,
  lightning_backend: 'ldk',
  chain_backend: 'esplora',
  read_at: Date.now(),
  capabilities,
});

type HostOptions = {
  peer?: string;
  peerName?: string;
  capabilities?: string[];
  messages?: unknown[];
  priceQuote?: () => PriceQuote;
  doorTotalMsat?: number;
  initialSpend?: SpendView;
  initialBudget?: Partial<BudgetView>;
  budgetStatus?: (current: BudgetView) => BudgetView | Promise<BudgetView>;
};

function stubHost(opts: HostOptions = {}) {
  const peer = opts.peer ?? 'ab12cd34000000000000000000000000000000000000000000000000ef56ab78';
  const peerName = opts.peerName ?? 'Robin';
  resetContactsForTests();
  setPetname(peer, peerName);

  const calls: { cmd: string; args: Record<string, unknown> | undefined }[] = [];
  const state = {
    spend: opts.initialSpend ?? spendView('locked'),
    budget: baseBudget(peer, opts.initialBudget),
  };
  const capabilities = opts.capabilities ?? [RELATION_ENVELOPE_ID_CAPABILITY];
  const peers: Peer[] = [{ node_id: peer, addr: null, label: peerName, connected: true, fingerprint: null }];
  const quote = () =>
    opts.priceQuote
      ? opts.priceQuote()
      : { kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false };

  const REPLIES: Record<string, (args?: Record<string, unknown>) => unknown> = {
    node_status: () => ({ ready: true, node_id: OWN, error: null }),
    trust_acknowledge: () => true,
    pairing_status: () => paired,
    node_overview: () => baseOverview(OWN, capabilities),
    peers_list: () => peers,
    rooms_list: () => [],
    messages_list: () => opts.messages ?? [],
    price_quote: () => quote(),
    first_contact_quote: (args) => {
      const total = opts.doorTotalMsat ?? quote().peer_msat ?? 2000;
      return {
        recipient: args!.peer as string,
        admission_msat: 0,
        message_msat: total,
        max_routing_fee_msat: 0,
        total_msat: total,
        expires_at: Math.floor(Date.now() / 1000) + 60,
      };
    },
    payments_overview: () => ({ balance_msat: 1_000_000, lightning_outbound_msat: 500_000, channels: [] }),
    fund_state: () => null,
    device_key_status: () => ({ available: true, state: 'registered', fingerprint: 'AB', owner_action: null, expires_at_ms: null }),
    owner_device_keys: () => ({ device_keys: [{ fingerprint: 'AB', active: true }], cooldown_until: null }),
    owner_approvals_pending: () => [],
    spend_status: () => state.spend,
    budget_status: () => (opts.budgetStatus ? opts.budgetStatus(state.budget) : state.budget),
    relation_approve: (args) => {
      const target = (args!.peer as string).toLowerCase();
      const budgetMsat = (args!.budget_msat as number | null) ?? ENVELOPE_BUDGET_MSAT;
      const perAct = (args!.per_act_max_msat as number | null) ?? ENVELOPE_BUDGET_MSAT;
      const until = Date.now() + DAY;
      state.spend = spendView('open', {
        basis: 'node_grant',
        open_until_ms: Date.now() + 600_000,
        granted_op: 'cd34',
        armed_by_request: null,
        envelope_id: 'env-1',
      });
      state.budget = {
        ...state.budget,
        node_grant: {
          budget_msat: budgetMsat,
          remaining_msat: budgetMsat,
          per_call_max_msat: perAct,
          message_per_payment_max_msat: perAct,
          expires_at_ms: until,
          envelopes: { [target]: until },
          envelope_id_by_recipient: { [target]: 'env-1' },
        },
      };
      return state.spend;
    },
    message_send: (args): SendReceipt => ({
      message_id: 'm1',
      recipient: args!.recipient as string,
      is_room: false,
      delivered: true,
      amount_msat: 2000,
      fee_paid_msat: 0,
      sent_at_ms: Date.now(),
    }),
    live_link: () => null,
    'plugin:event|listen': () => 1,
    'plugin:event|unlisten': () => null,
  };

  vi.stubGlobal('__TAURI_INTERNALS__', {
    invoke: (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      if (!(cmd in REPLIES)) return Promise.reject({ code: 'unhandled', message: `Unhandled command: ${cmd}` });
      return Promise.resolve(REPLIES[cmd](args));
    },
    transformCallback: () => 1,
    unregisterCallback: () => {},
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });

  return {
    peer,
    used: (cmd: string) => calls.filter((c) => c.cmd === cmd),
  };
}

let dispose: (() => void) | undefined;
let mount: HTMLElement | undefined;

const $ = <T extends Element = HTMLElement>(sel: string) => mount!.querySelector<T>(sel);

function closeApp() {
  dispose?.();
  dispose = undefined;
  mount?.remove();
  mount = undefined;
}

async function openApp(peer: string) {
  mount = document.createElement('div');
  document.body.appendChild(mount);
  dispose = render(() => <App />, mount);
  const confirm = (b: Element) => /I understand|Jeg forstår/.test(b.textContent ?? '');
  await waitFor(() => expect([...mount!.querySelectorAll('button')].some(confirm)).toBe(true));
  [...mount!.querySelectorAll<HTMLButtonElement>('button')].find(confirm)!.click();
  await waitFor(() => expect($(`[data-track="peer:${peer}"]`)?.getAttribute('aria-current')).toBe('true'));
}

function typeDraft(text: string) {
  const input = $<HTMLTextAreaElement>('[data-composer] textarea')!;
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-04-06T12:00:00Z'));
  localStorage.clear();
  setLanguagePref('en');
  setDenom('sats');
});

afterEach(() => {
  closeApp();
  localStorage.clear();
  setLanguagePref('en');
  setDenom('sats');
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('touch-send-first contact terms (flag off)', () => {
  it('renders no terms line and calls relationApprove with (peer, null, raw) unchanged', async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '0');
    const host = stubHost({
      // Above the 200_000 budget: proves flag-off passes raw 500_000 without clamping and null budget.
      priceQuote: () => ({ kind: 0, own_msat: 1000, peer_msat: 500_000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
    });

    await openApp(host.peer);
    typeDraft('hello');
    await waitFor(() => {
      const btn = $<HTMLButtonElement>('[data-send]')!;
      expect(btn.disabled).toBe(false);
      expect(btn.textContent).toBe('Approve with Touch ID');
    });

    expect($('[data-touch-terms]')).toBeNull();
    expect($('[data-touch-approval]')).not.toBeNull();
    expect($('[data-touch-peer]')?.textContent).toBe(`${host.peer.slice(0, 8)}…${host.peer.slice(-8)}`);
    expect($('[data-touch-detail] button')?.textContent).toContain('Details');

    $('[data-send]')!.click();
    await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));
    expect(host.used('relation_approve')[0].args).toEqual({
      peer: host.peer,
      budget_msat: null,
      per_act_max_msat: 500_000,
    });
  });
});

describe('touch-send-first contact terms (flag on)', () => {
  const defaultBudgetFixtureCases = FIXTURE_CASES.filter(
    (c) => c.budget_msat == null && c.quoted_msat !== null && c.peer.length === 64,
  );

  it.each(defaultBudgetFixtureCases)(
    'shows exact fixture values and signs the same budget and per-message cap ($name)',
    async (fixtureCase) => {
      vi.stubEnv('VITE_TOUCH_SEND_FIRST', '1');
      const quoted = fixtureCase.quoted_msat!;
      const expected = contactTermsText(fixtureCase.peer, quoted);
      expect(expected.sentence).toBe(fixtureCase.sentence);

      const host = stubHost({
        peer: fixtureCase.peer,
        peerName: 'Robin',
        priceQuote: () => ({
          kind: 0,
          own_msat: 1000,
          peer_msat: quoted,
          peer_age_secs: 30,
          max_routing_fee_msat: 0,
          peer_stale: false,
        }),
      });

      await openApp(host.peer);
      typeDraft('hello');
      await waitFor(() => {
        const btn = $<HTMLButtonElement>('[data-send]')!;
        expect(btn.disabled).toBe(false);
        expect(btn.textContent).toBe('Approve & send');
      });

      const approval = $('[data-touch-approval]');
      expect(approval).not.toBeNull();
      const line = $('[data-touch-terms]');
      expect(line).not.toBeNull();
      expect(approval!.contains(line!)).toBe(true);
      expect(line!.textContent).toBe(
        `Approve paying up to ${expected.budgetText} in total for up to 24 hours, at most ${expected.perActText} per message, to Robin (${expected.peerKey})`,
      );
      // Same amounts and node key as the Rust Touch ID sentence.
      expect(line!.textContent).toContain(expected.budgetText);
      expect(line!.textContent).toContain(expected.perActText);
      expect(line!.textContent).toContain(`Robin (${expected.peerKey})`);
      // Exact Rust sentence without the local petname matches the fixture word for word.
      expect(line!.textContent!.replace(`Robin (${expected.peerKey})`, expected.peerKey).toLowerCase()).toBe(
        fixtureCase.sentence,
      );

      // TouchApproval keeps its Details toggle and node explanation.
      const toggle = $<HTMLButtonElement>('[data-touch-detail] button');
      expect(toggle).not.toBeNull();
      expect(toggle!.textContent).toContain('Details');
      expect(toggle!.getAttribute('aria-expanded')).toBe('false');
      const detail = $<HTMLParagraphElement>('[data-touch-detail] p');
      expect(detail).not.toBeNull();
      expect(detail!.hidden).toBe(true);
      toggle!.click();
      expect(toggle!.getAttribute('aria-expanded')).toBe('true');
      expect(detail!.hidden).toBe(false);
      expect(detail!.textContent).toContain(expected.peerKey);
      expect(detail!.textContent).toContain('Your node checks every payment against them');

      // Clicking Approve & send passes the exact budget and clamped per-message values shown.
      $('[data-send]')!.click();
      await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));
      expect(host.used('relation_approve')[0].args).toEqual({
        peer: fixtureCase.peer,
        budget_msat: expected.budgetMsat,
        per_act_max_msat: expected.perActMsat,
      });
      expect(expected.budgetMsat).toBe(ENVELOPE_BUDGET_MSAT);
      expect(expected.perActMsat).toBe(envelopePerAct(quoted, ENVELOPE_BUDGET_MSAT));
    },
  );

  it('shows Danish copy with the same amounts and node key', async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '1');
    setLanguagePref('da');
    const peer = '11223344556677889900aabbccddeeff00112233445566778899aabbccddeeff';
    const expected = contactTermsText(peer, 21_187);

    const host = stubHost({
      peer,
      peerName: 'Robin',
      priceQuote: () => ({
        kind: 0,
        own_msat: 1000,
        peer_msat: 21_187,
        peer_age_secs: 30,
        max_routing_fee_msat: 0,
        peer_stale: false,
      }),
    });

    await openApp(host.peer);
    typeDraft('hej');
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Godkend & send'));

    const line = $('[data-touch-terms]');
    expect(line).not.toBeNull();
    expect(line!.textContent).toBe(
      `Godkend betaling på op til ${expected.budgetText} i alt i op til 24 timer, højst ${expected.perActText} pr. besked, til Robin (${expected.peerKey})`,
    );
    expect(line!.textContent).toContain('200 sats');
    expect(line!.textContent).toContain('21\u202f187 msat');
    expect(line!.textContent).toContain('Robin (node 11223344…ccddeeff)');
  });

  it('keeps the exact Rust-formatted sats/msat amounts even in BTC denomination mode', async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '1');
    setDenom('btc');
    const peer = '11223344556677889900aabbccddeeff00112233445566778899aabbccddeeff';
    const expected = contactTermsText(peer, 21_187);

    const host = stubHost({
      peer,
      peerName: 'Robin',
      priceQuote: () => ({
        kind: 0,
        own_msat: 1000,
        peer_msat: 21_187,
        peer_age_secs: 30,
        max_routing_fee_msat: 0,
        peer_stale: false,
      }),
    });

    await openApp(host.peer);
    typeDraft('hello');
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve & send'));

    const line = $('[data-touch-terms]');
    expect(line).not.toBeNull();
    expect(line!.textContent).toContain(expected.budgetText);
    expect(line!.textContent).toContain(expected.perActText);
    expect(line!.textContent).not.toContain('BTC');
  });

  it('hides the terms line whenever the button is not showing the touch label', async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '1');

    // 1) Empty draft: button says "Approve with Touch ID", not "Approve & send".
    const host1 = stubHost({ capabilities: [RELATION_ENVELOPE_ID_CAPABILITY] });
    await openApp(host1.peer);
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve with Touch ID'));
    expect($('[data-touch-terms]')).toBeNull();

    // Typing a draft shows the touch label and the terms line.
    typeDraft('hello');
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve & send'));
    expect($('[data-touch-terms]')).not.toBeNull();

    // Clearing the draft hides it again.
    typeDraft('');
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve with Touch ID'));
    expect($('[data-touch-terms]')).toBeNull();

    // 2) Capability absent: button stays "Approve with Touch ID" even with a draft.
    closeApp();
    const host2 = stubHost({ capabilities: [] });
    await openApp(host2.peer);
    typeDraft('hello');
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve with Touch ID'));
    expect($('[data-touch-terms]')).toBeNull();

    // 3) Live grant already present: button says "Send".
    closeApp();
    const peer = 'ab12cd34000000000000000000000000000000000000000000000000ef56ab78';
    const host3 = stubHost({
      peer,
      initialSpend: spendView('open', { basis: 'node_grant', open_until_ms: Date.now() + 600_000 }),
      initialBudget: {
        node_grant: {
          budget_msat: 200_000,
          remaining_msat: 180_000,
          per_call_max_msat: 10_000,
          message_per_payment_max_msat: 10_000,
          expires_at_ms: Date.now() + DAY,
          envelopes: { [peer]: Date.now() + DAY },
          envelope_id_by_recipient: { [peer]: 'env-1' },
        },
      },
    });
    await openApp(host3.peer);
    typeDraft('hello');
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Send'));
    expect($('[data-touch-terms]')).toBeNull();

    // 4) Non-message mode (e.g. Pay): no touch label, no terms line.
    closeApp();
    const host4 = stubHost({ capabilities: [RELATION_ENVELOPE_ID_CAPABILITY] });
    await openApp(host4.peer);
    typeDraft('hello');
    await waitFor(() => expect($('[data-touch-terms]')).not.toBeNull());
    $<HTMLButtonElement>('[data-composer-plus]')!.click();
    await waitFor(() => expect($('[data-composer-mode="pay"]')).not.toBeNull());
    $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
    await waitFor(() => expect($('[data-touch-terms]')).toBeNull());
  });

  it('TouchApproval renders unchanged when exactTerms is unset, and replaces only the summary line when set', () => {
    const peer = 'ab12cd34000000000000000000000000000000000000000000000000ef56ab78';
    mount = document.createElement('div');
    document.body.appendChild(mount);

    dispose = render(() => <TouchApproval peer={peer} name="Robin" priceMsat={2000} actions={{} as never} />, mount);
    expect($('[data-touch-terms]')).toBeNull();
    expect($('[data-touch-peer]')?.textContent).toBe('ab12cd34…ef56ab78');
    expect($('[data-touch-budget]')?.textContent).toBe('200 sats');
    expect($('[data-touch-per-act]')?.textContent).toBe('2 sats');
    expect($('[data-touch-detail] button')?.textContent).toContain('Details');

    closeApp();
    mount = document.createElement('div');
    document.body.appendChild(mount);
    const exact = 'Approve paying up to 200 sats in total for up to 24 hours, at most 2 sats per message, to Robin (node ab12cd34…ef56ab78)';
    dispose = render(
      () => <TouchApproval peer={peer} name="Robin" priceMsat={2000} actions={{} as never} exactTerms={exact} />,
      mount,
    );
    expect($('[data-touch-terms]')?.textContent).toBe(exact);
    expect($('[data-touch-peer]')).toBeNull();
    expect($('[data-touch-budget]')).toBeNull();
    expect($('[data-touch-per-act]')).toBeNull();
    const toggle = $<HTMLButtonElement>('[data-touch-detail] button')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect($('[data-touch-detail] p')?.textContent).toContain('node ab12cd34…ef56ab78');
  });
});
