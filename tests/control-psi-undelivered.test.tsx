import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { setLanguagePref } from '../src/i18n';
import type { PairingView } from '../src/onboarding/pairing';
import { admissionCopy, asActionError, undeliveredCopy } from '../src/control/state';
import type { LiveEvent, SpendView } from '../src/control/types';

// APP-PSI-MSG: the node settled payment but the message did not go (502
// `payment_settled_send_incomplete`, genome #100). Paid, not delivered: show the
// amount, never invite a second send, and offer Retry delivery only when the
// node said a retry re-sends its paid proof. Deliver again pays nothing new
// (the host caps the node at zero); whatever is still due (the message, and
// admission again after a reconnect) the owner approves at the shown price, or
// stops retrying. Stop retrying names the host record the card is about.

const OWN = '1'.repeat(64);
const A = 'a'.repeat(64);
const ROOM = '0f8e2b7a-1c3d-4e5f-8a9b-0c1d2e3f4a5b';
const WINDOW = 600_000;

const paired: PairingView = { state: 'paired', scopes: ['read', 'receive'], short_code: 'ABCD-EFGH', code_from_node: true, reason: null, remote: false, bootstrap: null };

type Call = { cmd: string; args: Record<string, unknown> | undefined };
type Reply = (args?: Record<string, unknown>) => unknown;

const view = (state: SpendView['state'], extra: Partial<SpendView> = {}): SpendView => ({
  state, basis: null, open_until_ms: null, pending: null, window_ms: WINDOW, ...extra,
});
const openView = () => view('open', { basis: 'node_grant', open_until_ms: Date.now() + WINDOW });

function stubHost(overrides: Record<string, Reply> = {}) {
  const calls: Call[] = [];
  const callbacks = new Map<number, (e: unknown) => void>();
  const spend = { v: view('locked') };
  const REPLIES: Record<string, Reply> = {
    node_status: () => ({ ready: true, node_id: OWN, error: null }),
    trust_acknowledge: () => true,
    pairing_status: () => paired,
    node_overview: () => ({
      node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 1, e2ee_sessions: 1, pending_deliveries: 0,
      lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(),
    }),
    peers_list: () => [{ node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null }],
    rooms_list: () => [{ id: ROOM, name: 'Mexico build', created_by: OWN, created_at: null }],
    room_members: () => [OWN, A],
    room_quote: () => ({ room_id: ROOM, members: [{ node_id: A, msat: 2000, advertised: true, connected: true }], total_msat: 2000, unreachable: [], estimate: false }),
    messages_list: () => [],
    price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
    payments_overview: () => ({ balance_msat: 1_000_000, lightning_outbound_msat: 500_000, channels: [] }),
    fund_state: () => null,
    first_contact_request: () => null,
    first_contact_cancel: () => null,
    file_price: () => 3000,
    spend_status: () => spend.v,
    spend_request: () => {
      spend.v = view('pending', { pending: { op_id: 'ab12', expires_at_ms: Date.now() + 900_000, owner_action: 'konsensus grant --op ab12', owner_can_grant: true } });
      return spend.v;
    },
    spend_lock: () => (spend.v = view('locked')),
    message_send: (args) => ({ message_id: 'sent-1', recipient: args!.recipient, is_room: args!.is_room, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() }),
    invoice_amount: (args) => (String(args!.bolt11).startsWith('lntb10n') ? { amount_msat: 1000, network: 'testnet' } : Promise.reject({ code: 'invalid', message: 'that is not a Lightning invoice' })),
    payment_pay: (args) => ({ method: 'invoice', amount_msat: args!.amount_msat, status: 'settled', paid_at_ms: Date.now() }),
    invoice_create: (args) => ({ bolt11: 'lntb210n1sample', amount_msat: args!.amount_msat, note: args!.note || null, expires_at_ms: Date.now() + 3_600_000 }),
    file_send: (args) => ({ message_id: 'file-1', recipient: args!.recipient, filename: args!.filename, size_bytes: 2, delivered: true, amount_msat: 3000, sent_at_ms: Date.now() }),
    invite_create: (args) => ({ invite_id: 'i1', invite_link: 'bitsov://invite/tok', invitee: args!.invitee, expires_at_ms: Date.now() + 86_400_000 }),
    live_link: () => null,
    'plugin:event|listen': () => 1,
    'plugin:event|unlisten': () => null,
    ...overrides,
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
    const listen = calls.find((c) => c.cmd === 'plugin:event|listen');
    callbacks.get(listen!.args!.handler as number)!({ event: 'node-live', id: 1, payload });
  };
  const used = (cmd: string) => calls.filter((c) => c.cmd === cmd);
  /** The host's own check told the page (pay_once_watch), naming its record. */
  const emitSettled = (payload: unknown) => {
    const listen = calls.filter((c) => c.cmd === 'plugin:event|listen' && c.args!.event === 'pay-once-settled').pop();
    callbacks.get(listen!.args!.handler as number)!({ event: 'pay-once-settled', id: 9, payload });
  };
  return { calls, emitLive, emitSettled, spend, used };
}

const UNDELIVERED = (paid_msat: number, retry: boolean, pending_id = 'rec-1') => ({
  code: 'payment_settled_undelivered',
  message: `Payment settled (${paid_msat} msat paid), message not yet delivered.`,
  undelivered: { paid_msat, retry },
  pending_id,
});

