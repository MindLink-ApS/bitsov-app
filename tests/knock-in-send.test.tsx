// VITE_KNOCK_IN_SEND: reading a public card opens its conversation, and the
// first "Approve & send" dials their node, approves and sends in one press.
// The consent must be the one Knock gave, with one press fewer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { setLanguagePref } from '../src/i18n';
import { INITIAL_PAIRING } from '../src/onboarding/pairing';
import { resetContactsForTests } from '../src/control/petnames';
import { RELATION_ENVELOPE_ID_CAPABILITY } from '../src/control/ownerApproval';
import { resetLocalSetupCompletedForTests } from '../src/control/setupSession';
import type { BudgetView, FrontDoor, SpendView } from '../src/control/types';
import type { StarterStatus as StarterStatusLike } from '../src/control/starter';
import viteConfig, { knockInSendFlag } from '../vite.config';
import { knockInSendEnabled } from '../src/control/knockInSend';
import { waitFor } from './helpers/fake-clock';
import { showWords } from './helpers/showWords';

const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
const OWN = 'a1b2c3d4'.repeat(8);
const ROBIN = 'c'.repeat(64);
const DAY = 86_400_000;
const CARD_LINK = 'bitsov://front-door#robin-card';
const NODE_CALLS = ['front_door_read', 'front_door_open', 'first_contact_quote', 'relation_approve', 'message_send'];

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

const frontDoor = (expiresIn = 3600, reach: FrontDoor['reach'] = 'public'): FrontDoor => ({
  node_id: ROBIN,
  network: 'signet',
  endpoint: 'robin.example:9735',
  reach,
  seq: 1,
  issued_at: Math.floor(Date.now() / 1000) - 60,
  expires_at: Math.floor(Date.now() / 1000) + expiresIn,
  prices: { admission_msat: 3000, message_msat: 2000, page_msat: 1000, price_epoch: 1 },
  profile: { kind: 'person', display_name: 'Robin', tagline: '', about: '' },
  media: [],
  links: [],
  link: CARD_LINK,
  verified: true,
  fresh: true,
});

