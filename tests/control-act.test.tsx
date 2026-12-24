import { waitFor } from './helpers/fake-clock';
import { setLanguagePref } from '../src/i18n';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import type { PairingView } from '../src/onboarding/pairing';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { sampleInvoiceMsat, sampleSource, SAMPLE_OPEN_ROOM_ID, SAMPLE_ROOM_ID } from '../src/control/sample';
import type { LiveEvent, SpendView } from '../src/control/types';
import { setDenom } from '../src/control/prefs';
import { setShowLegacyRoomsUi, STILL_SENDING_MS } from '../src/control/Shell';

// Slice B: acting from the track against a stubbed host whose spend window is
// stateful, plus the dev sample source on its own. No node, no network.

const OWN = '1'.repeat(64);
const A = 'a'.repeat(64);
const ROOM = '0f8e2b7a-1c3d-4e5f-8a9b-0c1d2e3f4a5b';
const WINDOW = 600_000;

const paired: PairingView = { state: 'paired', scopes: ['read', 'receive'], short_code: 'ABCD-EFGH', code_from_node: true, reason: null, remote: false, bootstrap: null };

type Call = { cmd: string; args: Record<string, unknown> | undefined };
type Reply = (args?: Record<string, unknown>) => unknown;

// A #227 host: views name the grant of an open window and the request that armed it (null when closed).
const view = (state: SpendView['state'], extra: Partial<SpendView> = {}): SpendView => ({
  state, basis: null, open_until_ms: null, pending: null, window_ms: WINDOW, granted_op: null, armed_by_request: null, ...extra,
});
/** The node granted request ab12: the window's grant op is the node's own (cd34), armed by ab12. */
const openView = (armedBy: string | null = 'ab12', grantedOp = 'cd34') =>
  view('open', { basis: 'node_grant', open_until_ms: Date.now() + WINDOW, granted_op: grantedOp, armed_by_request: armedBy });

function stubHost(overrides: Record<string, Reply> = {}) {
  resetContactsForTests();
  setPetname(A, 'Robin');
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
    payments_overview: () => ({ balance_msat: 1_000_000, lightning_outbound_msat: 500_000, channels: [{ channel_id: 'c1', peer_pubkey: `02${'c1'.repeat(32)}`, capacity_msat: 1_000_000, local_balance_msat: 500_000, remote_balance_msat: 400_000, active: true }] }),
    fund_state: () => null,
    file_price: () => ({ principal_msat: 3000, max_routing_fee_msat: 5000, total_msat: 8000 }),
    spend_status: () => spend.v,
    spend_request: () => {
      spend.v = view('pending', { pending: { op_id: 'ab12', expires_at_ms: Date.now() + 900_000, owner_action: 'konsensus grant --op ab12', owner_can_grant: true } });
      return { ...spend.v, request_id: 'ab12' };
    },
    spend_lock: () => (spend.v = view('locked')),
    message_send: (args) => ({ message_id: 'sent-1', recipient: args!.recipient, is_room: args!.is_room, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() }),
    invoice_amount: (args) =>
      String(args!.bolt11).startsWith('lntb10n')
        ? { amount_msat: 1000, network: 'testnet', payee: `02${'cd'.repeat(32)}`, expires_at_ms: Date.now() + 3_600_000, bolt11: String(args!.bolt11).trim().toLowerCase(), payment_hash: '07'.repeat(32), description: null }
        : Promise.reject({ code: 'invalid', message: 'that is not a Lightning invoice' }),
    payment_pay: (args) => ({ method: 'invoice', amount_msat: args!.amount_msat, status: 'settled', paid_at_ms: Date.now() }),
    payment_keysend: (args) => ({ method: 'keysend', amount_msat: args!.amount_msat, status: 'settled', paid_at_ms: Date.now() }),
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
  return { calls, emitLive, spend, used };
}