describe('paid, not delivered: mapping and copy', () => {
  it('keeps the amount and the retry flag from the host error', () => {
    expect(asActionError(UNDELIVERED(2000, true))).toEqual(UNDELIVERED(2000, true));
    expect(asActionError({ code: 'payment_settled_undelivered', message: 'm', undelivered: { paid_msat: 2000, retry: true, message_due_msat: 2000 } }).undelivered)
      .toEqual({ paid_msat: 2000, retry: true, message_due_msat: 2000 });
    expect(asActionError({ code: 'payment_settled_undelivered', message: 'm', undelivered: { paid_msat: 2000, retry: true, message_due_msat: -1 } }).undelivered)
      .toEqual({ paid_msat: 2000, retry: true });
    expect(asActionError({ code: 'payment_settled_undelivered', message: 'm', undelivered: { paid_msat: 2000, retry: 'yes' } }).undelivered).toEqual({ paid_msat: 2000, retry: false });
    expect(asActionError({ code: 'payment_settled_undelivered', message: 'm', undelivered: { paid_msat: -1, retry: true } }).undelivered).toBeUndefined();
    expect(asActionError({ code: 'node', message: 'm' })).toEqual({ code: 'node', message: 'm' });
    expect(asActionError({ code: 'undelivered_pending', message: 'm', pending_id: 7 }).pending_id).toBeUndefined();
  });

  it('keeps an admission price only when it adds up', () => {
    const admission = { admission_msat: 2000, message_msat: 2000, max_routing_fee_msat: 10000, total_msat: 14000, quoted: true };
    expect(asActionError({ code: 'retry_needs_admission', message: 'm', admission }).admission).toEqual(admission);
    const messageOnly = { admission_msat: 0, message_msat: 2000, max_routing_fee_msat: 5000, total_msat: 7000, quoted: true };
    expect(asActionError({ code: 'retry_needs_admission', message: 'm', admission: messageOnly }).admission).toEqual(messageOnly);
    const totalOnly = { admission_msat: 0, message_msat: 8000, max_routing_fee_msat: 0, total_msat: 8000, quoted: true, total_only: true };
    expect(asActionError({ code: 'retry_needs_admission', message: 'm', admission: totalOnly }).admission).toEqual(totalOnly);
    expect(asActionError({ code: 'retry_needs_admission', message: 'm', admission: { ...messageOnly, total_only: false } }).admission).toEqual(messageOnly);
    expect(asActionError({ code: 'retry_needs_admission', message: 'm', admission: { ...messageOnly, total_only: 'yes' } }).admission?.total_only).toBeUndefined();
    expect(asActionError({ code: 'retry_needs_admission', message: 'm', admission: { ...totalOnly, total_msat: 7000 } }).admission).toBeUndefined();
    expect(asActionError({ code: 'retry_needs_admission', message: 'm', admission: { ...admission, total_msat: 3000 } }).admission).toBeUndefined();
    expect(asActionError({ code: 'retry_needs_admission', message: 'm', admission: { ...admission, quoted: 'yes' } }).admission?.quoted).toBe(false);
    for (const fee of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(asActionError({ code: 'retry_needs_admission', message: 'm', admission: { ...admission, max_routing_fee_msat: fee } }).admission).toBeUndefined();
    }
  });

  it('shows the price to approve, and never promises what the node does not enforce', () => {
    const quoted = admissionCopy({ admission_msat: 1500, message_msat: 2000, total_msat: 3500, quoted: true });
    // The ceiling rounds up, never down: 3.5 sats is shown as about 4.
    expect(quoted.body).toBe('Needs up to about 4 sats more: the message price and admission again if it is due.');
    expect(quoted.detail).toContain('1.5 sats to be admitted again, then 2 sats for this message');
    expect(quoted.action).toBe('Approve up to about 4 sats and retry');
    const estimate = admissionCopy({ admission_msat: 2000, message_msat: 2000, total_msat: 4000, quoted: false });
    expect(estimate.body).toBe('Needs up to about 4 sats more: the message price and admission again if it is due.');
    expect(estimate.detail).toContain('refuses before paying if the real price is higher');
    const messageDue = admissionCopy({ admission_msat: 0, message_msat: 2000, max_routing_fee_msat: 5000, total_msat: 7000, quoted: true });
    expect(messageDue).toEqual({
      body: 'Pay 2 sats to finish sending, plus up to 5 sats network fee.',
      detail: 'Their price for this message is 2 sats. Network fees are at most 5 sats (7 sats in all). Nothing more is paid without asking you.',
      action: 'Pay up to 7 sats and send',
    });
    const messageDueNoFee = admissionCopy({ admission_msat: 0, message_msat: 2000, max_routing_fee_msat: 0, total_msat: 2000, quoted: true });
    expect(messageDueNoFee.body).toBe('Pay 2 sats to finish sending.');
    const totalOnly = admissionCopy({ admission_msat: 0, message_msat: 8000, max_routing_fee_msat: 0, total_msat: 8000, quoted: true, total_only: true });
    expect(totalOnly).toEqual({
      body: 'Pay up to 8 sats in total to finish sending, including network fees.',
      detail: 'BitSov shows the most this can cost in all: 8 sats, the message price plus network fees. Nothing more is paid without asking you.',
      action: 'Pay up to 8 sats and send',
    });
    expect(totalOnly.detail.toLowerCase()).not.toContain('changed');
    const totalOnlyUnchanged = admissionCopy({ admission_msat: 0, message_msat: 7000, max_routing_fee_msat: 0, total_msat: 7000, quoted: true, total_only: true });
    expect(totalOnlyUnchanged.detail).toBe('BitSov shows the most this can cost in all: 7 sats, the message price plus network fees. Nothing more is paid without asking you.');
    expect(totalOnlyUnchanged.detail.toLowerCase()).not.toContain('changed');
    const totalOnlyFractional = admissionCopy({ admission_msat: 0, message_msat: 7500, max_routing_fee_msat: 0, total_msat: 7500, quoted: true, total_only: true });
    expect(totalOnlyFractional).toEqual({
      body: 'Pay up to about 8 sats in total to finish sending, including network fees.',
      detail: 'BitSov shows the most this can cost in all: 7.5 sats, the message price plus network fees. Nothing more is paid without asking you.',
      action: 'Pay up to about 8 sats and send',
    });
    expect(totalOnlyFractional.detail.toLowerCase()).not.toContain('changed');
  });

  it('says paid, not delivered, and never to send again', () => {
    const retry = undeliveredCopy({ paid_msat: 2000, retry: true });
    expect(retry.title).toBe('Paid 2 sats. The message has not arrived yet.');
    expect(retry.body).toBe('Deliver again pays nothing without asking you first. Do not send it as a new message.');
    expect(retry.detail).toContain('Deliver again sends it once more.');
    expect(retry.detail).not.toContain('without paying again');
    expect(retry.detail).toContain('message price');
    expect(retry.detail).toContain('BitSov shows you that price before it pays.');
    expect(undeliveredCopy({ paid_msat: 2000, retry: true, message_due_msat: 2000 }).messageDue).toBe('The message itself still costs 2 sats.');
    expect(undeliveredCopy({ paid_msat: 2000, retry: false, message_due_msat: 2000 }).messageDue).toBeUndefined();
    for (const part of [retry.body, retry.detail]) expect(part.toLowerCase()).not.toMatch(/costs nothing|koster ikke|nothing more/);
    expect(retry.body).not.toContain('no second admission');
    expect(retry.body.toLowerCase()).not.toContain('send again');
    expect(retry.body.toLowerCase()).not.toMatch(/try sending|send it again/);
    const stop = undeliveredCopy({ paid_msat: 1500, retry: false });
    expect(stop.title).toBe('Paid about 2 sats. The message has not arrived yet.');
    expect(stop.body).toContain('Do not send it again');
    expect(stop.body).toContain('pay twice');
    expect(stop.body).not.toMatch(/Retry|Try again/i);
    expect(undeliveredCopy({ paid_msat: 1000, retry: true }).title).toBe('Paid 1 sat. The message has not arrived yet.');
    for (const c of [retry, stop]) expect(`${c.title} ${c.body} ${c.detail}`.toLowerCase()).not.toMatch(/not sent|try sending|send it again to/);
  });
});

