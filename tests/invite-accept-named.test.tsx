import { waitFor } from './helpers/fake-clock';
import { setLanguagePref } from '../src/i18n';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import { ControlCenter } from '../src/control/Shell';
import type { PairingView } from '../src/onboarding/pairing';
import { petnameOf, resetContactsForTests, setPetname } from '../src/control/petnames';
import { decideKnownFrom, decideKnownLater, markReached, notReachedSinceInvite, rememberAccepted, rememberInvite, resetSentInvitesForTests, takeJoined } from '../src/control/inviteJoin';
import { sampleSource, SAMPLE_OWN_ID, SAMPLE_STRANGER } from '../src/control/sample';
import { HOME_RANGES, PRIVATE_RANGE } from '../src/control/inviteAddress';
import { edges } from './helpers/ipv4Range';
import type { LiveEvent, Peer, SpendView } from '../src/control/types';

// Invites end in a named contact on both sides (UX round 398, C2): the person who
// accepts reads one plain line with a name, the inviter is told the person joined,
// a paid stranger at the door can be kept as a contact, and "connected" waits for the
// box to list the person as connected. No raw key and no
// address in a visible line; both stay under Details.

const OWN = '1'.repeat(64);
const A = 'a'.repeat(64);
/** The person invited (not a contact yet). */
const B = 'b'.repeat(64);
/** The inviter, seen from the side that accepts. */
const C = 'c'.repeat(64);
const INVITER_ADDR = '203.0.113.7:9736';
/** This Mac's address on a private network, and one on a home network. */
const MAC_ADDR = `${edges(PRIVATE_RANGE).last}:9736`;
const HOME_ADDR = `${edges(HOME_RANGES[0]).last}:9736`;
const D_KEY = 'd'.repeat(64);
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
    invite_redeem: () => ({ inviter_pubkey: C, addr: INVITER_ADDR }),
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

