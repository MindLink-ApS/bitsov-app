// The shipped build (no onboarding flags): the first paid message to a contact
// that is not yet admitted. Touch ID must sign the full door total (admission +
// message + fee ceiling) and Send must go out with that same cap; a cap the
// node refused is never sent again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { setLanguagePref } from '../src/i18n';
import { INITIAL_PAIRING } from '../src/onboarding/pairing';
import { resetContactsForTests } from '../src/control/petnames';
import type { BudgetView, FrontDoor, SpendView } from '../src/control/types';
import type { StarterStatus as StarterStatusLike } from '../src/control/starter';
import { waitFor } from './helpers/fake-clock';
import { showWords } from './helpers/showWords';

const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
const OWN = 'a1b2c3d4'.repeat(8);
const ROBIN = 'c'.repeat(64);
const SAM = 'e'.repeat(64);
const DAY = 86_400_000;
const CARD_LINK = 'bitsov://front-door#robin-card';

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

const frontDoor = (): FrontDoor => ({
  node_id: ROBIN,
  network: 'signet',
  endpoint: 'robin.example:9735',
  reach: 'public',
  seq: 1,
  issued_at: Math.floor(Date.now() / 1000) - 60,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  prices: { admission_msat: 3000, message_msat: 2000, page_msat: 1000, price_epoch: 1 },
  profile: { kind: 'person', display_name: 'Robin', tagline: '', about: '' },
  media: [],
  links: [],
  link: CARD_LINK,
  verified: true,
  fresh: true,
});