// Each test mounts the whole app shell and walks a send through it: 0.2–0.4 s alone, but past the 5 s
// default on a loaded machine running the full suite. The waits inside stay event-driven.
describe('paid, not delivered: in the conversation', { timeout: 20_000 }, () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    mount?.remove();
    vi.unstubAllGlobals();
    setLanguagePref('en');
  });

  const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
  const text = (sel: string) => $(sel)?.textContent ?? '';
  const type = (sel: string, value: string) => {
    const el = $<HTMLInputElement | HTMLTextAreaElement>(sel)!;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const submit = () => $<HTMLButtonElement>('[data-send]')!.click();

  async function openShell() {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-trust-continue]')).not.toBeNull());
    $<HTMLButtonElement>('[data-trust-continue]')!.click();
    await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
    await vi.waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('2000'));
  }

  async function sendUndelivered(host: ReturnType<typeof stubHost>) {
    host.spend.v = openView();
    await openShell();
    type('[data-composer] textarea', 'hello Robin');
    submit();
    await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).not.toBeNull());
  }

  it('shows the amount paid, moves the draft to the card, and retries through compose once', async () => {
    // A zero-price contact: the zero-capped retry delivers.
    const host = stubHost({
      message_send: () => { throw UNDELIVERED(2000, true); },
      message_retry: (args) => ({ message_id: 'sent-2', recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() }),
    });
    await sendUndelivered(host);
    const card = text('[data-artifact="undelivered"]');
    expect(card).toContain('Paid 2 sats. The message has not arrived yet.');
    expect(card).toContain('Deliver again pays nothing without asking you first. Do not send it as a new message.');
    expect(text('[data-retry-delivery]')).toBe('Deliver again');
    expect($('[data-artifact="undelivered"]')!.getAttribute('data-paid-msat')).toBe('2000');
    expect($('[data-artifact="failed"]')).toBeNull();
    // The draft is paid for: it is not left in the composer to be sent twice.
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('');

    $<HTMLButtonElement>('[data-retry-delivery]')!.click();
    await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).toBeNull());
    expect(host.used('message_retry').map((c) => c.args)).toEqual([{ recipient: A, plaintext: 'hello Robin', approved_msat: null }]);
    expect(host.used('message_send')).toHaveLength(1);
    await vi.waitFor(() => expect(mount.textContent).toContain('hello Robin'));
  });

  // The host keeps one pending money record: while a paid message is not delivered, it
  // refuses every new send that is not its retry, before paying (spend_unknown; host test
  // a_paid_undelivered_message_refuses_every_new_send_until_retried_or_stopped). This stub
  // answers as the host does. UX-RT 27 item 1 (D7 W1-W4): the app says why in words, never
  // "Outcome unknown", offers Deliver again as the way out, and never offers to send as new.
  describe('a paid message that has not arrived holds new sends, in words', () => {
    const REFUSED = { code: 'spend_unknown', message: 'Outcome unknown; another spend is blocked until reconciled. Check the pending result before sending again.' };
    const B = 'b'.repeat(64);
    const hostLike = (retry: boolean, extra: Record<string, Reply> = {}) => {
      let pendingRecord = false;
      return stubHost({
        peers_list: () => [{ node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null }, { node_id: B, addr: null, label: 'Kim', connected: true, fingerprint: null }],
        message_send: () => {
          if (pendingRecord) throw REFUSED;
          pendingRecord = true;
          throw UNDELIVERED(2000, retry);
        },
        message_retry: (args) => { pendingRecord = false; return { message_id: 'sent-r', recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() }; },
        ...extra,
      });
    };
    const retype = async (words = 'hello Robin') => {
      type('[data-composer] textarea', words);
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      submit();
      await vi.waitFor(() => expect($('[data-paid-waiting]')).not.toBeNull());
    };

    it('a retyped message is held with words, not "Outcome unknown"; no send and no wallet call', async () => {
      const host = hostLike(true);
      await sendUndelivered(host);
      await retype();
      expect(host.used('message_send')).toHaveLength(1);
      expect(host.used('payment_pay')).toHaveLength(0);
      expect($('[data-paid-waiting]')!.getAttribute('data-paid-waiting')).toBe('here');
      expect(text('[data-paid-waiting-line]')).toBe("Your last message to New contact is paid but hasn't arrived. Nothing new was sent or paid. Deliver it again first; that pays nothing.");
      expect(mount.textContent).not.toContain('Outcome unknown');
      // No way to pay again from here: Deliver again is the only button.
      expect([...mount.querySelectorAll('[data-paid-waiting] button')].map((b) => b.textContent)).toEqual(['Deliver it again (pays nothing)']);
      expect(mount.textContent!.toLowerCase()).not.toMatch(/send as new|send it anyway|don.t ask again/);
      expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('hello Robin');
      // Enter (a form submit) only shows the same words again.
      $<HTMLFormElement>('[data-composer]')!.requestSubmit();
      await Promise.resolve();
      expect(host.used('message_send')).toHaveLength(1);
    });

    // The box kept resending it and delivered it by itself (the friend's Mac woke): the host's own
    // check ends the record and says so. The card, the link and the hold go with no press.
    it.each(['here', 'to someone else'] as const)('the box delivered it by itself: card, link and hold go with no press, and a message %s goes', async (where) => {
      let n = 0;
      const host = hostLike(true, { message_send: (args) => {
        n += 1; if (n === 1) throw UNDELIVERED(2000, true);
        return { message_id: `sent-${n}`, recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() };
      } });
      await sendUndelivered(host);
      await retype('and one more');
      expect($('[data-paid-waiting]')).not.toBeNull();
      host.emitSettled({ ok: true, value: 'Delivered: your box delivered the paid message by itself. It was paid once; nothing was paid or sent again.', pending_id: 'rec-1' });
      await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).toBeNull());
      await vi.waitFor(() => expect($('[data-paid-waiting]')).toBeNull());
      expect($('[data-retry-delivery]')).toBeNull();
      expect(host.used('message_retry')).toHaveLength(0);
      expect(host.used('spend_reconcile')).toHaveLength(0);
      if (where === 'to someone else') {
        $<HTMLElement>(`[data-track="peer:${B}"]`)!.click();
        await vi.waitFor(() => expect($(`[data-track="peer:${B}"]`)?.getAttribute('aria-current')).toBe('true'));
      }
      type('[data-composer] textarea', 'and one more');
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      submit();
      await vi.waitFor(() => expect(host.used('message_send')).toHaveLength(2));
      expect(host.used('message_send')[1].args!.recipient).toBe(where === 'here' ? A : B);
    });

    // A paid, booked, undelivered record the host has parked holds only its own contact:
    // the host names it in `parked`, not in `open_record`.
    const parkedView = (parked: string[]) => ({
      paused: false, waiting_for_owner: false, ceiling_msat: 25_000_000, max_daily_msat: 100_000_000, spent_msat: 0, unsettled_msat: 0,
      preset: 'careful', presets: [], rows: [A, B].map((target) => ({ target, room: false, limit_msat: 50_000, spent_msat: 0 })),
      autopay: { state: 'open', open_until_ms: Date.now() + WINDOW, ceiling_msat: 25_000_000, basis: 'node_grant' },
      window_ms: WINDOW, node_grant: null, open_record: null, parked: parked.map((id) => ({ id, peer: id === 'rec-8' ? B : A, paid_msat: 2000 })),
    });
    // 542 P2-3: after a restart the host still holds the parked record and the page has no
    // card from this session: it shows one from the host's read (no words are kept, so no
    // Deliver again; Stop retrying works), and the record ending takes it away again.
    it('after a restart a parked record has its card from the host read, with Stop retrying', async () => {
      let parked = ['rec-9'];
      const host = hostLike(true, {
        budget_status: () => parkedView(parked),
        spend_dismiss_undelivered: () => { parked = []; return 'Stopped retrying. 2000 msat was paid and the message was not delivered; nothing more will be paid for it.'; },
      });
      host.spend.v = openView();
      await openShell();
      await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).not.toBeNull());
      expect($('[data-artifact="undelivered"]')!.getAttribute('data-paid-msat')).toBe('2000');
      expect($('[data-retry-delivery]')).toBeNull();
      // 543 P3: it says why there is no Deliver again.
      expect($('[data-undelivered-from-host]')?.textContent).toMatch(/the app keeps no text to resend/);
      $<HTMLButtonElement>('[data-stop-retrying]')!.click();
      await vi.waitFor(() => expect(host.used('spend_dismiss_undelivered').map((c) => c.args)).toEqual([{ pending_id: 'rec-9' }]));
      await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).toBeNull());
      expect(host.used('message_send')).toHaveLength(0);
      expect(host.used('message_retry')).toHaveLength(0);
      // 544 #5: the result in sats, not msat.
      expect(mount.textContent).toContain('2 sats are paid');
      expect(mount.textContent).not.toContain('msat');
    });

    it('a parked card from the host read goes when the host no longer names it', async () => {
      let parked = ['rec-9'];
      const host = hostLike(true, { budget_status: () => parkedView(parked) });
      host.spend.v = openView();
      await openShell();
      await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).not.toBeNull());
      parked = [];
      host.emitLive({ type: 'link', state: 'closed', detail: null });
      host.emitLive({ type: 'link', state: 'open', detail: null });
      await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).toBeNull());
    });

    // 542 P3: stopping another parked record keeps this page's own: this contact stays held.
    it('Stop retrying on another parked record keeps this contact held', async () => {
      let back = false;
      let parked = ['rec-1', 'rec-8'];
      const host = hostLike(true, {
        budget_status: () => { if (!back) throw { code: 'budget_unreadable', message: 'busy' }; return parkedView(parked); },
        spend_dismiss_undelivered: () => { parked = ['rec-1']; return 'Stopped retrying. 2000 msat was paid and the message was not delivered; nothing more will be paid for it.'; },
      });
      await sendUndelivered(host);
      back = true;
      host.emitLive({ type: 'link', state: 'closed', detail: null });
      host.emitLive({ type: 'link', state: 'open', detail: null });
      $<HTMLElement>(`[data-track="peer:${B}"]`)!.click();
      await vi.waitFor(() => expect($('[data-artifact="undelivered"] [data-stop-retrying]')).not.toBeNull());
      $<HTMLButtonElement>('[data-stop-retrying]')!.click();
      await vi.waitFor(() => expect(host.used('spend_dismiss_undelivered').map((c) => c.args)).toEqual([{ pending_id: 'rec-8' }]));
      $<HTMLElement>(`[data-track="peer:${A}"]`)!.click();
      await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
      await retype('and one more');
      expect($('[data-paid-waiting]')!.getAttribute('data-paid-waiting')).toBe('here');
      expect(host.used('message_send')).toHaveLength(1);
    });

    // 544 #1/#4: after a restart (and for the older of two waiting friends) the page holds Send for
    // each parked friend itself, says what still works, and never tries a send the host refuses.
    it('after a restart Send to the parked friend is held on the page, the others stay free', async () => {
      const host = hostLike(true, { budget_status: () => parkedView(['rec-9']) });
      host.spend.v = openView();
      await openShell();
      await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).not.toBeNull());
      expect(text('[data-artifact="undelivered"]')).toContain('You can still write to others.');
      await retype('hello again');
      expect($('[data-paid-waiting]')!.getAttribute('data-paid-waiting')).toBe('here');
      expect(text('[data-paid-waiting-line]')).toContain('You can still write to others.');
      expect(host.used('message_send')).toHaveLength(0);
    });

    it('the older of two parked friends is held on the page too', async () => {
      let back = false;
      const host = hostLike(true, { budget_status: () => { if (!back) throw { code: 'budget_unreadable', message: 'busy' }; return parkedView(['rec-1', 'rec-8']); } });
      await sendUndelivered(host);
      back = true;
      host.emitLive({ type: 'link', state: 'closed', detail: null });
      host.emitLive({ type: 'link', state: 'open', detail: null });
      $<HTMLElement>(`[data-track="peer:${B}"]`)!.click();
      await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).not.toBeNull());
      await retype('hi Kim');
      expect($('[data-paid-waiting]')!.getAttribute('data-paid-waiting')).toBe('here');
      expect(host.used('message_send')).toHaveLength(1);
    });

    // The words typed to the held friend wait in that chat, and only there: the other friend's
    // field is empty and sends its own; when the hold ends, the same words can go.
    it('words typed to a held friend wait in their chat, a hold refusal\'s words too, and go once it ends', async () => {
      const go = async (id: string) => {
        $<HTMLElement>(`[data-track="peer:${id}"]`)!.click();
        await vi.waitFor(() => expect($(`[data-track="peer:${id}"]`)?.getAttribute('aria-current')).toBe('true'));
      };
      const field = () => $<HTMLTextAreaElement>('[data-composer] textarea')!.value;
      let parked = ['rec-9'];
      let refuse = true;
      const host = hostLike(true, {
        budget_status: () => parkedView(parked),
        spend_dismiss_undelivered: () => { parked = []; return 'Stopped retrying. 2000 msat was paid and the message was not delivered; nothing more will be paid for it.'; },
        message_send: (args) => {
          if (refuse) throw { code: 'not_dispatched', message: "A paid message saved on this Mac belongs to another box, so nothing new is sent or paid from this Mac. Its money is in that box's book, not this one's. You can still read and receive messages here. Ask for help to end it. This was not sent. Nothing was paid." };
          return { message_id: 'sent-1', recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() };
        },
      });
      host.spend.v = openView();
      await openShell();
      await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).not.toBeNull());
      type('[data-composer] textarea', 'for Robin');
      await go(B);
      expect(field()).toBe('');
      type('[data-composer] textarea', 'for Kim');
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      submit();
      // Refused by a hold: Kim's words are back in Kim's field, never in Robin's.
      await vi.waitFor(() => expect(text('[data-composer-note]')).toBe('Not sent. Nothing was paid. Your message is back in the message field.'));
      expect(field()).toBe('for Kim');
      await go(A);
      expect(field()).toBe('for Robin');
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      submit();
      await vi.waitFor(() => expect($('[data-paid-waiting]')?.getAttribute('data-paid-waiting')).toBe('here'));
      expect(field()).toBe('for Robin');
      expect(host.used('message_send')).toHaveLength(1);
      await go(B);
      expect(field()).toBe('for Kim');
      refuse = false;
      await go(A);
      const reads = host.used('budget_status').length;
      $<HTMLButtonElement>('[data-stop-retrying]')!.click();
      await vi.waitFor(() => expect($('[data-paid-waiting]')).toBeNull());
      expect(field()).toBe('for Robin');
      // Send rests while the budget is read again after the stop.
      await vi.waitFor(() => expect(host.used('budget_status').length).toBeGreaterThan(reads));
      await new Promise((r) => setTimeout(r, 30));
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      submit();
      await vi.waitFor(() => expect(host.used('message_send')).toHaveLength(2));
      expect(host.used('message_send')[1].args).toMatchObject({ recipient: A, plaintext: 'for Robin' });
      expect(field()).toBe('');
    });

    // 544 #2: a hold the host refuses with (a record of another box) never invites a retry.
    it('a refusal by a hold says the words are back, not to press Send again', async () => {
      const host = hostLike(true, { message_send: () => { throw { code: 'not_dispatched', message: "A paid message saved on this Mac belongs to another box, so nothing new is sent or paid from this Mac. Its money is in that box's book, not this one's. You can still read and receive messages here. Ask for help to end it. This was not sent. Nothing was paid." }; } });
      host.spend.v = openView();
      await openShell();
      type('[data-composer] textarea', 'hello Robin');
      submit();
      await vi.waitFor(() => expect($('[data-composer-note]')).not.toBeNull());
      expect(text('[data-composer-note]')).toBe('Not sent. Nothing was paid. Your message is back in the message field.');
    });

    // 544 #3: the box delivered it by itself: a short line says it arrived, where its card was.
    it('a parked message the box delivered by itself leaves a line that it arrived', async () => {
      let parked = ['rec-9'];
      const host = hostLike(true, { budget_status: () => parkedView(parked) });
      host.spend.v = openView();
      await openShell();
      await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).not.toBeNull());
      parked = [];
      host.emitSettled({ ok: true, value: 'Delivered: your box delivered the paid message by itself. It was paid once; nothing was paid or sent again.', pending_id: 'rec-9' });
      await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).toBeNull());
      await vi.waitFor(() => expect(mount.textContent).toContain('Your box delivered the paid message by itself.'));
      expect($('[data-calm]')?.classList.contains('failed')).toBe(false);
    });

    it('page keeps the Deliver again card while its record is parked', async () => {
      let back = false;
      const host = hostLike(true, { budget_status: () => { if (!back) throw { code: 'budget_unreadable', message: 'busy' }; return parkedView(['rec-1']); } });
      await sendUndelivered(host);
      host.emitLive({ type: 'link', state: 'closed', detail: null });
      back = true;
      const reads = host.used('budget_status').length;
      host.emitLive({ type: 'link', state: 'open', detail: null });
      await vi.waitFor(() => expect(host.used('budget_status').length).toBeGreaterThan(reads));
      await new Promise((r) => setTimeout(r, 30));
      expect($('[data-artifact="undelivered"]')).not.toBeNull();
      await retype('and one more');
      expect($('[data-paid-waiting]')!.getAttribute('data-paid-waiting')).toBe('here');
      expect(host.used('message_send')).toHaveLength(1);
    });

    it('a message to another contact is not held by a record parked for this one, and its refusal holds nothing', async () => {
      let n = 0;
      let parked = false;
      const host = hostLike(true, {
        budget_status: () => { if (!parked) throw { code: 'budget_unreadable', message: 'busy' }; return parkedView(['rec-1']); },
        message_send: (args) => {
          n += 1; if (n === 1) throw UNDELIVERED(2000, true);
          // The host refuses this contact again in words that prove nothing was sent.
          if (args!.recipient === A) throw { code: 'not_dispatched', message: 'A paid message to this contact has not been delivered yet. Deliver it again or stop retrying it first. This was not sent. Nothing was paid.' };
          return { message_id: `sent-${n}`, recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() };
        },
      });
      await sendUndelivered(host);
      parked = true;
      const reads = host.used('budget_status').length;
      host.emitLive({ type: 'link', state: 'closed', detail: null });
      host.emitLive({ type: 'link', state: 'open', detail: null });
      await vi.waitFor(() => expect(host.used('budget_status').length).toBeGreaterThan(reads));
      $<HTMLElement>(`[data-track="peer:${B}"]`)!.click();
      await vi.waitFor(() => expect($(`[data-track="peer:${B}"]`)?.getAttribute('aria-current')).toBe('true'));
      type('[data-composer] textarea', 'hi Kim');
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      submit();
      await vi.waitFor(() => expect(host.used('message_send')).toHaveLength(2));
      expect(host.used('message_send')[1].args!.recipient).toBe(B);
      expect($('[data-paid-waiting]')).toBeNull();
      type('[data-composer] textarea', 'and again');
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      submit();
      await vi.waitFor(() => expect(host.used('message_send')).toHaveLength(3));
      // Back with the parked contact, Send is held in words and nothing goes.
      $<HTMLElement>(`[data-track="peer:${A}"]`)!.click();
      await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
      await retype('another one');
      expect(host.used('message_send')).toHaveLength(3);
    });

    // A late word about an older record, or about another box's record, ends only what it
    // names: the hold of the record this page holds stays until the word about that one.
    it.each([
      ['an older record of this box', { pending_id: 'rec-0' }],
      ['this record, from another box', { pending_id: 'rec-1', node_id: '03' + 'ab'.repeat(32) }],
    ] as const)('a late word about %s keeps the hold; the word about this one ends it', async (_, about) => {
      let n = 0;
      const host = hostLike(true, { message_send: (args) => {
        n += 1; if (n === 1) throw UNDELIVERED(2000, true);
        return { message_id: `sent-${n}`, recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() };
      } });
      await sendUndelivered(host);
      await retype('and one more');
      expect($('[data-paid-waiting]')).not.toBeNull();
      host.emitSettled({ ok: true, value: 'Previous action accounted for. Nothing was dispatched again.', ...about });
      await new Promise((r) => setTimeout(r, 30));
      expect($('[data-paid-waiting]')).not.toBeNull();
      expect($('[data-artifact="undelivered"]')).not.toBeNull();
      expect(host.used('message_send')).toHaveLength(1);
      host.emitSettled({ ok: true, value: 'Delivered: your box delivered the paid message by itself. It was paid once; nothing was paid or sent again.', pending_id: 'rec-1' });
      await vi.waitFor(() => expect($('[data-paid-waiting]')).toBeNull());
      await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).toBeNull());
    });

    // A send whose answer was lost: the page holds without knowing the record. The host's own
    // word about this box's record is taken as the page's own once the host says which record it
    // holds: ended (the thread is read again and Send goes), or found paid and not delivered (the
    // line and the hold), or another, newer record (the hold stays, nothing changes).
    const unknownView = (open_record: string | null) => ({
      paused: false, waiting_for_owner: false, ceiling_msat: 25_000_000, max_daily_msat: 100_000_000, spent_msat: 0, unsettled_msat: 0,
      preset: 'careful', presets: [{ id: 'careful', contact_msat: 50_000, room_msat: 100_000, ceiling_msat: 500_000 }], rows: [],
      autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null }, window_ms: WINDOW, node_grant: null, open_record,
    });
    it.each([
      ['ended', null, { ok: true, value: 'Accepted: your node accepted it. Nothing was dispatched again.', pending_id: 'rec-9' }],
      ['found paid, not delivered', 'rec-9', { ok: false, error: { code: 'undelivered_pending', message: 'Accounted: 2000 msat paid, and the message is still not delivered. Nothing was dispatched again. Deliver again from its card, or stop retrying it.', pending_id: 'rec-9' }, pending_id: 'rec-9' }],
      ['about an older record, a newer one held', 'rec-10', { ok: true, value: 'Accepted: your node accepted it. Nothing was dispatched again.', pending_id: 'rec-9' }],
    ] as const)('a lost answer, then the host\'s own word (%s)', async (what, open, said) => {
      let held: string | null = 'rec-9';
      // Budget reads say nothing until the send went (the price shows as it always does).
      let sent = false;
      let n = 0;
      const host = stubHost({
        peers_list: () => [{ node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null }],
        message_send: (args) => {
          n += 1;
          if (n === 1) throw { code: 'payment_unknown', message: 'Payment unknown: the original send may still reach your node. Another spend is blocked; check again in a few minutes. Nothing was dispatched again.' };
          return { message_id: `sent-${n}`, recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() };
        },
        budget_status: () => { if (!sent) throw { code: 'budget_unreadable', message: 'busy' }; return unknownView(held); },
      });
      host.spend.v = openView();
      await openShell();
      type('[data-composer] textarea', 'hello Robin');
      submit();
      await vi.waitFor(() => expect(host.used('message_send')).toHaveLength(1));
      await new Promise((r) => setTimeout(r, 30));
      const threadReads = host.used('messages_list').length;
      const budgetReads = host.used('budget_status').length;
      const opReads = host.used('op_list').length;
      sent = true;
      held = open;
      host.emitSettled(said);
      if (what === 'older record, a newer one held' as string || open === 'rec-10') {
        // Not this page's record: nothing is read again for it, and nothing ends.
        await vi.waitFor(() => expect(host.used('budget_status').length).toBeGreaterThan(budgetReads));
        await new Promise((r) => setTimeout(r, 50));
        expect(host.used('messages_list').length).toBe(threadReads);
        expect(host.used('op_list').length).toBe(opReads);
      } else {
        // The page's own record: read again as after a press on Check (the thread and its records).
        await vi.waitFor(() => expect(host.used('messages_list').length).toBeGreaterThan(threadReads));
        await vi.waitFor(() => expect(host.used('op_list').length).toBeGreaterThan(opReads));
      }
      expect(host.used('message_send')).toHaveLength(1);
      expect(host.used('spend_reconcile')).toHaveLength(0);
    });

    it('a check by itself that finds it still undelivered keeps the card and the hold', async () => {
      const host = hostLike(true);
      await sendUndelivered(host);
      host.emitSettled({ ok: false, error: { code: 'undelivered_pending', message: 'Accounted: 2000 msat paid, and the message is still not delivered.', pending_id: 'rec-1' }, pending_id: 'rec-1' });
      await new Promise((r) => setTimeout(r, 30));
      expect($('[data-artifact="undelivered"]')).not.toBeNull();
      await retype('and one more');
      expect(host.used('message_send')).toHaveLength(1);
    });

    // An answer missed while the box was away: back on the link, the page reads the host's
    // own word on whether it holds a record. None: the hold ends with no press. One: it stays.
    const budgetView = (open_record: string | null) => ({
      paused: false, waiting_for_owner: false, ceiling_msat: 25_000_000, max_daily_msat: 100_000_000, spent_msat: 0, unsettled_msat: 0,
      preset: 'careful', presets: [], rows: [], autopay: { state: 'open', open_until_ms: Date.now() + WINDOW, ceiling_msat: 25_000_000, basis: 'node_grant' },
      window_ms: WINDOW, node_grant: null, open_record,
    });
    // The box delivered it by itself while the page was away and missed the host's word:
    // back on the link the host holds no record, so its Deliver again card goes too.
    it('the box delivered it while the page was away: back on the link, card and hold go with no press', async () => {
      let held: string | null = 'rec-1';
      let back = false;
      const host = hostLike(true, { budget_status: () => { if (!back) throw { code: 'budget_unreadable', message: 'busy' }; return budgetView(held); } });
      await sendUndelivered(host);
      await retype('and one more');
      expect($('[data-artifact="undelivered"]')).not.toBeNull();
      host.emitLive({ type: 'link', state: 'closed', detail: null });
      held = null;
      back = true;
      host.emitLive({ type: 'link', state: 'open', detail: null });
      await vi.waitFor(() => expect($('[data-paid-waiting]')).toBeNull());
      await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).toBeNull());
      expect($('[data-retry-delivery]')).toBeNull();
      expect(host.used('message_retry')).toHaveLength(0);
      expect(host.used('spend_reconcile')).toHaveLength(0);
    });

    it.each([[null, 'ends'], ['rec-1', 'stays']] as const)('back on the link, the host holding %s: the hold %s', async (open, what) => {
      let held: string | null = 'rec-1';
      // This host's budget reads fail until the box is back: the page learns nothing from them before.
      let back = false;
      const host = hostLike(true, { budget_status: () => { if (!back) throw { code: 'budget_unreadable', message: 'busy' }; return budgetView(held); }, message_send: (() => { let n = 0; return (args?: Record<string, unknown>) => {
        n += 1; if (n === 1) throw UNDELIVERED(2000, true);
        if (held) throw REFUSED;
        return { message_id: `sent-${n}`, recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() };
      }; })() });
      await sendUndelivered(host);
      await retype('and one more');
      expect($('[data-paid-waiting]')).not.toBeNull();
      // The box goes away; meanwhile the host's record ends (or not); the link comes back.
      host.emitLive({ type: 'link', state: 'closed', detail: null });
      held = open;
      back = true;
      host.emitLive({ type: 'link', state: 'open', detail: null });
      if (what === 'ends') {
        // The record the line named is gone at the host: the line and its hold go, with no press.
        await vi.waitFor(() => expect($('[data-paid-waiting]')).toBeNull());
      } else {
        const reads = host.used('budget_status').length;
        await vi.waitFor(() => expect(host.used('budget_status').length).toBeGreaterThan(reads));
        await new Promise((r) => setTimeout(r, 30));
        expect($('[data-paid-waiting]')).not.toBeNull();
        expect(host.used('message_send')).toHaveLength(1);
      }
      expect(host.used('spend_reconcile')).toHaveLength(0);
      expect(host.used('message_retry')).toHaveLength(0);
    });

    // Back on the link, other parts of the page read the budget too: the newer read takes
    // over from this one. The hold is judged from the read that counted, never from an old view.
    it('back on the link, its read overtaken by a newer one: the hold still ends', async () => {
      let back = 0;
      const host = hostLike(true, {
        budget_status: async () => {
          if (!back) throw { code: 'budget_unreadable', message: 'busy' };
          await new Promise((r) => setTimeout(r, 30 * back++));
          return budgetView(null);
        },
        message_send: () => { throw UNDELIVERED(2000, true); },
      });
      await sendUndelivered(host);
      await retype('and one more');
      expect($('[data-paid-waiting]')).not.toBeNull();
      host.emitLive({ type: 'link', state: 'closed', detail: null });
      back = 1;
      host.emitLive({ type: 'link', state: 'open', detail: null });
      await vi.waitFor(() => expect(back).toBeGreaterThan(2));
      await vi.waitFor(() => expect($('[data-paid-waiting]')).toBeNull());
      expect(host.used('spend_reconcile')).toHaveLength(0);
      expect(host.used('message_retry')).toHaveLength(0);
    });

    it('Deliver it again delivers the paid message, pays nothing new, then Send works', async () => {
      const host = hostLike(true, { message_send: (() => { let n = 0; return (args?: Record<string, unknown>) => {
        n += 1; if (n === 1) throw UNDELIVERED(2000, true);
        return { message_id: `sent-${n}`, recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() };
      }; })() });
      await sendUndelivered(host);
      await retype('and one more');
      $<HTMLButtonElement>('[data-paid-waiting-deliver]')!.click();
      await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).toBeNull());
      expect(host.used('message_retry').map((c) => c.args)).toEqual([{ recipient: A, plaintext: 'hello Robin', approved_msat: null }]);
      expect(host.used('payment_pay')).toHaveLength(0);
      expect($('[data-paid-waiting]')).toBeNull();
      submit();
      await vi.waitFor(() => expect(host.used('message_send')).toHaveLength(2));
      expect(host.used('message_send')[1].args!.plaintext).toBe('and one more');
    });

    it('a Deliver again whose answer was lost, later confirmed by the pending check, no longer holds Send', async () => {
      let sends = 0;
      const host = hostLike(true, {
        message_send: (args) => {
          sends += 1;
          if (sends === 1) throw UNDELIVERED(2000, true);
          return { message_id: `sent-${sends}`, recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() };
        },
        // Deliver again reaches the node, but its answer is lost.
        message_retry: () => { throw { code: 'spend_unknown', message: 'Outcome unknown; check the pending result.' }; },
        // The check then finds it delivered, and the host clears its record.
        spend_reconcile: () => 'Accounted: the message was delivered.',
      });
      await sendUndelivered(host);
      await retype('and one more');
      $<HTMLButtonElement>('[data-paid-waiting-deliver]')!.click();
      await vi.waitFor(() => expect(host.used('message_retry')).toHaveLength(1));
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-spend-reconcile]')).not.toBeNull());
      $<HTMLButtonElement>('[data-spend-reconcile]')!.click();
      await vi.waitFor(() => expect(mount.textContent).toContain('Accounted: the message was delivered.'));
      // The host allows spending again, so the app does too: Send reaches the host.
      type('[data-composer] textarea', 'and one more');
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      submit();
      submit();
      submit();
      await vi.waitFor(() => expect(host.used('message_send')).toHaveLength(2), { timeout: 5_000 });
      expect(host.used('message_send')[1].args!.plaintext).toBe('and one more');
      expect($('[data-paid-waiting]')).toBeNull();
    });

    // The host can drop its record without this app's doing (another device delivered or
    // stopped it). Deliver again and Stop then answer "no longer waiting" (retry_unavailable).
    // That code never ends the hold by itself, because the app returns the same code without
    // asking the host; the host's answer only starts the pending check, and its answer decides.
    const GONE = { code: 'retry_unavailable', message: 'That message is no longer waiting for delivery. Nothing was changed.' };
    const STILL_HELD = { code: 'undelivered_pending', message: 'Accounted: 2000 msat paid, and the message is still not delivered.', pending_id: 'rec-1' };
    const sendsOnceThenDelivers = () => { let n = 0; return (args?: Record<string, unknown>) => {
      n += 1; if (n === 1) throw UNDELIVERED(2000, true);
      return { message_id: `sent-${n}`, recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() };
    }; };

    it('Deliver again on a record the host already released: the pending check runs, then Send works', async () => {
      const host = hostLike(true, {
        message_send: sendsOnceThenDelivers(),
        message_retry: () => { throw GONE; },
        spend_reconcile: () => 'No pending spend.',
      });
      await sendUndelivered(host);
      await retype('and one more');
      expect(host.used('spend_reconcile')).toHaveLength(0);
      $<HTMLButtonElement>('[data-paid-waiting-deliver]')!.click();
      await vi.waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1));
      await vi.waitFor(() => expect($('[data-paid-waiting]')).toBeNull());
      type('[data-composer] textarea', 'and one more');
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      submit();
      await vi.waitFor(() => expect(host.used('message_send')).toHaveLength(2));
      expect(host.used('message_send')[1].args!.plaintext).toBe('and one more');
      expect(host.used('payment_pay')).toHaveLength(0);
    });

    it('the "no longer waiting" answer alone never opens Send: while the check says the record stands, the hold stays', async () => {
      const host = hostLike(true, {
        message_retry: () => { throw GONE; },
        spend_reconcile: () => { throw STILL_HELD; },
      });
      await sendUndelivered(host);
      await retype('and one more');
      $<HTMLButtonElement>('[data-paid-waiting-deliver]')!.click();
      await vi.waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1));
      await vi.waitFor(() => expect(mount.textContent).toContain('That message is no longer waiting for delivery.'));
      // The card can no longer retry, and the app has no other way to produce that answer here.
      expect($('[data-paid-waiting-deliver]')).toBeNull();
      type('[data-composer] textarea', 'and one more');
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      submit();
      await vi.waitFor(() => expect($('[data-paid-waiting]')).not.toBeNull());
      expect(host.used('message_send')).toHaveLength(1);
      expect(host.used('payment_pay')).toHaveLength(0);
      expect(host.used('spend_reconcile')).toHaveLength(1);
    });

    it('a check with no clear answer after "no longer waiting" keeps the hold too', async () => {
      const host = hostLike(true, {
        message_retry: () => { throw GONE; },
        spend_reconcile: () => { throw REFUSED; },
      });
      await sendUndelivered(host);
      await retype('and one more');
      $<HTMLButtonElement>('[data-paid-waiting-deliver]')!.click();
      await vi.waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1));
      type('[data-composer] textarea', 'and one more');
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      submit();
      await vi.waitFor(() => expect($('[data-paid-waiting]')).not.toBeNull());
      expect(host.used('message_send')).toHaveLength(1);
    });

    it('while the check after "no longer waiting" has not answered, the hold stays', async () => {
      const host = hostLike(true, {
        message_retry: () => { throw GONE; },
        spend_reconcile: () => new Promise<string>(() => {}),
      });
      await sendUndelivered(host);
      await retype('and one more');
      $<HTMLButtonElement>('[data-paid-waiting-deliver]')!.click();
      await vi.waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1));
      type('[data-composer] textarea', 'and one more');
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      submit();
      await vi.waitFor(() => expect($('[data-paid-waiting]')).not.toBeNull());
      expect(host.used('message_send')).toHaveLength(1);
    });

    it('Stop retrying on a record the host already released: the pending check runs, then Send works', async () => {
      const host = hostLike(true, {
        message_send: sendsOnceThenDelivers(),
        spend_dismiss_undelivered: () => { throw GONE; },
        spend_reconcile: () => 'No pending spend.',
      });
      await sendUndelivered(host);
      await retype('and one more');
      $<HTMLButtonElement>('[data-artifact="undelivered"] [data-stop-retrying]')!.click();
      await vi.waitFor(() => expect(host.used('spend_dismiss_undelivered')).toHaveLength(1));
      await vi.waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1));
      await vi.waitFor(() => expect($('[data-paid-waiting]')).toBeNull());
      type('[data-composer] textarea', 'and one more');
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      submit();
      await vi.waitFor(() => expect(host.used('message_send')).toHaveLength(2));
    });

    it('Stop retrying answered "no longer waiting" while the check says the record stands: the hold stays', async () => {
      const host = hostLike(true, {
        spend_dismiss_undelivered: () => { throw GONE; },
        spend_reconcile: () => { throw STILL_HELD; },
      });
      await sendUndelivered(host);
      await retype('and one more');
      $<HTMLButtonElement>('[data-artifact="undelivered"] [data-stop-retrying]')!.click();
      await vi.waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1));
      type('[data-composer] textarea', 'and one more');
      await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
      submit();
      await vi.waitFor(() => expect($('[data-paid-waiting]')).not.toBeNull());
      expect(host.used('message_send')).toHaveLength(1);
    });

    it('the paid-waiting words do not follow you to another chat', async () => {
      const host = hostLike(true);
      await sendUndelivered(host);
      await retype();
      $<HTMLButtonElement>(`[data-track="peer:${B}"]`)!.click();
      await vi.waitFor(() => expect($(`[data-track="peer:${B}"]`)?.getAttribute('aria-current')).toBe('true'));
      expect($('[data-paid-waiting]')).toBeNull();
      expect(host.used('message_send')).toHaveLength(1);
    });

    it('a first contact whose message is still due never says "pays nothing": it asks before paying', async () => {
      let pendingRecord = false;
      const host = stubHost({
        message_send: () => {
          if (pendingRecord) throw REFUSED;
          pendingRecord = true;
          throw { ...UNDELIVERED(2000, true), undelivered: { paid_msat: 2000, retry: true, message_due_msat: 2000 } };
        },
        message_retry: () => { throw { code: 'retry_needs_admission', message: 'Deliver again paid nothing new. Delivering the message needs a new payment. Nothing was paid.', admission: { admission_msat: 0, message_msat: 2000, max_routing_fee_msat: 5000, total_msat: 7000, quoted: true } }; },
      });
      await sendUndelivered(host);
      await retype();
      expect(text('[data-paid-waiting-line]')).toContain('Deliver it again first; it pays only the part still due.');
      expect(text('[data-paid-waiting-deliver]')).toBe('Deliver again (asks before paying the 2 sats still due)');
      expect(text('[data-paid-waiting]').toLowerCase()).not.toContain('pays nothing');
      // Pressing it pays nothing: the host stops before paying and the card shows the price to approve.
      $<HTMLButtonElement>('[data-paid-waiting-deliver]')!.click();
      await vi.waitFor(() => expect($('[data-retry-approve]')).not.toBeNull());
      expect(host.used('message_retry').map((c) => c.args!.approved_msat)).toEqual([null]);
      expect(host.used('payment_pay')).toHaveLength(0);
      // Asked again now: the button names the shown price and approves exactly it.
      await retype();
      expect(text('[data-paid-waiting-deliver]')).toBe('Deliver again: pays up to 7 sats, the part still due');
      $<HTMLButtonElement>('[data-paid-waiting-deliver]')!.click();
      await vi.waitFor(() => expect(host.used('message_retry')).toHaveLength(2));
      expect(host.used('message_retry')[1].args!.approved_msat).toBe(7000);
      expect(host.used('message_send')).toHaveLength(1);
    });

    it('when the node said a retry is unsafe, the words say to check it; there is no button', async () => {
      const host = hostLike(false);
      await sendUndelivered(host);
      await retype();
      expect(text('[data-paid-waiting-line]')).toBe("Your last message to New contact is paid but hasn't arrived. Nothing new was sent or paid. Open the chat with New contact and check it, or stop retrying it.");
      expect($('[data-paid-waiting] button')).toBeNull();
      expect(host.used('message_send')).toHaveLength(1);
    });

    it('a name the contact chose for themselves never appears in the sentence about the paid message', async () => {
      const host = hostLike(true);
      await sendUndelivered(host);
      await retype();
      // The chat's header may show the self-chosen name, quoted and marked. The money sentence may not.
      const here = text('[data-paid-waiting-line]');
      expect(here).not.toContain('Robin');
      expect(here).not.toContain('named by themselves');
      $<HTMLButtonElement>(`[data-track="peer:${B}"]`)!.click();
      await vi.waitFor(() => expect($(`[data-track="peer:${B}"]`)?.getAttribute('aria-current')).toBe('true'));
      await retype('hi Kim');
      const other = text('[data-paid-waiting-line]');
      for (const word of ['Robin', 'Kim', 'named by themselves']) expect(other, word).not.toContain(word);
      expect(host.used('message_send')).toHaveLength(1);
    });

    it('a send to another contact names the message that holds it, and Deliver again acts on that one', async () => {
      const host = hostLike(true);
      await sendUndelivered(host);
      $<HTMLButtonElement>(`[data-track="peer:${B}"]`)!.click();
      await vi.waitFor(() => expect($(`[data-track="peer:${B}"]`)?.getAttribute('aria-current')).toBe('true'));
      await retype('hi Kim');
      expect($('[data-paid-waiting]')!.getAttribute('data-paid-waiting')).toBe('other');
      expect(text('[data-paid-waiting-line]')).toContain("Your message to New contact is paid but hasn't arrived, so nothing goes to New contact yet. Nothing was paid.");
      expect(host.used('message_send')).toHaveLength(1);
      $<HTMLButtonElement>('[data-paid-waiting-deliver]')!.click();
      await vi.waitFor(() => expect(host.used('message_retry')).toHaveLength(1));
      expect(host.used('message_retry')[0].args).toEqual({ recipient: A, plaintext: 'hello Robin', approved_msat: null });
    });
  });

  it('offers no retry when the node did not say it will not pay again', async () => {
    const host = stubHost({ message_send: () => { throw UNDELIVERED(4000, false); } });
    await sendUndelivered(host);
    expect(text('[data-artifact="undelivered"]')).toContain('Paid 4 sats. The message has not arrived yet.');
    expect(text('[data-artifact="undelivered"]')).toContain('Do not send it again. That could pay twice.');
    expect($('[data-retry-delivery]')).toBeNull();
    expect(host.used('message_retry')).toHaveLength(0);
  });

  it('asks for approval with the price when a payment is still due, then retries once at that cap', async () => {
    const admission = { admission_msat: 2000, message_msat: 2000, max_routing_fee_msat: 10000, total_msat: 14000, quoted: true };
    const host = stubHost({
      message_send: () => { throw UNDELIVERED(2000, true); },
      message_retry: (args) => {
        if (args!.approved_msat === null) throw { code: 'retry_needs_admission', message: 'Deliver again paid nothing new. Delivering the message needs a new payment. Nothing was paid.', admission };
        return { message_id: 'sent-3', recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 4000, max_routing_fee_msat: 10000, total_msat: 14000, sent_at_ms: Date.now() };
      },
    });
    await sendUndelivered(host);
    $<HTMLButtonElement>('[data-retry-delivery]')!.click();
    await vi.waitFor(() => expect($('[data-retry-approve]')).not.toBeNull());
    // Nothing paid yet: the price is shown, and the free retry is gone.
    expect(text('[data-retry-note]')).toContain('Nothing was paid');
    expect($('[data-admission-price]')!.getAttribute('data-admission-price')).toBe('14000');
    expect(text('[data-admission-line]')).toContain('Needs up to 4 sats more: the message price and admission again if it is due, plus up to 10 sats network fees.');
    expect(text('[data-admission-detail]')).toContain('2 sats to be admitted again, then 2 sats for this message');
    expect(text('[data-admission-detail]')).toContain('up to 10 sats network fees (14 sats in all)');
    expect($('[data-retry-delivery]')).toBeNull();
    expect(text('[data-retry-approve]')).toBe('Approve up to 14 sats and retry');

    $<HTMLButtonElement>('[data-retry-approve]')!.click();
    await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).toBeNull());
    expect(host.used('message_retry').map((c) => c.args!.approved_msat)).toEqual([null, 14000]);
    $<HTMLButtonElement>('article.msg.out .sats-meta')!.click();
    expect(text('article.msg.out')).toContain('paid 4 sats · network fee amount unknown');
    expect(host.used('message_send')).toHaveLength(1);
    await vi.waitFor(() => expect(mount.textContent).toContain('hello Robin'));
  });

  it('asks for approval with the estimated message price when only the message price is due, then retries once at that cap', async () => {
    const admission = { admission_msat: 2000, message_msat: 2000, max_routing_fee_msat: 10000, total_msat: 14000, quoted: false };
    const host = stubHost({
      message_send: () => { throw UNDELIVERED(2000, true); },
      message_retry: (args) => {
        if (args!.approved_msat === null) throw { code: 'retry_needs_admission', message: 'Deliver again paid nothing new. Delivering the message needs a new payment. Nothing was paid.', admission };
        return { message_id: 'sent-4', recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, max_routing_fee_msat: 10000, total_msat: 14000, sent_at_ms: Date.now() };
      },
    });
    await sendUndelivered(host);
    $<HTMLButtonElement>('[data-retry-delivery]')!.click();
    await vi.waitFor(() => expect($('[data-retry-approve]')).not.toBeNull());
    expect(text('[data-admission-line]')).toContain('the message price');
    expect(text('[data-admission-line]')).toBe('Needs up to about 4 sats more: the message price and admission again if it is due, plus up to 10 sats network fees.');
    expect(host.used('message_retry')).toHaveLength(1);
    expect(host.used('message_retry')[0].args!.approved_msat).toBeNull();
    expect(host.used('message_send')).toHaveLength(1);

    $<HTMLButtonElement>('[data-retry-approve]')!.click();
    await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).toBeNull());
    expect(host.used('message_retry')).toHaveLength(2);
    expect(host.used('message_retry').map((c) => c.args!.approved_msat)).toEqual([null, 14000]);
    expect(host.used('message_send')).toHaveLength(1);
    await vi.waitFor(() => expect(mount.textContent).toContain('hello Robin'));
  });

  const TOTAL_ONLY_HOST_MESSAGE = 'Deliver again paid nothing new. Delivering the message needs a new payment: its price, and admission again if the contact reconnected. Nothing was paid. It costs at most 8000 msat in all: the message price plus network fees. Approve it to continue, or stop retrying.';

  it('shows the remaining message price, hides it while asking for the all-in total, and approves at the required cap', async () => {
    const admission = { admission_msat: 0, message_msat: 8000, max_routing_fee_msat: 0, total_msat: 8000, quoted: true, total_only: true };
    const host = stubHost({
      message_send: () => {
        throw {
          ...UNDELIVERED(2000, true),
          undelivered: { paid_msat: 2000, retry: true, message_due_msat: 2000 },
        };
      },
      message_retry: (args) => {
        if (args!.approved_msat === null) {
          throw {
            code: 'retry_needs_admission',
            message: TOTAL_ONLY_HOST_MESSAGE,
            admission,
          };
        }
        return { message_id: 'sent-exact', recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 3000, max_routing_fee_msat: 5000, total_msat: 8000, sent_at_ms: Date.now() };
      },
    });
    await sendUndelivered(host);
    expect(text('[data-artifact="undelivered"]')).toContain('The message itself still costs 2 sats.');
    expect(text('[data-undelivered-message-due]')).toBe('The message itself still costs 2 sats.');

    $<HTMLButtonElement>('[data-retry-delivery]')!.click();
    await vi.waitFor(() => expect($('[data-retry-approve]')).not.toBeNull());
    expect($('[data-undelivered-message-due]')).toBeNull();
    const card = text('[data-artifact="undelivered"]');
    expect(card).not.toContain('The message itself still costs 2 sats.');
    expect(card).not.toContain('to be admitted again');
    expect(card).not.toContain('0 msat in network fees');
    expect(card).not.toContain('for this message, plus');
    expect(text('[data-retry-note]')).toContain('It costs at most 8000 msat in all: the message price plus network fees.');
    expect(text('[data-admission-line]')).toBe('Pay up to 8 sats in total to finish sending, including network fees.');
    expect(text('[data-admission-detail]')).toContain('BitSov shows the most this can cost in all: 8 sats, the message price plus network fees. Nothing more is paid without asking you.');
    expect(text('[data-admission-detail]').toLowerCase()).not.toContain('changed');
    expect(text('[data-admission-line]')).not.toContain('2 sats');
    expect(text('[data-admission-detail]')).not.toContain('2 sats');
    expect(text('[data-retry-approve]')).toBe('Pay up to 8 sats and send');
    expect($('[data-admission-price]')!.getAttribute('data-admission-price')).toBe('8000');
    expect(host.used('message_retry')).toHaveLength(1);
    expect(host.used('message_retry')[0].args!.approved_msat).toBeNull();
    expect(host.used('message_send')).toHaveLength(1);

    $<HTMLButtonElement>('[data-retry-approve]')!.click();
    await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).toBeNull());
    expect(host.used('message_retry')).toHaveLength(2);
    expect(host.used('message_retry').map((c) => c.args!.approved_msat)).toEqual([null, 8000]);
    expect(host.used('message_send')).toHaveLength(1);
    await vi.waitFor(() => expect(mount.textContent).toContain('hello Robin'));
  });

  it('drops the earlier message price hint after an approved retry hits price_cap_exceeded', async () => {
    const admission = { admission_msat: 0, message_msat: 8000, max_routing_fee_msat: 0, total_msat: 8000, quoted: true, total_only: true };
    const host = stubHost({
      message_send: () => {
        throw {
          ...UNDELIVERED(2000, true),
          undelivered: { paid_msat: 2000, retry: true, message_due_msat: 2000 },
        };
      },
      message_retry: (args) => {
        if (args!.approved_msat === null) {
          throw {
            code: 'retry_needs_admission',
            message: TOTAL_ONLY_HOST_MESSAGE,
            admission,
          };
        }
        throw {
          code: 'price_cap_exceeded',
          message: 'The node refused the changed price before any payment. Refresh the quote.',
        };
      },
    });
    await sendUndelivered(host);
    expect(text('[data-undelivered-message-due]')).toBe('The message itself still costs 2 sats.');

    $<HTMLButtonElement>('[data-retry-delivery]')!.click();
    await vi.waitFor(() => expect($('[data-retry-approve]')).not.toBeNull());
    expect($('[data-undelivered-message-due]')).toBeNull();

    $<HTMLButtonElement>('[data-retry-approve]')!.click();
    await vi.waitFor(() => expect($('[data-retry-delivery]')).not.toBeNull());
    expect($('[data-retry-approve]')).toBeNull();
    expect(text('[data-retry-note]')).toContain('The node refused the changed price before any payment. Refresh the quote.');
    expect($('[data-undelivered-message-due]')).toBeNull();
    expect(text('[data-artifact="undelivered"]')).not.toContain('still costs 2 sats');
    expect(host.used('message_retry').map((c) => c.args!.approved_msat)).toEqual([null, 8000]);
    expect(host.used('message_send')).toHaveLength(1);
  });

  it('translates the total-only retry host note in Danish', async () => {
    setLanguagePref('da');
    const admission = { admission_msat: 0, message_msat: 8000, max_routing_fee_msat: 0, total_msat: 8000, quoted: true, total_only: true };
    const host = stubHost({
      message_send: () => {
        throw {
          ...UNDELIVERED(2000, true),
          undelivered: { paid_msat: 2000, retry: true, message_due_msat: 2000 },
        };
      },
      message_retry: (args) => {
        if (args!.approved_msat === null) {
          throw {
            code: 'retry_needs_admission',
            message: TOTAL_ONLY_HOST_MESSAGE,
            admission,
          };
        }
        return { message_id: 'sent-exact-da', recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 3000, max_routing_fee_msat: 5000, total_msat: 8000, sent_at_ms: Date.now() };
      },
    });
    await sendUndelivered(host);
    $<HTMLButtonElement>('[data-retry-delivery]')!.click();
    await vi.waitFor(() => expect($('[data-retry-approve]')).not.toBeNull());
    const card = text('[data-artifact="undelivered"]');
    expect(text('[data-retry-note]')).toContain('Det koster højst 8000 msat i alt');
    expect(card).not.toContain('to be admitted again');
    expect(card).not.toContain('0 msat in network fees');
    expect(card).not.toContain('for this message, plus');
    expect(card).not.toContain('for adgang igen');
    expect(card).not.toContain('0 msat i netværksgebyrer');
  });

  it('stops retrying on the owner’s word, without dispatching anything', async () => {
    const host = stubHost({
      message_send: () => { throw UNDELIVERED(2000, true); },
      spend_dismiss_undelivered: () => 'Stopped retrying. 2000 msat was paid and the message was not delivered; nothing more will be paid for it.',
    });
    await sendUndelivered(host);
    // Before the tap, the card says what stopping does to the money: the paid amount stays paid.
    expect($('[data-stop-retrying-means]')!.textContent).toBe('Stop: the 2 sats are spent and nothing more is paid. If the message arrives anyway, you will not be told.');
    $<HTMLButtonElement>('[data-stop-retrying]')!.click();
    await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).toBeNull());
    expect(host.used('spend_dismiss_undelivered').map((c) => c.args)).toEqual([{ pending_id: 'rec-1' }]);
    expect(host.used('message_retry')).toHaveLength(0);
    expect(host.used('message_send')).toHaveLength(1);
    await vi.waitFor(() => expect(mount.textContent).toContain('Retries stopped. 2 sats are paid, the message did not arrive; nothing more is paid for it.'));
  });

  it('keeps one card and one retry when delivery is still incomplete', async () => {
    const host = stubHost({
      message_send: () => { throw UNDELIVERED(2000, true); },
      message_retry: () => { throw UNDELIVERED(2000, true); },
    });
    await sendUndelivered(host);
    $<HTMLButtonElement>('[data-retry-delivery]')!.click();
    await vi.waitFor(() => expect(text('[data-retry-note]')).toContain('Still not delivered. Paid for this message so far: 2 sats.'));
    expect(mount.querySelectorAll('[data-artifact="undelivered"]')).toHaveLength(1);
    expect(text('[data-artifact="undelivered"]')).toContain('Paid 2 sats');
    expect($('[data-retry-delivery]')).not.toBeNull();
    expect(host.used('message_retry')).toHaveLength(1);
  });

  // A stale card names its own record, so the
  // host refuses it instead of releasing a different unresolved message.
  it('a stale card never stops retrying a different message', async () => {
    let current: string | null = null;
    let n = 0;
    const host = stubHost({
      message_send: () => { current = `rec-${++n}`; throw UNDELIVERED(2000, true, current); },
      spend_dismiss_undelivered: (args) => {
        if (args!.pending_id !== current) throw { code: 'retry_unavailable', message: 'That message is no longer waiting for delivery. Nothing was changed.' };
        current = null;
        return 'Stopped retrying.';
      },
    });
    await sendUndelivered(host);
    // The host's record moved on (another device's send): this card is stale. The app itself
    // never starts a second paid send while one is undelivered (UX-RT 27 item 1).
    current = 'rec-2';
    $<HTMLButtonElement>('[data-artifact="undelivered"] [data-stop-retrying]')!.click();
    await vi.waitFor(() => expect(host.used('spend_dismiss_undelivered')).toHaveLength(1));
    expect(host.used('spend_dismiss_undelivered')[0].args).toEqual({ pending_id: 'rec-1' });
    expect(current).toBe('rec-2');
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-artifact="undelivered"]')).toHaveLength(1));
    expect(n).toBe(1);
  });

  it('stopping from the pending check names the record it showed and ends its card', async () => {
    const host = stubHost({
      message_send: () => { throw UNDELIVERED(2000, true, 'rec-9'); },
      spend_reconcile: () => { throw { code: 'undelivered_pending', message: 'Accounted: 2000 msat paid, and the message is still not delivered.', pending_id: 'rec-9' }; },
      spend_dismiss_undelivered: () => 'Stopped retrying.',
    });
    await sendUndelivered(host);
    $<HTMLButtonElement>('[data-spend-reconcile]')!.click();
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-stop-retrying]')).toHaveLength(2));
    const panelStop = [...mount.querySelectorAll<HTMLButtonElement>('[data-stop-retrying]')].find((b) => !b.closest('[data-artifact]'))!;
    panelStop.click();
    await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).toBeNull());
    expect(host.used('spend_dismiss_undelivered').map((c) => c.args)).toEqual([{ pending_id: 'rec-9' }]);
  });
  it('invalidates a reconciliation snapshot when its card is dismissed before an identical send', async () => {
    let pending: string | null = null;
    let sends = 0;
    const host = stubHost({
      message_send: () => {
        pending = `attempt-${++sends}`;
        throw UNDELIVERED(2000, true, pending);
      },
      spend_reconcile: () => { throw { code: 'undelivered_pending', message: 'Paid, undelivered', pending_id: pending }; },
      spend_dismiss_undelivered: (args) => {
        if (args!.pending_id !== pending) throw { code: 'retry_unavailable', message: 'not matching' };
        pending = null;
        return 'Stopped retrying.';
      },
    });
    await sendUndelivered(host);
    $<HTMLButtonElement>('[data-spend-reconcile]')!.click();
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-stop-retrying]')).toHaveLength(2));
    $<HTMLButtonElement>('[data-artifact="undelivered"] [data-stop-retrying]')!.click();
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-stop-retrying]')).toHaveLength(0));
    type('[data-composer] textarea', 'hello Robin'); submit();
    await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).not.toBeNull());
    expect(mount.querySelectorAll('[data-stop-retrying]')).toHaveLength(1);
    expect(pending).toBe('attempt-2');
    expect(host.used('message_send')[0].args).toEqual(host.used('message_send')[1].args);
  });

  it('renews paired contact approval before retrying the same pending message', async () => {
    let ready = false;
    const approval = { id: 'renewal', owner_command: 'approve at node', ready: false, expires_at_ms: Date.now() + 120000,
      request: { client_id: 'c1', grant_op_id: 'ab12', recipient: A, max_total_msat: 14000, contact_budget_msat: 14000 } };
    const host = stubHost({
      message_send: () => { throw UNDELIVERED(2000, true); },
      message_retry: (args) => {
        if (args!.approved_msat === null) throw { code: 'retry_needs_admission', message: 'Approval needed',
          admission: { admission_msat: 2000, message_msat: 2000, max_routing_fee_msat: 10000, total_msat: 14000, quoted: true } };
        return { message_id: 'renewed', recipient: A, is_room: false, delivered: true, amount_msat: 4000, max_routing_fee_msat: 10000, total_msat: 14000, sent_at_ms: Date.now() };
      },
      first_contact_request: () => approval,
      first_contact_status: () => ({ ...approval, ready }),
    });
    await sendUndelivered(host);
    $<HTMLButtonElement>('[data-retry-delivery]')!.click();
    await vi.waitFor(() => expect($('[data-retry-approve]')).not.toBeNull());
    $<HTMLButtonElement>('[data-retry-approve]')!.click();
    await vi.waitFor(() => expect(text('[data-retry-owner]')).toContain('approve at node'));
    expect(host.used('message_retry')).toHaveLength(1);
    expect(host.used('first_contact_request')[0].args).toEqual({ recipient: A, max_msat: 14000, contact_budget_msat: null });
    $<HTMLButtonElement>('[data-retry-approve]')!.click();
    await vi.waitFor(() => expect(host.used('first_contact_status')).toHaveLength(1));
    expect(host.used('message_retry')).toHaveLength(1);
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-retry-approve]')!.disabled).toBe(false));
    ready = true;
    $<HTMLButtonElement>('[data-retry-approve]')!.click();
    await vi.waitFor(() => expect($('[data-artifact="undelivered"]')).toBeNull());
    expect(host.used('message_retry').map((c) => c.args!.approved_msat)).toEqual([null, 14000]);
    expect(host.used('message_send')).toHaveLength(1);
  });

});