describe('accepting and making invites', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    resetSentInvitesForTests();
  });

  afterEach(() => {
    setLanguagePref('en');
    dispose?.();
    dispose = undefined;
    mount?.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetSentInvitesForTests();
  });

  const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
  const text = (sel: string) => $(sel)?.textContent ?? '';
  const type = (sel: string, value: string) => {
    const el = $<HTMLInputElement | HTMLTextAreaElement>(sel)!;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  /** Text a person sees without opening any Details fold. */
  const visible = (el: Element) => {
    const copy = el.cloneNode(true) as Element;
    copy.querySelectorAll('details').forEach((d) => d.remove());
    return copy.textContent ?? '';
  };

  async function openShell() {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    const confirm = (b: Element) => /I understand|Jeg forstår/.test(b.textContent ?? '');
    await waitFor(() => expect([...mount.querySelectorAll('button')].some(confirm)).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find(confirm)!.click();
    await waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
  }

  const pick = async (job: 'add' | 'accept') => {
    // This box takes no signed invites: the old way stands whole, on one page.
    await waitFor(() => expect($('[data-old-box]')).not.toBeNull());
    await waitFor(() => expect($(job === 'add' ? '[data-invite-create]' : '[data-invite-redeem]')).not.toBeNull());
  };
  async function openNewTrack(host: ReturnType<typeof stubHost>, job: 'add' | 'accept' = 'accept') {
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    await pick('accept');
    host.spend.v = openView();
    await waitFor(() => expect(text('[data-invite-accept-submit]')).toBe('Accept invite'), { timeout: 5000 });
    if (job === 'add') await pick('add');
  }

  async function accept() {
    type('[data-invite-token]', 'bitsov://invite/tok');
    $<HTMLButtonElement>('[data-invite-accept-submit]')!.click();
    await waitFor(() => expect($('[data-redeemed]')).not.toBeNull());
    return $('[data-redeemed]')!;
  }

  it('on accept says one plain line with a short name, never the raw key or address, and names the contact', async () => {
    const host = stubHost();
    await openNewTrack(host);
    const done = await accept();
    const line = done.querySelector('[data-redeemed-line]')!;
    expect(line.textContent).toBe(`${C.slice(0, 8)} is saved, but not connected yet.`);
    const seen = visible(done);
    expect(seen).not.toContain(C);
    expect(seen).not.toContain(INVITER_ADDR);
    expect(seen).not.toContain('Connecting');
    expect(seen).not.toContain('pay to be admitted');
    // The raw details stay one tap away, under a closed Details fold.
    const details = done.querySelector<HTMLDetailsElement>('details')!;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain(C);
    expect(details.textContent).toContain(INVITER_ADDR);
    // The contact is kept under that name.
    expect(petnameOf(C)).toBe(C.slice(0, 8));
  }, 10_000);

  it('on accept keeps the name the owner already gave that person', async () => {
    const host = stubHost();
    setPetname(C, 'Anna');
    await openNewTrack(host);
    await accept();
    expect(text('[data-redeemed-line]')).toBe('Anna is saved, but not connected yet.');
    expect(petnameOf(C)).toBe('Anna');
  }, 10_000);

  it('says it in plain Danish', async () => {
    setLanguagePref('da');
    const host = stubHost();
    setPetname(C, 'Anna');
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    await pick('accept');
    host.spend.v = openView();
    await waitFor(() => expect(text('[data-invite-accept-submit]')).toBe('Acceptér invitation'), { timeout: 5000 });
    await accept();
    expect(text('[data-redeemed-line]')).toBe('Anna er gemt, men ikke forbundet endnu.');
  }, 10_000);

  async function invite(host: ReturnType<typeof stubHost>, name: string | null) {
    await openNewTrack(host, 'add');
    type('[data-invitee]', B);
    type('[data-addr]', INVITER_ADDR);
    if (name !== null) type('[data-invitee-name]', name);
    $<HTMLButtonElement>('[data-invite-create-submit]')!.click();
    await waitFor(() => expect(text('[data-invite-link]')).toContain('bitsov://invite/tok'));
  }

  const message = (id: string) =>
    ({ type: 'message', message: { id, kind: 0, sender: B, recipient: OWN, timestamp: Date.now(), plaintext: 'hi', payment_amount_msat: null } }) as LiveEvent;

  it('tells the inviter when the invited person first reaches the box, under the name typed on the invite', async () => {
    const host = stubHost();
    await invite(host, 'Anna');
    expect($('[data-join-notice]')).toBeNull();
    host.emitLive(message('m1'));
    await waitFor(() => expect($('[data-join-notice]')).not.toBeNull());
    expect(text('[data-join-notice-line]')).toBe('Anna joined');
    expect(visible($('[data-join-notice]')!)).not.toContain(B.slice(0, 16));
    expect(petnameOf(B)).toBe('Anna');
    // Only the first time.
    $<HTMLButtonElement>('[data-join-notice-dismiss]')!.click();
    host.emitLive(message('m2'));
    await vi.advanceTimersByTimeAsync(50);
    expect($('[data-join-notice]')).toBeNull();
  }, 10_000);

  it('names the invited person by a short key when the invite had no name, and says it in Danish', async () => {
    setLanguagePref('da');
    const host = stubHost();
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    await pick('add');
    host.spend.v = openView();
    await waitFor(() => expect($<HTMLButtonElement>('[data-invite-create-submit]')!.textContent).toBe('Opret invitation'), { timeout: 5000 });
    type('[data-invitee]', B);
    type('[data-addr]', INVITER_ADDR);
    $<HTMLButtonElement>('[data-invite-create-submit]')!.click();
    await waitFor(() => expect(text('[data-invite-link]')).toContain('bitsov://invite/tok'));
    host.emitLive(message('m1'));
    await waitFor(() => expect($('[data-join-notice]')).not.toBeNull());
    expect(text('[data-join-notice-line]')).toBe(`${B.slice(0, 8)} er kommet med`);
    expect(petnameOf(B)).toBe(B.slice(0, 8));
  }, 10_000);

  it('shows every invited person who first appears in the same refresh, not only the last', async () => {
    const D = 'd'.repeat(64);
    const peers: { list: Peer[] } = { list: [{ node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null }] };
    stubHost({ peers_list: () => peers.list });
    rememberInvite(OWN, B, 'Anna', Date.now() + 86_400_000, { made: Date.now(), present: false });
    rememberInvite(OWN, D, 'Dana', Date.now() + 86_400_000, { made: Date.now(), present: false });
    await openShell();
    expect($('[data-join-notice]')).toBeNull();
    // Both reach the box before the next contacts read.
    peers.list = [...peers.list, { node_id: B, addr: null, label: null, connected: true, fingerprint: null }, { node_id: D, addr: null, label: null, connected: true, fingerprint: null }];
    await vi.advanceTimersByTimeAsync(16_000);
    await waitFor(() => expect(mount.querySelectorAll('[data-join-notice]').length).toBe(2));
    const lines = [...mount.querySelectorAll('[data-join-notice-line]')].map((e) => e.textContent);
    expect(lines.sort()).toEqual(['Anna joined', 'Dana joined']);
    // Dismissing one keeps the other.
    $<HTMLButtonElement>(`[data-join-notice="${B}"] [data-join-notice-dismiss]`)!.click();
    await waitFor(() => expect(mount.querySelectorAll('[data-join-notice]').length).toBe(1));
    expect(text('[data-join-notice-line]')).toBe('Dana joined');
  }, 10_000);

  it('does not call someone joined who was already connected when invited, until they write', async () => {
    const host = stubHost({
      peers_list: () => [
        { node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null },
        { node_id: B, addr: null, label: null, connected: true, fingerprint: null },
      ],
    });
    await invite(host, 'Anna');
    // Later contact reads still show them connected: that is old presence, not a join.
    await vi.advanceTimersByTimeAsync(31_000);
    expect($('[data-join-notice]')).toBeNull();
    // A message from them after the invite is a fresh sign: now they joined.
    host.emitLive(message('m1'));
    await waitFor(() => expect(text('[data-join-notice-line]')).toBe('Anna joined'));
  }, 10_000);

  it('a door admission from before the invite is not a join; one after it is', () => {
    const made = 1_000_000;
    rememberInvite(OWN, B, 'Anna', made + 86_400_000, { made, present: false });
    expect(takeJoined(OWN, B, { at: made - 1 })).toBeNull();
    expect(takeJoined(OWN, B, { at: made })?.name).toBe('Anna');
    // Someone already connected when invited does not join by being connected.
    rememberInvite(OWN, B, 'Anna', made + 86_400_000, { made, present: true });
    expect(takeJoined(OWN, B, { connected: true })).toBeNull();
    expect(takeJoined(OWN, B, {})?.name).toBe('Anna');
    // An invite saved before these fields existed still joins on any sign.
    localStorage.setItem('bitsov.invites.sent.v1', JSON.stringify({ [OWN]: [{ key: B, name: 'Anna', until: made }] }));
    expect(takeJoined(OWN, B, { at: 0, connected: true })?.name).toBe('Anna');
  });

  const inviter = (connected: boolean, extra: Partial<Peer> = {}): Peer => ({ node_id: C, addr: INVITER_ADDR, label: null, connected, fingerprint: null, ...extra });
  const robin: Peer = { node_id: A, addr: null, label: 'Robin', connected: true, fingerprint: null };

  it('says connected only when the box lists the inviter as connected', async () => {
    const peers = { list: [robin] };
    const host = stubHost({ peers_list: () => peers.list });
    setPetname(C, 'Anna');
    await openNewTrack(host);
    await accept();
    expect(text('[data-redeemed-line]')).toBe('Anna is saved, but not connected yet.');
    peers.list = [robin, inviter(false)];
    await vi.advanceTimersByTimeAsync(16_000);
    expect(text('[data-redeemed-line]')).toBe('Anna is saved, but not connected yet.');
    peers.list = [robin, inviter(true)];
    await vi.advanceTimersByTimeAsync(16_000);
    await waitFor(() => expect(text('[data-redeemed-line]')).toBe("You're connected with Anna."));
    // The link drops again: they were reached, so it is not "not reached yet".
    peers.list = [robin, inviter(false)];
    await vi.advanceTimersByTimeAsync(80_000);
    expect(text('[data-redeemed-line]')).toBe('Anna is saved, but not connected right now.');
    expect($('[data-redeemed-next]')).toBeNull();
  }, 15_000);

  it('after a minute without a connection says the box has not reached them, with one thing to do', async () => {
    const peers = { list: [robin] };
    const host = stubHost({ peers_list: () => peers.list });
    setPetname(C, 'Anna');
    await openNewTrack(host);
    await accept();
    peers.list = [robin, inviter(false)];
    expect($('[data-redeemed-next]')).toBeNull();
    await vi.advanceTimersByTimeAsync(76_000);
    await waitFor(() => expect(text('[data-redeemed-line]')).toBe('Your box has not reached Anna yet.'));
    expect(text('[data-redeemed-next]')).toBe('Quit BitSov and open it again to try now.');
  }, 15_000);

  it.each([
    ['a second invite after one that never worked', true, 'Your box has not reached Anna yet.'],
    ['someone the box already had', false, 'Anna is saved, but not connected right now.'],
  ])('after a minute: %s', async (_who, neverCame, words) => {
    const host = stubHost({ peers_list: () => [robin, inviter(false)] });
    setPetname(C, 'Anna');
    if (neverCame) rememberAccepted(OWN, C, { known: false });
    await openNewTrack(host);
    await accept();
    await vi.advanceTimersByTimeAsync(76_000);
    expect(text('[data-redeemed-line]')).toBe(words);
  }, 15_000);

  it.each([
    ['a message', { type: 'message', message: { id: 'c1', kind: 0, sender: C, recipient: OWN, timestamp: 1, plaintext: 'hi', payment_amount_msat: null } }],
    ['a call signal', { type: 'message', message: { id: 'c2', kind: 400, sender: C, recipient: OWN, timestamp: 1, plaintext: '{}', payment_amount_msat: null } }],
    ['an admission at the door', { type: 'membrane', event: { seq: 1, at: Date.now(), direction: 'inbound', verdict: 'admitted', code: 'admitted', kind: 0, counterparty: C, first_contact: true, required_msat: 1000, paid_msat: 1000, cap_msat: null } }],
  ])('%s from the inviter between two contact reads counts as reached, but not as connected', async (_sign, event) => {
    // They connect and leave again between two reads: the list never shows them connected.
    const host = stubHost({ peers_list: () => [robin] });
    setPetname(C, 'Anna');
    await openNewTrack(host);
    await accept();
    expect(text('[data-redeemed-line]')).toBe('Anna is saved, but not connected yet.');
    host.emitLive(event as unknown as LiveEvent);
    await vi.advanceTimersByTimeAsync(50);
    expect(text('[data-redeemed-line]')).toBe('Anna is saved, but not connected right now.');
    await vi.advanceTimersByTimeAsync(76_000);
    expect(text('[data-redeemed-line]')).toBe('Anna is saved, but not connected right now.');
    expect($('[data-redeemed-next]')).toBeNull();
  }, 15_000);

  describe('an invite act before the contacts were ever read', () => {
    /** The first contacts reads answer only when the test lets them. */
    function holdList(later: () => unknown[]) {
      const waiting: ((v: unknown) => void)[] = [];
      const state = { hold: true };
      const host = stubHost({ peers_list: () => (state.hold ? new Promise((done) => waiting.push(done)) : later()), spend_status: () => openView() });
      return { host, state, answer: (list: unknown[]) => waiting.splice(0).forEach((done) => done(list)) };
    }
    async function openHeld() {
      mount = document.createElement('div');
      document.body.appendChild(mount);
      dispose = render(() => <App />, mount);
      const confirm = (b: Element) => /I understand/.test(b.textContent ?? '');
      await waitFor(() => expect([...mount.querySelectorAll('button')].some(confirm)).toBe(true));
      [...mount.querySelectorAll<HTMLButtonElement>('button')].find(confirm)!.click();
      await waitFor(() => expect($('[data-track="new"]')).not.toBeNull());
      $<HTMLButtonElement>('[data-track="new"]')!.click();
      await pick('accept');
      await waitFor(() => expect(text('[data-invite-accept-submit]')).toBe('Accept invite'), { timeout: 5000 });
    }

    it.each([
      ['the list asked for before the act arrives first', true],
      ['only the list asked for after the act arrives', false],
    ])('someone new is "not reached yet" once the list is there: %s', async (_order, oldFirst) => {
      const { state, answer } = holdList(() => [robin, inviter(false)]);
      setPetname(C, 'Anna');
      await openHeld();
      await accept();
      expect(text('[data-redeemed-line]')).toBe('Anna is saved.');
      if (oldFirst) {
        // It speaks of before the act, and decides nothing.
        answer([robin]);
        await vi.advanceTimersByTimeAsync(50);
        expect(text('[data-redeemed-line]')).not.toContain('not connected right now');
      }
      state.hold = false;
      answer([robin, inviter(false)]);
      await vi.advanceTimersByTimeAsync(76_000);
      await waitFor(() => expect(text('[data-redeemed-line]')).toBe('Your box has not reached Anna yet.'));
      expect(text('[data-redeemed-next]')).toBe('Quit BitSov and open it again to try now.');
    }, 20_000);

    it('someone the box has a session with was reached before: never "not reached yet"', async () => {
      const { state, answer } = holdList(() => [robin, inviter(false, { session: true })]);
      setPetname(C, 'Anna');
      await openHeld();
      await accept();
      state.hold = false;
      answer([robin, inviter(false, { session: true })]);
      await vi.advanceTimersByTimeAsync(76_000);
      expect(text('[data-redeemed-line]')).toBe('Anna is saved, but not connected right now.');
      expect(notReachedSinceInvite(OWN, C)).toBe(false);
    }, 20_000);

    it.each([
      ['not listed (an older box lists them after a restart)', null, true],
      // A newer box lists the invited person at once, without an address and never connected.
      ['listed by the invitation itself', {}, true],
      ['listed with a session: reached before', { session: true }, false],
      ['connected', { connected: true }, false],
    ] as const)('an invitation made then: the person is %s', async (_who, shape, notReached) => {
      const now = () => [robin, ...(shape ? [{ node_id: B, addr: '0.0.0.0:0', label: null, connected: false, fingerprint: 'bbbbbbbb', session: false, ...shape }] : [])];
      const { state, answer } = holdList(now);
      await openHeld();
      await pick('add');
      type('[data-invitee]', B);
      type('[data-addr]', INVITER_ADDR);
      $<HTMLButtonElement>('[data-invite-create-submit]')!.click();
      await waitFor(() => expect($('[data-invite-link]')).not.toBeNull());
      expect(notReachedSinceInvite(OWN, B)).toBe(false);
      state.hold = false;
      answer(now());
      await vi.advanceTimersByTimeAsync(16_000);
      await waitFor(() => expect(notReachedSinceInvite(OWN, B)).toBe(notReached));
    }, 20_000);

    it('a message from them meanwhile settles it: they were reached', async () => {
      const { host, state, answer } = holdList(() => [robin, inviter(false)]);
      setPetname(C, 'Anna');
      await openHeld();
      await accept();
      host.emitLive({ type: 'message', message: { id: 'c1', kind: 0, sender: C, recipient: OWN, timestamp: Date.now(), plaintext: 'hi', payment_amount_msat: null } } as LiveEvent);
      state.hold = false;
      answer([robin, inviter(false)]);
      await vi.advanceTimersByTimeAsync(76_000);
      expect(text('[data-redeemed-line]')).toBe('Anna is saved, but not connected right now.');
    }, 20_000);
  });

  it('makes no claim about the connection while the box cannot be read', async () => {
    const state = { fail: false };
    const host = stubHost({ peers_list: () => { if (state.fail) throw 'peers failed'; return [robin]; } });
    setPetname(C, 'Anna');
    await openNewTrack(host);
    state.fail = true;
    await vi.advanceTimersByTimeAsync(16_000);
    host.spend.v = openView();
    await waitFor(() => expect(text('[data-invite-accept-submit]')).toBe('Accept invite'), { timeout: 5000 });
    await accept();
    await vi.advanceTimersByTimeAsync(76_000);
    expect(text('[data-redeemed-line]')).toBe('Anna is saved.');
  }, 15_000);

  it.each(['box.example.org:9736', '127.0.0.1:9736', '0.0.0.0:9736'])('says the invite cannot work when its address cannot be dialled (%s)', async (addr) => {
    const host = stubHost({ invite_redeem: () => ({ inviter_pubkey: C, addr }) });
    setPetname(C, 'Anna');
    await openNewTrack(host);
    await accept();
    expect(text('[data-redeemed-line]')).toBe('Anna is saved, but the address in the invite can’t be used.');
    expect(text('[data-redeemed-next]')).toBe('Ask them for a new invite.');
  }, 10_000);

  const addr = () => $<HTMLInputElement>('[data-addr]')!;
  const create = () => $<HTMLButtonElement>('[data-invite-create-submit]')!.click();

  it('starts the form with this Mac’s private-network address and says who it works for', async () => {
    const host = stubHost({ invite_address_mine: () => MAC_ADDR });
    await openNewTrack(host, 'add');
    await waitFor(() => expect(addr().value).toBe(MAC_ADDR));
    expect(text('[data-addr-note]')).toBe('This address only works on the same private network, such as Tailscale.');
    type('[data-invitee]', B);
    create();
    await waitFor(() => expect(host.used('invite_create')).toHaveLength(1));
    expect(host.used('invite_create')[0].args!.addr).toBe(MAC_ADDR);
  }, 10_000);

  it('starts with the box’s own card address when it has one', async () => {
    const host = stubHost({
      introduction_mine: () => ({ node_id: OWN, endpoint: '203.0.113.7:9736' }),
      invite_address_mine: () => MAC_ADDR,
    });
    await openNewTrack(host, 'add');
    await waitFor(() => expect(addr().value).toBe('203.0.113.7:9736'));
    expect(text('[data-addr-note]')).toBe('A public address needs port 9736 open in your router.');
  }, 10_000);

  it('never replaces what the person typed', async () => {
    let answer: (v: string) => void = () => {};
    const host = stubHost({ invite_address_mine: () => new Promise<string>((done) => { answer = done; }) });
    await openNewTrack(host, 'add');
    type('[data-addr]', HOME_ADDR);
    answer(MAC_ADDR);
    await vi.advanceTimersByTimeAsync(50);
    expect(addr().value).toBe(HOME_ADDR);
    expect(text('[data-addr-note]')).toBe('This address only works in the same home.');
  }, 10_000);

  it.each([
    ['127.0.0.1:9736', 'This address only reaches this computer. Use your box’s network address.'],
    ['0.0.0.0:9736', 'No box can be reached at this address. Use another one.'],
    ['255.255.255.255:9736', 'No box can be reached at this address. Use another one.'],
    ['box.example.org:9736', 'A name does not work here. Use the numbers, like 203.0.113.7:9736.'],
    ['203.0.113.7', 'Write numbers and a port, like 203.0.113.7:9736.'],
  ])('refuses %s in plain words and makes no invite', async (value, words) => {
    const host = stubHost();
    await openNewTrack(host, 'add');
    type('[data-invitee]', B);
    type('[data-addr]', value);
    // Not while the person is still typing.
    expect($('[data-addr-refused]')).toBeNull();
    create();
    await waitFor(() => expect(text('[data-addr-refused]')).toBe(words));
    expect(host.used('invite_create')).toHaveLength(0);
    // A new address clears the refusal, and then the invite is made.
    type('[data-addr]', '203.0.113.7:9736');
    expect($('[data-addr-refused]')).toBeNull();
    create();
    await waitFor(() => expect(host.used('invite_create')).toHaveLength(1));
  }, 10_000);

  it('refuses a bad address before asking for an approval', async () => {
    const host = stubHost();
    await openShell();
    $<HTMLButtonElement>('[data-track="new"]')!.click();
    await pick('add');
    type('[data-addr]', '127.0.0.1:9736');
    create();
    await waitFor(() => expect($('[data-addr-refused]')).not.toBeNull());
    expect(host.used('spend_request')).toHaveLength(0);
  }, 10_000);

  describe('a contact the box has never reached', () => {
    const offline = { code: 'not_dispatched', message: 'They’re offline. Nothing was sent or paid.' };
    async function openInviter(peer: Partial<Peer>, known: boolean, overrides: Record<string, Reply> = {}) {
      const host = stubHost({
        peers_list: () => [robin, inviter(false, peer)],
        price_quote: (args) => {
          if (args?.peer === C) throw '/pricing failed (400): Recipient is offline. Message will be queued';
          return { kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false };
        },
        ...overrides,
      });
      setPetname(C, 'Anna');
      if (known) rememberAccepted(OWN, C, { known: false });
      await openShell();
      $<HTMLButtonElement>(`[data-track="peer:${C}"]`)!.click();
      await waitFor(() => expect($(`[data-track="peer:${C}"]`)?.getAttribute('aria-current')).toBe('true'));
      return host;
    }

    it('says the box has not reached them, not that they are offline', async () => {
      await openInviter({}, true);
      await waitFor(() => expect(mount.textContent).toContain('Your box has not reached Anna yet.'));
      expect(mount.textContent).not.toContain('Anna is offline. Try again');
    }, 10_000);

    it.each([
      ['no invite on this device says so', {}, false, {}],
      ['the box holds a session with them', { session: true }, true, {}],
      ['there are messages with them', {}, true, { messages_list: (args?: Record<string, unknown>) => (args?.peer === C ? [{ id: 'm0', kind: 0, sender: C, recipient: OWN, timestamp: 1, plaintext: 'hi', payment_amount_msat: null }] : []) }],
    ] as const)('keeps "offline" when %s', async (_why, peer, known, overrides) => {
      await openInviter(peer, known, overrides);
      await waitFor(() => expect(mount.textContent).toContain('Anna is offline. Try again when they are online.'));
      expect(mount.textContent).not.toContain('has not reached Anna');
    }, 10_000);

    it('works the words out when they are shown: a quote before the history, then a message, then a link', async () => {
      const peers = { list: [robin, inviter(false)] };
      let history: (m: unknown[]) => void = () => {};
      const priced = { kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false };
      const host = await openInviter({}, true, {
        peers_list: () => peers.list,
        messages_list: (args) => (args?.peer === C ? new Promise((done) => { history = done; }) : []),
        price_quote: (args) => {
          if (args?.peer === C && !peers.list[1].connected) throw '/pricing failed (400): Recipient is offline. Message will be queued';
          return priced;
        },
      });
      await waitFor(() => expect(mount.textContent).toContain('Your box has not reached Anna yet.'));
      // Their earlier message loads: the box did reach them once.
      history([{ id: 'm0', kind: 0, sender: C, recipient: OWN, timestamp: 1, plaintext: 'hi', payment_amount_msat: null }]);
      await waitFor(() => expect(mount.textContent).toContain('Anna is offline. Try again when they are online.'));
      expect(mount.textContent).not.toContain('has not reached Anna');
      // The link comes up: the price is read again, and nothing says offline.
      const reads = () => host.used('price_quote').filter((c) => c.args?.peer === C).length;
      const before = reads();
      peers.list = [robin, inviter(true)];
      await vi.advanceTimersByTimeAsync(16_000);
      await waitFor(() => expect(mount.textContent).not.toContain('Anna is offline'));
      expect(reads()).toBe(before + 1);
      expect(mount.textContent).not.toContain('has not reached Anna');
    }, 20_000);

    it('a refused send kept in the thread follows what is known later', async () => {
      const peers = { list: [robin, inviter(false)] };
      await openInviter({}, true, {
        peers_list: () => peers.list,
        price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
        message_send: () => { throw offline; },
        spend_status: () => openView(),
      }).then(async (host) => {
        type('[data-message-draft]', 'hello');
        await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false), { timeout: 8000 });
        $<HTMLButtonElement>('[data-send]')!.click();
        await waitFor(() => expect(text('[data-failed-reason]')).toContain('Your box has not reached Anna yet. Nothing was sent or paid.'), { timeout: 5000 });
        host.emitLive({ type: 'message', message: { id: 'c1', kind: 0, sender: C, recipient: OWN, timestamp: Date.now(), plaintext: 'hi', payment_amount_msat: null } } as LiveEvent);
        await waitFor(() => expect(text('[data-failed-reason]')).toContain('They’re offline. Nothing was sent or paid.'));
        expect(mount.textContent).not.toContain('has not reached Anna');
        // They connect: the card says what was true then and what is true now. Nothing is sent by itself.
        peers.list = [robin, inviter(true)];
        await vi.advanceTimersByTimeAsync(16_000);
        await waitFor(() => expect(text('[data-failed-reason]')).toContain('Anna was offline. Nothing was sent or paid. They are connected now.'));
        expect(mount.textContent).not.toContain('They’re offline');
        expect(host.used('message_send')).toHaveLength(1);
      });
    }, 20_000);

    it('an unsent card says they are connected now, and its button only puts the words back', async () => {
      // Listed as connected at the press: while the list has them away, Send is "Send when they are back".
      const peers = { list: [robin, inviter(true)] };
      let refuse: () => void = () => {};
      const host = await openInviter({}, false, {
        peers_list: () => peers.list,
        price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
        message_send: () => new Promise((_done, fail) => { refuse = () => fail(offline); }),
        spend_status: () => openView(),
      });
      type('[data-message-draft]', 'first');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false), { timeout: 8000 });
      $<HTMLButtonElement>('[data-send]')!.click();
      await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5000 });
      peers.list = [robin, inviter(false)];
      await vi.advanceTimersByTimeAsync(16_000);
      type('[data-message-draft]', 'second');
      refuse();
      await waitFor(() => expect(text('[data-unsent-reason]')).toBe('They’re offline. Nothing was sent or paid.'));
      expect(text('[data-unsent-restore]')).toBe('Put back to edit');
      peers.list = [robin, inviter(true)];
      await vi.advanceTimersByTimeAsync(16_000);
      await waitFor(() => expect(text('[data-unsent-reason]')).toBe('Anna was offline. Nothing was sent or paid. They are connected now.'));
      expect(text('[data-unsent-restore]')).toBe('Put back to send');
      type('[data-message-draft]', '');
      $<HTMLButtonElement>('[data-unsent-restore]')!.click();
      await waitFor(() => expect($<HTMLTextAreaElement>('[data-message-draft]')!.value).toBe('first'));
      await vi.advanceTimersByTimeAsync(2000);
      expect(host.used('message_send')).toHaveLength(1);
    }, 20_000);

    /** Anna's send is refused while she is listed as connected, and no later list ever says more about her. */
    async function refusedWhileListed(overrides: Record<string, Reply> = {}) {
      const state = { hold: false };
      const priced = { kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false };
      const host = await openInviter({}, false, {
        peers_list: () => (state.hold ? new Promise(() => {}) : [robin, inviter(true)]),
        price_quote: () => priced,
        message_send: () => { throw offline; },
        spend_status: () => openView(),
        ...overrides,
      });
      type('[data-message-draft]', 'hello');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false), { timeout: 8000 });
      $<HTMLButtonElement>('[data-send]')!.click();
      // The list is read again after the refusal and still has her: she is connected now.
      await waitFor(() => expect(text('[data-failed-reason]')).toContain('They are connected now.'), { timeout: 5000 });
      state.hold = true;
      return { host, priced, state };
    }
    const openChat = async (id: string) => {
      $<HTMLButtonElement>(`[data-track="peer:${id}"]`)!.click();
      await waitFor(() => expect($(`[data-track="peer:${id}"]`)?.getAttribute('aria-current')).toBe('true'));
    };

    it('a price refusal that comes after its chat was left says nothing new about anyone', async () => {
      let refuse: () => void = () => {};
      const slow = { on: false };
      await refusedWhileListed({
        price_quote: () => (slow.on ? new Promise((_done, fail) => { refuse = () => fail('/pricing failed (400): Recipient is offline.'); })
          : { kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
      });
      slow.on = true;
      await openChat(A);
      const late = refuse;
      await openChat(C);
      late();
      await vi.advanceTimersByTimeAsync(100);
      expect(text('[data-failed-reason]')).toContain('They are connected now.');
    }, 20_000);

    it.each([
      ['the call price', 'call_quote'],
      ['the message price', 'price_quote'],
    ])('a refusal of %s that was asked before the newest contacts read says nothing new', async (_what, cmd) => {
      const slow = { on: false };
      const late: (() => void)[] = [];
      const priced = { kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false };
      const answers = (normal: () => unknown) => (args?: Record<string, unknown>) => (slow.on && args?.peer === C
        ? new Promise((_done, fail) => { late.push(() => fail('/pricing failed (400): Recipient is offline.')); }) : normal());
      const { host, state } = await refusedWhileListed({
        price_quote: cmd === 'price_quote' ? answers(() => priced) : () => priced,
        ...(cmd === 'call_quote' ? { call_quote: answers(() => { throw 'no call price'; }) } : {}),
      });
      // Asked now, answered only after the box has listed them as connected once more.
      slow.on = true;
      await openChat(A);
      await openChat(C);
      await waitFor(() => expect(late.length).toBeGreaterThan(0));
      state.hold = false;
      const reads = host.used('peers_list').length;
      await vi.advanceTimersByTimeAsync(16_000);
      await waitFor(() => expect(host.used('peers_list').length).toBeGreaterThan(reads));
      state.hold = true;
      const before = host.used('peers_list').length;
      late.forEach((refuse) => refuse());
      await vi.advanceTimersByTimeAsync(100);
      expect(text('[data-failed-reason]')).toContain('They are connected now.');
      // Nor does it ask the box for its contacts again.
      expect(host.used('peers_list').length).toBe(before);
    }, 20_000);

    it('a contacts read that answers after a newer one does not put the old list back', async () => {
      const slow = { on: false, refuse: false };
      const late: (() => void)[] = [];
      const { host, state } = await refusedWhileListed({
        peers_list: () => (slow.on ? new Promise((done) => { late.push(() => done([robin, inviter(false)])); }) : [robin, inviter(true)]),
        price_quote: (args) => {
          if (slow.refuse && args?.peer === A) throw '/pricing failed (400): Recipient is offline.';
          return { kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false };
        },
      });
      state.hold = false;
      const reads = () => host.used('peers_list').length;
      // The regular read is asked and does not answer yet.
      slow.on = true;
      await vi.advanceTimersByTimeAsync(16_000);
      await waitFor(() => expect(late.length).toBe(1));
      // A refusal asks for the list again, and that one answers at once.
      slow.on = false;
      slow.refuse = true;
      const before = reads();
      await openChat(A);
      await waitFor(() => expect(reads()).toBe(before + 1));
      await openChat(C);
      late[0]();
      await vi.advanceTimersByTimeAsync(100);
      expect(text('[data-failed-reason]')).toContain('They are connected now.');
    }, 20_000);

    it('a refusal from one person does not make another look away', async () => {
      const quotes = { refuse: false };
      const { priced } = await refusedWhileListed({
        price_quote: (args) => {
          if (quotes.refuse && args?.peer === A) throw '/pricing failed (400): Recipient is offline.';
          return { kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false };
        },
      });
      expect(priced).toBeTruthy();
      quotes.refuse = true;
      await openChat(A);
      // Robin was just refused, and no list has been read since: not "connected now".
      await waitFor(() => expect(mount.textContent).toContain('Robin is offline. Try again when they are online.'));
      await openChat(C);
      expect(text('[data-failed-reason]')).toContain('They are connected now.');
    }, 20_000);

    it('a refused quote does not start a round of reads', async () => {
      const refused = () => { throw '/pricing failed (400): Recipient is offline. Message will be queued'; };
      const host = await openInviter({}, false, { price_quote: refused, call_quote: refused, first_contact_quote: refused });
      await vi.advanceTimersByTimeAsync(1000);
      const count = (cmd: string) => host.used(cmd).length;
      const before = { call: count('call_quote'), price: count('price_quote'), peers: count('peers_list') };
      await vi.advanceTimersByTimeAsync(60_000);
      expect(count('call_quote')).toBe(before.call);
      // Only the regular contacts reads.
      expect(count('peers_list') - before.peers).toBeLessThanOrEqual(5);
      expect(count('price_quote') - before.price).toBeLessThanOrEqual(2);
    }, 20_000);

    it('does not call them connected from a list read before the refusal', async () => {
      const peers = { list: [robin, inviter(true)], hold: false };
      const host = await openInviter({}, false, {
        peers_list: () => (peers.hold ? new Promise(() => {}) : peers.list),
        price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
        message_send: () => { peers.hold = true; throw offline; },
        spend_status: () => openView(),
      });
      type('[data-message-draft]', 'hello');
      await waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false), { timeout: 8000 });
      $<HTMLButtonElement>('[data-send]')!.click();
      await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5000 });
      await waitFor(() => expect(text('[data-failed-reason]')).toBe('They’re offline. Nothing was sent or paid.'));
    }, 20_000);

    it('says the same when a send is refused', async () => {
      const host = await openInviter({}, true, {
        price_quote: () => ({ kind: 0, own_msat: 1000, peer_msat: 2000, peer_age_secs: 30, max_routing_fee_msat: 0, peer_stale: false }),
        message_send: () => { throw offline; },
        spend_status: () => openView(),
      });
      const send = () => $<HTMLButtonElement>('[data-send]')!;
      await waitFor(() => expect($('[data-message-draft]')).not.toBeNull());
      type('[data-message-draft]', 'hello');
      await waitFor(() => expect(send().disabled).toBe(false), { timeout: 8000 });
      // Never reached is not "away": nothing offers to send when they are back.
      expect($('[data-send-when-back]')).toBeNull();
      send().click();
      await waitFor(() => expect(host.used('message_send')).toHaveLength(1), { timeout: 5000 });
      await waitFor(() => expect(mount.textContent).toContain('Your box has not reached Anna yet. Nothing was sent or paid.'));
      expect(mount.textContent).not.toContain('They’re offline');
    }, 20_000);
  });

  it('contact is a one-way step: once seen, no later invite or list makes them "never reached", in any order', () => {
    const plain = { node_id: B, connected: false, session: false };
    let clock = 0;
    const contact: Record<string, () => void> = {
      'a message': () => { markReached(OWN, B); takeJoined(OWN, B, {}); },
      'a connection': () => { markReached(OWN, B); takeJoined(OWN, B, { connected: true }); },
      'a list with a session': () => { decideKnownLater(OWN, B, 'sent', ++clock); decideKnownFrom(OWN, [{ ...plain, session: true }], ++clock); },
    };
    const other: Record<string, () => void> = {
      'invited, list not read': () => { rememberInvite(OWN, B, 'Bo', 1, { made: 1, present: false }); decideKnownLater(OWN, B, 'sent', ++clock); },
      'invited as someone new': () => rememberInvite(OWN, B, 'Bo', 1, { made: 1, present: false, known: false }),
      'accepted, list not read': () => decideKnownLater(OWN, B, 'accepted', ++clock),
      'accepted as someone new': () => rememberAccepted(OWN, B, { known: false }),
      'a list without a session': () => decideKnownFrom(OWN, [plain], ++clock),
    };
    const orders = (names: string[], length: number): string[][] => (length === 0 ? [[]] : orders(names, length - 1).flatMap((o) => names.map((n) => [...o, n])));
    const all = { ...contact, ...other };
    let checked = 0;
    for (const order of orders(Object.keys(all), 4)) {
      resetSentInvitesForTests();
      let seen = false;
      for (const step of order) {
        all[step]();
        seen ||= step in contact;
        if (seen) expect(notReachedSinceInvite(OWN, B), order.join(' > ')).toBe(false);
      }
      checked++;
    }
    expect(checked).toBe(8 ** 4);
    // Without any contact, someone new is still "never reached" once that is known.
    resetSentInvitesForTests();
    other['invited, list not read']();
    expect(notReachedSinceInvite(OWN, B)).toBe(false);
    other['a list without a session']();
    expect(notReachedSinceInvite(OWN, B)).toBe(true);
    // An earlier "already a contact" is not undone by an invite made before the list was read.
    resetSentInvitesForTests();
    rememberInvite(OWN, B, 'Bo', 1, { made: 1, present: false, known: true });
    other['invited, list not read']();
    other['a list without a session']();
    expect(notReachedSinceInvite(OWN, B)).toBe(false);
  });

  it('remembers an accepted invite until the box has reached the inviter', () => {
    rememberAccepted(OWN, C, { known: false });
    expect(notReachedSinceInvite(OWN, C)).toBe(true);
    markReached(OWN, C);
    expect(notReachedSinceInvite(OWN, C)).toBe(false);
    // Someone the box already had is not "never reached".
    rememberAccepted(OWN, C, { known: true });
    expect(notReachedSinceInvite(OWN, C)).toBe(false);
    // The inviter's side: only an invite to someone new, until they join. Older records say nothing.
    rememberInvite(OWN, B, 'Anna', 1, { made: 1, present: false });
    expect(notReachedSinceInvite(OWN, B)).toBe(false);
    rememberInvite(OWN, D_KEY, 'Dana', 1, { made: 1, present: false, known: false });
    expect(notReachedSinceInvite(OWN, D_KEY)).toBe(true);
    // Invited again before they ever came: still never reached.
    rememberInvite(OWN, D_KEY, 'Dana', 2, { made: 2, present: false, known: true });
    expect(notReachedSinceInvite(OWN, D_KEY)).toBe(true);
    // A sign that is no join yet (an admission from before the invite) still shows they were reached.
    markReached(OWN, D_KEY);
    expect(notReachedSinceInvite(OWN, D_KEY)).toBe(false);
    expect(takeJoined(OWN, D_KEY, { at: 2 })?.name).toBe('Dana');
  });

  it('says nothing for a sender nobody invited', async () => {
    const host = stubHost();
    await openShell();
    host.emitLive(message('m1'));
    await vi.advanceTimersByTimeAsync(50);
    expect($('[data-join-notice]')).toBeNull();
    expect(petnameOf(B)).toBeNull();
  }, 10_000);
});

