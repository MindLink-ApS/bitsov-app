import { waitFor } from './helpers/fake-clock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import App from '../src/App';
import { setLanguagePref } from '../src/i18n';
import type { PairingView } from '../src/onboarding/pairing';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { ControlCenter, setShowLegacyRoomsUi } from '../src/control/Shell';
import { RELATION_ENVELOPE_ID_CAPABILITY } from '../src/control/ownerApproval';
import { touchSendFirstEnabled } from '../src/control/touchSendFirst';
import { SAMPLE_PRESETS, sampleSource } from '../src/control/sample';
import { hostSource, type Source } from '../src/control/source';
import type {
  BudgetView,
  FirstContactQuote,
  LiveEvent,
  NodeOverview,
  Peer,
  PriceQuote,
  SendReceipt,
  SpendView,
} from '../src/control/types';
import viteConfig, { touchSendFirstFlag } from '../vite.config';

// Runs entirely in virtual time, so its result is deterministic. Advancing 10 virtual minutes
// still fires every app interval (clock, 1 s ticks, the 3 s poll) many hundreds of times, which
// costs real CPU; on a loaded machine that went past vitest's 5 s wall-clock default with nothing
// wrong. The budget below only bounds that real work; it changes no assertion.
const SLOW_VIRTUAL_MS = 30_000;

const OWN = '1'.repeat(64);
const OWN2 = '2'.repeat(64);
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const DAY = 86_400_000;
const CONTINUE_MS = 10 * 60_000;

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

const baseBudget = (extra: Partial<BudgetView> = {}): BudgetView => ({
  paused: false,
  autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null },
  waiting_for_owner: false,
  armed_by_request: null,
  preset: 'careful',
  ceiling_msat: 500_000,
  spent_msat: 0,
  unsettled_msat: 0,
  rows: [{ target: A, room: false, limit_msat: 50_000, spent_msat: 0 }],
  presets: SAMPLE_PRESETS,
  window_ms: DAY,
  max_daily_msat: 100_000_000,
  node_grant: null,
  ...extra,
});