/** One host for the whole first run: fresh Mac → setup → shell → contact → money → send. */
function freshMacHost(price: {
  door: () => number; required?: () => number; admitted?: boolean; settledWithAutopay?: boolean;
  /** Set up, autopay off, an active node grant that already covers Robin; Robin not yet admitted. */
  nodeGrant?: boolean;
  /** A second contact, Sam, in the list. */
  sam?: boolean;
  /** Holds each message send until the returned promise settles. */
  hold?: () => Promise<void>;
  /** The file send is accepted instead of refused. */
  fileOk?: boolean;
  /** The file is paid for, then refused by their node. */
  fileFailedPaid?: boolean;
  /** Holds each file send until the returned promise settles. */
  fileHold?: () => Promise<void>;
  /** The file is paid and delivered, but its answer is lost: only the payment check confirms it. */
  fileUnknown?: boolean;
  /** With `fileUnknown`: the uncertain answer names this contact's pending payment, not Robin's file. */
  fileUnknownOpPeer?: string;
} = { door: () => 5000 }) {
  resetContactsForTests();
  const calls: { cmd: string; args: Record<string, unknown> | undefined }[] = [];
  const callbacks = new Map<number, (e: unknown) => void>();
  let fileSent = false;
  let fileSettled = false;
  const fileSend = (a: Record<string, unknown> | undefined) => {
    if (price.fileFailedPaid) throw { code: 'failed_paid', message: 'Paid, but their node refused the file.' };
    if (price.fileUnknown) {
        fileSent = true;
        throw { code: 'payment_unknown', message: 'The payment result is not known yet.', operation_id: 'op-file' };
      }
      if (price.fileOk) {
        // Delivered and paid: the node has admitted Robin.
        price.admitted = true;
        return { message_id: 'file-paid', recipient: a!.recipient as string, filename: a!.filename as string, delivered: true, amount_msat: 6000, fee_paid_msat: 0, sent_at_ms: Date.now() };
      }
      // Their node refuses the file's cap before paying.
      s.refused.push(a!.max_msat as number);
      throw { code: 'price_cap_exceeded', message: 'The all-in price changed. Review the new quote.' };
  };
  const s = {
    phase: (price.settledWithAutopay || price.nodeGrant ? 'settled' : 'fresh') as 'fresh' | 'bootstrap' | 'settled',
    trusted: (price.settledWithAutopay || price.nodeGrant ? OWN : null) as string | null,
    starter: { state: 'not_requested', hub_configured: true } as StarterStatusLike,
    balance_msat: 0,
    contact: Boolean(price.settledWithAutopay || price.nodeGrant),
    paid: [] as number[],
    refused: [] as number[],
    spend: spendView('locked'),
    budget: {
      paused: false,
      autopay: price.settledWithAutopay
        ? { state: 'open', open_until_ms: Date.now() + DAY, ceiling_msat: 500_000, basis: 'owner' }
        : { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null },
      waiting_for_owner: false,
      armed_by_request: null,
      preset: 'careful',
      ceiling_msat: 500_000,
      spent_msat: 0,
      unsettled_msat: 0,
      rows: [],
      presets: [{ id: 'careful', contact_msat: 50_000, room_msat: 100_000, ceiling_msat: 500_000 }],
      window_ms: DAY,
      max_daily_msat: 100_000_000,
      node_grant: price.nodeGrant ? {
        budget_msat: 200_000, remaining_msat: 200_000, per_call_max_msat: 10_000, message_per_payment_max_msat: 10_000,
        expires_at_ms: Date.now() + DAY, envelopes: { [ROBIN]: Date.now() + DAY }, envelope_id_by_recipient: { [ROBIN]: 'env-0' },
      } : null,
    } as unknown as BudgetView,
  };
  // A box that already pays has money it can send: one with no channel is stopped at Send before any approval.
  if (price.nodeGrant || price.settledWithAutopay) s.balance_msat = 20_000_000;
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
      chain_backend: 'esplora', network: 'signet', read_at: Date.now(),
      capabilities: ['relation_envelope_id_v1', 'front_door_v1', 'starter_channel_request_v1'],
    }),
    peers_list: () => (s.contact
      ? [
        { node_id: ROBIN, addr: null, label: 'Robin', connected: true, fingerprint: null },
        ...(price.sam ? [{ node_id: SAM, addr: null, label: 'Sam', connected: true, fingerprint: null }] : []),
      ]
      : []),
    rooms_list: () => [],
    messages_list: () => (price.admitted
      ? [{ id: 'earlier', kind: 0, sender: OWN, recipient: ROBIN, timestamp: Date.now() - DAY, plaintext: 'hi again', payment_amount_msat: 2000 }]
      : []),
    front_door_read: () => frontDoor(),
    front_door_open: () => { s.contact = true; return frontDoor(); },
    front_door_mine: () => null,
    price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
    first_contact_quote: (a) => ({
      recipient: a!.peer as string, admission_msat: price.door() - 2000, message_msat: 2000, max_routing_fee_msat: 0, total_msat: price.door(),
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
    first_contact_request: () => null,
    // Under an active node grant the node opens the window itself.
    spend_request: () => {
      if (s.budget.node_grant) s.spend = spendView('open', { basis: 'node_grant', open_until_ms: Date.now() + 600_000, granted_op: 'ef56', envelope_id: 'env-0' });
      return s.spend;
    },
    file_price: () => ({ principal_msat: 6000, max_routing_fee_msat: 0, total_msat: 6000 }),
    file_send: (a) => (price.fileHold ? price.fileHold().then(() => fileSend(a)) : fileSend(a)),
    // The payment check settles the lost file answer: delivered, so Robin is admitted.
    spend_reconcile: () => { if (fileSent) { fileSettled = true; if (!price.fileUnknownOpPeer) price.admitted = true; } return 'Accounted: the earlier payment settled and the file was delivered.'; },
    op_list: () => ({
      operations: fileSent
        ? [{ op_id: 'op-file', kind: price.fileUnknownOpPeer ? 'message' : 'file', peer: price.fileUnknownOpPeer ?? ROBIN, call_id: null, state: fileSettled ? 'settled' : 'unknown', cap_msat: 6000, paid_msat: fileSettled ? 6000 : null, message_id: fileSettled ? 'file-paid' : null }]
        : [],
      skipped: 0, has_more: false,
    }),
    message_send: (a) => (price.hold ? price.hold().then(() => sendAsNode(a)) : sendAsNode(a)),
    live_link: () => null,
    'plugin:event|listen': (a) => a!.handler as number,
    'plugin:event|unlisten': () => null,
  };
  function sendAsNode(a?: Record<string, unknown>) {
      // As the node: a first message to a stranger pays admission + message,
      // and nothing is paid if that is over the cap the app sent.
      if ((a!.max_msat as number) < (price.admitted ? 2000 : (price.required ?? price.door)())) {
        s.refused.push(a!.max_msat as number);
        throw { code: 'price_cap_exceeded', message: 'The all-in price changed. Review the new quote.' };
      }
      if (price.admitted) s.paid.push(2000);
      else s.paid.push(price.door() - 2000, 2000);
      return {
        message_id: 'first-paid', recipient: a!.recipient as string, is_room: false, delivered: true,
        amount_msat: 2000, readmission_msat: 3000, fee_paid_msat: 0, sent_at_ms: Date.now(),
      };
  }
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


describe('shipped build: first paid message to a new contact', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    setLanguagePref('en');
    localStorage.clear();
    for (const k of ['VITE_TRUST_IN_SETUP', 'VITE_TOUCH_SEND_FIRST', 'VITE_STARTER_BALANCE', 'VITE_STARTER_AUTO']) vi.stubEnv(k, '0');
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
  });

  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
  const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const welcome = (label: string) => [...mount.querySelectorAll<HTMLButtonElement>('[data-welcome] button')].find((b) => b.textContent === label)!;
  const sendButton = () => $<HTMLButtonElement>('[data-send]')!;

  /** Fresh Mac → setup → money in → Robin's card → a typed message, nothing pressed yet. */
  async function upToTheSendButton(host: ReturnType<typeof freshMacHost>) {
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
    await waitFor(() => expect($('[data-trust-continue]')).not.toBeNull(), { timeout: 5_000 });
    $<HTMLButtonElement>('[data-trust-continue]')!.click();
    await waitFor(() => expect($('[data-welcome]')).not.toBeNull(), { timeout: 5_000 });
    host.outsidePays(20_000_000);
    welcome('Paste a contact’s card').click();
    await waitFor(() => expect($('[data-discover-paste]')).not.toBeNull());
    type($<HTMLTextAreaElement>('[data-discover-paste]')!, CARD_LINK);
    $<HTMLButtonElement>('[data-discover-read]')!.click();
    await waitFor(() => expect($('[data-discover-knock]')).not.toBeNull());
    $<HTMLButtonElement>('[data-discover-knock]')!.click();
    await waitFor(() => expect(host.used('front_door_open')).toHaveLength(1));
    const box = await waitFor(() => { const b = $<HTMLTextAreaElement>('[data-composer] textarea'); expect(b).not.toBeNull(); return b!; });
    type(box, 'Hello Robin');
  }

  async function approveThenSend(host: ReturnType<typeof freshMacHost>, approvals: number) {
    await waitFor(() => {
      expect(sendButton().disabled).toBe(false);
      expect(sendButton().textContent).toBe('Approve with Touch ID');
    }, { timeout: 5_000 });
    const shown = mount.textContent ?? '';
    // Whatever the card itemises adds up to exactly the per-message amount it signs.
    const door = $('[data-touch-door]')?.textContent ?? null;
    if (door) expect(door).toContain(`= at most ${$('[data-touch-per-act]')!.textContent}, the amount Touch ID signs per message.`);
    sendButton().click();
    await waitFor(() => expect(host.used('relation_approve')).toHaveLength(approvals), { timeout: 5_000 });
    await waitFor(() => expect(sendButton().textContent).toBe('Send'), { timeout: 5_000 });
    return shown;
  }

  it('Touch ID signs the door total, and Send goes out once at that same cap', async () => {
    const host = freshMacHost();
    await upToTheSendButton(host);
    const shown = await approveThenSend(host, 1);
    expect(host.used('relation_approve')[0].args).toMatchObject({ per_act_max_msat: 5000 });
    // The screen before the press shows the door total and its parts.
    expect(shown).toContain('Entry fee: 3 sats · message: 2 sats');
    expect(shown).toContain('at most 5 sats per message');
    expect(host.used('relation_approve')[0].args).toMatchObject({ peer: ROBIN, per_act_max_msat: 5000 });
    // The approval card's numbers are exactly the signed ones: itemised parts, their total = per act.
    expect(shown).toContain('This first message: entry fee 3 sats + message 2 sats + network fee at most 0 sats = at most 5 sats, the amount Touch ID signs per message.');
    expect(shown).toContain('Afterwards, until this approval ends, up to 5 sats per message to New contact.');
    expect(host.used('message_send')).toHaveLength(0);
    expect(host.s.paid).toEqual([]);

    sendButton().click();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    expect(host.used('message_send')[0].args).toMatchObject({ recipient: ROBIN, plaintext: 'Hello Robin', max_msat: 5000 });
    expect(host.s.refused).toEqual([]);
    expect(host.s.paid).toEqual([3000, 2000]);
    expect(host.used('relation_approve')).toHaveLength(1);
    expect(mount.textContent).not.toMatch(/\bTerminal\b/);
  });

  it('a refused total is re-asked at the new total, never sent at the same cap again', async () => {
    let door = 5000;
    const host = freshMacHost({ door: () => door });
    await upToTheSendButton(host);
    await approveThenSend(host, 1);
    // Their price goes up between the approval and Send: the node refuses, nothing is paid.
    door = 7000;
    sendButton().click();
    await waitFor(() => expect(host.s.refused).toEqual([5000]), { timeout: 5_000 });
    expect(host.s.paid).toEqual([]);
    // The new total is read and needs a new Touch ID approval at that total.
    await vi.advanceTimersByTimeAsync(2000);
    await waitFor(() => expect(sendButton().textContent).toBe('Approve with Touch ID'), { timeout: 5_000 });
    expect(mount.textContent).toContain('at most 7 sats per message');
    await approveThenSend(host, 2);
    expect(host.used('relation_approve')[1].args).toMatchObject({ per_act_max_msat: 7000 });
    sendButton().click();
    await waitFor(() => expect(host.s.paid).toEqual([5000, 2000]), { timeout: 5_000 });
    expect(host.used('message_send').map((c) => c.args!.max_msat)).toEqual([5000, 7000]);
  });

  it('a refusal at an unchanged total blocks Send instead of repeating the cap', async () => {
    let required = 5000;
    const host = freshMacHost({ door: () => 5000, required: () => required });
    await upToTheSendButton(host);
    await approveThenSend(host, 1);
    // The node refuses although their quote still says 5,000: nothing is paid.
    required = 6000;
    const reads = host.used('first_contact_quote').length;
    sendButton().click();
    await waitFor(() => expect(host.s.refused).toEqual([5000]), { timeout: 5_000 });
    await waitFor(() => expect(host.used('first_contact_quote').length).toBeGreaterThan(reads), { timeout: 5_000 });
    await waitFor(() => expect(mount.textContent).toContain('Their node refused this total before anything was paid.'), { timeout: 5_000 });
    expect(sendButton().disabled).toBe(true);
    sendButton().click();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(host.used('message_send')).toHaveLength(1);
    expect(host.used('relation_approve')).toHaveLength(1);
    expect(host.s.paid).toEqual([]);
  });

  // "Try again at this total" (D7, six conditions): a one-shot pass for one
  // contact, one exact total and one press. The stored refusal is never
  // cleared by it, so queued messages and retries still see it.
  const REFUSED = 'Their node refused this total before anything was paid.';
  const tryAgain = () => $<HTMLButtonElement>('[data-door-try-again-button]');
  async function refusedOnce(host: ReturnType<typeof freshMacHost>, accept: (v: number) => void) {
    await upToTheSendButton(host);
    await approveThenSend(host, 1);
    accept(6000);
    sendButton().click();
    await waitFor(() => expect(host.s.refused).toEqual([5000]), { timeout: 5_000 });
    await waitFor(() => expect(mount.textContent).toContain(REFUSED), { timeout: 5_000 });
    await waitFor(() => expect(tryAgain()).not.toBeNull(), { timeout: 5_000 });
    expect($('[data-door-try-again]')!.textContent).toContain('Their node refused this total before. Nothing was paid. Try again at this total?');
    expect(sendButton().disabled).toBe(true);
  }

  it('Try again at the same total: that one press goes the normal way and is paid once', async () => {
    let required = 5000;
    const host = freshMacHost({ door: () => 5000, required: () => required });
    await refusedOnce(host, (v) => { required = v; });
    required = 5000;
    tryAgain()!.click();
    await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
    expect(mount.textContent).not.toContain(REFUSED);
    sendButton().click();
    await waitFor(() => expect(host.s.paid).not.toEqual([]), { timeout: 5_000 });
    const paid = host.s.paid.length;
    // The same cap as the refused send, under the same approval: nothing new was signed.
    expect(host.used('message_send').map((c) => c.args!.max_msat)).toEqual([5000, 5000]);
    expect(host.used('relation_approve')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(host.s.paid).toHaveLength(paid);
    expect(host.used('message_send')).toHaveLength(2);
  });

  it('Try again that is refused again: blocked once more, nothing paid, the pass is gone', async () => {
    const host = freshMacHost({ door: () => 5000, required: () => 6000 });
    await refusedOnce(host, () => {});
    tryAgain()!.click();
    await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
    sendButton().click();
    await waitFor(() => expect(host.s.refused).toEqual([5000, 5000]), { timeout: 5_000 });
    await waitFor(() => expect(mount.textContent).toContain(REFUSED), { timeout: 5_000 });
    // A second press, without a new Try again, sends nothing.
    type($<HTMLTextAreaElement>('[data-composer] textarea')!, 'Hello again');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sendButton().disabled).toBe(true);
    sendButton().click();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(host.used('message_send')).toHaveLength(2);
    expect(host.s.paid).toEqual([]);
  });

  // A paid file is one payment. While its send is still out, pressing Send
  // again must never start a second paid file to the same contact. Real time:
  // reading the file runs on Happy DOM's own timer, which the fake clock never moves.
  it('a file send still out: pressing Send again never sends a second paid file', { timeout: 30_000 }, async () => {
    vi.useRealTimers();
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let release!: () => void;
    const host = freshMacHost({
      door: () => 5000,
      required: () => 6000,
      fileOk: true,
      fileHold: () => new Promise<void>((r) => { release = r; }),
    });
    await upToTheSendButton(host);
    await approveThenSend(host, 1);
    sendButton().click();
    await waitFor(() => expect(host.s.refused).toEqual([5000]), { timeout: 5_000 });
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    const input = $<HTMLInputElement>('[data-file-input]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['hi'], 'brief.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    // Touch ID for the file, then Send: pressed like a person would, whenever enabled.
    for (let i = 0; i < 6 && host.used('file_send').length === 0; i++) {
      if (!sendButton().disabled) sendButton().click();
      await pause(300);
    }
    await waitFor(() => expect(host.used('file_send')).toHaveLength(1), { timeout: 5_000 });
    // The first file is still out. Press Send whenever the button lets a user.
    const enabledWhileOut: boolean[] = [];
    for (let n = 0; n < 4; n++) {
      enabledWhileOut.push(!sendButton().disabled);
      if (!sendButton().disabled) sendButton().click();
      await pause(300);
    }
    expect(host.used('file_send')).toHaveLength(1);
    release();
    await pause(1_000);
    expect(host.used('file_send')).toHaveLength(1);
    expect(enabledWhileOut).toEqual([false, false, false, false]);
  });

  /**
   * Press Send until the file goes. Reading it runs on real time, so a press can
   * look unanswered for a while: wait for the send OR an open button, and press
   * only while nothing has gone, never a second file after a send.
   */
  async function pressUntilFileSent(host: ReturnType<typeof freshMacHost>) {
    for (let i = 0; i < 4 && host.used('file_send').length === 0; i++) {
      await waitFor(() => expect(host.used('file_send').length > 0 || !sendButton().disabled).toBe(true), { timeout: 5_000 });
      if (host.used('file_send').length === 0 && !sendButton().disabled) sendButton().click();
      await vi.advanceTimersByTimeAsync(500);
    }
  }

  /** Robin refuses a first message; then a file is chosen and pressed until it goes. */
  async function fileAfterARefusal(host: ReturnType<typeof freshMacHost>) {
    await upToTheSendButton(host);
    await approveThenSend(host, 1);
    sendButton().click();
    await waitFor(() => expect(host.s.refused).toEqual([5000]), { timeout: 5_000 });
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    const input = $<HTMLInputElement>('[data-file-input]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['hi'], 'brief.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await pressUntilFileSent(host);
    await waitFor(() => expect(host.used('file_send')).toHaveLength(1), { timeout: 5_000 });
  }

  // A file whose payment result is unknown may have been paid. The same file
  // (or any other) is never offered again until the pending check answers.
  it('an unknown file result: Send stays closed with its reason, across a chat switch, until the check', { timeout: 30_000 }, async () => {
    const pause = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    const host = freshMacHost({ door: () => 5000, required: () => 6000, fileUnknown: true, sam: true });
    await fileAfterARefusal(host);
    const closedWithReason = () => {
      expect(sendButton().disabled).toBe(true);
      expect(mount.textContent).toContain('A payment result is not known yet. Nothing was sent.');
    };
    await waitFor(closedWithReason, { timeout: 5_000 });
    for (let n = 0; n < 4; n++) {
      if (!sendButton().disabled) sendButton().click();
      await pause(300);
    }
    expect(host.used('file_send')).toHaveLength(1);
    // Another chat and back: a new composer, the same hold.
    await waitFor(() => expect($(`[data-track="peer:${SAM}"]`)).not.toBeNull(), { timeout: 60_000 });
    $<HTMLButtonElement>(`[data-track="peer:${SAM}"]`)!.click();
    await pause(300);
    $<HTMLButtonElement>(`[data-track="peer:${ROBIN}"]`)!.click();
    await waitFor(() => expect($('[data-composer-mode="file"]')).not.toBeNull(), { timeout: 5_000 });
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    const again = $<HTMLInputElement>('[data-file-input]')!;
    Object.defineProperty(again, 'files', { configurable: true, value: [new File(['hi'], 'brief.txt', { type: 'text/plain' })] });
    again.dispatchEvent(new Event('change', { bubbles: true }));
    await pause(500);
    closedWithReason();
    if (!sendButton().disabled) sendButton().click();
    await pause(500);
    expect(host.used('file_send')).toHaveLength(1);
    // The check answers: the hold lifts.
    const check = await waitFor(() => { const b = $<HTMLButtonElement>('[data-spend-reconcile]'); expect(b).not.toBeNull(); return b!; }, { timeout: 5_000 });
    check.click();
    await waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1), { timeout: 5_000 });
    await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
    expect(host.used('file_send')).toHaveLength(1);
  });

  // Paid, then refused by their node: the file leaves the box, so no press pays for it again.
  it('a file paid for and then refused leaves the box: a second press never pays for it again', { timeout: 30_000 }, async () => {
    const pause = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    const host = freshMacHost({ door: () => 5000, required: () => 6000, fileFailedPaid: true });
    await fileAfterARefusal(host);
    await waitFor(() => expect(sendButton().disabled).toBe(true), { timeout: 5_000 });
    for (let n = 0; n < 4; n++) {
      if (!sendButton().disabled) sendButton().click();
      await pause(300);
    }
    expect(host.used('file_send')).toHaveLength(1);
  });

  it('a queued message never goes at the refused total, even while a Try again pass is live', { timeout: 30_000 }, async () => {
    let release!: () => void;
    let held = false;
    const host = freshMacHost({
      door: () => 5000,
      required: () => 6000,
      hold: () => (held ? new Promise<void>((r) => { release = r; }) : Promise.resolve()),
    });
    await upToTheSendButton(host);
    await approveThenSend(host, 1);
    held = true;
    sendButton().click();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    type($<HTMLTextAreaElement>('[data-composer] textarea')!, 'Second message');
    await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
    sendButton().click();
    await vi.advanceTimersByTimeAsync(500);
    held = false;
    release();
    await waitFor(() => expect(host.s.refused).toEqual([5000]), { timeout: 5_000 });
    await waitFor(() => expect(tryAgain()).not.toBeNull(), { timeout: 5_000 });
    // The pass is live now; nothing goes until a press takes it.
    tryAgain()!.click();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(host.used('message_send')).toHaveLength(1);
    expect(host.s.paid).toEqual([]);
  });

  it('the pass never carries to another contact (Robin, then Sam, then Robin)', { timeout: 30_000 }, async () => {
    const host = freshMacHost({ door: () => 5000, required: () => 6000, sam: true });
    await refusedOnce(host, () => {});
    // Sam refuses his own total too.
    await waitFor(() => expect($(`[data-track="peer:${SAM}"]`)).not.toBeNull(), { timeout: 60_000 });
    $<HTMLButtonElement>(`[data-track="peer:${SAM}"]`)!.click();
    await waitFor(() => expect($('[data-composer] textarea')).not.toBeNull(), { timeout: 5_000 });
    type($<HTMLTextAreaElement>('[data-composer] textarea')!, 'Hello Sam');
    await waitFor(() => {
      expect(sendButton().disabled).toBe(false);
      expect(sendButton().textContent).toBe('Approve with Touch ID');
    }, { timeout: 5_000 });
    sendButton().click();
    await waitFor(() => expect(host.used('relation_approve')).toHaveLength(2), { timeout: 5_000 });
    await vi.advanceTimersByTimeAsync(1_000);
    if (host.s.refused.length < 2 && sendButton().textContent === 'Send') sendButton().click();
    await waitFor(() => expect(host.s.refused).toEqual([5000, 5000]), { timeout: 5_000 });
    // Try again on Sam, then back to Robin: Robin's refusal still blocks.
    await waitFor(() => expect(tryAgain()).not.toBeNull(), { timeout: 5_000 });
    tryAgain()!.click();
    $<HTMLButtonElement>(`[data-track="peer:${ROBIN}"]`)!.click();
    await waitFor(() => expect(mount.textContent).toContain(REFUSED), { timeout: 5_000 });
    type($<HTMLTextAreaElement>('[data-composer] textarea')!, 'Hello again');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sendButton().disabled).toBe(true);
    sendButton().click();
    // And back to Sam: the pass did not survive the switch.
    $<HTMLButtonElement>(`[data-track="peer:${SAM}"]`)!.click();
    await waitFor(() => expect(mount.textContent).toContain(REFUSED), { timeout: 5_000 });
    type($<HTMLTextAreaElement>('[data-composer] textarea')!, 'Hello Sam again');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sendButton().disabled).toBe(true);
    sendButton().click();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(host.used('message_send')).toHaveLength(2);
    expect(host.s.paid).toEqual([]);
  });

  it('a quote at another total voids the pass: back at the refused total, it is blocked again', { timeout: 30_000 }, async () => {
    let door = 5000;
    const host = freshMacHost({ door: () => door, required: () => 6000 });
    await refusedOnce(host, () => {});
    tryAgain()!.click();
    await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
    // Their quote runs out and is read again, on Send, at another total: the pass is void.
    door = 5500;
    await vi.advanceTimersByTimeAsync(61_000);
    expect($('[data-price-retry]')).toBeNull();
    sendButton().click();
    // A higher total is not the refused one: it asks for a new Touch ID approval at that total.
    await waitFor(() => expect(sendButton().textContent).toBe('Approve with Touch ID'), { timeout: 5_000 });
    expect(mount.textContent).not.toContain(REFUSED);
    expect(host.used('message_send')).toHaveLength(1);
    // And back at the refused total: blocked, the button offered afresh.
    door = 5000;
    await vi.advanceTimersByTimeAsync(61_000);
    sendButton().click();
    await waitFor(() => expect(mount.textContent).toContain(REFUSED), { timeout: 5_000 });
    expect(tryAgain()).not.toBeNull();
    expect(sendButton().disabled).toBe(true);
    expect(host.used('message_send')).toHaveLength(1);
    expect(host.s.paid).toEqual([]);
  });

  it('a contact already admitted keeps the message price: no door quote, no itemised door line', async () => {
    const host = freshMacHost({ door: () => 5000, admitted: true });
    await upToTheSendButton(host);
    await approveThenSend(host, 1);
    expect($('[data-touch-door]')).toBeNull();
    expect(host.used('relation_approve')[0].args).toMatchObject({ per_act_max_msat: 2000 });
    sendButton().click();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    expect(host.used('message_send')[0].args).toMatchObject({ max_msat: 2000 });
    expect(host.s.paid).toEqual([2000]);
  });

  // The same two holds when the file goes from an open budget (the other send path).
  for (const [name, answer] of [['paid for and then refused', { fileFailedPaid: true }], ['unknown', { fileUnknown: true }]] as const) {
    it(`a file whose payment is ${name}, sent from an open budget, is never paid for again by a press`, { timeout: 30_000 }, async () => {
      vi.useRealTimers();
      const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const host = freshMacHost({ door: () => 5000, settledWithAutopay: true, ...answer });
      mount = document.createElement('div');
      document.body.appendChild(mount);
      dispose = render(() => <App />, mount);
      await vi.waitFor(() => expect($(`[data-track="peer:${ROBIN}"]`)).not.toBeNull(), { timeout: 10_000 });
      $<HTMLButtonElement>(`[data-track="peer:${ROBIN}"]`)!.click();
      await vi.waitFor(() => expect($('[data-composer-mode="file"]')).not.toBeNull(), { timeout: 5_000 });
      $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
      const input = $<HTMLInputElement>('[data-file-input]')!;
      Object.defineProperty(input, 'files', { configurable: true, value: [new File(['hi'], 'brief.txt', { type: 'text/plain' })] });
      input.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 8 && host.used('file_send').length === 0; i++) {
        if ($('[data-first-spend-sheet]') && !$<HTMLButtonElement>('[data-first-spend-allow]')!.disabled) $<HTMLButtonElement>('[data-first-spend-allow]')!.click();
        else if (!sendButton().disabled) sendButton().click();
        await pause(300);
      }
      await vi.waitFor(() => expect(host.used('file_send')).toHaveLength(1), { timeout: 5_000 });
      await pause(500);
      if ('fileFailedPaid' in answer) expect(sendButton().textContent).not.toContain('Send file');
      else expect(mount.textContent).toContain('A payment result is not known yet. Nothing was sent.');
      for (let n = 0; n < 4; n++) {
        if ($('[data-first-spend-sheet]') && !$<HTMLButtonElement>('[data-first-spend-allow]')!.disabled) $<HTMLButtonElement>('[data-first-spend-allow]')!.click();
        else if (!sendButton().disabled) sendButton().click();
        await pause(300);
      }
      expect(host.used('file_send')).toHaveLength(1);
    });
  }

  it('a refused FILE cap never blocks a first message at its own door total', { timeout: 30_000 }, async () => {
    vi.useRealTimers();
    // A set-up Mac spending from its budget; Robin is known but not yet admitted.
    const host = freshMacHost({ door: () => 5000, settledWithAutopay: true });
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    const press = async (sent: () => number) => {
      for (let i = 0; i < 4 && sent() === 0; i++) {
        await vi.waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
        sendButton().click();
        await new Promise((r) => setTimeout(r, 300));
        if ($('[data-first-spend-sheet]')) {
          await vi.waitFor(() => expect($<HTMLButtonElement>('[data-first-spend-allow]')!.disabled).toBe(false), { timeout: 5_000 });
          $<HTMLButtonElement>('[data-first-spend-allow]')!.click();
          await new Promise((r) => setTimeout(r, 300));
        }
      }
    };
    await vi.waitFor(() => expect($(`[data-track="peer:${ROBIN}"]`)).not.toBeNull(), { timeout: 10_000 });
    $<HTMLButtonElement>(`[data-track="peer:${ROBIN}"]`)!.click();
    await vi.waitFor(() => expect($('[data-composer-mode="file"]')).not.toBeNull(), { timeout: 5_000 });
    // A 6-sat file first: their node refuses its cap before paying.
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    const input = $<HTMLInputElement>('[data-file-input]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['hi'], 'brief.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await press(() => host.used('file_send').length);
    await vi.waitFor(() => expect(host.used('file_send')).toHaveLength(1), { timeout: 5_000 });
    expect(host.used('file_send')[0].args!.max_msat as number).toBeGreaterThanOrEqual(5000);
    expect(host.s.paid).toEqual([]);

    // Back to a message: its door total (5 sats) is under the refused file cap, and still sendable.
    $<HTMLButtonElement>('[data-composer-close]')!.click();
    const box = await vi.waitFor(() => { const b = $<HTMLTextAreaElement>('[data-composer] textarea'); expect(b).not.toBeNull(); return b!; });
    type(box, 'Hello Robin');
    await new Promise((r) => setTimeout(r, 500));
    expect(mount.textContent).not.toContain('refused this total');
    await press(() => host.used('message_send').length);
    await vi.waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    expect(host.used('message_send')[0].args).toMatchObject({ plaintext: 'Hello Robin' });
    expect(host.s.paid).toEqual([3000, 2000]);
  });

  it('a lower door total read after a refusal goes through on the same approval', async () => {
    let door = 5000;
    let required = 6000;
    const host = freshMacHost({ door: () => door, required: () => required });
    await upToTheSendButton(host);
    await approveThenSend(host, 1);
    // Refused at 5,000 although their quote says 5,000: blocked, nothing paid.
    sendButton().click();
    await waitFor(() => expect(host.s.refused).toEqual([5000]), { timeout: 5_000 });
    await waitFor(() => expect(mount.textContent).toContain('Their node refused this total before anything was paid.'), { timeout: 5_000 });
    // Their node now asks for less: the owner retries the price and a newer, lower quote arrives.
    door = 4000;
    required = 4000;
    const reads = host.used('first_contact_quote').length;
    $<HTMLButtonElement>('[data-price-retry]')!.click();
    await waitFor(() => expect(host.used('first_contact_quote').length).toBeGreaterThan(reads), { timeout: 5_000 });
    await waitFor(() => expect(mount.textContent).not.toContain('refused this total'), { timeout: 5_000 });
    type($<HTMLTextAreaElement>('[data-composer] textarea')!, 'Hello again');
    await waitFor(() => {
      expect(sendButton().disabled).toBe(false);
      expect(sendButton().textContent).toBe('Send');
    }, { timeout: 5_000 });
    sendButton().click();
    await waitFor(() => expect(host.s.paid).toEqual([2000, 2000]), { timeout: 5_000 });
    expect(host.used('message_send').map((c) => c.args!.max_msat)).toEqual([5000, 4000]);
    // Inside the signed 5,000: no second Touch ID.
    expect(host.used('relation_approve')).toHaveLength(1);
  });

  it('a refusal that lands after a switch to another chat still blocks the refused cap', async () => {
    let release!: () => void;
    let held = false;
    const host = freshMacHost({
      door: () => 5000,
      required: () => 6000,
      sam: true,
      hold: () => (held ? new Promise<void>((r) => { release = r; }) : Promise.resolve()),
    });
    await upToTheSendButton(host);
    await approveThenSend(host, 1);
    held = true;
    sendButton().click();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    // While the send is out, the owner opens Sam's chat; then Robin's node refuses.
    // The contact list refreshes on its own while the send is out.
    await waitFor(() => expect($(`[data-track="peer:${SAM}"]`)).not.toBeNull(), { timeout: 60_000 });
    $<HTMLButtonElement>(`[data-track="peer:${SAM}"]`)!.click();
    await vi.advanceTimersByTimeAsync(500);
    release();
    await waitFor(() => expect(host.s.refused).toEqual([5000]), { timeout: 5_000 });
    held = false;
    // Back in Robin's chat: their quote still says 5,000, so the refused cap stays blocked.
    $<HTMLButtonElement>(`[data-track="peer:${ROBIN}"]`)!.click();
    await waitFor(() => expect(mount.textContent).toContain('Their node refused this total before anything was paid.'), { timeout: 5_000 });
    type($<HTMLTextAreaElement>('[data-composer] textarea')!, 'Hello again');
    await vi.advanceTimersByTimeAsync(500);
    expect(sendButton().disabled).toBe(true);
    sendButton().click();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(host.used('message_send')).toHaveLength(1);
    expect(host.s.paid).toEqual([]);
  });

  // The refusal is kept by the app per contact, not by the open composer.
  // Money: a send at a refused cap is never dispatched again (message_send
  // count unchanged), and nothing is paid (the node refuses it anyway).
  it('a refusal survives leaving the chat for Discover and coming back', async () => {
    let required = 5000;
    const host = freshMacHost({ door: () => 5000, required: () => required });
    await upToTheSendButton(host);
    await approveThenSend(host, 1);
    required = 6000;
    sendButton().click();
    await waitFor(() => expect(host.s.refused).toEqual([5000]), { timeout: 5_000 });
    await waitFor(() => expect(mount.textContent).toContain('Their node refused this total before anything was paid.'), { timeout: 5_000 });
    // Away to Discover (the composer goes), then back to Robin's chat.
    $<HTMLButtonElement>('[data-track="add"]')!.click(); $<HTMLButtonElement>('[data-open-cards]')!.click();
    await waitFor(() => expect($('[data-composer]')).toBeNull(), { timeout: 5_000 });
    await waitFor(() => expect($(`[data-track="peer:${ROBIN}"]`)).not.toBeNull(), { timeout: 60_000 });
    $<HTMLButtonElement>(`[data-track="peer:${ROBIN}"]`)!.click();
    const box = await waitFor(() => { const b = $<HTMLTextAreaElement>('[data-composer] textarea'); expect(b).not.toBeNull(); return b!; });
    type(box, 'Hello again');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mount.textContent).toContain('Their node refused this total before anything was paid.');
    expect(sendButton().disabled).toBe(true);
    sendButton().click();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(host.used('message_send')).toHaveLength(1);
    expect(host.s.refused).toEqual([5000]);
    expect(host.s.paid).toEqual([]);
  });

  it('a refusal from a second contact never lifts the first one (A, then B, then A)', { timeout: 30_000 }, async () => {
    const host = freshMacHost({ door: () => 5000, required: () => 6000, sam: true });
    await upToTheSendButton(host);
    await approveThenSend(host, 1);
    sendButton().click();
    await waitFor(() => expect(host.s.refused).toEqual([5000]), { timeout: 5_000 });
    // Sam, also a first contact, refuses his own total too.
    await waitFor(() => expect($(`[data-track="peer:${SAM}"]`)).not.toBeNull(), { timeout: 60_000 });
    $<HTMLButtonElement>(`[data-track="peer:${SAM}"]`)!.click();
    await waitFor(() => expect($('[data-composer] textarea')).not.toBeNull(), { timeout: 5_000 });
    type($<HTMLTextAreaElement>('[data-composer] textarea')!, 'Hello Sam');
    await waitFor(() => {
      expect(sendButton().disabled).toBe(false);
      expect(sendButton().textContent).toBe('Approve with Touch ID');
    }, { timeout: 5_000 });
    sendButton().click();
    await waitFor(() => expect(host.used('relation_approve')).toHaveLength(2), { timeout: 5_000 });
    // The approval may carry the message itself; if it stops at Send, press it.
    await vi.advanceTimersByTimeAsync(1_000);
    if (host.s.refused.length < 2 && sendButton().textContent === 'Send') sendButton().click();
    await waitFor(() => expect(host.s.refused).toEqual([5000, 5000]), { timeout: 5_000 });
    expect(host.used('message_send').map((c) => c.args?.recipient)).toEqual([ROBIN, SAM]);
    // Back to Robin: his refusal still holds, so his refused cap is not sent again.
    $<HTMLButtonElement>(`[data-track="peer:${ROBIN}"]`)!.click();
    await waitFor(() => expect(mount.textContent).toContain('Their node refused this total before anything was paid.'), { timeout: 5_000 });
    type($<HTMLTextAreaElement>('[data-composer] textarea')!, 'Hello again');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sendButton().disabled).toBe(true);
    sendButton().click();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(host.used('message_send')).toHaveLength(2);
    expect(host.s.paid).toEqual([]);
  });

  it('a message queued behind a refused send is never dispatched at the refused cap', { timeout: 30_000 }, async () => {
    let release!: () => void;
    let held = false;
    const host = freshMacHost({
      door: () => 5000,
      required: () => 6000,
      hold: () => (held ? new Promise<void>((r) => { release = r; }) : Promise.resolve()),
    });
    await upToTheSendButton(host);
    await approveThenSend(host, 1);
    held = true;
    sendButton().click();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    // A second message, same total, queued while the first is still out.
    const box = $<HTMLTextAreaElement>('[data-composer] textarea')!;
    type(box, 'Second message');
    await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
    sendButton().click();
    await vi.advanceTimersByTimeAsync(500);
    held = false;
    release();
    await waitFor(() => expect(host.s.refused).toEqual([5000]), { timeout: 5_000 });
    await vi.advanceTimersByTimeAsync(2_000);
    // Money: the queued one never reached the node, and nothing was paid.
    expect(host.used('message_send')).toHaveLength(1);
    expect(host.s.paid).toEqual([]);
    // Its words are kept: back in the box or as an unsent card.
    expect(box.value === 'Second message' || (mount.textContent ?? '').includes('Second message')).toBe(true);
    expect($('[data-sending]')).toBeNull();
  });

  it('the same holds on the budget path: a queued message never goes at the refused cap', { timeout: 30_000 }, async () => {
    vi.useRealTimers();
    let release!: () => void;
    let held = true;
    const host = freshMacHost({
      door: () => 5000, required: () => 6000, settledWithAutopay: true,
      hold: () => (held ? new Promise<void>((r) => { release = r; }) : Promise.resolve()),
    });
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect($(`[data-track="peer:${ROBIN}"]`)).not.toBeNull(), { timeout: 10_000 });
    $<HTMLButtonElement>(`[data-track="peer:${ROBIN}"]`)!.click();
    const box = await vi.waitFor(() => { const b = $<HTMLTextAreaElement>('[data-composer] textarea'); expect(b).not.toBeNull(); return b!; }, { timeout: 5_000 });
    type(box, 'Hello Robin');
    for (let i = 0; i < 4 && host.used('message_send').length === 0; i++) {
      await vi.waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
      sendButton().click();
      await new Promise((r) => setTimeout(r, 300));
      if ($('[data-first-spend-sheet]')) {
        await vi.waitFor(() => expect($<HTMLButtonElement>('[data-first-spend-allow]')!.disabled).toBe(false), { timeout: 5_000 });
        $<HTMLButtonElement>('[data-first-spend-allow]')!.click();
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    await vi.waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    type(box, 'Second message');
    await vi.waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
    sendButton().click();
    await new Promise((r) => setTimeout(r, 300));
    held = false;
    release();
    await vi.waitFor(() => expect(host.s.refused).toEqual([5000]), { timeout: 5_000 });
    await new Promise((r) => setTimeout(r, 1_000));
    expect(host.used('message_send')).toHaveLength(1);
    expect(host.s.paid).toEqual([]);
    expect($('[data-sending]')).toBeNull();
  });

  it('a first contact under an active node grant is capped at its door total', { timeout: 30_000 }, async () => {
    vi.useRealTimers();
    // Guard: the door-quote effect also runs under a live node grant (no window,
    // no Touch ID due). In this host another read already prices the door, so
    // this passes without that condition too; it pins the end result.
    // Set up, autopay off, no spend window open; the node grant already covers Robin.
    const host = freshMacHost({ door: () => 5000, nodeGrant: true });
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect($(`[data-track="peer:${ROBIN}"]`)).not.toBeNull(), { timeout: 10_000 });
    $<HTMLButtonElement>(`[data-track="peer:${ROBIN}"]`)!.click();
    const box = await vi.waitFor(() => { const b = $<HTMLTextAreaElement>('[data-composer] textarea'); expect(b).not.toBeNull(); return b!; });
    type(box, 'Hello Robin');
    await vi.waitFor(() => expect(host.used('first_contact_quote').length).toBeGreaterThan(0), { timeout: 5_000 });
    await vi.waitFor(() => {
      expect(sendButton().disabled).toBe(false);
      expect(sendButton().textContent).toBe('Send');
    }, { timeout: 5_000 });
    // Typed once the composer has settled on its price.
    type($<HTMLTextAreaElement>('[data-composer] textarea')!, 'Hello Robin');
    await new Promise((r) => setTimeout(r, 300));
    sendButton().click();
    await vi.waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    expect(host.used('message_send')[0].args).toMatchObject({ recipient: ROBIN, max_msat: 5000 });
    expect(host.s.refused).toEqual([]);
    expect(host.s.paid).toEqual([3000, 2000]);
    expect(host.used('relation_approve')).toHaveLength(0);
  });

  // A file that reached them admitted them: a message refusal from before
  // says nothing about their price now. Left in place, it held back every
  // ordinary message while Send looked enabled.
  it('a refused message, then a file that reaches them: the next ordinary message goes', { timeout: 30_000 }, async () => {
    const host = freshMacHost({ door: () => 5000, required: () => 6000, fileOk: true });
    await upToTheSendButton(host);
    await approveThenSend(host, 1);
    sendButton().click();
    await waitFor(() => expect(host.s.refused).toEqual([5000]), { timeout: 5_000 });
    // A file next, the direct way: it reaches them.
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    const input = $<HTMLInputElement>('[data-file-input]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['hi'], 'brief.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await pressUntilFileSent(host);
    await waitFor(() => expect(host.used('file_send')).toHaveLength(1), { timeout: 5_000 });
    const before = host.used('message_send').length;
    // Back to a message: an ordinary one, at their live price.
    $<HTMLButtonElement>('[data-composer-close]')?.click();
    const box = await waitFor(() => { const b = $<HTMLTextAreaElement>('[data-composer] textarea'); expect(b).not.toBeNull(); return b!; }, { timeout: 5_000 });
    type(box, 'After the file');
    for (let i = 0; i < 4 && host.used('message_send').length === before; i++) {
      await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
      sendButton().click();
      await vi.advanceTimersByTimeAsync(500);
    }
    await waitFor(() => expect(host.used('message_send')).toHaveLength(before + 1), { timeout: 5_000 });
    // Their live price now, no longer held at the refused door total.
    expect(host.used('message_send')[before].args).toMatchObject({ recipient: ROBIN, max_msat: 2000 });
    // Money: only the first message was refused; nothing else.
    expect(host.s.refused).toEqual([5000]);
  });

  it('the same when the file\'s answer is lost and the payment check confirms it', { timeout: 30_000 }, async () => {
    const host = freshMacHost({ door: () => 5000, required: () => 6000, fileUnknown: true });
    await upToTheSendButton(host);
    await approveThenSend(host, 1);
    sendButton().click();
    await waitFor(() => expect(host.s.refused).toEqual([5000]), { timeout: 5_000 });
    // A file next, the direct way: it reaches them.
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    const input = $<HTMLInputElement>('[data-file-input]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['hi'], 'brief.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await pressUntilFileSent(host);
    await waitFor(() => expect(host.used('file_send')).toHaveLength(1), { timeout: 5_000 });
    // Its answer was lost: the payment check confirms it went through.
    const check = await waitFor(() => { const b = $<HTMLButtonElement>('[data-spend-reconcile]'); expect(b).not.toBeNull(); return b!; }, { timeout: 5_000 });
    check.click();
    await waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1), { timeout: 5_000 });
    await vi.advanceTimersByTimeAsync(1_000);
    const before = host.used('message_send').length;
    // Back to a message: an ordinary one, at their live price.
    $<HTMLButtonElement>('[data-composer-close]')?.click();
    const box = await waitFor(() => { const b = $<HTMLTextAreaElement>('[data-composer] textarea'); expect(b).not.toBeNull(); return b!; }, { timeout: 5_000 });
    type(box, 'After the file');
    for (let i = 0; i < 4 && host.used('message_send').length === before; i++) {
      await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
      sendButton().click();
      await vi.advanceTimersByTimeAsync(500);
    }
    await waitFor(() => expect(host.used('message_send')).toHaveLength(before + 1), { timeout: 5_000 });
    // Their live price now, no longer held at the refused door total.
    expect(host.used('message_send')[before].args).toMatchObject({ recipient: ROBIN, max_msat: 2000 });
    // Money: only the first message was refused; nothing else.
    expect(host.s.refused).toEqual([5000]);
  });

  // An uncertain answer's operation id can name another contact's pending
  // payment. That payment settling says nothing about Robin: his refusal stays.
  it('an uncertain file answer naming another contact\'s payment never clears this contact\'s refusal', { timeout: 30_000 }, async () => {
    const host = freshMacHost({ door: () => 5000, required: () => 6000, fileUnknown: true, fileUnknownOpPeer: SAM });
    await upToTheSendButton(host);
    await approveThenSend(host, 1);
    sendButton().click();
    await waitFor(() => expect(host.s.refused).toEqual([5000]), { timeout: 5_000 });
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    const input = $<HTMLInputElement>('[data-file-input]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['hi'], 'brief.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await pressUntilFileSent(host);
    await waitFor(() => expect(host.used('file_send')).toHaveLength(1), { timeout: 5_000 });
    const check = await waitFor(() => { const b = $<HTMLButtonElement>('[data-spend-reconcile]'); expect(b).not.toBeNull(); return b!; }, { timeout: 5_000 });
    check.click();
    await waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1), { timeout: 5_000 });
    await vi.advanceTimersByTimeAsync(1_000);
    // Back to a message for Robin: still at the total his node refused.
    $<HTMLButtonElement>('[data-composer-close]')?.click();
    const box = await waitFor(() => { const b = $<HTMLTextAreaElement>('[data-composer] textarea'); expect(b).not.toBeNull(); return b!; }, { timeout: 5_000 });
    type(box, 'Another try');
    await vi.advanceTimersByTimeAsync(1_000);
    // Pressed anyway: the refusal still holds at the dispatch, so nothing goes.
    for (let n = 0; n < 2; n++) {
      if (!sendButton().disabled) sendButton().click();
      await vi.advanceTimersByTimeAsync(1_000);
    }
    // Money: the refused cap is never sent again.
    expect(host.used('message_send')).toHaveLength(1);
    expect(host.s.refused).toEqual([5000]);
  });

  it('a refused file on the open line reads the door again and never blocks the message', { timeout: 30_000 }, async () => {
    const host = freshMacHost({ door: () => 5000 });
    await upToTheSendButton(host);
    await approveThenSend(host, 1);
    // The line is open now: a file goes the direct way, and their node refuses its cap.
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    const input = $<HTMLInputElement>('[data-file-input]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['hi'], 'brief.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => expect(sendButton().disabled).toBe(false), { timeout: 5_000 });
    const reads = host.used('first_contact_quote').length;
    sendButton().click();
    await waitFor(() => expect(host.used('file_send')).toHaveLength(1), { timeout: 5_000 });
    expect(host.s.paid).toEqual([]);
    await waitFor(() => expect(host.used('first_contact_quote').length).toBeGreaterThan(reads), { timeout: 5_000 });
    // Back to a message at its own door total: not blocked by the file's refusal.
    $<HTMLButtonElement>('[data-composer-close]')!.click();
    const box = await waitFor(() => { const b = $<HTMLTextAreaElement>('[data-composer] textarea'); expect(b).not.toBeNull(); return b!; });
    type(box, 'Hello Robin');
    await waitFor(() => {
      expect(sendButton().disabled).toBe(false);
      expect(sendButton().textContent).toBe('Send');
    }, { timeout: 5_000 });
    expect(mount.textContent).not.toContain('refused this total');
    sendButton().click();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5_000 });
    expect(host.used('message_send')[0].args).toMatchObject({ max_msat: 5000 });
    expect(host.s.paid).toEqual([3000, 2000]);
  });
});