describe('at your door', () => {
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;
  afterEach(() => {
    dispose?.();
    mount?.remove();
    setLanguagePref('en');
    resetContactsForTests();
  });
  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => mount.querySelector<T>(sel);

  function start() {
    resetContactsForTests();
    const source = sampleSource({ firstLiveMs: 1e9, organism: 'v2' });
    source.onLive = (handler) => {
      handler({ type: 'link', state: 'open', detail: null });
      return Promise.resolve(() => {});
    };
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <ControlCenter source={source} active={true} ready={true} error={null} ownId={SAMPLE_OWN_ID} firstRun={<span />} />, mount);
  }

  it.each([
    ['en', 'Add as contact', 'Save'],
    ['da', 'Tilføj som kontakt', 'Gem'],
  ] as const)('a stranger at the door can be kept as a named contact, with no approval (%s)', async (lang, add, save) => {
    setLanguagePref(lang);
    start();
    await vi.waitFor(() => expect($(`[data-door-add="${SAMPLE_STRANGER}"]`)).not.toBeNull());
    const button = $<HTMLButtonElement>(`[data-door-add="${SAMPLE_STRANGER}"]`)!;
    expect(button.textContent).toBe(add);
    // Not inside the row's own button.
    expect(button.closest('[data-door-track]')).toBeNull();
    button.click();
    const input = await vi.waitFor(() => {
      const el = $<HTMLInputElement>(`[data-door-add-name="${SAMPLE_STRANGER}"]`);
      expect(el).not.toBeNull();
      return el!;
    });
    input.value = 'Maya';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const saveBtn = $<HTMLButtonElement>(`[data-door-add-save="${SAMPLE_STRANGER}"]`)!;
    expect(saveBtn.textContent).toBe(save);
    saveBtn.click();
    await vi.waitFor(() => expect(petnameOf(SAMPLE_STRANGER)).toBe('Maya'));
    // The row now shows the name, and the action is gone: it is a contact.
    await vi.waitFor(() => expect($(`[data-door-track="peer:${SAMPLE_STRANGER}"] [data-door-track-name]`)!.textContent).toBe('Maya'));
    expect($(`[data-door-add="${SAMPLE_STRANGER}"]`)).toBeNull();
    // No approval or spend was asked for.
    expect($('[data-approval]')).toBeNull();
  });

  it('shows no add action for a door row that already has a name', async () => {
    start();
    setPetname(SAMPLE_STRANGER, 'Maya');
    await vi.waitFor(() => expect($(`[data-door-track="peer:${SAMPLE_STRANGER}"]`)).not.toBeNull());
    expect($(`[data-door-add="${SAMPLE_STRANGER}"]`)).toBeNull();
  });
});