const baseOverview = (nodeId: string, capabilities: string[], network = 'signet'): NodeOverview => ({
  node_id: nodeId,
  network,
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
  capabilities?: string[];
  /** The network the node reports (default signet). */
  network?: string;
  overview?: () => NodeOverview | Promise<NodeOverview>;
  peers?: Peer[];
  rows?: BudgetView['rows'];
  messages?: unknown[];
  messagesList?: () => unknown[] | Promise<unknown[]>;
  priceQuote?: () => PriceQuote;
  doorQuote?: (peer: string) => FirstContactQuote;
  budgetStatus?: (current: BudgetView) => BudgetView | Promise<BudgetView>;
  relationApprove?: (args: Record<string, unknown>, state: { spend: SpendView; budget: BudgetView }) => SpendView | Promise<SpendView>;
  messageSend?: (args: Record<string, unknown>) => SendReceipt | Promise<SendReceipt>;
  initialSpend?: SpendView;
  initialBudget?: Partial<BudgetView>;
};

function stubHost(opts: HostOptions = {}) {
  resetContactsForTests();
  setPetname(A, 'Robin');
  setPetname(B, 'Sam');
  const calls: { cmd: string; args: Record<string, unknown> | undefined }[] = [];
  const callbacks = new Map<number, (e: unknown) => void>();
  const listeners = new Map<string, number[]>();
  const state = {
    spend: opts.initialSpend ?? spendView('locked'),
    budget: baseBudget({ ...(opts.rows !== undefined ? { rows: opts.rows } : {}), ...opts.initialBudget }),
  };
  const capabilities = opts.capabilities ?? [RELATION_ENVELOPE_ID_CAPABILITY];
  const peers = opts.peers ?? [{ node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null }];
  const REPLIES: Record<string, (args?: Record<string, unknown>) => unknown> = {
    node_status: () => ({ ready: true, node_id: OWN, error: null }),
    trust_acknowledge: () => true,
    pairing_status: () => paired,
    node_overview: () => (opts.overview ? opts.overview() : baseOverview(OWN, capabilities, opts.network)),
    peers_list: () => peers,
    rooms_list: () => [],
    messages_list: () => (opts.messagesList ? opts.messagesList() : (opts.messages ?? [])),
    price_quote: () =>
      opts.priceQuote
        ? opts.priceQuote()
        : { kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false },
    first_contact_quote: (args) =>
      opts.doorQuote
        ? opts.doorQuote(args!.peer as string)
        : {
            recipient: args!.peer as string,
            admission_msat: 1000,
            message_msat: 1000,
            max_routing_fee_msat: 0,
            total_msat: 2000,
            expires_at: Math.floor(Date.now() / 1000) + 60,
          },
    payments_overview: () => ({ balance_msat: 1_000_000, lightning_outbound_msat: 500_000, channels: [] }),
    fund_state: () => null,
    device_key_status: () => ({ available: true, state: 'registered', fingerprint: 'AB', owner_action: null, expires_at_ms: null }),
    owner_device_keys: () => ({ device_keys: [{ fingerprint: 'AB', active: true }], cooldown_until: null }),
    owner_approvals_pending: () => [],
    spend_status: () => state.spend,
    budget_status: () => (opts.budgetStatus ? opts.budgetStatus(state.budget) : state.budget),
    relation_approve: (args) => {
      if (opts.relationApprove) return opts.relationApprove(args ?? {}, state);
      const peer = (args!.peer as string).toLowerCase();
      const perAct = (args!.per_act_max_msat as number | null) ?? 200_000;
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
          budget_msat: 200_000,
          remaining_msat: 200_000,
          per_call_max_msat: perAct,
          message_per_payment_max_msat: perAct,
          expires_at_ms: until,
          envelopes: { [peer]: until },
          envelope_id_by_recipient: { [peer]: 'env-1' },
        },
      };
      return state.spend;
    },
    message_send: (args) => {
      if (opts.messageSend) return opts.messageSend(args ?? {});
      return {
        message_id: `sent-${calls.filter((c) => c.cmd === 'message_send').length}`,
        recipient: args!.recipient as string,
        is_room: Boolean(args!.is_room),
        delivered: true,
        amount_msat: 2000,
        sent_at_ms: Date.now(),
      };
    },
    live_link: () => null,
    'plugin:event|listen': (args) => {
      const ev = args!.event as string;
      const id = args!.handler as number;
      listeners.set(ev, [...(listeners.get(ev) ?? []), id]);
      return id;
    },
    'plugin:event|unlisten': () => null,
  };
  vi.stubGlobal('__TAURI_INTERNALS__', {
    transformCallback: (cb: (e: unknown) => void) => {
      const id = callbacks.size + 1;
      callbacks.set(id, cb);
      return id;
    },
    invoke: (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      const reply = REPLIES[cmd];
      if (!reply) return Promise.reject(new Error(`unexpected ${cmd}`));
      try {
        return Promise.resolve(reply(args));
      } catch (e) {
        return Promise.reject(e);
      }
    },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  const emitLive = (payload: LiveEvent) => {
    for (const id of listeners.get('node-live') ?? []) callbacks.get(id)?.({ event: 'node-live', id, payload });
  };
  return {
    calls,
    state,
    used: (cmd: string) => calls.filter((c) => c.cmd === cmd),
    emitLive,
  };
}

describe('VITE_TOUCH_SEND_FIRST build flag helpers', () => {
  it('defaults off unless set to the exact value "1"', () => {
    expect(touchSendFirstFlag({})).toBe('0');
    expect(touchSendFirstFlag({ VITE_TOUCH_SEND_FIRST: '' })).toBe('0');
    expect(touchSendFirstFlag({ VITE_TOUCH_SEND_FIRST: '0' })).toBe('0');
    expect(touchSendFirstFlag({ VITE_TOUCH_SEND_FIRST: 'true' })).toBe('0');
    expect(touchSendFirstFlag({ VITE_TOUCH_SEND_FIRST: 'yes' })).toBe('0');
    expect(touchSendFirstFlag({ BITSOV_BUILD_NETWORK: 'signet', VITE_TOUCH_SEND_FIRST: '1' })).toBe('1');
    expect(() => touchSendFirstFlag({ VITE_TOUCH_SEND_FIRST: '1' })).toThrow(/BITSOV_BUILD_NETWORK=signet or regtest/);
    expect((viteConfig as { define?: Record<string, unknown> }).define?.['import.meta.env.VITE_TOUCH_SEND_FIRST']).toBe(JSON.stringify(touchSendFirstFlag(process.env)));

    expect(touchSendFirstEnabled({})).toBe(false);
    expect(touchSendFirstEnabled({ VITE_TOUCH_SEND_FIRST: '' })).toBe(false);
    expect(touchSendFirstEnabled({ VITE_TOUCH_SEND_FIRST: '0' })).toBe(false);
    expect(touchSendFirstEnabled({ VITE_TOUCH_SEND_FIRST: 'true' })).toBe(false);
    expect(touchSendFirstEnabled({ VITE_TOUCH_SEND_FIRST: '1' })).toBe(true);
  });
});

describe('first-message Touch ID send (VITE_TOUCH_SEND_FIRST)', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    setShowLegacyRoomsUi(true);
  });

  afterEach(() => {
    setShowLegacyRoomsUi(false);
    setLanguagePref('en');
    dispose?.();
    dispose = undefined;
    mount?.remove();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => mount.querySelector<T>(sel);

  async function openApp() {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    const confirm = (b: Element) => /I understand|Jeg forstår/.test(b.textContent ?? '');
    await waitFor(() => expect([...mount.querySelectorAll('button')].some(confirm)).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find(confirm)!.click();
    await waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
  }

  function closeApp() {
    dispose?.();
    dispose = undefined;
    mount?.remove();
  }

  function typeDraft(text: string) {
    const box = $<HTMLTextAreaElement>('[data-composer] textarea')!;
    box.value = text;
    box.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it.each([undefined, '0', 'true'])('flag off (%s): unchanged plain flow, second press needed', async (val) => {
    if (val !== undefined) vi.stubEnv('VITE_TOUCH_SEND_FIRST', val);
    const host = stubHost();
    await openApp();
    typeDraft('gm Robin');
    await waitFor(() => {
      const btn = $<HTMLButtonElement>('[data-send]')!;
      expect(btn.disabled).toBe(false);
      expect(btn.textContent).toBe('Approve with Touch ID');
    });
    $('[data-send]')!.click();
    await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));
    await waitFor(() => expect($('[data-composer-note]')?.textContent).toBe('Approved. Press Send to send it.'));
    // Your own message came back after the approval: it is not an assistant's draft.
    expect(document.querySelector('[data-drafted]')).toBeNull();
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('gm Robin');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(host.used('message_send')).toHaveLength(0);

    // Second Send press dispatches the message.
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Send'));
    $('[data-send]')!.click();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
    expect(host.used('message_send')[0].args).toMatchObject({ plaintext: 'gm Robin' });
  });

  it('no envelope_id in the relation_approve response: plain flow, nothing sent', async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '1');
    const host = stubHost({
      relationApprove: (args, state) => {
        const peer = (args.peer as string).toLowerCase();
        const until = Date.now() + DAY;
        state.spend = spendView('open', { basis: 'node_grant', open_until_ms: Date.now() + 600_000, granted_op: 'cd34', envelope_id: null });
        state.budget = {
          ...state.budget,
          node_grant: {
            budget_msat: 200_000,
            remaining_msat: 200_000,
            per_call_max_msat: 200_000,
            expires_at_ms: until,
            envelopes: { [peer]: until },
            envelope_id_by_recipient: { [peer]: 'env-1' },
          },
        };
        return state.spend;
      },
    });
    await openApp();
    typeDraft('gm Robin');
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve & send'));
    $('[data-send]')!.click();
    await waitFor(() => expect($('[data-composer-note]')?.textContent).toBe('Approved. Press Send to send it.'));
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('gm Robin');
    expect($('[data-sending]')).toBeNull();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('mismatched envelope_id on the fresh read: nothing sent', async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '1');
    const host = stubHost({
      relationApprove: (args, state) => {
        const peer = (args.peer as string).toLowerCase();
        const until = Date.now() + DAY;
        state.spend = spendView('open', { basis: 'node_grant', open_until_ms: Date.now() + 600_000, granted_op: 'cd34', envelope_id: 'env-1' });
        state.budget = {
          ...state.budget,
          node_grant: {
            budget_msat: 200_000,
            remaining_msat: 200_000,
            per_call_max_msat: 200_000,
            expires_at_ms: until,
            envelopes: { [peer]: until },
            envelope_id_by_recipient: { [peer]: 'env-replaced' },
          },
        };
        return state.spend;
      },
    });
    await openApp();
    typeDraft('gm Robin');
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve & send'));
    $('[data-send]')!.click();
    await waitFor(() => expect($('[data-unsent-reason]')?.textContent).toContain('Touch ID'));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('stale budget read after approval: nothing sent', async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '1');
    let failBudgetAfterApprove = false;
    const host = stubHost({
      budgetStatus: (current) => {
        if (failBudgetAfterApprove) throw { code: 'node_unreachable', message: 'Budget read failed.' };
        return current;
      },
      relationApprove: (args, state) => {
        const peer = (args.peer as string).toLowerCase();
        const until = Date.now() + DAY;
        state.spend = spendView('open', { basis: 'node_grant', open_until_ms: Date.now() + 600_000, granted_op: 'cd34', envelope_id: 'env-1' });
        state.budget = {
          ...state.budget,
          node_grant: {
            budget_msat: 200_000,
            remaining_msat: 200_000,
            per_call_max_msat: 200_000,
            expires_at_ms: until,
            envelopes: { [peer]: until },
            envelope_id_by_recipient: { [peer]: 'env-1' },
          },
        };
        failBudgetAfterApprove = true;
        return state.spend;
      },
    });
    await openApp();
    typeDraft('gm Robin');
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve & send'));
    $('[data-send]')!.click();
    await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));
    await waitFor(() => expect($('[data-budget-stale]')).not.toBeNull());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('price moved before dispatch: nothing sent (PRICE_MOVED)', async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '1');
    let peerPrice = 2000;
    let releaseFirst!: () => void;
    let releaseBlocker!: () => void;
    const firstSendGate = new Promise<void>((r) => { releaseFirst = r; });
    const blockerGate = new Promise<void>((r) => { releaseBlocker = r; });
    const sentTexts: string[] = [];
    const host = stubHost({
      // Prior outgoing message so bare price_quote drives the message price.
      messages: [{ id: 'm0', kind: 0, sender: OWN, recipient: A, timestamp: Date.now() - 10_000, plaintext: 'earlier', payment_amount_msat: 2000 }],
      initialSpend: spendView('open', { basis: 'node_grant', open_until_ms: Date.now() + 600_000, granted_op: 'open-0' }),
      priceQuote: () => ({ kind: 0, own_msat: 1000, peer_msat: peerPrice, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
      messageSend: async (args) => {
        const text = args.plaintext as string;
        sentTexts.push(text);
        if (text === 'first') {
          await firstSendGate;
          throw { code: 'price_changed', message: 'Their price changed. Nothing was paid.' };
        }
        if (text === 'blocker') {
          await blockerGate;
          return { message_id: 'sent-blocker', recipient: A, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() };
        }
        return { message_id: 'sent-2', recipient: A, is_room: false, delivered: true, amount_msat: peerPrice, sent_at_ms: Date.now() };
      },
    });
    await openApp();
    // Queue 'first' and 'blocker' on the open window while node_grant is still null.
    for (const words of ['first', 'blocker']) {
      typeDraft(words);
      await waitFor(() => expect($('[data-send]')!.textContent).toMatch(/^Send/));
      $('[data-send]')!.click();
    }
    await waitFor(() => expect(mount.querySelectorAll('[data-sending=""]').length).toBe(2));

    // Window locks while node_grant is still null -> first-message Touch ID path binds under the flag.
    host.state.spend = spendView('locked');
    await vi.advanceTimersByTimeAsync(3_500);
    typeDraft('second');
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve & send'));
    $('[data-send]')!.click();
    await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));
    await waitFor(() => expect(mount.querySelectorAll('[data-sending=""]').length).toBe(3));

    // 'first' fails with price_changed -> triggers loadPrice with the new higher price while 'blocker' holds the queue.
    peerPrice = 3000;
    releaseFirst();
    await waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('3000'));
    releaseBlocker();
    await waitFor(() => {
      const reasons = [...mount.querySelectorAll('[data-unsent-reason]')].map((el) => el.textContent ?? '');
      expect(reasons.some((r) => r.includes('The amount on Send changed before it was sent.'))).toBe(true);
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sentTexts).toEqual(['first', 'blocker']);
  });

  it('chat switched while waiting: nothing sent to the other contact', async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '1');
    let releaseApprove!: () => void;
    const approveGate = new Promise<void>((r) => { releaseApprove = r; });
    const host = stubHost({
      peers: [
        { node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null },
        { node_id: B, addr: null, label: 'Sam', connected: true, fingerprint: null },
      ],
      relationApprove: async (args, state) => {
        await approveGate;
        const peer = (args.peer as string).toLowerCase();
        const until = Date.now() + DAY;
        state.spend = spendView('open', { basis: 'node_grant', open_until_ms: Date.now() + 600_000, granted_op: 'cd34', envelope_id: 'env-1' });
        state.budget = {
          ...state.budget,
          node_grant: {
            budget_msat: 200_000,
            remaining_msat: 200_000,
            per_call_max_msat: 200_000,
            expires_at_ms: until,
            envelopes: { [peer]: until },
            envelope_id_by_recipient: { [peer]: 'env-1' },
          },
        };
        return state.spend;
      },
    });
    await openApp();
    typeDraft('only for Robin');
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve & send'));
    $('[data-send]')!.click();
    await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));

    // Switch to Sam while waiting for Touch ID.
    $(`[data-track="peer:${B}"]`)!.click();
    await waitFor(() => expect($(`[data-track="peer:${B}"]`)?.getAttribute('aria-current')).toBe('true'));

    releaseApprove();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(host.used('message_send')).toHaveLength(0);

    // Back in Robin's chat: unsent card, never dispatched to either contact.
    $(`[data-track="peer:${A}"]`)!.click();
    await waitFor(() => expect($('[data-unsent-reason]')?.textContent).toContain('You left this chat before it was approved.'));
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('wait expiry: nothing sent after 10 minutes', { timeout: SLOW_VIRTUAL_MS }, async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '1');
    let releaseApprove!: () => void;
    const approveGate = new Promise<void>((r) => { releaseApprove = r; });
    const host = stubHost({
      // Long door quote expiry so the 10-minute wait timer (not quote expiry) ends the wait.
      doorQuote: (peer) => ({
        recipient: peer,
        admission_msat: 1000,
        message_msat: 1000,
        max_routing_fee_msat: 0,
        total_msat: 2000,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      }),
      relationApprove: async (args, state) => {
        await approveGate;
        const peer = (args.peer as string).toLowerCase();
        const until = Date.now() + DAY;
        state.spend = spendView('open', { basis: 'node_grant', open_until_ms: Date.now() + 600_000, granted_op: 'cd34', envelope_id: 'env-1' });
        state.budget = {
          ...state.budget,
          node_grant: {
            budget_msat: 200_000,
            remaining_msat: 200_000,
            per_call_max_msat: 200_000,
            expires_at_ms: until,
            envelopes: { [peer]: until },
            envelope_id_by_recipient: { [peer]: 'env-1' },
          },
        };
        return state.spend;
      },
    });
    await openApp();
    typeDraft('wait too long');
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve & send'));
    $('[data-send]')!.click();
    await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));

    await vi.advanceTimersByTimeAsync(CONTINUE_MS + 1_000);
    await waitFor(() => expect($('[data-unsent-reason]')?.textContent).toContain('It was not approved within 10 minutes.'));

    releaseApprove();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('capability absent: falls back to plain flow', async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '1');
    const host = stubHost({ capabilities: ['owner_device_approval_v1'] });
    await openApp();
    typeDraft('gm Robin');
    await waitFor(() => {
      const btn = $<HTMLButtonElement>('[data-send]')!;
      expect(btn.disabled).toBe(false);
      expect(btn.textContent).toBe('Approve with Touch ID');
    });
    $('[data-send]')!.click();
    await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));
    await waitFor(() => expect($('[data-composer-note]')?.textContent).toBe('Approved. Press Send to send it.'));
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('gm Robin');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('capability read from before a node switch is dropped (plain flow)', async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '1');
    resetContactsForTests();
    setPetname(A, 'Robin');
    let currentOverview: NodeOverview = baseOverview(OWN, [RELATION_ENVELOPE_ID_CAPABILITY]);
    let holdNextOverview: Promise<NodeOverview> | null = null;
    let currentBudget: BudgetView = baseBudget();
    let currentSpend: SpendView = spendView('locked');
    const relationApprove = vi.fn(async (peer: string) => {
      const until = Date.now() + DAY;
      currentSpend = spendView('open', { basis: 'node_grant', open_until_ms: Date.now() + 600_000, granted_op: 'cd34', envelope_id: 'env-1' });
      currentBudget = {
        ...currentBudget,
        node_grant: {
          budget_msat: 200_000,
          remaining_msat: 200_000,
          per_call_max_msat: 200_000,
          expires_at_ms: until,
          envelopes: { [peer.toLowerCase()]: until },
          envelope_id_by_recipient: { [peer.toLowerCase()]: 'env-1' },
        },
      };
      return currentSpend;
    });
    const send = vi.fn(async () => ({ message_id: 'sent-1', recipient: A, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() }));
    const base = sampleSource({ firstLiveMs: 1e9 });
    const source = {
      ...base,
      nodeOverview: vi.fn(() => (holdNextOverview ? holdNextOverview : Promise.resolve(currentOverview))),
      peers: vi.fn(async () => [{ node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null }]),
      rooms: vi.fn(async () => []),
      messages: vi.fn(async () => []),
      priceQuote: vi.fn(async () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false })),
      firstContactQuote: vi.fn(async (peer: string) => ({
        recipient: peer,
        admission_msat: 1000,
        message_msat: 1000,
        max_routing_fee_msat: 0,
        total_msat: 2000,
        expires_at: Math.floor(Date.now() / 1000) + 60,
      })),
      deviceKeyStatus: vi.fn(async () => ({ available: true, state: 'registered' as const, fingerprint: 'AB', owner_action: null, expires_at_ms: null })),
      spendStatus: vi.fn(async () => currentSpend),
      budgetStatus: vi.fn(async () => currentBudget),
      relationApprove,
      send,
    };

    const [ownId, setOwnId] = createSignal(OWN);
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <ControlCenter source={source} remote active ready error={null} ownId={ownId()} firstRun={null} />, mount);

    await waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
    typeDraft('after switch');
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve & send'));

    // Switch to OWN2 while OWN2's overview has not confirmed (or even if an old OWN1 overview lingers).
    let resolveNode2!: (v: NodeOverview) => void;
    holdNextOverview = new Promise<NodeOverview>((r) => { resolveNode2 = r; });
    setOwnId(OWN2);
    // What was typed on the first box is gone with it; the same words are typed here.
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('');
    typeDraft('after switch');

    // Pre-switch capability from OWN1 is dropped immediately.
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve with Touch ID'));

    // Even if an overview carrying OWN1's node_id resolves for OWN2, it is rejected.
    resolveNode2(baseOverview(OWN, [RELATION_ENVELOPE_ID_CAPABILITY]));
    await vi.advanceTimersByTimeAsync(100);
    expect($('[data-send]')!.textContent).toBe('Approve with Touch ID');

    // Pressing Send runs the plain flow (nothing sent without a second press).
    $('[data-send]')!.click();
    await waitFor(() => expect(relationApprove).toHaveBeenCalledTimes(1));
    await waitFor(() => expect($('[data-composer-note]')?.textContent).toBe('Approved. Press Send to send it.'));
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('after switch');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(send).not.toHaveBeenCalled();
  });

  it('capability read from before a reconnect is dropped until confirmed again', async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '1');
    let holdPostReconnectOverview: Promise<NodeOverview> | null = null;
    const host = stubHost({
      overview: () => holdPostReconnectOverview ?? baseOverview(OWN, [RELATION_ENVELOPE_ID_CAPABILITY]),
    });
    await openApp();
    typeDraft('after reconnect');
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve & send'));

    // Link drops and reconnects while the post-reconnect overview has not resolved yet.
    holdPostReconnectOverview = new Promise<NodeOverview>(() => {});
    host.emitLive({ type: 'link', state: 'closed', detail: null });
    await waitFor(() => expect($('[data-budget-stale]')).not.toBeNull());
    host.emitLive({ type: 'link', state: 'open', detail: null });
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    expect($('[data-send]')!.textContent).toBe('Approve with Touch ID');

    $('[data-send]')!.click();
    await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));
    await waitFor(() => expect($('[data-composer-note]')?.textContent).toBe('Approved. Press Send to send it.'));
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('device_remote_unsupported (box free): restores text to composer, nothing sent, no "not approved" card', async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '1');
    const host = stubHost({
      relationApprove: () => {
        throw { code: 'device_remote_unsupported', message: 'Remote node does not support device approval.' };
      },
    });
    await openApp();
    typeDraft('keep my words');
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve & send'));
    $('[data-send]')!.click();
    await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));
    await waitFor(() => expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('keep my words'));

    expect($('[data-unsent]')).toBeNull();
    expect($('[data-unsent-reason]')).toBeNull();
    expect($('[data-sending]')).toBeNull();
    expect($('[data-composer-note]')?.textContent ?? '').not.toContain('Approved');
    expect($('[data-budget-error]')?.textContent ?? '').toContain("can't take device approvals over remote access yet");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('device_remote_unsupported (box busy): keeps recoverable Unsent card without "It was not approved."', async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '1');
    let rejectApprove!: (e: unknown) => void;
    const host = stubHost({
      relationApprove: () => new Promise((_, reject) => { rejectApprove = reject; }),
    });
    await openApp();
    typeDraft('first draft');
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve & send'));
    $('[data-send]')!.click();
    await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));

    // User starts typing something else while the approval call is in flight.
    typeDraft('newer draft');
    rejectApprove({ code: 'device_remote_unsupported', message: 'Remote node does not support device approval.' });

    await waitFor(() => expect($('[data-unsent]')).not.toBeNull());
    expect($('[data-unsent]')!.textContent).toContain('first draft');
    const reason = $('[data-unsent-reason]')!.textContent ?? '';
    expect(reason).not.toContain('It was not approved.');
    expect(reason).not.toContain('Approved');
    expect(reason).toContain("can't take device approvals over remote access yet");
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('newer draft');
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('first contact under the flag: dispatches door quote total (admission + message <= signed per-act) with no second door card', async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '1');
    const payments: { kind: 'admission' | 'message'; msat: number }[] = [];
    const host = stubHost({
      // Brand-new contact: no budget row and no outgoing message history.
      rows: [],
      messages: [],
      priceQuote: () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
      doorQuote: (peer) => ({
        recipient: peer,
        admission_msat: 3000,
        message_msat: 2000,
        max_routing_fee_msat: 0,
        total_msat: 5000,
        expires_at: Math.floor(Date.now() / 1000) + 60,
      }),
      messageSend: (args) => {
        payments.push({ kind: 'admission', msat: 3000 }, { kind: 'message', msat: 2000 });
        return {
          message_id: 'sent-first',
          recipient: args.recipient as string,
          is_room: false,
          delivered: true,
          amount_msat: 2000,
          readmission_msat: 3000,
          fee_paid_msat: 0,
          sent_at_ms: Date.now(),
        };
      },
    });
    await openApp();
    typeDraft('hello stranger');
    await waitFor(() => {
      const btn = $<HTMLButtonElement>('[data-send]')!;
      expect(btn.disabled).toBe(false);
      expect(btn.textContent).toBe('Approve & send');
    });

    $('[data-send]')!.click();
    await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1));

    const signedPerAct = host.used('relation_approve')[0].args!.per_act_max_msat as number;
    expect(signedPerAct).toBe(5000);
    expect(host.used('message_send')[0].args).toMatchObject({
      recipient: A,
      plaintext: 'hello stranger',
      max_msat: 5000,
    });
    // Dispatched ceiling is the door quote total (5000), not the bare message price (2000).
    expect(host.used('message_send')[0].args!.max_msat).not.toBe(2000);

    // Exactly one admission payment and one message payment, both <= signed per-act.
    const admissions = payments.filter((p) => p.kind === 'admission');
    const messages = payments.filter((p) => p.kind === 'message');
    expect(admissions).toHaveLength(1);
    expect(messages).toHaveLength(1);
    expect(admissions[0].msat).toBeLessThanOrEqual(signedPerAct);
    expect(messages[0].msat).toBeLessThanOrEqual(signedPerAct);

    // No second door card or extra owner approval request.
    expect($('[data-first-contact]')).toBeNull();
    expect($('[data-first-spend-sheet]')).toBeNull();
    expect(host.used('owner_approval_request')).toHaveLength(0);
    expect(host.used('first_contact_quote')).toHaveLength(1);
  });

  it.each(['en', 'da'] as const)('button label shows Approve & send / Godkend & send only when bound (%s)', async (lang) => {
    setLanguagePref(lang);
    const boundText = lang === 'da' ? 'Godkend & send' : 'Approve & send';
    const unboundText = lang === 'da' ? 'Godkend med Touch ID' : 'Approve with Touch ID';

    // Flag on + capability present: empty draft is unbound, typed draft is bound.
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '1');
    stubHost({ capabilities: [RELATION_ENVELOPE_ID_CAPABILITY] });
    await openApp();
    await waitFor(() => expect($('[data-send]')!.textContent).toBe(unboundText));
    typeDraft('hello');
    await waitFor(() => expect($('[data-send]')!.textContent).toBe(boundText));
    if (lang === 'da') expect($('[data-send]')!.textContent).not.toBe('Godkend og send');

    // Flag on + capability present, but the node reports mainnet (or no network):
    // the onboarding flag does not run, so a typed draft stays unbound.
    for (const network of ['bitcoin', 'mainnet', '']) {
      closeApp();
      stubHost({ capabilities: [RELATION_ENVELOPE_ID_CAPABILITY], network });
      await openApp();
      typeDraft('hello');
      await waitFor(() => {
        const btn = $<HTMLButtonElement>('[data-send]')!;
        expect(btn.disabled).toBe(false);
        expect(btn.textContent).toBe(unboundText);
      });
    }

    // Clean up and check unbound (capability absent) keeps Approve with Touch ID / Godkend med Touch ID.
    closeApp();
    stubHost({ capabilities: [] });
    await openApp();
    typeDraft('hello');
    await waitFor(() => {
      const btn = $<HTMLButtonElement>('[data-send]')!;
      expect(btn.disabled).toBe(false);
      expect(btn.textContent).toBe(unboundText);
    });

    // Flag on + bound later message (grant with envelope ids exists): shows Approve & send / Godkend & send.
    closeApp();
    stubHost({
      capabilities: [],
      initialBudget: {
        node_grant: {
          budget_msat: 200_000,
          remaining_msat: 200_000,
          per_call_max_msat: 200_000,
          message_per_payment_max_msat: 200_000,
          expires_at_ms: Date.now() + DAY,
          envelopes: {},
          envelope_id_by_recipient: { [B]: 'env-b' },
        },
      },
    });
    await openApp();
    typeDraft('hello');
    await waitFor(() => {
      const btn = $<HTMLButtonElement>('[data-send]')!;
      expect(btn.disabled).toBe(false);
      expect(btn.textContent).toBe(boundText);
    });
  });

  it('failed overview read (including not_ready) under the flag drops capability confirmation', async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '1');
    let failOverview: unknown = null;
    stubHost({
      overview: () => {
        if (failOverview) throw failOverview;
        return baseOverview(OWN, [RELATION_ENVELOPE_ID_CAPABILITY]);
      },
    });
    await openApp();
    typeDraft('hello');
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve & send'));

    // Next overview poll fails with not_ready (clears errors.overview just like main,
    // while still dropping overviewConfirmed so first-message binding fails closed).
    failOverview = { code: 'not_ready', message: 'Starting up' };
    await vi.advanceTimersByTimeAsync(10_500);
    await waitFor(() => expect($('[data-send]')!.textContent).toBe('Approve with Touch ID'));
  });

  describe('flag off matches main', () => {
    it.each(['en', 'da'] as const)('(a) bound later message says Approve with Touch ID / Godkend med Touch ID (%s)', async (lang) => {
      setLanguagePref(lang);
      const expected = lang === 'da' ? 'Godkend med Touch ID' : 'Approve with Touch ID';
      stubHost({
        initialBudget: {
          node_grant: {
            budget_msat: 200_000,
            remaining_msat: 200_000,
            per_call_max_msat: 200_000,
            message_per_payment_max_msat: 200_000,
            expires_at_ms: Date.now() + DAY,
            envelopes: {},
            envelope_id_by_recipient: { [B]: 'env-b' },
          },
        },
      });
      await openApp();
      typeDraft('bound later message');
      await waitFor(() => {
        const btn = $<HTMLButtonElement>('[data-send]')!;
        expect(btn.disabled).toBe(false);
        expect(btn.textContent).toBe(expected);
        expect(btn.title).toBe(expected);
      });
    });

    it('(b) reconnect and node/source change match main\'s exact node_overview call count (1) without discarding in-flight overview', async () => {
      let resolveInitialOverview!: (v: NodeOverview) => void;
      const initialOverview = new Promise<NodeOverview>((r) => { resolveInitialOverview = r; });
      let failThreadOnce = true;
      const host = stubHost({
        overview: () => initialOverview,
        messagesList: () => {
          if (failThreadOnce) {
            failThreadOnce = false;
            throw { code: 'node_unreachable', message: 'Thread unavailable.' };
          }
          return [];
        },
      });
      const onReconnect = vi.fn(async () => {});
      const [ownId, setOwnId] = createSignal(OWN);
      const [src, setSrc] = createSignal<Source>({ ...hostSource });

      mount = document.createElement('div');
      document.body.appendChild(mount);
      dispose = render(
        () => <ControlCenter source={src()} remote active ready error={null} ownId={ownId()} onReconnect={onReconnect} firstRun={null} />,
        mount,
      );

      await waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
      await waitFor(() => expect(host.used('node_overview')).toHaveLength(1));

      // Trigger SoftError Reconnect while initial node_overview is still in flight:
      // with flag off, reconnect() is just props.onReconnect?.() and must not bump
      // overviewRevision or discard the in-flight overview read.
      await waitFor(() => expect($('[data-soft-reconnect]')).not.toBeNull());
      $<HTMLButtonElement>('[data-soft-reconnect]')!.click();
      await waitFor(() => expect(onReconnect).toHaveBeenCalledTimes(1));
      await waitFor(() => expect($('[data-soft-reconnect]')).toBeNull());

      // Resolve initial overview and verify it was applied (not discarded).
      resolveInitialOverview(baseOverview(OWN, [RELATION_ENVELOPE_ID_CAPABILITY]));
      await waitFor(() => expect($('[data-tab="node"]')).not.toBeNull());
      $<HTMLButtonElement>('[data-tab="node"]')!.click();
      await waitFor(() => expect($('[data-panel="node"] dl')).not.toBeNull());

      // Link drop + reopen (reconnect), node id change, and source change:
      // main makes 0 additional node_overview calls for all of these (total stays 1).
      host.emitLive({ type: 'link', state: 'closed', detail: null });
      await waitFor(() => expect($('[data-budget-stale]')).not.toBeNull());
      host.emitLive({ type: 'link', state: 'open', detail: null });
      await waitFor(() => expect($('[data-budget-stale]')).toBeNull());

      setOwnId(OWN2);
      setSrc({ ...hostSource });
      await vi.advanceTimersByTimeAsync(500);

      // Exact count produced by main for mount + reconnect + node change + source change.
      expect(host.used('node_overview')).toHaveLength(1);
    });

    it('(c) device_remote_unsupported on a bound later message gives main\'s "It was not approved." result', async () => {
      const host = stubHost({
        initialBudget: {
          node_grant: {
            budget_msat: 200_000,
            remaining_msat: 200_000,
            per_call_max_msat: 200_000,
            message_per_payment_max_msat: 200_000,
            expires_at_ms: Date.now() + DAY,
            envelopes: {},
            envelope_id_by_recipient: { [B]: 'env-b' },
          },
        },
        relationApprove: () => {
          throw { code: 'device_remote_unsupported', message: 'Remote node does not support device approval.' };
        },
      });
      await openApp();
      typeDraft('bound later draft');
      await waitFor(() => {
        const btn = $<HTMLButtonElement>('[data-send]')!;
        expect(btn.disabled).toBe(false);
        expect(btn.textContent).toBe('Approve with Touch ID');
      });
      $('[data-send]')!.click();
      await waitFor(() => expect(host.used('relation_approve')).toHaveLength(1));
      await waitFor(() => expect($('[data-unsent]')).not.toBeNull());
      expect($('[data-unsent]')!.textContent).toContain('bound later draft');
      expect($('[data-unsent-reason]')!.textContent).toContain('It was not approved.');
      expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('');
      expect(host.used('message_send')).toHaveLength(0);
    });

    it('(d) failed overview read sets the same error main sets', async () => {
      let overviewError: unknown = { code: 'node_unreachable', message: 'Overview unavailable.' };
      stubHost({
        overview: () => {
          if (overviewError) throw overviewError;
          return baseOverview(OWN, [RELATION_ENVELOPE_ID_CAPABILITY]);
        },
      });
      await openApp();
      await waitFor(() => expect($('[data-tab="node"]')).not.toBeNull());
      $<HTMLButtonElement>('[data-tab="node"]')!.click();
      await waitFor(() => expect($('[data-panel="node"] [data-soft-summary]')?.textContent).toBe('Overview unavailable.'));

      // String error maps straight through attempt(), matching main.
      overviewError = 'Status endpoint offline.';
      await vi.advanceTimersByTimeAsync(10_500);
      await waitFor(() => expect($('[data-panel="node"] [data-soft-summary]')?.textContent).toBe('Status endpoint offline.'));

      // not_ready clears errors.overview (undefined), matching main's attempt().
      overviewError = { code: 'not_ready', message: 'Starting up' };
      await vi.advanceTimersByTimeAsync(10_500);
      await waitFor(() => expect($('[data-panel="node"] [data-soft-error]')).toBeNull());
    });
  });
});