describe('acting from the track', () => {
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
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
  const text = (sel: string) => $(sel)?.textContent ?? '';
  const type = (sel: string, value: string) => {
    const el = $<HTMLInputElement | HTMLTextAreaElement>(sel)!;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const submit = () => $<HTMLButtonElement>('[data-send]')!.click();
  /** Pay's one confirm tap, after the review shows what will be paid. */
  const confirmPay = async () => {
    await waitFor(() => expect($('[data-pay-confirm]')).not.toBeNull());
    $<HTMLButtonElement>('[data-pay-confirm]')!.click();
  };

  async function openShell(opts: { waitCost?: boolean } = {}) {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    // The hub confirm reads "I understand — …" in English and "Jeg forstår — …" in Danish.
    const confirm = (b: Element) => /I understand|Jeg forstår/.test(b.textContent ?? '');
    await waitFor(() => expect([...mount.querySelectorAll('button')].some(confirm)).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find(confirm)!.click();
    await waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
    if (opts.waitCost !== false) {
      await waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('2000'));
    }
  }

  // Approve & send (Phase A). The rule under test everywhere: an Unsent
  // "nothing paid" card appears only when nothing was dispatched for it.
  const unsentReason = () => text('[data-unsent] [data-unsent-reason]');
  const nothingPaidIsTrue = (host: ReturnType<typeof stubHost>) => {
    if (/nothing paid/.test(unsentReason())) expect(host.used('message_send')).toHaveLength(0);
  };
  const pressWaiting = async (host: ReturnType<typeof stubHost>) => {
    type('[data-composer] textarea', 'gm Robin');
    await waitFor(() => expect(text('[data-send]')).toBe('Approve & send'));
    submit();
    await waitFor(() => expect($('[data-sending="waiting"]')).not.toBeNull());
    await waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
  };

  it('a bubble waiting for approval never says "still sending", however long it waits', async () => {
    const host = stubHost();
    await openShell();
    await pressWaiting(host);
    await vi.advanceTimersByTimeAsync(STILL_SENDING_MS * 3);
    expect($('[data-sending="waiting"]')).not.toBeNull();
    expect($('[data-still-sending]')).toBeNull();
  });

  it.each([
    ['en', true, false], ['da', true, false],
    ['en', true, true], ['da', true, true],
    ['en', false, false], ['da', false, false],
  ] as const)('keeps the open window and lock action visible with a replacement request (%s, grantable: %s, Touch ID offer: %s)', async (language, ownerCanGrant, touchId) => {
    const host = stubHost({
      pairing_status: () => ({ ...paired, remote: touchId }),
      device_key_status: () => ({ available: true, state: 'none', fingerprint: null, owner_action: null, expires_at_ms: null }),
    });
    host.spend.v = {
      ...openView(),
      pending: { op_id: 'ef56', expires_at_ms: Date.now() + 900_000, owner_action: 'approve replacement', owner_can_grant: ownerCanGrant },
    };
    await openShell();
    setLanguagePref(language);
    const status = $<HTMLDetailsElement>('[data-spend="open"] [data-spend-status]');
    expect(status).not.toBeNull();
    expect(status!.open).toBe(true);
    expect(status!.textContent).toContain(language === 'en' ? 'Spending approved,' : 'Betalinger godkendt,');
    const lock = status!.querySelector<HTMLButtonElement>('[data-spend-lock]')!;
    expect(lock.textContent).toBe(language === 'en' ? 'Lock now' : 'Lås nu');
    expect(lock.disabled).toBe(false);
    expect($(`[data-spend="open"] [data-approval="${ownerCanGrant ? 'pending' : 'unavailable'}"]`)).not.toBeNull();
    if (ownerCanGrant) {
      const hint = text(touchId ? '[data-touch-id-stays-text="spend"]' : '[data-approval="pending"]');
      expect(hint).toContain(language === 'en' ? 'Cancelling this request does not close it.' : 'Annullering af denne anmodning lukker det ikke.');
      expect(hint).not.toMatch(/Nothing is paid|Intet betales|Nothing is sent|Intet sendes/);
      const cancel = $(touchId ? '[data-spend-cancel-visible]' : '[data-spend-cancel]')!;
      expect(cancel.textContent).toContain(language === 'en' ? 'Cancel request' : 'Annuller anmodning');
    } else {
      expect(text('[data-approval="unavailable"]')).toContain(language === 'en'
        ? 'This node cannot approve the replacement request.'
        : 'Denne node kan ikke godkende erstatningsanmodningen.');
    }
    lock.click();
    await waitFor(() => expect(host.used('spend_lock')).toHaveLength(1));
    await waitFor(() => expect($('[data-spend="locked"]')).not.toBeNull());
    expect(host.used('spend_cancel')).toHaveLength(0);
    expect(host.used('spend_request')).toHaveLength(0);
    expect(host.used('message_send')).toHaveLength(0);
  });

  it.each([false, true])('cancelling a replacement leaves the current window open (Touch ID offer: %s)', async touchId => {
    const host = stubHost({
      pairing_status: () => ({ ...paired, remote: touchId }),
      device_key_status: () => ({ available: true, state: 'none', fingerprint: null, owner_action: null, expires_at_ms: null }),
      spend_cancel: () => (host.spend.v = { ...host.spend.v, pending: null }),
    });
    host.spend.v = {
      ...openView(),
      pending: { op_id: 'ef56', expires_at_ms: Date.now() + 900_000, owner_action: 'approve replacement', owner_can_grant: true },
    };
    const openUntil = host.spend.v.open_until_ms;
    await openShell();
    expect(text(touchId ? '[data-touch-id-stays-text="spend"]' : '[data-approval="pending"]')).toContain('Cancelling this request does not close it.');
    $<HTMLButtonElement>(touchId ? '[data-spend-cancel-visible]' : '[data-spend-cancel]')!.click();
    await waitFor(() => expect(host.used('spend_cancel')).toHaveLength(1));
    await waitFor(() => expect($('[data-approval="pending"]')).toBeNull());
    expect($('[data-spend="open"] [data-spend-lock]')).not.toBeNull();
    expect(host.spend.v.open_until_ms).toBe(openUntil);
    expect(host.used('spend_lock')).toHaveLength(0);
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('Approve & send: exactly one send, however many status reads follow the grant', async () => {
    const host = stubHost();
    await openShell();
    await pressWaiting(host);
    host.spend.v = openView();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5000 });
    const reads = host.used('spend_status').length;
    await waitFor(() => expect(host.used('spend_status').length).toBeGreaterThan(reads + 1), { timeout: 8000 });
    expect(host.used('message_send')).toHaveLength(1);
    expect($('[data-sending]')).toBeNull();
    expect($('[data-unsent]')).toBeNull();
  }, 20_000);

  it('Approve & send: not approved (the request is refused) → Unsent "not sent, nothing paid", and nothing was dispatched', async () => {
    const host = stubHost({ spend_request: () => { throw { code: 'spend_refused', message: 'This pairing cannot ask.' }; } });
    await openShell();
    type('[data-composer] textarea', 'gm Robin');
    await waitFor(() => expect(text('[data-send]')).toBe('Approve & send'));
    submit();
    await waitFor(() => expect(unsentReason()).toBe('Not sent · nothing paid · It was not approved.'));
    expect(text('[data-unsent] .bubble')).toBe('gm Robin');
    expect(host.used('message_send')).toHaveLength(0);
    expect($('[data-sending]')).toBeNull();
    // Put back in the box restores the words for another try.
    $<HTMLButtonElement>('[data-unsent-restore]')!.click();
    await waitFor(() => expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('gm Robin'));
  });

  it.each([['another chat', `room:${ROOM}`], ['+ Add someone (the composer unmounts)', 'add']])('Approve & send: leaving to %s before the grant ends it unsent; a later grant sends nothing', async (_where, key) => {
    const host = stubHost();
    await openShell();
    await pressWaiting(host);
    $<HTMLElement>(`[data-track="${key}"]`)!.click();
    await waitFor(() => expect($(`[data-track="${key}"]`)?.getAttribute('aria-current')).toBe('true'));
    host.spend.v = openView();
    $<HTMLElement>(`[data-track="peer:${A}"]`)!.click();
    await waitFor(() => expect(text('[data-unsent] .bubble')).toBe('gm Robin'));
    expect(unsentReason()).toMatch(/^Not sent · nothing paid · You left/);
    await vi.advanceTimersByTimeAsync(2500);
    expect(host.used('message_send')).toHaveLength(0);
    nothingPaidIsTrue(host);
  });

  it('Approve & send: the box is free while it waits; a second message waits its turn behind the approval, and only the first goes when approved', async () => {
    const host = stubHost();
    await openShell();
    await pressWaiting(host);
    type('[data-composer] textarea', 'second thought');
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('second thought');
    host.spend.v = openView();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5000 });
    expect(host.used('message_send')[0].args).toMatchObject({ plaintext: 'gm Robin', max_msat: 2000 });
    // The newer draft is untouched and was never sent.
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('second thought');
    nothingPaidIsTrue(host);
  });

  it('Approve & send r1 #1: the request it waits on is cancelled → Unsent, and a later grant never sends it', async () => {
    const host = stubHost();
    await openShell();
    await pressWaiting(host);
    host.spend.v = view('locked'); // cancelled at the node
    await waitFor(() => expect(unsentReason()).toBe('Not sent · nothing paid · The approval was cancelled or lapsed before it went through.'), { timeout: 5000 });
    host.spend.v = openView();
    await waitFor(() => expect($('[data-spend="open"]')).not.toBeNull(), { timeout: 5000 });
    await vi.advanceTimersByTimeAsync(300);
    expect(host.used('message_send')).toHaveLength(0);
  }, 15_000);

  it('Approve & send r1 #1: another request replacing the one it waits on never satisfies it', async () => {
    const host = stubHost();
    await openShell();
    await pressWaiting(host);
    host.spend.v = view('pending', { pending: { op_id: 'cd34', expires_at_ms: Date.now() + 900_000, owner_action: 'konsensus grant --op cd34', owner_can_grant: true } });
    await waitFor(() => expect(unsentReason()).toMatch(/cancelled or lapsed/), { timeout: 5000 });
    host.spend.v = openView();
    await waitFor(() => expect($('[data-spend="open"]')).not.toBeNull(), { timeout: 5000 });
    await vi.advanceTimersByTimeAsync(300);
    expect(host.used('message_send')).toHaveLength(0);
  }, 15_000);

  it('Approve & send: an approval whose result names no request and no grant cannot be tied to this message: the plain flow at once, nothing sent', async () => {
    const host = stubHost({ spend_request: () => ({ ...view('open', { basis: 'app_lock', open_until_ms: Date.now() + WINDOW }), request_id: null, granted_op: null }) });
    await openShell();
    type('[data-composer] textarea', 'gm Robin');
    await waitFor(() => expect(text('[data-send]')).toBe('Approve & send'));
    submit();
    await waitFor(() => expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('gm Robin'));
    expect($('[data-sending]')).toBeNull();
    expect(text('[data-composer-note]')).toBe('Approved. Press Send to send it.');
    // Your own message came back after the approval: it is not an assistant's draft.
    expect(document.querySelector('[data-drafted]')).toBeNull();
    await vi.advanceTimersByTimeAsync(300);
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('#227: request A cancelled and B granted inside one status gap: the window B armed never sends A\'s message', async () => {
    const host = stubHost();
    await openShell();
    await pressWaiting(host);
    host.spend.v = openView('ef56', 'gh78'); // armed by another request
    await waitFor(() => expect(unsentReason()).toMatch(/cancelled or lapsed/), { timeout: 5000 });
    await vi.advanceTimersByTimeAsync(300);
    expect(host.used('message_send')).toHaveLength(0);
  }, 15_000);

  it('#227: an approval that armed the window itself (its result names the grant) sends once while that grant is open', async () => {
    const host = stubHost({ spend_request: () => { host.spend.v = openView(null, 'cd34'); return { ...host.spend.v, request_id: null }; } });
    await openShell();
    type('[data-composer] textarea', 'gm Robin');
    await waitFor(() => expect(text('[data-send]')).toBe('Approve & send'));
    submit();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5000 });
    await vi.advanceTimersByTimeAsync(300);
    expect(host.used('message_send')).toHaveLength(1);
  }, 15_000);

  it('Approve & send handed to the queue behind a send in flight: leaving the chat before its turn never sends it', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const sent: string[] = [];
    const host = stubHost({
      spend_request: () => { host.spend.v = openView(null, 'cd35'); return { ...host.spend.v, request_id: null }; },
      message_send: async (args) => {
        sent.push(args!.plaintext as string);
        if (sent.length === 1) await gate;
        return { message_id: `sent-${sent.length}`, recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() };
      },
    });
    host.spend.v = openView(null, 'cd34');
    await openShell();
    type('[data-composer] textarea', 'one');
    await waitFor(() => expect(text('[data-send]')).toMatch(/^Send/));
    submit();
    await waitFor(() => expect(sent).toEqual(['one']));
    // The window closes; the next message is an Approve & send whose own call arms cd35.
    host.spend.v = view('locked');
    type('[data-composer] textarea', 'two');
    await waitFor(() => expect(text('[data-send]')).toBe('Approve & send'), { timeout: 8000 });
    submit();
    await waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    await waitFor(() => expect(mount.querySelectorAll('[data-sending=""]').length).toBe(2));
    $<HTMLButtonElement>('[data-track="add"]')!.click(); $<HTMLButtonElement>('[data-open-cards]')!.click();
    release();
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toEqual(['one']);
    $<HTMLButtonElement>(`[data-track="peer:${A}"]`)!.click();
    await waitFor(() => expect(unsentReason()).toContain('You left this chat before it was sent.'));
  }, 20_000);

  it('Approve & send queued behind a send in flight: its window closing and the same grant reopening never revives it', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const sent: string[] = [];
    const host = stubHost({
      spend_request: () => { host.spend.v = openView(null, 'cd35'); return { ...host.spend.v, request_id: null }; },
      message_send: async (args) => {
        sent.push(args!.plaintext as string);
        if (sent.length === 1) await gate;
        return { message_id: `sent-${sent.length}`, recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() };
      },
    });
    host.spend.v = openView(null, 'cd34');
    await openShell();
    type('[data-composer] textarea', 'one');
    await waitFor(() => expect(text('[data-send]')).toMatch(/^Send/));
    submit();
    await waitFor(() => expect(sent).toEqual(['one']));
    host.spend.v = view('locked');
    type('[data-composer] textarea', 'two');
    await waitFor(() => expect(text('[data-send]')).toBe('Approve & send'), { timeout: 8000 });
    submit();
    await waitFor(() => expect(mount.querySelectorAll('[data-sending=""]').length).toBe(2));
    const reads = () => host.used('spend_status').length;
    // The window it was armed for closes on a read, then the same grant cd35 is open again.
    host.spend.v = view('locked');
    let n = reads();
    await waitFor(() => expect(reads()).toBeGreaterThan(n), { timeout: 6000 });
    await vi.advanceTimersByTimeAsync(100);
    host.spend.v = openView(null, 'cd35');
    n = reads();
    await waitFor(() => expect(reads()).toBeGreaterThan(n), { timeout: 6000 });
    await vi.advanceTimersByTimeAsync(100);
    release();
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toEqual(['one']);
    await waitFor(() => expect(unsentReason()).toContain('The approval was cancelled or lapsed before it went through.'));
  }, 30_000);

  /** 'one' goes under cd34 and stays in flight; 'two' is an Approve & send whose own call arms `armed`, handed behind it. */
  async function grantTwoBehindOne(overrides: Record<string, Reply> = {}, armed: () => SpendView = () => openView(null, 'cd35')) {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const sent: string[] = [];
    const host = stubHost({
      spend_request: () => { host.spend.v = armed(); return { ...host.spend.v, request_id: null }; },
      message_send: async (args) => {
        sent.push(args!.plaintext as string);
        if (sent.length === 1) await gate;
        return { message_id: `sent-${sent.length}`, recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() };
      },
      ...overrides,
    });
    host.spend.v = openView(null, 'cd34');
    await openShell();
    type('[data-composer] textarea', 'one');
    await waitFor(() => expect(text('[data-send]')).toMatch(/^Send/));
    submit();
    await waitFor(() => expect(sent).toEqual(['one']));
    host.spend.v = view('locked');
    type('[data-composer] textarea', 'two');
    await waitFor(() => expect(text('[data-send]')).toBe('Approve & send'), { timeout: 8000 });
    submit();
    await waitFor(() => expect(mount.querySelectorAll('[data-sending=""]').length).toBe(2));
    return { host, sent, release };
  }

  it('a queued Approve & send never goes while the budget read is known stale (grant_unknown)', async () => {
    let unknown = false;
    const { host, sent, release } = await grantTwoBehindOne({
      budget_status: () => { if (unknown) throw { code: 'grant_unknown', message: 'The node grant could not be read.' }; throw new Error('no budget here'); },
    });
    unknown = true;
    const reads = host.used('budget_status').length;
    await waitFor(() => expect(host.used('budget_status').length).toBeGreaterThan(reads), { timeout: 6000 });
    await vi.advanceTimersByTimeAsync(100);
    release();
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toEqual(['one']);
    await waitFor(() => expect(unsentReason()).toContain('Spending needs approving again. Press Send to ask.'));
  }, 30_000);

  it('its spending window running out while queued: never sent, even though the view still says open', async () => {
    const { sent, release } = await grantTwoBehindOne({}, () => view('open', { basis: 'node_grant', open_until_ms: Date.now() + 1500, granted_op: 'cd35', armed_by_request: null }));
    await vi.advanceTimersByTimeAsync(2500);
    release();
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toEqual(['one']);
    await waitFor(() => expect(unsentReason()).toContain('The approval was cancelled or lapsed before it went through.'));
  }, 30_000);

  it('every kind: the price moving while it is queued cancels it for good, even if it moves back', async () => {
    const gates: (() => void)[] = [];
    const gate = (i: number) => new Promise<void>((r) => { gates[i] = r; });
    const waits = [gate(0), gate(1), gate(2)];
    let price = 2000;
    const sent: string[] = [];
    const host = stubHost({
      // Already written to: an ordinary price change, not a first contact's
      // refused total (whose queued messages are never dispatched again).
      messages_list: () => [{ id: 'm0', kind: 0, sender: OWN, recipient: A, timestamp: 1_724_999_000_000, plaintext: 'earlier', payment_amount_msat: 2000 }],
      price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: price, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
      spend_request: () => { host.spend.v = openView(null, 'cd35'); return { ...host.spend.v, request_id: null }; },
      message_send: async (args) => {
        sent.push(args!.plaintext as string);
        const n = sent.length;
        if (n <= 3) await waits[n - 1];
        // 'one' and 'mid' are refused for their price (unpaid): each refusal reads the price again.
        if (n <= 2) throw { code: 'price_changed', message: 'Their price changed. Nothing was paid.' };
        return { message_id: `sent-${n}`, recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, sent_at_ms: Date.now() };
      },
    });
    host.spend.v = openView(null, 'cd34');
    await openShell();
    for (const words of ['one', 'mid', 'mid2']) {
      type('[data-composer] textarea', words);
      await waitFor(() => expect(text('[data-send]')).toMatch(/^Send/));
      submit();
      await waitFor(() => expect(mount.querySelectorAll('[data-sending=""]').length).toBe(['one', 'mid', 'mid2'].indexOf(words) + 1));
    }
    host.spend.v = view('locked');
    type('[data-composer] textarea', 'two');
    await waitFor(() => expect(text('[data-send]')).toBe('Approve & send'), { timeout: 8000 });
    submit();
    await waitFor(() => expect(mount.querySelectorAll('[data-sending=""]').length).toBe(4));
    // 'one' is refused: the price is read again at 1 sat while 'two' waits its turn.
    price = 1000;
    gates[0]();
    await waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('1000'));
    // 'mid' is refused too: the price is read again, back at the approved 2 sats, before 'two''s turn.
    price = 2000;
    gates[1]();
    await waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('2000'));
    gates[2]();
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toEqual(['one', 'mid', 'mid2']);
    const reasons = () => [...mount.querySelectorAll('[data-unsent] [data-unsent-reason]')].map((e) => e.textContent ?? '');
    await waitFor(() => expect(reasons().some((r) => r.includes('The amount on Send changed before it was sent.'))).toBe(true));
  }, 30_000);

  it('Approve & send (spending request): a successful Cancel request ends the wait; the window its request later arms never sends it', async () => {
    const host = stubHost({ spend_cancel: () => view('locked') });
    await openShell();
    await pressWaiting(host);
    await waitFor(() => expect($('[data-spend-cancel]')).not.toBeNull(), { timeout: 6000 });
    $<HTMLButtonElement>('[data-spend-cancel]')!.click();
    await waitFor(() => expect(host.used('spend_cancel')).toHaveLength(1));
    await waitFor(() => expect(unsentReason()).toContain('You cancelled the request. Nothing was sent.'));
    // A read that overlapped the cancel shows the window ab12 armed anyway.
    host.spend.v = openView('ab12');
    const reads = host.used('spend_status').length;
    await waitFor(() => expect(host.used('spend_status').length).toBeGreaterThan(reads + 1), { timeout: 8000 });
    expect(host.used('message_send')).toHaveLength(0);
  }, 20_000);

  it('#227: an older host that names no grant offers plain Send (no Approve & send, no waiting bubble)', async () => {
    const legacy = (st: SpendView['state'], extra: Partial<SpendView> = {}) => ({ state: st, basis: null, open_until_ms: null, pending: null, window_ms: WINDOW, ...extra });
    const host = stubHost({
      spend_status: () => legacy('locked'),
      spend_request: () => legacy('pending', { pending: { op_id: 'ab12', expires_at_ms: Date.now() + 900_000, owner_action: 'konsensus grant --op ab12', owner_can_grant: true } }),
    });
    await openShell();
    type('[data-composer] textarea', 'gm Robin');
    await waitFor(() => expect(text('[data-send]')).toBe('Send'));
    submit();
    await waitFor(() => expect(host.used('spend_request')).toHaveLength(1));
    expect($('[data-sending]')).toBeNull();
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('gm Robin');
  });

  it('Approve & send r1 #2: its own approval failing while spending opened another way never sends it', async () => {
    let refuse!: () => void;
    const host = stubHost({ spend_request: () => new Promise((_resolve, reject) => { refuse = () => reject({ code: 'spend_refused', message: 'Refused.' }); }) });
    await openShell();
    type('[data-composer] textarea', 'gm Robin');
    await waitFor(() => expect(text('[data-send]')).toBe('Approve & send'));
    submit();
    await waitFor(() => expect($('[data-sending="waiting"]')).not.toBeNull());
    await waitFor(() => expect(refuse).toBeDefined());
    // Spending opens by some other approval while this request is still out ...
    host.spend.v = openView();
    await waitFor(() => expect($('[data-spend="open"]')).not.toBeNull(), { timeout: 5000 });
    // ... then this approval is refused.
    refuse();
    await waitFor(() => expect(unsentReason()).toBe('Not sent · nothing paid · It was not approved.'));
    await vi.advanceTimersByTimeAsync(300);
    expect(host.used('message_send')).toHaveLength(0);
  }, 15_000);

  it('Approve & send r1 #3: past its 10 minutes the hand-off ends it unsent (fake clock), and nothing is sent', async () => {
    const host = stubHost();
    await openShell();
    await pressWaiting(host);
    vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
    host.spend.v = openView();
    await waitFor(() => expect(unsentReason()).toBe('Not sent · nothing paid · It was not approved within 10 minutes.'), { timeout: 5000 });
    expect(host.used('message_send')).toHaveLength(0);
  }, 15_000);

  it('Approve & send r1 #4: while its bubble waits, the approval copy says it sends when approved', async () => {
    const host = stubHost({
      pairing_status: () => ({ ...paired, remote: true }),
      device_key_status: () => ({ available: true, state: 'none', fingerprint: null, owner_action: null, expires_at_ms: null }),
    });
    await openShell();
    await pressWaiting(host);
    await waitFor(() => expect(text('[data-touch-id-stays-text="spend"]')).toContain('Your message waits in its bubble and sends once this approval goes through.'));
    expect(text('[data-touch-id-stays-text="spend"]')).not.toContain('until you press Send');
  });

  /** What shows without opening anything: closed Details keep only their summary. */
  const visible = (sel: string) => {
    const el = $(sel);
    if (!el) return '';
    const copy = el.cloneNode(true) as Element;
    copy.querySelectorAll('details:not([open])').forEach((d) => [...d.childNodes].forEach((n) => { if (!(n instanceof Element && n.tagName === 'SUMMARY')) n.remove(); }));
    return copy.textContent ?? '';
  };
  const CLI = /konsensus\s|--op\b|--config\b|Terminal|terminal|command|kommando/;

  it.each([
    ['en', 'Details', 'Your box needs one yes from the person who set it up.'],
    ['da', 'Detaljer', 'Din boks skal have ét ja fra den, der har sat den op.'],
  ] as const)('a spend request waits in plain words; the exact line is only under %s, for whoever set up the box', async (lang, details, plain) => {
    const host = stubHost({
      spend_request: () => {
        host.spend.v = view('pending', { pending: { op_id: 'ab12', expires_at_ms: Date.now() + 900_000, owner_action: 'konsensus grant --op ab12', owner_can_grant: true } });
        return { ...host.spend.v, request_id: 'ab12' };
      },
    });
    await openShell();
    setLanguagePref(lang);
    type('[data-composer] textarea', 'gm Robin');
    submit();
    await waitFor(() => expect($('[data-approval="pending"]')).not.toBeNull());
    const shown = visible('[data-approval="pending"]');
    expect(shown).toContain(plain);
    expect(shown).not.toMatch(CLI);
    expect(shown).not.toContain('ab12');
    const operator = $<HTMLDetailsElement>('[data-approval-operator]')!;
    expect(operator.open).toBe(false);
    expect(operator.querySelector('summary')!.textContent).toBe(details);
    expect(operator.querySelector('[data-owner-action]')!.textContent).toBe('konsensus grant --op ab12');
    // No copy button, tooltip or label carries the line outside it.
    const outside = [...mount.querySelectorAll('[data-approval="pending"] *')].filter((el) => !operator.contains(el));
    for (const el of outside) {
      for (const attr of ['title', 'aria-label', 'data-copy']) expect(el.getAttribute(attr) ?? '', attr).not.toMatch(CLI);
    }
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('a node that cannot grant says so plainly; its own words stay under Details', async () => {
    stubHost({
      spend_status: () => view('unavailable', { pending: { op_id: 'ab12', expires_at_ms: Date.now() + 900_000, owner_action: 'konsensus grant --op ab12 is unavailable in this deployment', owner_can_grant: false } }),
    });
    await openShell();
    await waitFor(() => expect($('[data-approval="unavailable"]')).not.toBeNull());
    expect(visible('[data-approval="unavailable"]')).not.toMatch(CLI);
    expect($('[data-approval="unavailable"] [data-owner-action]')!.closest('details')?.open).toBe(false);
  });

  it('asks the owner once (Approve & send), then sends that message once the grant lands, and shows the receipt and delivery', async () => {
    const host = stubHost();
    await openShell();
    type('[data-composer] textarea', 'gm Robin');

    // Locked: the button is the approval, and this press also sends the message once it is approved.
    await waitFor(() => expect(text('[data-send]')).toBe('Approve & send'));
    submit();
    await waitFor(() => expect(text('[data-owner-action]')).toBe('konsensus grant --op ab12'));
    expect(text('[data-approval="pending"]')).toContain('This app cannot approve it for you');
    // Someone who has never used a terminal: where it happens, the steps, and who to ask.
    expect(text('[data-approval="pending"]')).toContain('It can only be done on the computer the box runs on');
    expect(mount.querySelectorAll('[data-approval-steps] li')).toHaveLength(3);
    expect(text('[data-approval-steps]')).toContain('open Terminal');
    expect(text('[data-approval-who]')).toContain('Ask the person who set it up');
    // The copy button copies exactly the line the steps say to paste.
    let copied = '';
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => { copied = t; } } });
    const copy = $<HTMLButtonElement>('[data-approval-steps] [data-wallet-copy]');
    expect(copy).not.toBeNull();
    expect(copy!.textContent).toContain('Copy the line');
    copy!.click();
    await waitFor(() => expect(copied).toBe('konsensus grant --op ab12'));
    await waitFor(() => expect(text('[data-approval-steps] [data-wallet-copy]')).toMatch(/^Copied/));
    expect($('[data-approval="pending"]')).not.toBeNull();
    expect(host.used('message_send')).toHaveLength(0);
    // The words wait in their bubble; the box is free.
    expect(text('[data-sending="waiting"] .bubble')).toBe('gm Robin');
    expect(text('[data-sending="waiting"] [data-sending-cap]')).toContain('Sends when approved');
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('');

    // The owner grants at their terminal; the next status poll opens the window, and it sends once (no second press).
    host.spend.v = openView();
    await waitFor(() => expect($('[data-spend="open"]')).not.toBeNull(), { timeout: 5000 });
    expect(text('[data-spend="open"]')).toContain('ten minutes per approval');

    await waitFor(() => expect(host.used('message_send')).toHaveLength(1));
    expect(host.used('message_send')[0].args).toEqual({ recipient: A, is_room: false, plaintext: 'gm Robin', max_msat: 2000, max_recipient_msat: null, first_contact_msat: null });
    // The cost is not printed under the message; one tap shows it.
    expect($('[data-message="sent-1"] .stamp .money-text')).toBeNull();
    await waitFor(() => expect($('[data-message="sent-1"] .sats-meta')?.getAttribute('title')).toBe('paid 2 sats · network fee amount unknown'));
    $<HTMLButtonElement>('[data-message="sent-1"] .sats-meta')!.click();
    await waitFor(() => expect(text('[data-message="sent-1"] .stamp .money-text')).toBe('paid 2 sats · network fee amount unknown'));
    expect(text('[data-message="sent-1"] .stamp')).not.toContain('ceiling');
    expect(text('[data-message="sent-1"] [data-delivery]').trim()).toBe('Sent');
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('');

    host.emitLive({ type: 'delivery', message_id: 'sent-1', status: 'delivered', reason: null });
    await waitFor(() => expect($('[data-message="sent-1"] [data-delivery]')?.getAttribute('data-delivery')).toBe('delivered'));

    // Lock now closes it again.
    $<HTMLButtonElement>('[data-spend-lock]')!.click();
    await waitFor(() => expect(text('[data-send]')).toBe('Send'));
  }, 10_000);

  // Paid, then refused by their box: one plain line that says the money is gone and not to send
  // it again. The box's own text sits behind Details, never in the line.
  it.each([
    ['en', 'Rejected', 'Paid, but Robin did not accept it. The money does not come back. Do not send it again.'],
    ['da', 'Afvist', 'Betalt, men Robin tog ikke imod den. Pengene kommer ikke tilbage. Send den ikke igen.'],
  ] as const)('%s: a paid message refused live says so in one line; their text is behind Details', async (locale, word, line) => {
    setLanguagePref(locale);
    const host = stubHost();
    host.spend.v = openView();
    await openShell();
    type('[data-composer] textarea', 'hello');
    await waitFor(() => expect($('[data-spend="open"]')).not.toBeNull());
    submit();
    await waitFor(() => expect($('[data-message="sent-1"]')).not.toBeNull());
    const reason = 'insufficient payment: required 3000 msat, got 2000 msat';
    host.emitLive({ type: 'delivery', message_id: 'sent-1', status: 'rejected', reason });
    await waitFor(() => expect(text('[data-message="sent-1"] [data-paid-refused]')).toBe(line));
    expect(text('[data-message="sent-1"] [data-delivery]')).toBe(word);
    expect($('[data-message="sent-1"] [data-delivery]')!.getAttribute('title')).toBe(word);
    const details = $<HTMLDetailsElement>('[data-message="sent-1"] [data-refused-detail]')!;
    expect(details.open).toBe(false);
    expect(details.querySelector('p')!.textContent).toBe(reason);
    expect(text('[data-message="sent-1"]').replace(details.textContent!, '')).not.toContain('insufficient');
  });

  it('a refusal the poll reads (their box’s failed_paid state) says paid even with no receipt amount', async () => {
    const OP = '3f2b8c1e-5a6d-4e7f-9a0b-1c2d3e4f5a6b';
    const host = stubHost({
      message_send: (args) => ({ message_id: 'sent-1', recipient: args!.recipient, is_room: false, delivered: true, state: 'sent', operation_id: OP, amount_msat: 0, sent_at_ms: Date.now() }),
      message_delivery: () => ({ type: 'delivery', message_id: 'sent-1', status: 'rejected', reason: null }),
    });
    host.spend.v = openView();
    await openShell();
    type('[data-composer] textarea', 'hello');
    await waitFor(() => expect($('[data-spend="open"]')).not.toBeNull());
    submit();
    await waitFor(() => expect(text('[data-message="sent-1"] [data-paid-refused]')).toBe('Paid, but Robin did not accept it. The money does not come back. Do not send it again.'), { timeout: 3000 });
    expect(host.used('message_delivery').length).toBeGreaterThan(0);
  });

  it('a message from history whose payment the box recorded says paid when refused, as its cost does', async () => {
    const host = stubHost({
      messages_list: (args) => (args!.peer === A ? [{ id: 'old-2', kind: 0, sender: OWN, recipient: A, timestamp: Date.now() - 60_000, plaintext: 'earlier', payment_amount_msat: 2000 }] : []),
    });
    await openShell();
    await waitFor(() => expect($('[data-message="old-2"]')).not.toBeNull());
    // The bubble already counts this payment (its cost toggle).
    expect($('[data-message="old-2"] [data-message-cost]')).not.toBeNull();
    host.emitLive({ type: 'delivery', message_id: 'old-2', status: 'rejected', reason: 'not accepted here' });
    await waitFor(() => expect(text('[data-message="old-2"] [data-delivery]')).toBe('Rejected'));
    await waitFor(() => expect(text('[data-message="old-2"] [data-paid-refused]')).toBe('Paid, but Robin did not accept it. The money does not come back. Do not send it again.'));
  });

  it('a refusal with no proof of payment says only "Rejected", never "Paid"; their text is behind Details', async () => {
    const host = stubHost({
      messages_list: (args) => (args!.peer === A ? [{ id: 'old-1', kind: 0, sender: OWN, recipient: A, timestamp: Date.now() - 60_000, plaintext: 'earlier', payment_amount_msat: null }] : []),
    });
    await openShell();
    await waitFor(() => expect($('[data-message="old-1"]')).not.toBeNull());
    host.emitLive({ type: 'delivery', message_id: 'old-1', status: 'rejected', reason: 'not accepted here' });
    await waitFor(() => expect(text('[data-message="old-1"] [data-delivery]')).toBe('Rejected'));
    expect($('[data-message="old-1"] [data-paid-refused]')).toBeNull();
    expect(text('[data-message="old-1"]')).not.toMatch(/Paid/);
    expect(text('[data-message="old-1"] [data-refused-detail] p')).toBe('not accepted here');
  });

  it('the avatar menu shows the spendable figure, and none while sends are held', async () => {
    const host = stubHost({
      message_send: () => { throw { code: 'spend_unknown', message: 'Outcome unknown; do not retry.' }; },
      spend_reconcile: () => 'Previous action settled. Nothing was dispatched again.',
      payments_overview: () => ({ balance_msat: 1_000_000_000, lightning_outbound_msat: 500_000, channels: [], lightning_spendable_sats: 4210 }),
    });
    host.spend.v = openView();
    await openShell();
    $<HTMLButtonElement>('[data-profile]')!.click();
    await waitFor(() => expect(text('[data-avatar-balance]')).toBe('4,210 sats'));
    $<HTMLButtonElement>('[data-profile]')!.click();
    type('[data-composer] textarea', 'hi');
    submit();
    await waitFor(() => expect($('[data-artifact="failed"]')).not.toBeNull());
    if (!$('[data-avatar-menu]')) $<HTMLButtonElement>('[data-profile]')!.click();
    await waitFor(() => expect($('[data-open-wallet]')).not.toBeNull());
    expect($('[data-avatar-balance]')).toBeNull();
    $<HTMLButtonElement>('[data-open-wallet]')!.click();
    await waitFor(() => expect($('[data-wallet-spend-held]')).not.toBeNull());
    $<HTMLButtonElement>('[data-wallet-page] [data-spend-reconcile]')!.click();
    await waitFor(() => expect($('[data-wallet-spend-now]')?.getAttribute('data-wallet-spend-now')).toBe('4210'));
  });

  it('an expired approval re-prompts, records no failure, and keeps the draft', async () => {
    const host = stubHost({
      message_send: () => {
        throw { code: 'spend_expired', message: 'Your spending approval has expired. Approve again to send.' };
      },
    });
    host.spend.v = openView();
    await openShell();
    type('[data-composer] textarea', 'still there?');
    await waitFor(() => expect($('[data-spend="open"]')).not.toBeNull());
    host.spend.v = view('expired');
    submit();
    await waitFor(() => expect($('[data-spend="expired"]')).not.toBeNull());
    expect(text('[data-spend="expired"]')).toContain('Approve again');
    expect($('[data-artifact="failed"]')).toBeNull();
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('still there?');
  });

  it('keeps a node failure in the track as a record', async () => {
    stubHost({
      message_send: () => {
        throw { code: 'node', message: '/messages/compose failed (502): failed to pay recipient invoice: no route' };
      },
    }).spend.v = openView();
    await openShell();
    type('[data-composer] textarea', 'hi');
    await waitFor(() => expect($('[data-spend="open"]')).not.toBeNull());
    submit();
    await waitFor(() => expect(text('[data-artifact="failed"]')).toContain('no route'));
    // A node failure is not proven unpaid: the heading may not say "not sent".
    expect(text('[data-artifact="failed"]')).toContain('Not sure this message was sent');
  });

  it.each([
    ['en', 'Your node could not finish this. Check that your node is running, then look at the result before you try again.'],
    ['da', 'Din node kunne ikke gøre det færdigt. Tjek at din node kører, og se resultatet, før du prøver igen.'],
  ] as const)('a failed send shows plain %s copy, with the raw host text only under Details', async (locale, summary) => {
    stubHost({ message_send: () => { throw new Error('unexpected message_send'); } }).spend.v = openView();
    setLanguagePref(locale);
    await openShell();
    type('[data-composer] textarea', 'hi');
    submit();
    await waitFor(() => expect($('[data-artifact="failed"] [data-failed-reason]')).not.toBeNull());
    const reason = $('[data-artifact="failed"] [data-failed-reason]')!;
    expect(reason.querySelector('[data-soft-summary]')!.textContent).toBe(summary);
    // Nothing outside the closed Details names the raw host text.
    const details = reason.querySelector<HTMLDetailsElement>('details[data-soft-detail]')!;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain('unexpected message_send');
    const visible = $('[data-artifact="failed"]')!.cloneNode(true) as HTMLElement;
    visible.querySelector('details')!.remove();
    expect(visible.textContent).not.toContain('message_send');
  });

  it('a failed send whose reason names money keeps the whole reason visible', async () => {
    stubHost({ message_send: () => { throw { code: 'failed_paid', message: 'Paid 2 sats; their node refused it.' }; } }).spend.v = openView();
    await openShell();
    type('[data-composer] textarea', 'hi');
    submit();
    await waitFor(() => expect($('[data-artifact="failed"] [data-failed-reason]')).not.toBeNull());
    expect(text('[data-artifact="failed"] [data-failed-reason] [data-soft-summary]')).toBe('Paid 2 sats; their node refused it.');
    expect($('[data-artifact="failed"] [data-soft-detail]')).toBeNull();
  });

  it('keeps first-contact admission inside the displayed ceiling', async () => {
    stubHost();
    await openShell();
    expect(text('[data-cost]')).toContain('First-contact admission must fit this ceiling');
    expect(text('[data-send-price]')).toBe('');
    type('[data-composer] textarea', 'hello');
    expect(text('[data-send-price]')).toBe('up to 2 sats · includes max routing fee');
  });

  it('labels ambiguous sends unknown and reconciles without sending again', async () => {
    const host = stubHost({
      message_send: () => { throw { code: 'spend_unknown', message: 'Outcome unknown; do not retry.' }; },
      spend_reconcile: () => 'Previous action settled. Nothing was dispatched again.',
    });
    host.spend.v = openView();
    await openShell();
    type('[data-composer] textarea', 'hi');
    submit();
    await waitFor(() => expect(text('[data-artifact="failed"]')).toContain('Not sure this message was sent'));
    expect(text('[data-artifact="failed"]')).not.toContain('not sent');
    $<HTMLButtonElement>('[data-spend-reconcile]')!.click();
    await waitFor(() => expect(text('[data-reconciliation]')).toContain('Previous action settled'));
    expect(host.used('message_send')).toHaveLength(1);
    expect(host.used('spend_reconcile')).toHaveLength(1);
  });

  // The heading follows what is known about the money (paymentOutcome's sets).
  it.each([
    ['a node failure', { code: 'node', message: 'failed to pay recipient invoice: no route' }],
    ['a code the app does not know', { code: 'zz_brand_new', message: 'Something new happened.' }],
    ['a send held by an earlier pending record (host no_pending_spend)', { code: 'spend_unknown', message: 'Check the pending result before starting another action.' }],
    ['a transport loss', { code: 'remote_unreachable', message: 'The remote node could not be reached.' }],
  ] as const)('%s: "Not sure this message was sent", the words kept, the check on the card, no resend', async (_n, error) => {
    const host = stubHost({
      message_send: () => { throw error; },
      spend_reconcile: () => 'Previous action settled. Nothing was dispatched again.',
    });
    host.spend.v = openView();
    await openShell();
    type('[data-composer] textarea', 'my words');
    submit();
    await waitFor(() => expect($('[data-artifact="failed"]')).not.toBeNull());
    const card = $('[data-artifact="failed"]')!;
    expect(card.querySelector('.kind')!.textContent).toBe('Not sure this message was sent');
    expect(card.querySelector('[data-failed-text]')!.textContent).toBe('my words');
    expect(card.querySelector('[data-failed-check]')!.textContent).toBe('Check the pending result before sending it again.');
    const check = card.querySelector<HTMLButtonElement>('[data-spend-reconcile]')!;
    expect(check.textContent!.trim()).toBe('Check pending result');
    expect([...card.querySelectorAll('button')].map((b) => b.textContent!.trim())).toEqual(['Check pending result']);
    expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
    check.click();
    await waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1));
    expect(host.used('message_send')).toHaveLength(1);
  });

  it('a refusal proven to pay nothing: the words go back in the box, and no card says "not sure"', async () => {
    stubHost({ message_send: () => { throw { code: 'room_unreachable', message: 'Nothing was dispatched.' }; } }).spend.v = openView();
    await openShell();
    type('[data-composer] textarea', 'hi');
    submit();
    await waitFor(() => expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('hi'));
    // A proven refusal may keep a record card: it says "not sent" and carries no check.
    const card = $('[data-artifact="failed"]');
    if (card) {
      expect(card.querySelector('.kind')!.textContent).toBe('Message not sent');
      expect(card.querySelector('[data-spend-reconcile]')).toBeNull();
    }
    expect(document.body.textContent).not.toContain('Not sure this message was sent');
  });

  it('in Danish', async () => {
    setLanguagePref('da');
    stubHost({ message_send: () => { throw { code: 'node', message: 'x' }; } }).spend.v = openView();
    await openShell();
    type('[data-composer] textarea', 'hej');
    submit();
    await waitFor(() => expect($('[data-artifact="failed"]')).not.toBeNull());
    expect($('[data-artifact="failed"] .kind')!.textContent).toBe('Ikke sikkert, at beskeden blev sendt');
    expect($('[data-artifact="failed"] [data-failed-check]')!.textContent).toBe('Tjek det ventende resultat, før du sender den igen.');
  });

  it('da: the held spend line names this app', async () => {
    setLanguagePref('da');
    stubHost({
      message_send: () => { throw { code: 'spend_unknown', message: 'Outcome unknown; do not retry.' }; },
      payments_overview: () => ({ balance_msat: 1_000_000, lightning_outbound_msat: 500_000, channels: [], lightning_spendable_sats: 4210 }),
    }).spend.v = openView();
    await openShell();
    type('[data-composer] textarea', 'hej');
    submit();
    await waitFor(() => expect($('[data-artifact="failed"]')).not.toBeNull());
    $<HTMLButtonElement>('[data-profile]')!.click();
    await waitFor(() => expect($('[data-open-wallet]')).not.toBeNull());
    $<HTMLButtonElement>('[data-open-wallet]')!.click();
    await waitFor(() => expect(text('[data-wallet-spend-held]')).toBe('Der kan ikke bruges noget fra denne app, før resultatet af den sidste betaling kendes.'));
    expect($('[data-wallet-spend-now]')).toBeNull();
  });

  it('an unknown send holds the wallet’s spend line until a check knows the result', async () => {
    const host = stubHost({
      message_send: () => { throw { code: 'spend_unknown', message: 'Outcome unknown; do not retry.' }; },
      spend_reconcile: () => 'Previous action settled. Nothing was dispatched again.',
      payments_overview: () => ({ balance_msat: 1_000_000, lightning_outbound_msat: 500_000, channels: [], lightning_spendable_sats: 4210 }),
    });
    host.spend.v = openView();
    await openShell();
    type('[data-composer] textarea', 'hi');
    submit();
    await waitFor(() => expect($('[data-artifact="failed"]')).not.toBeNull());
    $<HTMLButtonElement>('[data-profile]')!.click();
    await waitFor(() => expect($('[data-open-wallet]')).not.toBeNull());
    $<HTMLButtonElement>('[data-open-wallet]')!.click();
    await waitFor(() => expect($('[data-wallet-spend-held]')).not.toBeNull());
    expect(text('[data-wallet-spend-held]')).toBe('Nothing can be spent from this app until the last payment’s result is known.');
    expect($('[data-wallet-spend-now]')).toBeNull();
    $<HTMLButtonElement>('[data-wallet-page] [data-spend-reconcile]')!.click();
    await waitFor(() => expect($('[data-wallet-spend-now]')?.getAttribute('data-wallet-spend-now')).toBe('4210'));
    expect($('[data-wallet-spend-held]')).toBeNull();
    expect(host.used('message_send')).toHaveLength(1);
  });

  it('says plainly when the check finds no payment waiting', async () => {
    const host = stubHost({
      message_send: () => { throw { code: 'spend_unknown', message: 'Outcome unknown; do not retry.' }; },
      spend_reconcile: () => 'No pending spend.',
    });
    host.spend.v = openView();
    await openShell();
    type('[data-composer] textarea', 'hi');
    submit();
    await waitFor(() => expect($('[data-spend-reconcile]')).not.toBeNull());
    $<HTMLButtonElement>('[data-spend-reconcile]')!.click();
    await waitFor(() => expect(text('[data-reconciliation]')).toMatch(/^No payment is waiting\./));
    expect(text('[data-reconciliation]')).not.toContain('No pending spend');
  });

  // Exactly-once slice 3: the node's operation state, on the message card.
  it('tells accepted apart from sent and queued on the message card', async () => {
    const OP = '6f1c2a4e-9b3d-4c5e-8f70-112233445566';
    const replies = [
      { state: 'acked', accepted: true, delivered: true, want: ['accepted', ''] },
      { state: 'sent', accepted: false, delivered: true, want: ['sent', 'Sent'] },
      { state: 'paid', accepted: false, delivered: false, want: ['queued', 'Waiting for the recipient'] },
    ];
    let n = 0;
    const host = stubHost({
      message_send: (args) => {
        const r = replies[n];
        n += 1;
        return { message_id: `op-${n}`, recipient: args!.recipient, is_room: false, delivered: r.delivered, amount_msat: 2000, sent_at_ms: Date.now(), operation_id: OP, state: r.state, accepted: r.accepted };
      },
    });
    host.spend.v = openView();
    await openShell();
    for (const [i, r] of replies.entries()) {
      type('[data-composer] textarea', `hello ${i}`);
      // A send the node took makes the contact's price known: no longer an estimate.
      await waitFor(() => expect($('[data-spend="open"]')).not.toBeNull());
      submit();
      await waitFor(() => expect($(`[data-message="op-${i + 1}"] [data-delivery]`)).not.toBeNull());
      expect($(`[data-message="op-${i + 1}"] [data-delivery]`)!.getAttribute('data-delivery')).toBe(r.want[0]);
      expect(text(`[data-message="op-${i + 1}"] [data-delivery]`)).toBe(r.want[1]);
    }
    expect(host.used('message_send')).toHaveLength(3);
  });

  it('names an unresolved payment on its card and never sends it again', async () => {
    const host = stubHost({
      message_send: () => { throw { code: 'payment_unknown', message: 'Payment unknown: your node has not resolved whether this message\'s payment went through. It will not pay for it again, and the app will not resend it. Check the pending result later.', pending_id: 'p1' }; },
      spend_reconcile: () => { throw { code: 'payment_unknown', message: 'Payment unknown: still unresolved.', pending_id: 'p1' }; },
    });
    host.spend.v = openView();
    await openShell();
    type('[data-composer] textarea', 'hi');
    submit();
    await waitFor(() => expect($('[data-artifact="failed"][data-code="payment_unknown"]')).not.toBeNull());
    const card = text('[data-artifact="failed"]');
    // What is known and what the app will not do. No promise of a check by itself, and no button
    // named in the label: the bar that holds it is not always drawn.
    expect($('[data-artifact="failed"] .kind')!.textContent).toBe('Not sure this message was sent');
    expect(card).not.toContain('not sent');
    expect(card).not.toContain('Message not sent');
    $<HTMLButtonElement>('[data-spend-reconcile]')!.click();
    await waitFor(() => expect(text('[data-reconciliation]')).toContain('Payment unknown'));
    expect(host.used('message_send')).toHaveLength(1);
  });

  it('says a capped re-admission refusal as it is: their door, not their price, and keeps the draft', async () => {
    const message = 'Not sent - nothing was paid. This contact asks your node to pay their admission again (every reconnect or node restart starts unpaid), and your node cannot pay that under the app\'s all-in cap yet. The app will not retry; sending the same message again reuses its operation, so it can never be paid twice.';
    const host = stubHost({ message_send: () => { throw { code: 'readmission_capped', message }; } });
    host.spend.v = openView();
    await openShell();
    type('[data-composer] textarea', 'after the restart');
    submit();
    await waitFor(() => expect($('[data-door="out-refused"][data-code="readmission_capped"]')).not.toBeNull());
    const card = text('[data-door="out-refused"]');
    expect(card).toContain('Not sent · they ask for admission again');
    expect(card).toContain('Not sent - nothing was paid.');
    expect(card).not.toContain('their price is above your cap');
    expect(card).not.toContain('Reopen the track');
    expect($('[data-artifact="failed"]'), 'the door card is the record, not a failure row').toBeNull();
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('after the restart');
    expect(host.used('message_send')).toHaveLength(1);
  });

  it('shows a quoted re-admission inline, in the all-in cost, and sends once more at that price', async () => {
    // Real-window step 10: one Send after a node restart only gets the quote;
    // the draft must stay, and a second Send at the quoted all-in must deliver.
    // The harness used to break after the first "Send" label and leave it unsent.
    const admission = { admission_msat: 1000, message_msat: 2000, max_routing_fee_msat: 10_000, total_msat: 13_000, quoted: true };
    let n = 0;
    const host = stubHost({
      message_send: (args) => {
        if (n++ === 0) throw { code: 'readmission_quoted', message: 'Not sent - nothing was paid. This contact asks for admission again.', admission };
        return { message_id: 'sent-1', recipient: args!.recipient, is_room: false, delivered: true, amount_msat: 2000, readmission_msat: 1000,
          max_routing_fee_msat: 0, total_msat: 3000, sent_at_ms: Date.now() };
      },
    });
    host.spend.v = openView();
    await openShell();
    type('[data-composer] textarea', 'after the restart');
    submit();
    await waitFor(() => expect($('[data-readmission-quote]')).not.toBeNull());
    expect(text('[data-readmission-quote]')).toContain('Robin asks for admission again, 1 sat. Nothing was paid.');
    expect(text('[data-readmission-quote]')).toContain('13 sats in all');
    expect($('[data-cost-msat]')!.getAttribute('data-cost-msat')).toBe('13000');
    expect(text('[data-cost]')).toContain('Robin asks for admission again: 1 sat, then 2 sats for this message');
    expect($('[data-artifact="failed"]'), 'an ask, not a failure').toBeNull();
    expect($('[data-door="out-refused"]')).toBeNull();
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value, 'the draft stays').toBe('after the restart');
    expect(text('[data-send]').trim().startsWith('Send'), 'Send stays ready for the quoted retry').toBe(true);
    submit();
    await waitFor(() => expect(host.used('message_send')).toHaveLength(2));
    expect(host.used('message_send')[1].args!.max_msat, 'the quoted all-in total').toBe(13_000);
    // Quiet chat: no amount under the sent bubble until the sender opens its cost.
    await waitFor(() => expect($('[data-message-cost]')).not.toBeNull());
    expect($('[data-readmission-paid]'), 'no admission amount printed under a sent bubble').toBeNull();
    $<HTMLButtonElement>('[data-message-cost]')!.click();
    await waitFor(() => expect($('[data-readmission-paid]')).not.toBeNull());
    expect(text('[data-readmission-paid]')).toContain('incl. admission again 1 sat');
    $<HTMLButtonElement>('[data-message-cost]')!.click();
    await waitFor(() => expect($('[data-readmission-paid]')).toBeNull());
    expect($('[data-readmission-quote]')).toBeNull();
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value, 'draft clears only after the paid send').toBe('');
  });

  it('keeps the draft and says so when Send is pressed before the message price is known', async () => {
    const host = stubHost({
      price_quote: () => new Promise(() => { /* never settles */ }),
    });
    host.spend.v = openView();
    await openShell({ waitCost: false });
    type('[data-composer] textarea', 'too soon');
    await waitFor(() => expect($('[data-send]')!.hasAttribute('disabled')).toBe(true));
    // Disabled Send cannot click; a form submit still must not clear the draft.
    const form = $('[data-composer]') as HTMLFormElement;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitFor(() => expect($('[data-composer-note]')).not.toBeNull());
    expect(text('[data-send-price]')).toContain('price loading');
    expect($<HTMLTextAreaElement>('[data-composer] textarea')!.value).toBe('too soon');
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('labels a paid, refused-for-good send and a changed-text retry refusal', async () => {
    const codes = [
      { code: 'failed_paid', message: 'Paid, and the recipient\'s node refused this message for good. The payment is not refundable. Do not send it again.', label: 'Paid · refused by their box' },
      { code: 'operation_mismatch', message: 'Your node refused this retry: its text differs from the message it retries. Nothing was paid.', label: 'Message not sent' },
    ];
    let n = 0;
    const host = stubHost({ message_send: () => { throw codes[n++]; } });
    host.spend.v = openView();
    await openShell();
    for (const c of codes) {
      type('[data-composer] textarea', `try ${c.code}`);
      await waitFor(() => expect($('[data-spend="open"]')).not.toBeNull());
      submit();
      await waitFor(() => expect($(`[data-artifact="failed"][data-code="${c.code}"]`)).not.toBeNull());
      expect(text(`[data-artifact="failed"][data-code="${c.code}"]`)).toContain(c.label);
    }
    expect(host.used('message_send')).toHaveLength(2);
  });

  it('sends to a room at the summed member price', async () => {
    const host = stubHost();
    host.spend.v = openView();
    await openShell();
    $<HTMLButtonElement>(`[data-track="room:${ROOM}"]`)!.click();
    await waitFor(() => expect(text('[data-cost]')).toContain('1 member, each paid their own price'));
    expect($('[data-composer-mode]')).toBeNull();
    type('[data-composer] textarea', 'room hello');
    await waitFor(() => expect($('[data-spend="open"]')).not.toBeNull());
    submit();
    await waitFor(() => expect(host.used('message_send')[0]?.args).toEqual({ recipient: ROOM, is_room: true, plaintext: 'room hello', max_msat: 2000, max_recipient_msat: { [A]: 2000 }, first_contact_msat: null }));
  });

  it('pays an invoice only after showing what it asks for', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android');
    let incoming: string | null = null;
    const host = stubHost({ pairing_link_take: () => { const link = incoming; incoming = null; return link; } });
    host.spend.v = openView();
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
    type('[data-pay-invoice]', 'not an invoice');
    await waitFor(() => expect(text('[data-composer-note]')).toContain('not a Lightning invoice'));
    expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
    type('[data-pay-invoice]', 'lntb10n1abc');
    await waitFor(() => expect(text('[data-send]')).toBe('Pay · 6 sats'));
    expect(text('[data-composer]')).toContain('up to 5 sats network fee');
    expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('6000');
    submit();
    await waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    expect(host.used('payment_pay')).toHaveLength(0);
    expect(text('[data-review-amount]')).toBe('1 sat');
    expect(text('[data-review-fee]')).toBe('up to 5 sats');
    expect(text('[data-review-total]')).toBe('6 sats');
    const review = $('[data-pay-review]');
    incoming = 'bitsov://pair/hostile';
    await waitFor(() => expect($('[data-pairing-link-banner]')).not.toBeNull(), { timeout: 2000 });
    expect($<HTMLButtonElement>('[data-review-pairing]')!.disabled).toBe(true);
    expect($('[data-pay-review]')).toBe(review);
    expect($('[data-pairing-link-screen]')).toBeNull();
    await confirmPay();
    await waitFor(() => expect(host.used('payment_pay')[0]?.args).toEqual({ bolt11: 'lntb10n1abc', amount_msat: 1000, max_msat: 6000 }));
    await waitFor(() => expect($('[data-artifact="payment"]')?.getAttribute('data-status')).toBe('settled'));
  });

  it.each([
    ['node', 'en', 'Not sure this payment was sent'],
    ['zz_brand_new', 'en', 'Not sure this payment was sent'],
    ['node', 'da', 'Ikke sikkert, at betalingen blev sendt'],
  ] as const)('a payment that fails with %s (%s) is not headed "not sent", and is paid once', async (code, locale, heading) => {
    setLanguagePref(locale);
    const host = stubHost({ payment_pay: () => { throw { code, message: 'x' }; } });
    host.spend.v = openView();
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
    type('[data-pay-invoice]', 'lntb10n1abc');
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    submit();
    await waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    await confirmPay();
    await waitFor(() => expect($('[data-artifact="failed"]')).not.toBeNull());
    expect($('[data-artifact="failed"] .kind')!.textContent).toBe(heading);
    expect(host.used('payment_pay')).toHaveLength(1);
  });

  // An open payment result holds Pay, as it holds messages and files: a second press never reaches the host.
  const HOLD = { en: 'The last payment’s result is not known yet. Check pending result before you pay again.', da: 'Resultatet af den sidste betaling kendes ikke endnu. Tjek det ventende resultat, før du betaler igen.' } as const;
  const payOnce = async (invoice = 'lntb10n1abc') => {
    type('[data-pay-invoice]', invoice);
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    submit();
    await waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
    await confirmPay();
  };
  it.each([
    ['en', { code: 'node', message: 'x' }],
    ['en', { code: 'zz_brand_new', message: 'x' }],
    ['da', { code: 'node', message: 'x' }],
  ] as const)('%s: an unknown payment (%j) holds Pay; a second press pays nothing and makes no second card', async (locale, error) => {
    setLanguagePref(locale);
    const host = stubHost({ payment_pay: () => { throw error; } });
    host.spend.v = openView();
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
    await payOnce();
    await waitFor(() => expect($('[data-artifact="failed"]')).not.toBeNull());
    // The way out is on the payment card itself.
    expect($('[data-artifact="failed"] [data-spend-reconcile]')).not.toBeNull();
    // And the card says not to pay again, in the reader's language.
    expect(text('[data-artifact="failed"] [data-pay-unknown]')).toContain(locale === 'da' ? 'Betal ikke igen' : 'Don’t pay again');
    type('[data-pay-invoice]', 'lntb10n1second');
    await waitFor(() => expect(text('[data-send-disabled-reason]')).toBe(HOLD[locale]));
    expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
    submit();
    // The form's own submit (Enter in the field) skips the disabled button: the hold still stops it.
    $<HTMLFormElement>('[data-composer] form, form[data-composer]')?.requestSubmit();
    await waitFor(() => true);
    expect($('[data-pay-review]')).toBeNull();
    expect(host.used('payment_pay')).toHaveLength(1);
    expect(document.querySelectorAll('[data-artifact="failed"]')).toHaveLength(1);
  });

  it.each(['en', 'da'] as const)('%s: during the hold, Enter in Pay’s field does nothing and the form’s own submit says why; nothing paid, no second card', async (locale) => {
    setLanguagePref(locale);
    const host = stubHost({ payment_pay: () => { throw { code: 'node', message: 'x' }; } });
    host.spend.v = openView();
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
    await payOnce();
    await waitFor(() => expect($('[data-artifact="failed"]')).not.toBeNull());
    type('[data-pay-invoice]', 'lntb10n1second');
    await waitFor(() => expect(text('[data-send-disabled-reason]')).toBe(HOLD[locale]));
    const field = $<HTMLInputElement>('[data-pay-invoice]')!;
    // Enter in a field of the form is never a press of Send: the browser's submit from it does nothing.
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    $<HTMLFormElement>('form[data-composer]')!.requestSubmit();
    await waitFor(() => true);
    expect($('[data-pay-review]')).toBeNull();
    expect(text('[data-send-disabled-reason]')).toBe(HOLD[locale]);
    field.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
    // The form's own submit otherwise: the hold says why.
    $<HTMLFormElement>('form[data-composer]')!.requestSubmit();
    await waitFor(() => expect(text('[data-composer-note]')).toBe(HOLD[locale]));
    expect($('[data-pay-review]')).toBeNull();
    expect($('[data-pay-confirm]')).toBeNull();
    expect(host.used('payment_pay')).toHaveLength(1);
    expect(document.querySelectorAll('[data-artifact="failed"]')).toHaveLength(1);
  });

  it('a payment still in flight (a pending receipt) holds Pay the same way', async () => {
    const host = stubHost({ payment_pay: (args) => ({ method: 'invoice', amount_msat: args!.amount_msat, status: 'pending', paid_at_ms: Date.now() }) });
    host.spend.v = openView();
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
    await payOnce();
    await waitFor(() => expect(host.used('payment_pay')).toHaveLength(1));
    type('[data-pay-invoice]', 'lntb10n1second');
    await waitFor(() => expect(text('[data-send-disabled-reason]')).toBe(HOLD.en));
    expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
  });

  it.each([
    ['a refusal proven to pay nothing', () => { throw { code: 'spend_refused', message: 'Nothing was paid.' }; }],
    ['a settled payment', (args?: Record<string, unknown>) => ({ method: 'invoice', amount_msat: args!.amount_msat, status: 'settled', paid_at_ms: Date.now() })],
    ['a payment the node failed', (args?: Record<string, unknown>) => ({ method: 'invoice', amount_msat: args!.amount_msat, status: 'failed', paid_at_ms: Date.now() })],
  ] as const)('%s does not hold Pay', async (_n, reply) => {
    const host = stubHost({ payment_pay: reply as never });
    host.spend.v = openView();
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
    await payOnce();
    await waitFor(() => expect(host.used('payment_pay')).toHaveLength(1));
    type('[data-pay-invoice]', 'lntb10n1second');
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    expect(text('[data-send-disabled-reason]')).not.toBe(HOLD.en);
    expect($('[data-artifact="failed"] [data-spend-reconcile]')).toBeNull();
    // Nothing is open, so no card warns against paying again.
    expect($('[data-artifact] [data-pay-unknown]')).toBeNull();
  });

  it('a Pay review open in a chat is withdrawn when a payment elsewhere goes unknown, and its confirm pays nothing', async () => {
    const host = stubHost({ payment_keysend: () => { throw { code: 'node', message: 'x' }; } });
    host.spend.v = openView();
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
    type('[data-pay-invoice]', 'lntb10n1abc');
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    submit();
    await waitFor(() => expect($('[data-pay-confirm]')).not.toBeNull());
    const stale = $<HTMLButtonElement>('[data-pay-confirm]')!;
    // A direct payment from the wallet, whose result is not known.
    $<HTMLButtonElement>('[data-profile]')!.click();
    await waitFor(() => expect($('[data-open-wallet]')).not.toBeNull());
    $<HTMLButtonElement>('[data-open-wallet]')!.click();
    await waitFor(() => expect($('[data-wallet-page]')).not.toBeNull());
    $<HTMLButtonElement>('[data-wallet-tab="send"]')!.click();
    await waitFor(() => expect($('[data-send-to]')).not.toBeNull());
    type('[data-send-amount]', '1');
    type('[data-send-to]', `02${'ab'.repeat(32)}`);
    await waitFor(() => expect($<HTMLButtonElement>('[data-send-review]')!.disabled).toBe(false));
    $<HTMLButtonElement>('[data-send-review]')!.click();
    await waitFor(() => expect($('[data-wallet-confirm]')).not.toBeNull());
    $<HTMLButtonElement>('[data-wallet-confirm]')!.click();
    await waitFor(() => expect(host.used('payment_keysend')).toHaveLength(1));
    await waitFor(() => expect($('[data-pay-confirm]')).toBeNull());
    stale.click();
    await waitFor(() => true);
    expect(host.used('payment_pay')).toHaveLength(0);
  });

  it('the check on the payment card lifts the hold once the result is known', async () => {
    const host = stubHost({
      payment_pay: () => { throw { code: 'node', message: 'x' }; },
      spend_reconcile: () => 'Previous action settled. Nothing was dispatched again.',
    });
    host.spend.v = openView();
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
    await payOnce();
    await waitFor(() => expect($('[data-artifact="failed"] [data-spend-reconcile]')).not.toBeNull());
    type('[data-pay-invoice]', 'lntb10n1second');
    await waitFor(() => expect(text('[data-send-disabled-reason]')).toBe(HOLD.en));
    $<HTMLButtonElement>('[data-artifact="failed"] [data-spend-reconcile]')!.click();
    await waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1));
    type('[data-pay-invoice]', 'lntb10n1second');
    // Held before the check; after it, Pay opens again.
    await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    expect(host.used('payment_pay')).toHaveLength(1);
  });

  it('creates an invoice to receive without any spending approval', async () => {
    const host = stubHost();
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="request"]')!.click();
    expect($('[data-spend]')).toBeNull();
    type('[data-request-amount]', '21');
    type('[data-request-note]', 'coffee');
    await waitFor(() => expect(text('[data-send]')).toBe('Create invoice'));
    submit();
    await waitFor(() => expect(text('[data-artifact="invoice"] [data-own-request]')).toContain('21 sats'));
    expect(text('[data-artifact="invoice"] [data-request-purpose]')).toBe('For: coffee');
    // For another wallet there is the QR and a copy button; the text itself is never printed.
    expect(text('[data-artifact="invoice"]')).not.toContain('lntb210n1sample');
    expect($('[data-copy-invoice]')).not.toBeNull();
    expect(host.used('invoice_create')[0].args).toEqual({ amount_msat: 21_000, note: 'coffee', expiry_secs: null });
    expect(host.used('spend_request')).toHaveLength(0);
    expect($('[data-artifact="invoice"] svg.qr')).not.toBeNull();
  });

  it.each([['en', 'No channels yet'], ['da', 'Ingen kanaler endnu']] as const)('a request in chat from a box with no channel says so and makes no invoice nobody could pay (%s)', async (locale, words) => {
    setLanguagePref(locale);
    const host = stubHost({ payments_overview: () => ({ balance_msat: 1_000_000, lightning_outbound_msat: 0, channels: [] }) });
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="request"]')!.click();
    type('[data-request-amount]', '21');
    await waitFor(() => expect(text('[data-send-disabled-reason]')).toContain(words));
    expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
    // Enter in the form reaches the handler without the button.
    $<HTMLFormElement>('[data-composer]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitFor(() => expect(text('[data-composer-note]')).toContain(words));
    expect(host.used('invoice_create')).toHaveLength(0);
    expect($('[data-artifact="invoice"]')).toBeNull();
  });

  it('a chat invoice for 1.5 sats reads about 1 sat received, exact one tap away, never about 2', async () => {
    const host = stubHost();
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="request"]')!.click();
    type('[data-request-amount]', '1.5');
    await waitFor(() => expect(text('[data-send]')).toBe('Create invoice'));
    submit();
    await waitFor(() => expect($('[data-artifact="invoice"]')).not.toBeNull());
    expect((host.used('invoice_create')[0].args as { amount_msat: number }).amount_msat).toBe(1500);
    const card = $('[data-artifact="invoice"]')!;
    expect(card.querySelector('.sats.big summary')?.textContent).toMatch(/about 1 sat/);
    expect(card.querySelector('[data-exact-amount-value]')?.textContent).toMatch(/1\.5/);
    const ready = $('[data-request-created]')!;
    expect(ready).not.toBeNull();
    expect(ready.querySelector('.basis summary')?.textContent).toMatch(/about 1 sat/);
    expect(ready.textContent).not.toMatch(/about 2/);
    // Said before it is sent, with the time the request itself carries: the same as on its card.
    expect(ready.querySelector('[data-request-final]')?.textContent).toMatch(/^The request cannot be withdrawn\. It expires /);
    expect(ready.querySelector('[data-request-final]')?.textContent).toBe(card.querySelector('[data-own-request-open]')?.textContent);
  });

  it.each(['invoice', 'keysend'])('explains a refused app %s and keeps its draft', async (method) => {
    const refuse = () => Promise.reject({ code: 'ceiling_exhausted', message: 'Your app principal limit is used up.' });
    const host = stubHost({ payment_pay: refuse, payment_keysend: refuse });
    host.spend.v = openView();
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
    if (method === 'invoice') {
      type('[data-pay-invoice]', 'lntb10n1abc');
      await waitFor(() => expect(text('[data-send]')).toBe('Pay · 6 sats'));
    expect(text('[data-composer]')).toContain('up to 5 sats network fee');
    } else {
      [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Direct')!.click();
      type('[data-pay-pubkey]', '02' + 'ab'.repeat(32));
      type('[data-pay-amount]', '5');
    }
    submit();
    await confirmPay();
    await waitFor(() => expect(text('[data-composer-note]')).toContain('Your app principal limit is used up.'));
    expect($('[data-artifact="payment"]')).toBeNull();
    expect($('[data-artifact="failed"]')).toBeNull();
    expect(method === 'invoice' ? $<HTMLTextAreaElement>('[data-pay-invoice]')!.value : $<HTMLInputElement>('[data-pay-amount]')!.value)
      .toBe(method === 'invoice' ? 'lntb10n1abc' : '5');
  });

  describe('the box on this Mac cannot approve: no dead end', () => {
    const SENDS_AWAY = /person who set it up|den, der har sat den op|only be done on the computer|kun gøres på den computer|nothing more to do here|ikke gøre mere her|konsensus\s|--op\b|Terminal|terminal|kommando|command/;
    const off = (reason: string | null) => () => ({
      available: true, state: 'off', fingerprint: null, owner_action: null, expires_at_ms: null,
      off_reason: reason, off_message: reason ? 'Encrypt your recovery phrase … run `konsensus seed encrypt --config <path>`' : null,
    });
    const box = (startedHere: boolean | undefined, reason: string | null, remote = false, cancel?: (host: ReturnType<typeof stubHost>) => Reply, status: Record<string, unknown> = {}) => {
      const host: ReturnType<typeof stubHost> = stubHost({
        node_status: () => ({ ready: true, node_id: OWN, error: null, ...(startedHere === undefined ? {} : { box_started_here: startedHere }), ...status }),
        box_start_again: () => null,
        pairing_status: () => ({ ...paired, remote }),
        device_key_status: off(reason),
        spend_cancel: (args) => (cancel ? cancel(host)(args) : (host.spend.v = view('locked'))),
      });
      return host;
    };
    const ring = async () => {
      type('[data-composer] textarea', 'gm Robin');
      submit();
      await waitFor(() => expect($('[data-own-mac-off]') ?? $('[data-approval="pending"]')).not.toBeNull());
    };

    it.each(['da', 'en'] as const)('%s: Touch ID cannot be used now (a closed lid, a lock): the steps, nobody else is asked, and it ends by itself', async (lang) => {
      let lid: 'closed' | 'open' = 'closed';
      const host = stubHost({
        node_status: () => ({ ready: true, node_id: OWN, error: null, local_owner: true, box_started_here: true }),
        pairing_status: () => ({ ...paired, remote: false }),
        device_key_status: () => ({ available: lid === 'open', state: lid === 'open' ? 'registered' : 'unavailable', fingerprint: null, owner_action: null, expires_at_ms: null }),
        spend_cancel: () => (host.spend.v = view('locked')),
      });
      await openShell();
      setLanguagePref(lang);
      await ring();
      const card = $('[data-own-mac-off="touch_not_now"]')!;
      expect(card.textContent).toContain(lang === 'da' ? 'Åbn låget, lås Mac’en op med din adgangskode' : 'Open the lid, unlock the Mac with your password');
      expect(mount.textContent).not.toMatch(SENDS_AWAY);
      await waitFor(() => expect(host.used('spend_cancel')).toHaveLength(1));
      lid = 'open';
      await waitFor(() => expect($('[data-own-mac-off]')).toBeNull(), { timeout: 20_000 });
    }, 30_000);

    const INVALID = "This device's approval key no longer works (for example, the enrolled fingerprints or face changed). Set up biometric approvals again.";
    it.each([['own', false], ['remote', true]] as const)('a key that no longer works after a finger change (%s box)', async (_, remote) => {
      let gone = false;
      const host = stubHost({
        node_status: () => ({ ready: true, node_id: OWN, error: null, local_owner: !remote, box_started_here: !remote }),
        pairing_status: () => ({ ...paired, remote }),
        device_key_status: () => ({ available: true, state: gone || !remote ? 'none' : 'registered', fingerprint: null, owner_action: null, expires_at_ms: null, owner_device_count: gone ? 1 : null }),
        // Whichever approval this box takes, the host's refusal is the same.
        [remote ? 'relation_approve' : 'spend_request']: () => { gone = true; return Promise.reject({ code: 'device_invalid', message: INVALID }); },
        spend_cancel: () => (host.spend.v = view('locked')),
      });
      await openShell();
      setLanguagePref('da');
      type('[data-composer] textarea', 'gm Robin');
      await waitFor(() => { submit(); expect(gone).toBe(true); });
      if (remote) {
        await waitFor(() => expect(mount.textContent).toContain('Sæt biometrisk godkendelse op igen.'));
        expect(mount.textContent).not.toContain('Denne Macs nøgle til at godkende');
        return;
      }
      await waitFor(() => expect(mount.textContent).toContain('Denne Macs nøgle til at godkende virker ikke længere.'));
      expect(mount.textContent).not.toContain('op igen.');
      // The next approval: the card, with the details to copy, and nothing left waiting.
      host.spend.v = view('pending', { pending: { op_id: 'ab12', owner_action: 'konsensus grant --op ab12', expires_at_ms: Date.now() + 900_000, owner_can_grant: true } });
      await waitFor(() => expect($('[data-own-mac-off="key_gone"] [data-help-copy]')).not.toBeNull(), { timeout: 20_000 });
      expect(mount.textContent).not.toMatch(SENDS_AWAY);
      await waitFor(() => expect(host.used('spend_cancel').length).toBeGreaterThan(0), { timeout: 20_000 });
    }, 40_000);

    it.each([
      ['en', false, 'seed_password_not_typed', 'not_started_here', 'The box is running, but BitSov did not start it, so it cannot approve with Touch ID.', 'Quit BitSov (Cmd-Q), restart your Mac, and open BitSov again. BitSov then starts the box itself.'],
      ['da', false, 'seed_password_not_typed', 'not_started_here', 'Boksen kører, men er ikke startet af BitSov, og kan derfor ikke godkende med Touch ID.', 'Afslut BitSov (Cmd-Q), genstart din Mac, og åbn BitSov igen. Så starter BitSov selv boksen.'],
      ['da', true, 'seed_not_encrypted', 'no_password', 'Boksen på denne Mac blev sat op, før BitSov kunne godkende med Touch ID, og denne version kan ikke slå det til.', 'Modtagelse virker stadig.'],
      ['en', true, 'seed_not_encrypted', 'no_password', 'The box on this Mac was set up before BitSov could approve with Touch ID, and this version cannot turn that on.', 'Receiving still works.'],
      ['da', true, 'owner_key_unavailable', 'reopen', 'Touch ID-godkendelser er slået fra på boksen på denne Mac.', 'Afslut BitSov (Cmd-Q), og åbn den igen.'],
    ] as const)('%s, started here %s, %s: the true reason, one step, the request withdrawn', async (lang, startedHere, reason, kind, why, step) => {
      const host = box(startedHere, reason);
      await openShell();
      setLanguagePref(lang);
      await ring();
      await waitFor(() => expect(host.used('spend_cancel')).toHaveLength(1));
      const card = $(`[data-own-mac-off="${kind}"]`)!;
      expect(card.textContent).toContain(why);
      expect(card.textContent).toContain(step);
      await waitFor(() => expect($('[data-own-mac-withdrawn="withdrawn"]')).not.toBeNull());
      expect(text('[data-own-mac-withdrawn]')).toBe(lang === 'da' ? 'Anmodningen er trukket tilbage. Intet er betalt.' : 'The request was withdrawn. Nothing was paid.');
      // Nowhere on the page: not the old card, not the off line with its command.
      expect($('[data-approval="pending"]')).toBeNull();
      expect($('[data-device-settings-hint]')).toBeNull();
      expect(mount.textContent).not.toMatch(SENDS_AWAY);
      // One withdrawal per request, however many bars show it.
      await vi.advanceTimersByTimeAsync(10_000);
      expect(host.used('spend_cancel')).toHaveLength(1);
    });

    // The app's own box could not start beside the one that runs (#1002's host fact): where its press
    // can help, the card says that reason and offers the press; "restart your Mac" only where nothing else is true.
    it.each([
      ['en', 'other_box', 'Another BitSov is already running on this computer. Quit it, then start the box again.', true],
      ['da', 'port', 'Et andet program på denne computer bruger boksens port. Afslut det, og start så boksen igen.', true],
      ['da', 'busy', 'Afslut BitSov (Cmd-Q), genstart din Mac, og åbn BitSov igen. Så starter BitSov selv boksen.', false],
      ['en', null, 'Quit BitSov (Cmd-Q), restart your Mac, and open BitSov again. BitSov then starts the box itself.', false],
    ] as const)('%s, not started here, box_end %s: the step that is true', async (lang, end, step, press) => {
      const host = box(false, 'seed_password_not_typed', false, undefined, { box_end: end });
      await openShell();
      setLanguagePref(lang);
      await ring();
      const card = $('[data-own-mac-off="not_started_here"]')!;
      await waitFor(() => expect(card.textContent).toContain(step));
      expect(Boolean(card.querySelector('[data-box-start-again]'))).toBe(press);
      if (press) {
        expect(card.textContent).not.toMatch(/restart your Mac|genstart din Mac/);
        card.querySelector<HTMLButtonElement>('[data-box-start-again]')!.click();
        await waitFor(() => expect(host.used('box_start_again')).toHaveLength(1));
      }
      expect(mount.textContent).not.toMatch(SENDS_AWAY);
    });

    it('a box at home keeps its words: the owner is somebody else there', async () => {
      const host = box(false, 'seed_password_not_typed', true);
      await openShell();
      await ring();
      expect($('[data-own-mac-off]')).toBeNull();
      expect(host.used('spend_cancel')).toHaveLength(0);
    });

    const withdrawLine = () => text('[data-own-mac-withdrawn]');
    const fail = () => () => Promise.reject({ code: 'node', message: 'Your node refused (500).' });

    it.each(['en', 'da'] as const)('a cancel the box refuses twice: never "withdrawn"; one retry, then the true line (%s)', async (lang) => {
      const host = box(false, 'seed_password_not_typed', false, fail);
      await openShell();
      setLanguagePref(lang);
      await ring();
      await waitFor(() => expect($('[data-own-mac-withdrawn="failed"]')).not.toBeNull());
      expect(host.used('spend_cancel')).toHaveLength(2);
      const at = new Date(host.spend.v.pending!.expires_at_ms).toLocaleTimeString(lang === 'da' ? 'da-DK' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
      expect(withdrawLine()).toBe(lang === 'da'
        ? `Anmodningen kunne ikke trækkes tilbage lige nu. Den udløber af sig selv kl. ${at}, og intet betales uden dit ja.`
        : `The request could not be withdrawn just now. It ends by itself at ${at}, and nothing is paid without your yes.`);
      expect(mount.textContent).not.toMatch(/The request was withdrawn|Anmodningen er trukket tilbage/);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(host.used('spend_cancel')).toHaveLength(2);
    });

    it('a cancel whose answer is lost: "withdrawing" until the box itself no longer reports the request', async () => {
      const host = box(false, 'seed_password_not_typed', false, () => () => new Promise(() => {}));
      await openShell();
      await ring();
      await waitFor(() => expect($('[data-own-mac-withdrawn="withdrawing"]')).not.toBeNull());
      expect(withdrawLine()).toBe('Withdrawing the request …');
      await vi.advanceTimersByTimeAsync(10_000);
      expect($('[data-own-mac-withdrawn="withdrawing"]')).not.toBeNull();
      // The box's next read has no such request: it ended, which is what was asked.
      host.spend.v = view('locked');
      await waitFor(() => expect($('[data-own-mac-withdrawn="withdrawn"]')).not.toBeNull(), { timeout: 15_000 });
      expect(host.used('spend_cancel')).toHaveLength(1);
    });

    it('a late answer: the first try fails, the retry answers later; "withdrawn" only then', async () => {
      let tries = 0;
      let answer: (() => void) | undefined;
      const host = box(false, 'seed_password_not_typed', false, (h) => () => {
        tries += 1;
        if (tries === 1) return Promise.reject({ code: 'node', message: 'Could not reach your node.' });
        return new Promise((resolve) => { answer = () => resolve((h.spend.v = view('locked'))); });
      });
      await openShell();
      await ring();
      await waitFor(() => expect(host.used('spend_cancel')).toHaveLength(2));
      expect($('[data-own-mac-withdrawn="withdrawing"]')).not.toBeNull();
      answer!();
      await waitFor(() => expect($('[data-own-mac-withdrawn="withdrawn"]')).not.toBeNull());
      expect(withdrawLine()).toBe('The request was withdrawn. Nothing was paid.');
    });

    // Every bar that can show an approval wait uses the one own-Mac card: none says the old words.
    const waitingBudget = () => ({
      paused: false, waiting_for_owner: true, preset: 'careful',
      autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null },
      ceiling_msat: 500000, spent_msat: 0, unsettled_msat: 0, rows: [], presets: [], window_ms: WINDOW, max_daily_msat: 100000000, node_grant: null,
    });
    const pendingSpend = () => view('pending', { pending: { op_id: 'ab12', expires_at_ms: Date.now() + 900_000, owner_action: 'konsensus grant --op ab12', owner_can_grant: true } });
    const OLD_WORDS = /Den, der ejer boksen|Whoever owns the box|Your box needs one yes|Din boks skal have ét ja|cannot approve it for you|kan ikke godkende for dig|Waiting for you: approve at your box|Venter på dig: godkend på din boks|One approval covers the next ten minutes|Én godkendelse dækker de næste ti minutter/;

    it.each([
      ['the chat, through the budget bar (the box waits for its owner)', true, 'chat'],
      ['the chat, through the spend bar', false, 'chat'],
      ['the wallet', false, 'wallet'],
    ] as const)('%s: the own-Mac card, never the old words', async (_, viaBudget, where) => {
      const host = box(false, 'seed_password_not_typed', false);
      host.spend.v = pendingSpend();
      vi.stubGlobal('__TAURI_INTERNALS__', (() => {
        const internals = (globalThis as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } }).__TAURI_INTERNALS__;
        const invoke = internals.invoke;
        return { ...internals, invoke: (cmd: string, args?: Record<string, unknown>) => (viaBudget && cmd === 'budget_status' ? Promise.resolve(waitingBudget()) : invoke(cmd, args)) };
      })());
      await openShell({ waitCost: false });
      if (where === 'wallet') {
        await waitFor(() => expect($('[data-profile]')).not.toBeNull());
        $<HTMLButtonElement>('[data-profile]')!.click();
        await waitFor(() => expect($('[data-open-wallet]')).not.toBeNull());
        $<HTMLButtonElement>('[data-open-wallet]')!.click();
      } else {
        type('[data-composer] textarea', 'gm Robin');
      }
      await waitFor(() => expect($('[data-own-mac-off="not_started_here"]')).not.toBeNull());
      if (viaBudget) expect($('[data-budget="waiting"] [data-own-mac-off]')).not.toBeNull();
      await waitFor(() => expect(host.used('spend_cancel')).toHaveLength(1));
      expect(mount.textContent).not.toMatch(OLD_WORDS);
      expect(mount.textContent).not.toMatch(SENDS_AWAY);
      expect($('[data-approval="pending"]')).toBeNull();
    });

    // Whatever the box reports, the spend bar on this Mac says only the own-Mac card: no waiting
    // line, no "one approval covers", and no Ask again that would print a request the card withdraws.
    const ownMacStates = [
      ['none', () => view('locked')],
      ['pending', pendingSpend],
      ['expired, lapsed', () => view('expired', { lapse: 'expired' })],
      ['expired, lost', () => view('expired', { lapse: 'lost' })],
      ['expired, no reason', () => view('expired')],
      ['refused', () => view('unavailable', { pending: { op_id: 'ab12', expires_at_ms: Date.now() + 900_000, owner_action: 'konsensus grant --op ab12', owner_can_grant: false } })],
    ] as const;
    it.each(ownMacStates.flatMap(([name, v]) => (['en', 'da'] as const).map((lang) => [name, lang, v] as const)))(
      'the spend bar, %s (%s): the own-Mac card is the only thing said', async (_, lang, v) => {
        const host = box(false, 'seed_password_not_typed', false);
        host.spend.v = (v as () => SpendView)();
        await openShell({ waitCost: false });
        setLanguagePref(lang);
        await waitFor(() => expect($('[data-profile]')).not.toBeNull());
        $<HTMLButtonElement>('[data-profile]')!.click();
        await waitFor(() => expect($('[data-open-wallet]')).not.toBeNull());
        $<HTMLButtonElement>('[data-open-wallet]')!.click();
        await waitFor(() => expect($('[data-spend] [data-own-mac-off="not_started_here"]')).not.toBeNull());
        await vi.advanceTimersByTimeAsync(2_000);
        const bar = $('[data-spend]')!;
        expect(bar.querySelector('[data-spend-ask-again]')).toBeNull();
        expect(bar.querySelector('.spend-line')).toBeNull();
        expect(bar.querySelector('[data-approval="pending"]')).toBeNull();
        expect(bar.querySelector('[data-approval="unavailable"]')).toBeNull();
        expect(mount.textContent).not.toMatch(OLD_WORDS);
        expect(mount.textContent).not.toMatch(SENDS_AWAY);
        expect(mount.textContent).not.toMatch(/Ask again|Spørg igen|Approve again to keep sending|Godkend igen for at fortsætte/);
        // Only a request the box still holds is withdrawn, and only once.
        expect(host.used('spend_cancel')).toHaveLength(_ === 'pending' || _ === 'refused' ? 1 : 0);
      });

    it('an older host that does not say who started the box changes nothing', async () => {
      const host = box(undefined, 'seed_password_not_typed');
      await openShell();
      await ring();
      expect($('[data-own-mac-off]')).toBeNull();
      expect(host.used('spend_cancel')).toHaveLength(0);
    });
  });

  describe('amount-first Pay and Request', () => {
    afterEach(() => setDenom('sats'));
    const direct = () => [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Direct')!.click();
    const PUB = '02' + 'ab'.repeat(32);

    it('pays a BTC amount as exact msat, only on the confirm tap', async () => {
      const host = stubHost();
      host.spend.v = openView();
      setDenom('btc');
      await openShell();
      $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
      direct();
      expect(text('.amount-unit')).toBe('BTC');
      type('[data-pay-amount]', '0.00000005');
      type('[data-pay-pubkey]', PUB);
      type('[data-pay-note]', 'lunch');
      await waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('10000'));
      submit();
      await waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
      expect(text('[data-review-amount]')).toBe('0.00000005 BTC');
      expect(text('[data-review-fee]')).toBe('up to 0.00000005 BTC');
      expect(text('[data-review-total]')).toBe('0.0000001 BTC');
      expect($('[data-pay-review]')!.getAttribute('data-review-max-msat')).toBe('10000');
      expect(text('[data-pay-review]')).toContain('lunch');
      expect(host.used('payment_keysend')).toHaveLength(0);
      await confirmPay();
      await waitFor(() => expect(host.used('payment_keysend')[0]?.args).toEqual({ dest_pubkey: PUB, amount_msat: 5000, memo: 'lunch', max_msat: 10000 }));
      expect(host.used('payment_keysend')).toHaveLength(1);
      // Paid: the panel closes, with nothing left in it for the next time.
      await waitFor(() => expect($('[data-composer-panel="pay"]')).toBeNull());
      $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
      expect($<HTMLInputElement>('[data-pay-amount]')?.value ?? '').toBe('');
      expect($('[data-pay-review]')).toBeNull();
    });

    it('drops the review on any edit or Back, and pays nothing', async () => {
      const host = stubHost();
      host.spend.v = openView();
      await openShell();
      $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
      direct();
      type('[data-pay-amount]', '21');
      type('[data-pay-pubkey]', PUB);
      submit();
      await waitFor(() => expect(text('[data-review-amount]')).toBe('21 sats'));
      type('[data-pay-amount]', '210');
      expect($('[data-pay-review]')).toBeNull();
      submit();
      await waitFor(() => expect(text('[data-review-amount]')).toBe('210 sats'));
      $<HTMLButtonElement>('[data-pay-back]')!.click();
      expect($('[data-pay-review]')).toBeNull();
      submit();
      await waitFor(() => expect($('[data-pay-review]')).not.toBeNull());
      $<HTMLButtonElement>('[data-composer-mode="request"]')!.click();
      $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
      expect($('[data-pay-review]')).toBeNull();
      expect(host.used('payment_keysend')).toHaveLength(0);
      expect(host.used('payment_pay')).toHaveLength(0);
    });

    // Reselecting the active mode or tab while a payment is in
    // flight must not leave a reusable review (or draft) that pays again.
    const deferred = () => {
      let resolve!: (v: unknown) => void;
      const reply = () => new Promise((r) => { resolve = r; });
      return { reply, done: (v: unknown) => resolve(v) };
    };
    const reselect = (tab: string | null, mode: 'pay' | 'request') => {
      $<HTMLButtonElement>(`[data-composer-mode="${mode}"]`)!.click();
      if (tab) [...mount.querySelectorAll<HTMLButtonElement>('button[role="tab"]')].find((b) => b.textContent === tab)!.click();
    };
    const tryAgain = async () => {
      await vi.advanceTimersByTimeAsync(20);
      $<HTMLButtonElement>('[data-pay-confirm]')?.click();
      const send = $<HTMLButtonElement>('[data-send]');
      if (send && !send.disabled) send.click();
      await vi.advanceTimersByTimeAsync(20);
      $<HTMLButtonElement>('[data-pay-confirm]')?.click();
      await vi.advanceTimersByTimeAsync(20);
    };

    it.each([
      ['keysend', 'payment_keysend', 'Direct'],
      ['bolt11', 'payment_pay', 'Invoice'],
    ] as const)('pays a %s once when the active mode and tab are reselected mid-payment', async (_kind, cmd, tab) => {
      const d = deferred();
      const host = stubHost({ [cmd]: d.reply });
      host.spend.v = openView();
      await openShell();
      $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
      if (tab === 'Direct') {
        direct();
        type('[data-pay-amount]', '5');
        type('[data-pay-pubkey]', PUB);
      } else {
        type('[data-pay-invoice]', 'lntb10n1abc');
        await waitFor(() => expect(text('[data-send]')).toBe('Pay · 6 sats'));
      }
      submit();
      await confirmPay();
      await waitFor(() => expect(host.used(cmd)).toHaveLength(1));
      expect($('[data-pay-confirm]')).toBeNull();
      reselect(tab, 'pay');
      $<HTMLButtonElement>('[data-pay-confirm]')?.click();
      d.done({ method: tab === 'Direct' ? 'keysend' : 'invoice', amount_msat: tab === 'Direct' ? 5000 : 1000, status: 'settled', paid_at_ms: Date.now() });
      await waitFor(() => expect($('[data-artifact="payment"]')).not.toBeNull());
      await tryAgain();
      expect(host.used(cmd)).toHaveLength(1);
      expect($('[data-pay-confirm]')).toBeNull();
    });

    it('creates one invoice when the active Request mode is reselected mid-request', async () => {
      const d = deferred();
      const host = stubHost({ invoice_create: d.reply });
      await openShell();
      $<HTMLButtonElement>('[data-composer-mode="request"]')!.click();
      type('[data-request-amount]', '21');
      submit();
      await waitFor(() => expect(host.used('invoice_create')).toHaveLength(1));
      reselect(null, 'request');
      d.done({ bolt11: 'lntb210n1sample', amount_msat: 21_000, note: null, expires_at_ms: Date.now() + 3_600_000 });
      await waitFor(() => expect($('[data-artifact="invoice"]')).not.toBeNull());
      await tryAgain();
      expect(host.used('invoice_create')).toHaveLength(1);
    });

    it('refuses an amount finer than one msat instead of rounding it', async () => {
      const host = stubHost();
      host.spend.v = openView();
      await openShell();
      $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
      direct();
      type('[data-pay-pubkey]', PUB);
      type('[data-pay-amount]', '0.0005');
      await waitFor(() => expect($('[data-amount-invalid]')).not.toBeNull());
      expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
      submit();
      expect($('[data-pay-review]')).toBeNull();
      type('[data-pay-amount]', '1');
      await waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('6000'));
      expect($('[data-amount-invalid]')).toBeNull();
      expect(host.used('payment_keysend')).toHaveLength(0);
    });

    it.each([
      ['sats', '0.999', 'Between 1 sat and 100,000,000 sats.'],
      ['sats', '100000000.0010', 'Between 1 sat and 100,000,000 sats.'],
      ['btc', '1.00000000001', 'Between 0.00000001 BTC and 1 BTC.'],
      ['btc', '0.000000009', 'Between 0.00000001 BTC and 1 BTC.'],
    ] as const)('refuses %s %s outside the host bounds before review', async (unit, typed, message) => {
      const host = stubHost();
      host.spend.v = openView();
      setDenom(unit);
      await openShell();
      $<HTMLButtonElement>('[data-composer-mode="pay"]')!.click();
      direct();
      type('[data-pay-pubkey]', PUB);
      type('[data-pay-amount]', typed);
      await waitFor(() => expect(text('[data-amount-invalid]')).toBe(message));
      expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
      submit();
      expect($('[data-pay-review]')).toBeNull();
      $<HTMLButtonElement>('[data-composer-mode="request"]')!.click();
      type('[data-request-amount]', typed);
      await waitFor(() => expect(text('[data-amount-invalid]')).toBe(message));
      expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
      submit();
      await vi.advanceTimersByTimeAsync(0);
      expect(host.used('payment_keysend')).toHaveLength(0);
      expect(host.used('invoice_create')).toHaveLength(0);
    });

    it.each((['pay', 'request'] as const).flatMap(mode => ([
      ['da', '1.000', 'unit'], ['da', '1.000', 'language'],
      ['da', '0.0001', 'unit'], ['en', '0.0001', 'unit'],
    ] as const).map(([locale, draft, change]) => ({ mode, locale, draft, change }))))(
      'clears rejected $locale $mode draft $draft on $change change', async ({ mode, locale, draft, change }) => {
      const host = stubHost();
      host.spend.v = openView();
      await openShell();
      $<HTMLButtonElement>(`[data-composer-mode="${mode}"]`)!.click();
      if (mode === 'pay') { direct(); type('[data-pay-pubkey]', PUB); }
      setLanguagePref(locale);
      const input = `[data-${mode}-amount]`;
      type(input, draft);
      expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
      if (change === 'unit') setDenom('btc'); else setLanguagePref('en');
      await waitFor(() => expect($<HTMLInputElement>(input)!.value).toBe(''));
      expect($('[data-amount-cleared]')).not.toBeNull();
      expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
      submit();
      expect($('[data-pay-review]')).toBeNull();
      expect(host.used('payment_keysend')).toHaveLength(0);
      expect(host.used('invoice_create')).toHaveLength(0);
      type(input, '2');
      expect($('[data-amount-cleared]')).toBeNull();
    });

    it('preserves fractional sats exactly through English and Danish language switches', async () => {
      const host = stubHost();
      await openShell();
      $<HTMLButtonElement>('[data-composer-mode="request"]')!.click();
      type('[data-request-amount]', '1.0010');
      setLanguagePref('da');
      expect($<HTMLInputElement>('[data-request-amount]')!.value).toBe('1.0010');
      expect($('[data-amount-invalid]')).toBeNull();
      setLanguagePref('en');
      expect($<HTMLInputElement>('[data-request-amount]')!.value).toBe('1.0010');
      submit();
      await waitFor(() => expect(host.used('invoice_create')[0]?.args?.amount_msat).toBe(1001));
    });

    it('refuses 1.000 in English too, and a unit switch clears it: pasted from a Danish screen it is a thousand', async () => {
      stubHost();
      await openShell();
      $<HTMLButtonElement>('[data-composer-mode="request"]')!.click();
      type('[data-request-amount]', '1.000');
      expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
      expect(text('[data-amount-invalid]')).toBe('Use spaces: 1 000');
      setDenom('btc');
      expect($<HTMLInputElement>('[data-request-amount]')!.value).toBe('');
      expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
    });

    it('keeps the same msat when the denomination switches', async () => {
      stubHost();
      await openShell();
      $<HTMLButtonElement>('[data-composer-mode="request"]')!.click();
      type('[data-request-amount]', '1500');
      setDenom('btc');
      await waitFor(() => expect($<HTMLInputElement>('[data-request-amount]')!.value).toBe('0.000015'));
      setDenom('sats');
      await waitFor(() => expect($<HTMLInputElement>('[data-request-amount]')!.value).toBe('1500'));
    });

    it('requests a BTC amount with a purpose and shows the invoice QR', async () => {
      const host = stubHost();
      setDenom('btc');
      await openShell();
      $<HTMLButtonElement>('[data-composer-mode="request"]')!.click();
      expect(text('[data-request-hint]')).toContain('Receiving is free');
      type('[data-request-amount]', '0.00000021');
      type('[data-request-note]', 'dinner');
      await waitFor(() => expect(text('[data-send]')).toBe('Create invoice'));
      submit();
      await waitFor(() => expect($('[data-artifact="invoice"] svg.qr')).not.toBeNull());
      expect(host.used('invoice_create')[0].args).toEqual({ amount_msat: 21_000, note: 'dinner', expiry_secs: null });
      expect(host.used('spend_request')).toHaveLength(0);
    });
  });

  it.each(['budget_exhausted', 'ceiling_exhausted'])('explains a refused file (%s) and keeps it selected', async (code) => {
    // Happy DOM's FileReader uses its own window timers; exercise real file IO.
    vi.useRealTimers();
    const host = stubHost({ file_send: () => Promise.reject({ code, message: 'The file exceeds your app limit. Raise the budget to send.' }) });
    host.spend.v = openView();
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    const input = $<HTMLInputElement>('[data-file-input]')!;
    Object.defineProperty(input, 'files', { value: [new File(['hi'], 'hi.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    submit();
    await waitFor(() => expect(text('[data-composer-note]')).toContain('Raise the budget to send.'));
    expect($('[data-artifact="file"]')).toBeNull();
    expect($('[data-artifact="failed"]')).toBeNull();
    expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false);
    expect(input.files?.[0].name).toBe('hi.txt');
    expect(host.used('file_send')).toHaveLength(1);
  });

  it.each([
    ['node', 'en', 'Not sure this file was sent'],
    ['zz_brand_new', 'en', 'Not sure this file was sent'],
    ['node', 'da', 'Ikke sikkert, at filen blev sendt'],
  ] as const)('a file that fails with %s (%s) is not headed "not sent", and is sent once', async (code, locale, heading) => {
    vi.useRealTimers();
    setLanguagePref(locale);
    const host = stubHost({ file_send: () => Promise.reject({ code, message: 'x' }) });
    host.spend.v = openView();
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    const input = $<HTMLInputElement>('[data-file-input]')!;
    Object.defineProperty(input, 'files', { value: [new File(['hi'], 'hi.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    submit();
    await waitFor(() => expect($('[data-artifact="failed"]')).not.toBeNull());
    expect($('[data-artifact="failed"] .kind')!.textContent).toBe(heading);
    expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
    expect(host.used('file_send')).toHaveLength(1);
  });

  it('sends a file at the node’s file price and displays paid admission and fee', async () => {
    // Happy DOM's FileReader uses its own window timers; exercise real file IO.
    vi.useRealTimers();
    const host = stubHost({ file_send: (args) => ({ message_id: 'file-1', recipient: args!.recipient, filename: args!.filename, size_bytes: 2, delivered: true, amount_msat: 3000, readmission_msat: 1000, fee_paid_msat: 375, total_msat: 8000, max_routing_fee_msat: 4000, sent_at_ms: Date.now() }) });
    host.spend.v = openView();
    await openShell();
    $<HTMLButtonElement>('[data-composer-mode="file"]')!.click();
    const input = $<HTMLInputElement>('[data-file-input]')!;
    Object.defineProperty(input, 'files', { value: [new File(['hi'], 'hi.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => expect(text('[data-send]')).toBe('Send file · up to 8 sats'));
    submit();
    await waitFor(() => expect(host.used('file_send')[0]?.args).toEqual({ recipient: A, filename: 'hi.txt', mime_type: 'text/plain', data_b64: 'aGk=', max_msat: 8000, first_contact_msat: null }));
    await waitFor(() => expect(text('[data-message="file-1"] .file-name')).toBe('hi.txt'));
    $<HTMLButtonElement>('[data-message="file-1"] .sats-meta')!.click();
    expect(text('[data-message="file-1"] .sats-meta')).toBe('paid about 5 sats · exactly 4.375 sats');
    expect($('[data-message="file-1"] .bubble')!.classList.contains('file')).toBe(true);
    expect($('[data-message="file-1"] [data-delivery]')?.getAttribute('data-delivery')).toBe('sent');
  });

  it('creates an invite from the New track once approved', async () => {
    const host = stubHost();
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    await waitFor(() => expect($('[data-invite-create]')).not.toBeNull());
    expect(text('[data-invite-create-submit]')).toBe('Approve first');
    host.spend.v = openView();
    await waitFor(() => expect(text('[data-invite-create-submit]')).toBe('Create invite'), { timeout: 5000 });
    type('[data-invitee]', A);
    type('[data-addr]', '203.0.113.5:9735');
    $<HTMLButtonElement>('[data-invite-create-submit]')!.click();
    await waitFor(() => expect(text('[data-invite-link]')).toContain('bitsov://invite/tok'));
    expect(host.used('invite_create')[0].args).toEqual({ invitee: A, addr: '203.0.113.5:9735', hours: 72 });
  }, 10_000);

  it('says so plainly when the node cannot grant spending at all', async () => {
    const host = stubHost({
      spend_request: () =>
        view('unavailable', { pending: { op_id: 'cd', expires_at_ms: Date.now() + 900_000, owner_action: 'unavailable in this deployment: no owner control socket', owner_can_grant: false } }),
    });
    await openShell();
    await waitFor(() => expect(text('[data-send]')).toBe('Send'));
    type('[data-composer] textarea', 'hello');
    host.spend.v = view('unavailable', { pending: { op_id: 'cd', expires_at_ms: Date.now() + 900_000, owner_action: 'unavailable in this deployment: no owner control socket', owner_can_grant: false } });
    submit();
    await waitFor(() => expect(text('[data-approval="unavailable"]')).toContain('Receiving still works'));
    expect($('[data-spend="unavailable"]')).not.toBeNull();
  });
});

describe('sample source actions', () => {
  const ROBIN = 'a'.repeat(64);
  const GAMMA = 'd'.repeat(64);
  const OFFLINE = 'c'.repeat(64);

  it('refuses to spend until the sample owner grants, then opens a ten-minute window', async () => {
    const s = sampleSource({ firstLiveMs: 1e9 });
    await expect(s.send(ROBIN, false, 'x', 5000)).rejects.toMatchObject({ code: 'spend_locked' });
    expect((await s.spendRequest()).state).toBe('pending');
    expect((await s.spendStatus()).state).toBe('pending');
    const open = await s.spendStatus();
    expect(open.state).toBe('open');
    expect(open.open_until_ms! - Date.now()).toBeGreaterThan(590_000);
    expect((await s.spendLock()).state).toBe('locked');
  });

  it('delivers to Robin, rejects Gamma for underpaying, refuses an offline peer and a blocked room', async () => {
    vi.useFakeTimers();
    try {
      const s = sampleSource({ firstLiveMs: 1e9 });
      const events: LiveEvent[] = [];
      await s.onLive((e) => events.push(e));
      await s.spendRequest();
      await s.spendStatus();
      await s.spendStatus();

      const toRobin = await s.send(ROBIN, false, 'gm', 10000);
      expect(toRobin.amount_msat).toBe(2000);
      const toGamma = await s.send(GAMMA, false, 'gm', 10000);
      expect(toGamma.amount_msat).toBe(1000);
      vi.advanceTimersByTime(1500);
      expect(events).toContainEqual({ type: 'delivery', message_id: toRobin.message_id, status: 'delivered', reason: null });
      expect(events).toContainEqual(expect.objectContaining({ type: 'delivery', message_id: toGamma.message_id, status: 'rejected' }));

      await expect(s.send(OFFLINE, false, 'gm', 10000)).rejects.toMatchObject({ code: 'node', message: expect.stringContaining('offline') });
      expect((await s.roomQuote(SAMPLE_ROOM_ID)).total_msat).toBe(13000);
      await expect(s.send(SAMPLE_OPEN_ROOM_ID, true, 'gm', 10000)).rejects.toMatchObject({ code: 'room_unreachable' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('issues unpayable sample invoices whose amount reads back, and pays only the amount shown', async () => {
    const s = sampleSource({ firstLiveMs: 1e9 });
    const inv = await s.invoiceCreate(21_000, 'coffee');
    // Signed with zeros: no wallet accepts it.
    expect(inv.bolt11.slice(0, -6).endsWith('q'.repeat(104))).toBe(true);
    expect(sampleInvoiceMsat(inv.bolt11)).toBe(21_000);
    expect(sampleInvoiceMsat('lnbc2500u1x')).toBe(250_000_000);
    expect(sampleInvoiceMsat('lnbc1x')).toBeNull();
    await s.spendRequest();
    await s.spendStatus();
    await s.spendStatus();
    await expect(s.pay(inv.bolt11, 20_000, 25_000)).rejects.toMatchObject({ code: 'invalid' });
    expect((await s.pay(inv.bolt11, 21_000, 26_000)).status).toBe('settled');
  });
});