/** One host for the whole first run: fresh Mac → setup → shell → contact → money → send. */
function freshMacHost(opts: { required?: () => number; expiresIn?: number; dialGate?: Promise<void>; dialFails?: boolean; openWindow?: boolean; written?: boolean; readGate?: Promise<void>; ops?: boolean; unknownFirst?: boolean; unknownFileFirst?: boolean; nodeClockBehindMs?: number; reach?: () => FrontDoor['reach']; undeliveredFirst?: boolean; dialFailsWith?: string; network?: string } = {}) {
  resetContactsForTests();
  const calls: { cmd: string; args: Record<string, unknown> | undefined }[] = [];
  // What the node holds as sent: the thread the app reads back.
  let firstSettled = false;
  let fileSent = false;
  const stored: { id: string; kind: number; sender: string; recipient: string; timestamp: number; plaintext: string; payment_amount_msat: number }[] = [];
  const callbacks = new Map<number, (e: unknown) => void>();
  const s = {
    phase: 'fresh' as 'fresh' | 'bootstrap' | 'settled',
    trusted: null as string | null,
    starter: { state: 'not_requested', hub_configured: true } as StarterStatusLike,
    balance_msat: 0,
    contact: false,
    paid: [] as number[],
    refused: [] as number[],
    spend: spendView('locked'),
    budget: {
      paused: false,
      autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null },
      waiting_for_owner: false,
      armed_by_request: null,
      preset: 'careful',
      ceiling_msat: 500_000,
      spent_msat: 0,
      unsettled_msat: 0,
      rows: [],
      presets: [],
      window_ms: DAY,
      max_daily_msat: 100_000_000,
      node_grant: null,
    } as unknown as BudgetView,
  };
  if (opts.openWindow) {
    const until = Date.now() + DAY;
    s.spend = spendView('open', { basis: 'node_grant', open_until_ms: Date.now() + 600_000, granted_op: 'cd34', envelope_id: 'env-0' });
    s.budget = {
      ...s.budget,
      node_grant: {
        budget_msat: 200_000, remaining_msat: 200_000, per_call_max_msat: 50_000, message_per_payment_max_msat: 50_000,
        expires_at_ms: until, envelopes: { [ROBIN]: until }, envelope_id_by_recipient: { [ROBIN]: 'env-0' },
      },
    } as BudgetView;
  }
  const replies: Record<string, (a?: Record<string, unknown>) => unknown> = {
    node_status: () => s.phase === 'fresh'
      ? { ready: false, node_id: null, error: null, local_setup_needed: true }
      : s.phase === 'bootstrap'
        ? { ready: false, node_id: null, error: null, local_owner: true, owner_warning: null, owner_no_touch_id: false }
        : { ready: true, node_id: OWN, error: null, local_owner: false, owner_warning: null, owner_no_touch_id: false },
    pairing_status: () => s.phase === 'fresh'
      ? INITIAL_PAIRING
      : s.phase === 'bootstrap'
        ? { ...INITIAL_PAIRING, state: 'paired', remote: false, scopes: ['identity'], bootstrap: 'bootstrap' }
        : { ...INITIAL_PAIRING, state: 'paired', remote: false, scopes: ['read', 'receive', 'spend'], bootstrap: null, trust_acknowledged_node_id: s.trusted },
    node_setup_local: () => { s.phase = 'bootstrap'; },
    local_owner_create: () => ({ ceremony_id: 'd'.repeat(32), node_id: OWN, mnemonic: phrase, backup_check: [0, 4, 9], expires_at: 9999999999 }),
    local_owner_finalize: () => { s.phase = 'settled'; },
    local_owner_reconcile: () => undefined,
    trust_acknowledge: (a) => { s.trusted = a?.node_id as string; return true; },
    node_overview: () => ({
      node_id: OWN, status: 'ok', version: 'api v2', connected_peers: s.contact ? 1 : 0, e2ee_sessions: s.contact ? 1 : 0,
      pending_deliveries: 0, lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk',
      chain_backend: 'esplora', network: opts.network ?? 'signet', read_at: Date.now(),
      capabilities: [RELATION_ENVELOPE_ID_CAPABILITY, 'front_door_v1', 'starter_channel_request_v1'],
    }),
    peers_list: () => (s.contact ? [{ node_id: ROBIN, addr: null, label: 'Robin', connected: true, fingerprint: null }] : []),
    rooms_list: () => [],
    // `written`: this Mac already wrote to Robin (an earlier paid message), so no door is due.
    messages_list: () => [
      ...(opts.written ? [{ id: 'm0', kind: 0, sender: OWN, recipient: ROBIN, timestamp: 1_724_999_000_000, plaintext: 'hi Robin', payment_amount_msat: 2000 }] : []),
      ...stored,
      // The lost-answer file, once the check settled it: in the thread, as a node keeps it.
      ...(fileSent && firstSettled ? [{ id: 'file-1', kind: 0, sender: OWN, recipient: ROBIN, timestamp: Date.now(), plaintext: '[file: brief.txt]', payment_amount_msat: 6000 }] : []),
    ],
    // `unknownFirst`: the node settled the first send, but its answer was lost;
    // the payment check confirms it.
    spend_reconcile: () => { firstSettled = true; return 'Accounted: the earlier payment settled and the message was delivered.'; },
    file_price: () => ({ principal_msat: 3000, max_routing_fee_msat: 0, total_msat: 3000 }),
    // `unknownFileFirst`: the first file is paid and delivered, but its answer is lost.
    file_send: (a) => {
      if (opts.unknownFileFirst && !fileSent) { fileSent = true; throw { code: 'payment_unknown', message: 'The payment result is not known yet.', operation_id: 'op-file-first' }; }
      return { message_id: 'file-1', recipient: a!.recipient as string, filename: a!.filename as string, amount_msat: 3000, sent_at_ms: Date.now() };
    },
    front_door_read: async () => { await opts.readGate; return frontDoor(opts.expiresIn, opts.reach?.()); },
    front_door_open: async () => {
      await opts.dialGate;
      // The real host's shape: the command path, then the node's own reason.
      if (opts.dialFails) throw '/front-door/open failed (502): Recipient is offline.';
      if (opts.dialFailsWith) throw opts.dialFailsWith;
      s.contact = true; return frontDoor(opts.expiresIn, opts.reach?.()); },
    front_door_mine: () => null,
    price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
    first_contact_quote: (a) => ({
      recipient: a!.peer as string, admission_msat: (opts.required?.() ?? 5000) - 2000, message_msat: 2000, max_routing_fee_msat: 0, total_msat: opts.required?.() ?? 5000,
      expires_at: Math.floor(Date.now() / 1000) + 60,
    }),
    payments_overview: () => ({ balance_msat: s.balance_msat, lightning_outbound_msat: s.balance_msat, channels: [] }),
    fund_state: () => null,
    invoice_create: (a) => ({ bolt11: 'lntbs1outsidepayment', amount_msat: a!.amount_msat as number, note: null, expires_at_ms: Date.now() + 3_600_000 }),
    invoice_status: () => ({ state: s.balance_msat > 0 ? 'paid' : 'waiting', amount_msat: s.balance_msat > 0 ? s.balance_msat : null }),
    starter_current: () => s.starter,
    starter_request: (a) => {
      s.starter = { state: 'requested', hub_configured: true, request_id: a!.request_id as string, verified: false };
      return s.starter;
    },
    device_key_status: () => ({ available: true, state: 'registered', fingerprint: 'AB', owner_action: null, expires_at_ms: null }),
    owner_device_keys: () => ({ device_keys: [{ fingerprint: 'AB', active: true }], cooldown_until: null }),
    owner_approvals_pending: () => [],
    spend_status: () => s.spend,
    budget_status: () => s.budget,
    relation_approve: (a) => {
      const peer = (a!.peer as string).toLowerCase();
      const perAct = (a!.per_act_max_msat as number | null) ?? 200_000;
      const until = Date.now() + DAY;
      s.spend = spendView('open', { basis: 'node_grant', open_until_ms: Date.now() + 600_000, granted_op: 'cd34', envelope_id: 'env-1' });
      s.budget = {
        ...s.budget,
        node_grant: {
          budget_msat: 200_000, remaining_msat: 200_000, per_call_max_msat: perAct, message_per_payment_max_msat: perAct,
          expires_at_ms: until, envelopes: { [peer]: until }, envelope_id_by_recipient: { [peer]: 'env-1' },
        },
      } as BudgetView;
      return s.spend;
    },
    message_send: (a) => {
      // As the node: a first message to a stranger pays admission + message,
      // and nothing is paid if that is over the cap the app sent.
      if ((a!.max_msat as number) < (opts.required?.() ?? 5000)) {
        s.refused.push(a!.max_msat as number);
        throw { code: 'price_cap_exceeded', message: 'The all-in price changed. Review the new quote.' };
      }
      s.paid.push(3000, 2000);
      // `undeliveredFirst`: the first message is paid but not delivered; Retry delivery sends it.
      if (opts.undeliveredFirst && s.paid.length === 2) {
        throw { code: 'payment_settled_undelivered', message: 'Paid, not delivered.', pending_id: 'paid-record', undelivered: { paid_msat: 5000, retry: true } };
      }
      stored.push({ id: `m${stored.length + 1}`, kind: 0, sender: OWN, recipient: a!.recipient as string, timestamp: Date.now() - (opts.nodeClockBehindMs ?? 0), plaintext: a!.plaintext as string, payment_amount_msat: 2000 });
      if (opts.unknownFirst && stored.length === 1) throw { code: 'payment_unknown', message: 'The payment result is not known yet.', operation_id: 'op-first' };
      return {
        message_id: `paid-${s.paid.length}`, recipient: a!.recipient as string, is_room: false, delivered: true,
        amount_msat: 2000, readmission_msat: 3000, fee_paid_msat: 0, sent_at_ms: Date.now(),
      };
    },
    message_retry: (a) => ({
      message_id: 'retried', recipient: a!.recipient as string, is_room: false, delivered: true,
      amount_msat: 0, fee_paid_msat: 0, sent_at_ms: Date.now(),
    }),
    live_link: () => null,
    // `ops`: the host holds one open message op for Robin from an earlier run (restorable).
    op_list: () => ({
      operations: [
        ...(opts.ops ? [{ op_id: 'op-earlier', kind: 'message', peer: ROBIN, call_id: null, state: 'unknown', cap_msat: 4000, paid_msat: null, message_id: null }] : []),
        // The first send whose answer was lost: unknown until the check settles it.
        ...(fileSent
          ? [{ op_id: 'op-file-first', kind: 'file', peer: ROBIN, call_id: null, state: firstSettled ? 'settled' : 'unknown', cap_msat: 15_000, paid_msat: firstSettled ? 6000 : null, message_id: firstSettled ? 'file-1' : null }]
          : []),
        ...(opts.unknownFirst && stored.length > 0
          ? [{ op_id: 'op-first', kind: 'message', peer: ROBIN, call_id: null, state: firstSettled ? 'settled' : 'unknown', cap_msat: 15_000, paid_msat: firstSettled ? 5000 : null, message_id: firstSettled ? 'm1' : null }]
          : []),
      ],
      skipped: 0, has_more: false,
    }),
    'plugin:event|listen': (a) => a!.handler as number,
    'plugin:event|unlisten': () => null,
  };
  vi.stubGlobal('__TAURI_INTERNALS__', {
    transformCallback: (cb: (e: unknown) => void) => { const id = callbacks.size + 1; callbacks.set(id, cb); return id; },
    invoke: (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      const reply = replies[cmd];
      if (!reply) return Promise.reject(new Error(`unavailable: ${cmd}`));
      try { return Promise.resolve(reply(args)); } catch (e) { return Promise.reject(e); }
    },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  /** The starter hub opens the channel: money arrives with no action by the person. */
  const starterArrives = () => {
    s.starter = { ...s.starter, state: 'ready', verified: true, push_sats: 20_000 };
    s.balance_msat = 20_000_000;
  };
  /** Someone outside the app pays the invoice: money arrives with no action in the app. */
  const outsidePays = (msat: number) => { s.balance_msat = msat; };
  return { calls, s, used: (cmd: string) => calls.filter((c) => c.cmd === cmd), starterArrives, outsidePays };
}


describe('VITE_KNOCK_IN_SEND build flag', () => {
  it('defaults off unless set to the exact value "1"', () => {
    for (const v of [undefined, '', '0', 'true', 'yes']) {
      expect(knockInSendFlag(v === undefined ? {} : { VITE_KNOCK_IN_SEND: v })).toBe('0');
      expect(knockInSendEnabled(v === undefined ? {} : { VITE_KNOCK_IN_SEND: v })).toBe(false);
    }
    expect(knockInSendFlag({ BITSOV_BUILD_NETWORK: 'signet', VITE_KNOCK_IN_SEND: '1' })).toBe('1');
    expect(() => knockInSendFlag({ VITE_KNOCK_IN_SEND: '1' })).toThrow(/BITSOV_BUILD_NETWORK=signet or regtest/);
    expect(knockInSendEnabled({ VITE_KNOCK_IN_SEND: '1' })).toBe(true);
    expect((viteConfig as { define?: Record<string, unknown> }).define?.['import.meta.env.VITE_KNOCK_IN_SEND']).toBe(JSON.stringify(knockInSendFlag(process.env)));
  });
});

describe('first message to a read card, Knock folded into "Approve & send"', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    setLanguagePref('en');
    localStorage.clear();
    resetLocalSetupCompletedForTests();
    for (const [k, v] of Object.entries({ VITE_TRUST_IN_SETUP: '1', VITE_TOUCH_SEND_FIRST: '1', VITE_STARTER_BALANCE: '0', VITE_STARTER_AUTO: '0' })) vi.stubEnv(k, v);
  });
  afterEach(() => {
    dispose?.();
    dispose = undefined;
    mount?.remove();
    document.body.innerHTML = '';
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    localStorage.clear();
    resetLocalSetupCompletedForTests();
  });

  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
  const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const sendButton = () => $<HTMLButtonElement>('[data-send]')!;
  const nodeCalls = (host: ReturnType<typeof freshMacHost>) => host.calls.filter((c) => NODE_CALLS.includes(c.cmd)).map((c) => c.cmd);

  /** Fresh Mac, set up, money in, on the Discover screen with nothing pasted. */
  async function toDiscover(host: ReturnType<typeof freshMacHost>, flag: '1' | '0' = '1') {
    vi.stubEnv('VITE_KNOCK_IN_SEND', flag);
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await waitFor(() => expect($('[data-local-setup-confirm]')).not.toBeNull());
    $<HTMLButtonElement>('[data-local-setup-confirm]')!.click();
    await waitFor(() => expect(showWords(mount)).toContain('abandon'));
    $<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await waitFor(() => expect(mount.querySelectorAll('[data-local-owner] input')).toHaveLength(3));
    const inputs = [...mount.querySelectorAll<HTMLInputElement>('[data-local-owner] input')];
    ['abandon', 'above', 'abuse'].forEach((w, i) => type(inputs[i], w));
    $<HTMLButtonElement>('[data-local-owner] button:not(.quiet)')!.click();
    await waitFor(() => expect($('[data-welcome]')).not.toBeNull(), { timeout: 10_000 });
    host.outsidePays(20_000_000);
    [...mount.querySelectorAll<HTMLButtonElement>('[data-welcome] button')].find((b) => b.textContent === 'Paste a contact’s card')!.click();
    await waitFor(() => expect($('[data-discover-paste]')).not.toBeNull());
  }

  async function readCard(host: ReturnType<typeof freshMacHost>) {
    await toDiscover(host);
    type($<HTMLTextAreaElement>('[data-discover-paste]')!, CARD_LINK);
    $<HTMLButtonElement>('[data-discover-read]')!.click();
    await waitFor(() => expect($('[data-doorstep-name]')).not.toBeNull());
    const box = await waitFor(() => { const b = $<HTMLTextAreaElement>('[data-composer] textarea'); expect(b).not.toBeNull(); return b!; });
    type(box, 'Hello Robin');
    await waitFor(() => {
      expect(sendButton().disabled).toBe(false);
      expect(sendButton().textContent).toBe('Approve & send');
    }, { timeout: 5_000 });
    return box;
  }

  it('the send card shows name, key, entry fee, message, fee ceiling and total; Touch ID signs that total', async () => {
    const host = freshMacHost();
    await readCard(host);
    // Name prominent, with the key fragment the Touch ID dialog names.
    expect($('[data-doorstep-name]')!.textContent).toBe('Robin (the name on their card)');
    expect($('[data-doorstep]')!.textContent).toContain(`${ROBIN.slice(0, 8)}…${ROBIN.slice(-8)}`);
    expect($('[data-touch-peer]')!.textContent).toBe(`${ROBIN.slice(0, 8)}…${ROBIN.slice(-8)}`);
    // The signed card: entry fee 3 + message 2 + fee ceiling 10 (5 + 5) = 15 sats.
    expect(mount.textContent).toContain('Entry fee: 3 sats · message: 2 sats · routing fee at most: 10 sats · total at most: 15 sats');
    expect($('[data-touch-door]')!.textContent).toContain('entry fee 3 sats + message 2 sats + network fee at most 10 sats = at most 15 sats, the amount Touch ID signs per message.');
    expect($('[data-touch-per-act]')!.textContent).toBe('15 sats');
    expect(nodeCalls(host)).toEqual(['front_door_read']);

    sendButton().click();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    // One press: Touch ID at exactly the shown total, then (message frozen) the dial, then the send at it.
    expect(nodeCalls(host)).toEqual(['front_door_read', 'relation_approve', 'front_door_open', 'message_send']);
    expect(host.used('front_door_open')[0].args).toEqual({ text: CARD_LINK, allow_local: false });
    expect(host.used('relation_approve')[0].args).toMatchObject({ peer: ROBIN, per_act_max_msat: 15_000 });
    expect(host.used('message_send')[0].args).toMatchObject({ recipient: ROBIN, plaintext: 'Hello Robin', max_msat: 15_000 });
    expect(host.s.paid).toEqual([3000, 2000]);
  });

  it('an edit during a slow dial never rides on the press: the frozen text is sent', async () => {
    let releaseDial!: () => void;
    const dialGate = new Promise<void>((r) => { releaseDial = r; });
    const host = freshMacHost({ dialGate });
    const box = await readCard(host);
    sendButton().click();
    await waitFor(() => expect(host.used('front_door_open')).toHaveLength(1), { timeout: 5_000 });
    expect(host.used('message_send')).toHaveLength(0);
    // The owner types while their node is being dialled.
    type(box, 'EDITED, never approved');
    releaseDial();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    expect(host.used('message_send')[0].args).toMatchObject({ plaintext: 'Hello Robin', max_msat: 15_000 });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(host.used('message_send')).toHaveLength(1);
    expect(host.used('message_send').some((c) => c.args!.plaintext === 'EDITED, never approved')).toBe(false);
  });

  // The first send opens their door; a message queued behind it must not dial
  // the card again (it may have expired by then, or the redial may fail).
  // Money: each message is dispatched and paid exactly once.
  it('a second message queued during the first slow dial is sent without dialling the card again', { timeout: 30_000 }, async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '0');
    let releaseDial!: () => void;
    const dialGate = new Promise<void>((r) => { releaseDial = r; });
    const host = freshMacHost({ openWindow: true, dialGate });
    await toDiscover(host);
    type($<HTMLTextAreaElement>('[data-discover-paste]')!, CARD_LINK);
    $<HTMLButtonElement>('[data-discover-read]')!.click();
    const box = await waitFor(() => { const b = $<HTMLTextAreaElement>('[data-composer] textarea'); expect(b).not.toBeNull(); return b!; });
    type(box, 'Hello Robin');
    await waitFor(() => {
      expect(sendButton().disabled).toBe(false);
      expect(sendButton().textContent).toBe('Send');
    }, { timeout: 5_000 });
    sendButton().click();
    await waitFor(() => expect(host.used('front_door_open')).toHaveLength(1), { timeout: 5_000 });
    // While their node is being dialled, a second message is typed and sent.
    type(box, 'Second message');
    await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
    sendButton().click();
    await vi.advanceTimersByTimeAsync(500);
    releaseDial();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(2), { timeout: 5_000 });
    expect(host.used('front_door_open')).toHaveLength(1);
    expect(host.used('message_send').map((c) => c.args!.plaintext)).toEqual(['Hello Robin', 'Second message']);
  });

  // The first message is paid but not delivered; Retry delivery delivers it.
  // That opened their door as surely as a delivered first send: the next
  // message must not dial the card again (it may have expired, or the dial
  // may fail and hold the message back).
  it('a first message delivered by Retry delivery ends the read card: the next message does not dial again', { timeout: 30_000 }, async () => {
    const host = freshMacHost({ undeliveredFirst: true });
    const box = await readCard(host);
    sendButton().click();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    const retry = await waitFor(() => { const b = $<HTMLButtonElement>('[data-retry-delivery]'); expect(b).not.toBeNull(); return b!; }, { timeout: 5_000 });
    retry.click();
    await waitFor(() => expect(host.used('message_retry')).toHaveLength(1), { timeout: 5_000 });
    await waitFor(() => expect($('[data-retry-delivery]')).toBeNull(), { timeout: 5_000 });
    type(box, 'Second message');
    for (let i = 0; i < 4 && host.used('message_send').length < 2; i++) {
      await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
      sendButton().click();
      await vi.advanceTimersByTimeAsync(500);
    }
    await waitFor(() => expect(host.used('message_send')).toHaveLength(2), { timeout: 5_000 });
    expect(host.used('front_door_open')).toHaveLength(1);
    // Money: the first message was paid once; Deliver again paid nothing more.
    expect(host.s.paid.slice(0, 2)).toEqual([3000, 2000]);
  });

  it('leaving the chat during the dial stops it before anything is sent or paid', async () => {
    let releaseDial!: () => void;
    const dialGate = new Promise<void>((r) => { releaseDial = r; });
    const host = freshMacHost({ dialGate });
    await readCard(host);
    sendButton().click();
    await waitFor(() => expect(host.used('front_door_open')).toHaveLength(1), { timeout: 5_000 });
    $<HTMLButtonElement>('[data-track="add"]')!.click(); $<HTMLButtonElement>('[data-open-cards]')!.click();
    await vi.advanceTimersByTimeAsync(100);
    releaseDial();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(host.used('message_send')).toHaveLength(0);
    expect(host.s.paid).toEqual([]);
  });

  it('an approval replaced during the dial stops it before anything is sent or paid', async () => {
    let releaseDial!: () => void;
    const dialGate = new Promise<void>((r) => { releaseDial = r; });
    const host = freshMacHost({ dialGate });
    await readCard(host);
    sendButton().click();
    await waitFor(() => expect(host.used('front_door_open')).toHaveLength(1), { timeout: 5_000 });
    // Another approval for Robin replaces the one this press made, and the app reads it.
    const grant = (host.s.budget as BudgetView).node_grant!;
    host.s.budget = { ...host.s.budget, node_grant: { ...grant, envelope_id_by_recipient: { [ROBIN]: 'env-other' } } } as BudgetView;
    await vi.advanceTimersByTimeAsync(5_000);
    releaseDial();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(host.used('message_send')).toHaveLength(0);
    expect(host.s.paid).toEqual([]);
  });

  it('a card read for someone already written to keeps the live price, and still dials first', async () => {
    const host = freshMacHost({ written: true, required: () => 2000 });
    await readCard(host);
    // No door is due: no card-priced entry fee, and the live message price is what Touch ID signs.
    expect($('[data-touch-door]')).toBeNull();
    expect($('[data-touch-per-act]')!.textContent).toBe('2 sats');
    sendButton().click();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    expect(nodeCalls(host)).toEqual(['front_door_read', 'relation_approve', 'front_door_open', 'message_send']);
    expect(host.used('message_send')[0].args).toMatchObject({ plaintext: 'Hello Robin', max_msat: 2000 });
  });

  it('with a spending window already open, Send still dials the read card first', async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '0');
    const host = freshMacHost({ openWindow: true });
    await toDiscover(host);
    type($<HTMLTextAreaElement>('[data-discover-paste]')!, CARD_LINK);
    $<HTMLButtonElement>('[data-discover-read]')!.click();
    await waitFor(() => expect($('[data-doorstep-name]')).not.toBeNull());
    const box = await waitFor(() => { const b = $<HTMLTextAreaElement>('[data-composer] textarea'); expect(b).not.toBeNull(); return b!; });
    type(box, 'Hello Robin');
    await waitFor(() => {
      expect(sendButton().disabled).toBe(false);
      expect(sendButton().textContent).toBe('Send');
    }, { timeout: 5_000 });
    sendButton().click();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    expect(nodeCalls(host)).toEqual(['front_door_read', 'front_door_open', 'message_send']);
    expect(host.used('message_send')[0].args).toMatchObject({ plaintext: 'Hello Robin', max_msat: 15_000 });
    expect(host.s.paid).toEqual([3000, 2000]);
  });

  it('a dial that fails pays nothing and gives the message back', async () => {
    const host = freshMacHost({ dialFails: true });
    const box = await readCard(host);
    sendButton().click();
    await waitFor(() => expect(host.used('front_door_open')).toHaveLength(1), { timeout: 5_000 });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(host.used('message_send')).toHaveLength(0);
    expect(host.s.paid).toEqual([]);
    // Back in the box (not just visible: a stuck "Sending" bubble showed it too).
    expect(box.value).toBe('Hello Robin');
    expect(mount.textContent).toContain('Your message is back in the message field');
  });

  // Each path: a failed dial never reaches send, which is what takes the "Sending"
  // bubble away. It must still go, the text must come back, and the host's open
  // ops must be restorable (a bubble left sending holds that back).
  it('a dial that fails under Approve & send leaves no "Sending" bubble, gives the text back and lets open ops restore', async () => {
    const host = freshMacHost({ dialFails: true, ops: true });
    const box = await readCard(host);
    sendButton().click();
    await waitFor(() => expect(host.used('front_door_open')).toHaveLength(1), { timeout: 5_000 });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(host.used('message_send')).toHaveLength(0);
    expect(host.s.paid).toEqual([]);
    expect($('[data-sending]')).toBeNull();
    expect(box.value).toBe('Hello Robin');
    await vi.advanceTimersByTimeAsync(60_000);
    await waitFor(() => expect($('[data-artifact="restored"]')).not.toBeNull(), { timeout: 5_000 });
    expect($('[data-sending]')).toBeNull();
  });

  it('a dial that fails under Send with a window open leaves no "Sending" bubble, gives the text back and lets open ops restore', async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '0');
    const host = freshMacHost({ dialFails: true, openWindow: true, ops: true });
    await toDiscover(host);
    type($<HTMLTextAreaElement>('[data-discover-paste]')!, CARD_LINK);
    $<HTMLButtonElement>('[data-discover-read]')!.click();
    await waitFor(() => expect($('[data-doorstep-name]')).not.toBeNull());
    const box = await waitFor(() => { const b = $<HTMLTextAreaElement>('[data-composer] textarea'); expect(b).not.toBeNull(); return b!; });
    type(box, 'Hello Robin');
    await waitFor(() => {
      expect(sendButton().disabled).toBe(false);
      expect(sendButton().textContent).toBe('Send');
    }, { timeout: 5_000 });
    sendButton().click();
    await waitFor(() => expect(host.used('front_door_open')).toHaveLength(1), { timeout: 5_000 });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(host.used('message_send')).toHaveLength(0);
    expect(host.s.paid).toEqual([]);
    expect($('[data-sending]')).toBeNull();
    expect(box.value).toBe('Hello Robin');
    await vi.advanceTimersByTimeAsync(60_000);
    await waitFor(() => expect($('[data-artifact="restored"]')).not.toBeNull(), { timeout: 5_000 });
    expect($('[data-sending]')).toBeNull();
  });

  for (const [what, leave] of [
    ['the paste changes', (q: (sel: string) => HTMLElement | null) => {
      const box = q('[data-discover-paste]') as HTMLTextAreaElement;
      box.value = 'bitsov://front-door#someone-else';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }],
    ['the owner leaves Discover', (q: (sel: string) => HTMLElement | null) => { q('[data-track="porch"]')!.click(); }],
  ] as const) {
    it(`a card read that lands after ${what} opens no conversation`, async () => {
      let release!: () => void;
      const host = freshMacHost({ readGate: new Promise<void>((r) => { release = r; }) });
      await toDiscover(host);
      type($<HTMLTextAreaElement>('[data-discover-paste]')!, CARD_LINK);
      $<HTMLButtonElement>('[data-discover-read]')!.click();
      await waitFor(() => expect(host.used('front_door_read')).toHaveLength(1));
      leave($);
      await vi.advanceTimersByTimeAsync(100);
      release();
      await vi.advanceTimersByTimeAsync(2_000);
      expect($('[data-doorstep-name]')).toBeNull();
      expect($('[data-composer] textarea')).toBeNull();
    });
  }

  for (const [path, openWindow] of [['an open window', true], ['the contact budget', false]] as const) {
    it(`a file whose dial fails through ${path} says so plainly, pays nothing and stays attached`, { timeout: 30_000 }, async () => {
      vi.useRealTimers();
      vi.stubEnv('VITE_TOUCH_SEND_FIRST', '0');
      const host = freshMacHost({ dialFails: true, openWindow });
      await toDiscover(host);
      type($<HTMLTextAreaElement>('[data-discover-paste]')!, CARD_LINK);
      $<HTMLButtonElement>('[data-discover-read]')!.click();
      await waitFor(() => expect($('[data-doorstep-name]')).not.toBeNull());
      $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
      const input = $<HTMLInputElement>('[data-file-input]')!;
      Object.defineProperty(input, 'files', { configurable: true, value: [new File(['hi'], 'brief.txt', { type: 'text/plain' })] });
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
      sendButton().click();
      if (!openWindow) {
        // A file approval does not chain into the send: the second press sends.
        await waitFor(() => expect(sendButton().textContent).toMatch(/^Send/), { timeout: 5_000 });
        await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
        sendButton().click();
      }
      await waitFor(() => expect(host.used('front_door_open')).toHaveLength(1), { timeout: 5_000 });
      await waitFor(() => expect(mount.textContent).toContain('We could not reach their box just now. Nothing was sent and nothing was paid. Try again in a little while.'), { timeout: 5_000 });
      expect(host.used('file_send')).toHaveLength(0);
      expect(host.s.paid).toEqual([]);
      expect(mount.textContent).toContain('brief.txt');
      expect(mount.textContent).not.toContain('Recipient is offline.');
    });
  }

  it('a first FILE whose answer was lost, confirmed by the check, ends the card: after it expires a message still goes', { timeout: 30_000 }, async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '0');
    const host = freshMacHost({ openWindow: true, unknownFileFirst: true, expiresIn: 120 });
    await toDiscover(host);
    type($<HTMLTextAreaElement>('[data-discover-paste]')!, CARD_LINK);
    $<HTMLButtonElement>('[data-discover-read]')!.click();
    await waitFor(() => expect($('[data-doorstep-name]')).not.toBeNull());
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    const input = $<HTMLInputElement>('[data-file-input]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['hi'], 'brief.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
    sendButton().click();
    await waitFor(() => expect(host.used('file_send')).toHaveLength(1), { timeout: 5_000 });
    expect(host.used('front_door_open')).toHaveLength(1);
    // The owner checks the payment: the file went through.
    const check = await waitFor(() => { const b = $<HTMLButtonElement>('[data-spend-reconcile]'); expect(b).not.toBeNull(); return b!; }, { timeout: 5_000 });
    check.click();
    await waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1), { timeout: 5_000 });
    await vi.advanceTimersByTimeAsync(5_000);
    // The card expires; a message afterwards goes without dialling it again.
    await vi.advanceTimersByTimeAsync(150_000);
    $<HTMLButtonElement>('[data-composer-close]')?.click();
    const box = await waitFor(() => { const b = $<HTMLTextAreaElement>('[data-composer] textarea'); expect(b).not.toBeNull(); return b!; }, { timeout: 5_000 });
    type(box, 'After the file');
    await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 10_000 });
    sendButton().click();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 10_000 });
    expect(host.used('front_door_open')).toHaveLength(1);
  });

  it('a file sent through an open window ends the card: a later send never redials it', { timeout: 30_000 }, async () => {
    vi.useRealTimers();
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '0');
    const host = freshMacHost({ openWindow: true, expiresIn: 3 });
    await toDiscover(host);
    type($<HTMLTextAreaElement>('[data-discover-paste]')!, CARD_LINK);
    $<HTMLButtonElement>('[data-discover-read]')!.click();
    await waitFor(() => expect($('[data-doorstep-name]')).not.toBeNull());
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    const input = $<HTMLInputElement>('[data-file-input]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['hi'], 'brief.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
    sendButton().click();
    await waitFor(() => expect(host.used('file_send')).toHaveLength(1), { timeout: 5_000 });
    expect(host.used('front_door_open')).toHaveLength(1);
    // The card expires; a message afterwards goes out without dialling it again.
    await new Promise((r) => setTimeout(r, 4_000));
    $<HTMLButtonElement>('[data-composer-close]')?.click();
    const box = await waitFor(() => { const b = $<HTMLTextAreaElement>('[data-composer] textarea'); expect(b).not.toBeNull(); return b!; });
    type(box, 'After the file');
    await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
    sendButton().click();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    expect(host.used('front_door_open')).toHaveLength(1);
  });

  // Money: the second message is dispatched and paid exactly once; the
  // expired card is never dialled again.
  it('a first send whose result was unknown, confirmed by the check, ends the card: after it expires the next message still goes', { timeout: 30_000 }, async () => {
    const host = freshMacHost({ unknownFirst: true, expiresIn: 120 });
    await readCard(host);
    sendButton().click();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    expect(host.used('front_door_open')).toHaveLength(1);
    // The owner checks the payment: settled. The node's thread now holds the message.
    const check = await waitFor(() => { const b = $<HTMLButtonElement>('[data-spend-reconcile]'); expect(b).not.toBeNull(); return b!; }, { timeout: 5_000 });
    check.click();
    await waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1), { timeout: 5_000 });
    await vi.advanceTimersByTimeAsync(5_000);
    // The card expires (the spending window from the first approval is still open).
    await vi.advanceTimersByTimeAsync(150_000);
    type($<HTMLTextAreaElement>('[data-composer] textarea')!, 'Second message');
    await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 10_000 });
    sendButton().click();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(2), { timeout: 10_000 });
    expect(host.used('front_door_open')).toHaveLength(1);
    expect(host.used('message_send')[1].args).toMatchObject({ plaintext: 'Second message' });
  });

  it('the same with the node clock ten minutes behind: the check ends the card by its operation, not by time', { timeout: 30_000 }, async () => {
    const host = freshMacHost({ unknownFirst: true, expiresIn: 120, nodeClockBehindMs: 600_000 });
    await readCard(host);
    sendButton().click();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    expect(host.used('front_door_open')).toHaveLength(1);
    // The owner checks the payment: settled. The node's thread now holds the message.
    const check = await waitFor(() => { const b = $<HTMLButtonElement>('[data-spend-reconcile]'); expect(b).not.toBeNull(); return b!; }, { timeout: 5_000 });
    check.click();
    await waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1), { timeout: 5_000 });
    await vi.advanceTimersByTimeAsync(5_000);
    // The card expires (the spending window from the first approval is still open).
    await vi.advanceTimersByTimeAsync(150_000);
    type($<HTMLTextAreaElement>('[data-composer] textarea')!, 'Second message');
    await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 10_000 });
    sendButton().click();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(2), { timeout: 10_000 });
    expect(host.used('front_door_open')).toHaveLength(1);
    expect(host.used('message_send')[1].args).toMatchObject({ plaintext: 'Second message' });
  });

  it('pasting alone makes no node call; reading is on this Mac and says so', async () => {
    const host = freshMacHost();
    await toDiscover(host);
    expect($('[data-discover-read-local]')!.textContent).toBe('Reading a card happens on this Mac: nothing is sent to their node and nothing is paid.');
    type($<HTMLTextAreaElement>('[data-discover-paste]')!, CARD_LINK);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(nodeCalls(host)).toEqual([]);
    $<HTMLButtonElement>('[data-discover-read]')!.click();
    await waitFor(() => expect($('[data-doorstep-name]')).not.toBeNull());
    await vi.advanceTimersByTimeAsync(5_000);
    // front_door_read parses the signed link on this Mac (bitsov_app::front_door::read); nothing dials.
    expect(nodeCalls(host)).toEqual(['front_door_read']);
    expect(host.s.paid).toEqual([]);
  });

  it('an expired card stops Send: nothing dialled, nothing paid', async () => {
    const host = freshMacHost({ expiresIn: 60 });
    await readCard(host);
    await vi.advanceTimersByTimeAsync(120_000);
    await waitFor(() => expect(sendButton().disabled).toBe(true));
    expect(mount.textContent).toContain('card has expired');
    sendButton().click();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(nodeCalls(host)).toEqual(['front_door_read']);
    expect(host.s.paid).toEqual([]);
  });

  // Reading the same link again gives the same expired card, so Retry cannot
  // bring it back: the way on is a new card. (The test host signs each read
  // afresh, standing in for the new card they send.) Money: nothing is dialled
  // or paid on the expired card; the message goes once, on the new one.
  it('an expired card offers "Read a new card", and a new card read in Discover sends', { timeout: 30_000 }, async () => {
    const host = freshMacHost({ expiresIn: 60 });
    await readCard(host);
    await vi.advanceTimersByTimeAsync(120_000);
    await waitFor(() => expect(mount.textContent).toContain('card has expired'));
    expect(sendButton().disabled).toBe(true);
    expect($('[data-price-retry]')).toBeNull();
    $<HTMLButtonElement>('[data-read-new-card]')!.click();
    const paste = await waitFor(() => { const p = $<HTMLTextAreaElement>('[data-discover-paste]'); expect(p).not.toBeNull(); return p!; });
    expect(nodeCalls(host)).toEqual(['front_door_read']);
    expect(host.s.paid).toEqual([]);
    type(paste, CARD_LINK);
    $<HTMLButtonElement>('[data-discover-read]')!.click();
    const box = await waitFor(() => { const b = $<HTMLTextAreaElement>('[data-composer] textarea'); expect(b).not.toBeNull(); return b!; });
    type(box, 'Hello Robin');
    await waitFor(() => {
      expect(sendButton().disabled).toBe(false);
      expect(sendButton().textContent).toBe('Approve & send');
    }, { timeout: 5_000 });
    sendButton().click();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    expect(host.used('front_door_open')).toHaveLength(1);
    expect(host.s.paid).toEqual([3000, 2000]);
  });

  // Someone already written to keeps the live price, so their card's own
  // quote never says it expired; the card is still dialled before the send.
  // Money: an expired card stops Send for them too, nothing dialled or paid.
  it('an expired card for someone already written to stops Send too, and offers "Read a new card"', { timeout: 30_000 }, async () => {
    const host = freshMacHost({ written: true, required: () => 2000, expiresIn: 60 });
    await readCard(host);
    await vi.advanceTimersByTimeAsync(120_000);
    await waitFor(() => expect(sendButton().disabled).toBe(true), { timeout: 5_000 });
    expect(mount.textContent).toContain('card has expired');
    expect($('[data-price-retry]')).toBeNull();
    expect($('[data-read-new-card]')).not.toBeNull();
    sendButton().click();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(nodeCalls(host)).toEqual(['front_door_read']);
    expect(host.s.paid).toEqual([]);
  });

  // A file to a read card dials it first, as a message does: the same expiry
  // and the same failed-dial rules hold in file mode. Money: nothing paid.
  const attach = async () => {
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    const input = await waitFor(() => { const i = $<HTMLInputElement>('[data-file-input]'); expect(i).not.toBeNull(); return i!; });
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['hi'], 'brief.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => expect(mount.textContent).toContain('brief.txt'));
  };
  const pressUntil = async (done: () => boolean) => {
    for (let i = 0; i < 4 && !done(); i++) {
      await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
      sendButton().click();
      await vi.advanceTimersByTimeAsync(500);
      if ($('[data-first-spend-sheet]')) {
        await waitFor(() => expect($<HTMLButtonElement>('[data-first-spend-allow]')!.disabled).toBe(false), { timeout: 5_000 });
        $<HTMLButtonElement>('[data-first-spend-allow]')!.click();
        await vi.advanceTimersByTimeAsync(500);
      }
    }
  };

  it('file mode: an expired card stops the file Send too and offers "Read a new card"', { timeout: 30_000 }, async () => {
    const host = freshMacHost({ expiresIn: 60 });
    await readCard(host);
    await attach();
    await vi.advanceTimersByTimeAsync(120_000);
    await waitFor(() => expect(sendButton().disabled).toBe(true), { timeout: 5_000 });
    expect($('[data-file-card-expired]')).not.toBeNull();
    expect($('[data-read-new-card]')).not.toBeNull();
    sendButton().click();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(nodeCalls(host)).toEqual(['front_door_read']);
    expect(host.used('file_send')).toHaveLength(0);
    expect(host.s.paid).toEqual([]);
  });

  it('file mode, plain Send: a failed dial says why, and the file stays chosen', { timeout: 30_000 }, async () => {
    vi.stubEnv('VITE_TOUCH_SEND_FIRST', '0');
    const host = freshMacHost({ openWindow: true, dialFails: true });
    await toDiscover(host);
    type($<HTMLTextAreaElement>('[data-discover-paste]')!, CARD_LINK);
    $<HTMLButtonElement>('[data-discover-read]')!.click();
    await waitFor(() => expect($('[data-doorstep-name]')).not.toBeNull());
    await attach();
    await pressUntil(() => host.used('front_door_open').length > 0);
    await waitFor(() => expect($('[data-composer-note]')?.textContent).toContain('We could not reach their box just now. Nothing was sent and nothing was paid. Try again in a little while.'), { timeout: 5_000 });
    expect(mount.textContent).not.toContain('Recipient is offline.');
    expect(mount.textContent).toContain('brief.txt');
    expect(host.used('file_send')).toHaveLength(0);
    expect(host.s.paid).toEqual([]);
  });

  // A permanent cause is not "try again in a little while": the host's own plain words stay.
  for (const own of [
    'Your node only connects to peers you added yourself, and a front door does not add one. Nothing was sent.',
    'Your node cannot open front doors yet.',
  ]) {
    it(`a dial that cannot work keeps its own words, not "try again": ${own.slice(0, 40)}…`, { timeout: 30_000 }, async () => {
      vi.stubEnv('VITE_TOUCH_SEND_FIRST', '0');
      const host = freshMacHost({ openWindow: true, dialFailsWith: own });
      await toDiscover(host);
      type($<HTMLTextAreaElement>('[data-discover-paste]')!, CARD_LINK);
      $<HTMLButtonElement>('[data-discover-read]')!.click();
      await waitFor(() => expect($('[data-doorstep-name]')).not.toBeNull());
      await attach();
      await pressUntil(() => host.used('front_door_open').length > 0);
      await waitFor(() => expect($('[data-composer-note]')?.textContent).toContain(own), { timeout: 5_000 });
      expect(mount.textContent).not.toContain('Try again in a little while.');
      expect(host.used('file_send')).toHaveLength(0);
      expect(host.s.paid).toEqual([]);
    });
  }

  it('file mode, Approve & send: a failed dial says why, and the file stays chosen', { timeout: 30_000 }, async () => {
    const host = freshMacHost({ dialFails: true });
    await readCard(host);
    await attach();
    await pressUntil(() => host.used('front_door_open').length > 0);
    await waitFor(() => expect($('[data-composer-note]')?.textContent).toContain('We could not reach their box just now. Nothing was sent and nothing was paid. Try again in a little while.'), { timeout: 5_000 });
    expect(mount.textContent).not.toContain('Recipient is offline.');
    expect(mount.textContent).toContain('brief.txt');
    expect(host.used('file_send')).toHaveLength(0);
    expect(host.s.paid).toEqual([]);
  });

  it('a live read card keeps Retry, not "Read a new card"', async () => {
    const host = freshMacHost({ expiresIn: 3600 });
    await readCard(host);
    expect($('[data-read-new-card]')).toBeNull();
  });

  it('their live price over the card: refused before paying, the new total re-shown, a fresh Touch ID', async () => {
    const host = freshMacHost({ required: () => 20_000 });
    await readCard(host);
    sendButton().click();
    await waitFor(() => expect(host.s.refused).toEqual([15_000]), { timeout: 5_000 });
    expect(host.s.paid).toEqual([]);
    // From now on it is priced live (dialled): their quote is read and shown.
    await waitFor(() => expect(host.used('first_contact_quote').length).toBeGreaterThan(0), { timeout: 5_000 });
    await waitFor(() => expect(mount.textContent).toContain('total at most: 20 sats'), { timeout: 5_000 });
    await waitFor(() => expect(sendButton().textContent).toBe('Approve & send'), { timeout: 5_000 });
    sendButton().click();
    await waitFor(() => expect(host.used('relation_approve')).toHaveLength(2), { timeout: 5_000 });
    expect(host.used('relation_approve')[1].args).toMatchObject({ per_act_max_msat: 20_000 });
    await waitFor(() => expect(host.s.paid).toEqual([3000, 2000]), { timeout: 5_000 });
    expect(host.used('message_send').map((c) => c.args!.max_msat)).toEqual([15_000, 20_000]);
  });

  it('Return never sends it, and Approve & send is not focused', async () => {
    const host = freshMacHost();
    const box = await readCard(host);
    expect(document.activeElement).not.toBe(sendButton());
    box.focus();
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(nodeCalls(host)).toEqual(['front_door_read']);
    expect(box.value).toBe('Hello Robin');
  });

  // A Knock opens their door. A public card read for them before must not
  // stay waiting behind it: the next message would dial again (and could be
  // refused) although the Knock already went through.
  it('a Knock after a read card ends the read card: the next message does not dial again', { timeout: 30_000 }, async () => {
    let reach: FrontDoor['reach'] = 'public';
    const host = freshMacHost({ reach: () => reach });
    await readCard(host);
    // They hand over a local card instead; it is read and knocked on.
    reach = 'local';
    $<HTMLButtonElement>('[data-track="add"]')!.click(); $<HTMLButtonElement>('[data-open-cards]')!.click();
    await waitFor(() => expect($('[data-discover-paste]')).not.toBeNull());
    type($<HTMLTextAreaElement>('[data-discover-paste]')!, CARD_LINK);
    $<HTMLButtonElement>('[data-discover-read]')!.click();
    await waitFor(() => expect($('[data-discover-local]')).not.toBeNull(), { timeout: 5_000 });
    $<HTMLInputElement>('[data-discover-local]')!.click();
    await waitFor(() => expect($<HTMLButtonElement>('[data-discover-knock]')!.disabled).toBe(false), { timeout: 5_000 });
    $<HTMLButtonElement>('[data-discover-knock]')!.click();
    await waitFor(() => expect(host.used('front_door_open')).toHaveLength(1), { timeout: 5_000 });
    const box = await waitFor(() => { const b = $<HTMLTextAreaElement>('[data-composer] textarea'); expect(b).not.toBeNull(); return b!; }, { timeout: 5_000 });
    type(box, 'After the knock');
    for (let i = 0; i < 4 && host.used('message_send').length === 0; i++) {
      await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
      sendButton().click();
      await vi.advanceTimersByTimeAsync(500);
    }
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    expect(host.used('front_door_open')).toHaveLength(1);
  });

  it('flag off: Read card then Knock, as before', async () => {
    const host = freshMacHost();
    await toDiscover(host, '0');
    expect($('[data-discover-read-local]')).toBeNull();
    type($<HTMLTextAreaElement>('[data-discover-paste]')!, CARD_LINK);
    $<HTMLButtonElement>('[data-discover-read]')!.click();
    await waitFor(() => expect($('[data-discover-knock]')).not.toBeNull());
    expect($('[data-doorstep-name]')).toBeNull();
  });

  // The flag is an onboarding flag: it runs only on a node that reports a test
  // network. A test-network build pointed at a mainnet node keeps Read card, then Knock.
  it.each(['bitcoin', 'mainnet'])('flag on, node on %s: Read card then Knock, as with the flag off', async (network) => {
    const host = freshMacHost({ network });
    await toDiscover(host, '1');
    expect($('[data-discover-read-local]')).toBeNull();
    type($<HTMLTextAreaElement>('[data-discover-paste]')!, CARD_LINK);
    $<HTMLButtonElement>('[data-discover-read]')!.click();
    await waitFor(() => expect($('[data-discover-knock]')).not.toBeNull());
    expect($('[data-doorstep-name]')).toBeNull();
  });

  it.each(['bitcoin', 'mainnet'])('paste on the start screen, node on %s: the start screen keeps its button', async (network) => {
    vi.stubEnv('VITE_PASTE_ON_WELCOME', '1');
    const host = freshMacHost({ network });
    await toDiscover(host, '1');
    // toDiscover reached Discover through the "Paste a contact's card" button,
    // so the start screen offered no paste box of its own.
    expect($('[data-welcome-paste]')).toBeNull();
    expect($('[data-discover-paste]')).not.toBeNull();
  });
});
