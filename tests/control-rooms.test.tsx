import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../src/App';
import type { PairingView } from '../src/onboarding/pairing';
import type { BudgetView, LiveEvent, Message, PriceQuote, SendReceipt, SpendView } from '../src/control/types';
import {
  admitRoom, leaveRoom, localRooms, makeRoster, newMsgId, newRoom, parseRoomChat, planLegs, planTotal, rememberRoom, resetRooms, roomChatText, roomIdOf, roomOf,
  roomRefusalWords, roomThread, sendRoom, SKIP, verifyRoom,
  type LegPlan, type MemberInfo, type RoomBinding,
} from '../src/control/room';
import { resetContactsForTests, setPetname } from '../src/control/petnames';
import { setLanguagePref } from '../src/i18n';

const OWN = '1'.repeat(64);
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const C = 'c'.repeat(64);
const D = 'd'.repeat(64);
const SALT = '07'.repeat(16);
const MSG = '00112233445566778899aabbccddeeff';
/** A room as the genome builds it: sorted roster, a salt, and the id that commits to both. */
const bind = async (roster: string[], salt = SALT): Promise<RoomBinding> => ({ id: await roomIdOf(roster, salt), roster, salt });
const quote = (peer_msat: number): PriceQuote => ({ kind: 0, own_msat: 1000, peer_msat, peer_age_secs: 30, peer_stale: false, max_routing_fee_msat: 500 });
const ok: MemberInfo = { contact: true, connected: true, rooms: true, session: true };
const receipt = (recipient: string, max: number, n = 1): SendReceipt => ({
  message_id: `r${n}`, recipient, is_room: false, delivered: true, accepted: true, amount_msat: max - 500, total_msat: max, max_routing_fee_msat: 500, sent_at_ms: Date.now(),
});

describe('room chat format', () => {
  let room: RoomBinding;
  beforeAll(async () => { room = await bind([OWN, A, B]); });
  it('the id is the genome’s: SHA-256 of the domain, the roster size, each sorted member and the salt', async () => {
    // konsensus-core payloads::room::the_room_id_commits_to_the_roster_and_salt: nodes [1;32],[2;32],[3;32], salt [7;16].
    const node = (b: number) => b.toString(16).padStart(2, '0').repeat(32);
    expect(await roomIdOf([node(1), node(2), node(3)], '07'.repeat(16))).toBe('ae52d5b56fbe295723d99bf99eded3910ed3fcffe4ee8daf054edc479a0e9be6');
    const one = await newRoom(OWN, [B, A]);
    const two = await newRoom(OWN, [A, B]);
    expect(one.roster).toEqual([OWN, A, B]);
    expect(one.salt).toMatch(/^[0-9a-f]{32}$/);
    expect(one.id).not.toBe(two.id);
    expect(await verifyRoom(one)).toBe(true);
  });
  it('a room id names exactly one roster and salt: any other is not that room', async () => {
    expect(await verifyRoom(room)).toBe(true);
    expect(await verifyRoom({ ...room, roster: [OWN, A, C] })).toBe(false);
    expect(await verifyRoom({ ...room, roster: [OWN, A] })).toBe(false);
    expect(await verifyRoom({ ...room, roster: [OWN, A, B, C] })).toBe(false);
    expect(await verifyRoom({ ...room, salt: '08'.repeat(16) })).toBe(false);
    expect(await verifyRoom({ ...room, id: 'ab'.repeat(32) })).toBe(false);
  });
  it('round-trips exactly the binding the node checks, with one msg id', () => {
    const pt = roomChatText(room, MSG, 'hello');
    expect(JSON.parse(pt)).toEqual({ v: 1, room: { id: room.id, roster: [OWN, A, B], salt: SALT }, msg: MSG, text: 'hello' });
    expect(parseRoomChat(0, pt)).toEqual({ room, msg: MSG, text: 'hello' });
    expect(newMsgId()).toMatch(/^[0-9a-f]{32}$/);
    expect(newMsgId()).not.toBe(newMsgId());
  });
  it('is as strict as the node: unknown fields, a missing salt or msg, unsorted or oversized rosters, bad ids, other kinds and empty text are not room chats', () => {
    const chat = (over: Record<string, unknown>, r: Record<string, unknown> = room) => JSON.stringify({ v: 1, room: r, msg: MSG, text: 'x', ...over });
    const bad = [
      chat({ extra: 1 }),
      chat({}, { ...room, name: 'n' }),
      chat({}, { id: room.id, roster: room.roster }),
      chat({}, { ...room, salt: '07' }),
      chat({}, { ...room, id: room.id.slice(0, 32) }),
      chat({}, { ...room, id: room.id.toUpperCase() }),
      chat({}, { ...room, roster: [A, OWN] }),
      chat({}, { ...room, roster: [OWN, A, B, C, D] }),
      chat({}, { ...room, roster: [OWN] }),
      chat({ v: 2 }),
      chat({ text: '' }),
      chat({ msg: 'ABC' }),
      chat({ msg: MSG.toUpperCase() }),
      JSON.stringify({ v: 1, room, text: 'x' }),
      'plain words',
    ];
    for (const pt of bad) expect(parseRoomChat(0, pt), pt).toBeNull();
    // Unicode space is not JSON whitespace: the genome's parser refuses it too.
    expect(parseRoomChat(0, `\u00a0${roomChatText(room, MSG, 'x')}`)).toBeNull();
    expect(parseRoomChat(400, roomChatText(room, MSG, 'x'))).toBeNull();
  });
  it('legal JSON whitespace around the binding is still a room chat, as the genome reads it', () => {
    const pt = roomChatText(room, MSG, 'hello');
    for (const ws of [' ', '\n', '\t', '\r\n ', '  \n\t']) {
      expect(parseRoomChat(0, `${ws}${pt}`), JSON.stringify(ws)).toEqual({ room, msg: MSG, text: 'hello' });
      expect(parseRoomChat(0, `${ws}${pt}${ws}`), JSON.stringify(ws)).not.toBeNull();
    }
  });
  it('a chat counts only when its roster holds the sender and us', async () => {
    const m = (sender: string, r: RoomBinding): Message => ({ id: 'm', kind: 0, sender, recipient: OWN, timestamp: 1, plaintext: roomChatText(r, MSG, 'x'), payment_amount_msat: 0 });
    const withA = await bind([OWN, A]);
    expect(roomOf(m(A, withA), OWN)).not.toBeNull();
    expect(roomOf(m(C, withA), OWN)).toBeNull();
    expect(roomOf(m(A, await bind([A, B])), OWN)).toBeNull();
  });
  it('a roster is us and the picks, lowercase, deduplicated and sorted', () => {
    expect(makeRoster(OWN, [B, A.toUpperCase(), B])).toEqual([OWN, A, B]);
  });
  it('our copies of one message (same msg) are one entry, however far apart they were sent, wherever they came from', () => {
    const mine = (id: string, recipient: string, timestamp: number, msg = MSG, over: Partial<Message> = {}): Message =>
      ({ id, kind: 0, sender: OWN, recipient, timestamp, plaintext: roomChatText(room, msg, 'x'), payment_amount_msat: recipient === A ? 2000 : 3000, ...over });
    // Leg by leg, the second resent much later: one entry, at its newest copy.
    const legs = roomThread([mine('1', A, 1000), mine('2', B, 600_000)], OWN);
    expect(legs).toHaveLength(1);
    expect(legs[0]).toMatchObject({ timestamp: 600_000, paidMsat: 5000, ids: ['1', '2'] });
    expect(legs[0].copies.map((c) => c.recipient)).toEqual([A, B]);
    // The same words twice are two messages.
    expect(roomThread([mine('1', A, 1000), mine('3', A, 1001, 'ff'.repeat(16))], OWN)).toHaveLength(2);
    // The node's entry (recipient = the room, every copy) and a copy-less echo of one copy: still one entry, two copies.
    const entry = mine('2', room.id, 600_000, MSG, { payment_amount_msat: 5000, copies: [{ recipient: A, id: '1', payment_amount_msat: 2000 }, { recipient: B, id: '2', payment_amount_msat: 3000 }] });
    const both = roomThread([entry, mine('1', A, 1000)], OWN);
    expect(both).toHaveLength(1);
    expect(both[0]).toMatchObject({ paidMsat: 5000, timestamp: 600_000 });
    expect(both[0].copies).toHaveLength(2);
    // Theirs: one entry per sender, at what it paid us.
    const theirs: Message = { id: 'in', kind: 0, sender: A, recipient: OWN, timestamp: 5, plaintext: roomChatText(room, MSG, 'hey'), payment_amount_msat: 2000 };
    expect(roomThread([theirs, mine('1', A, 1000)], OWN).map((e) => [e.sender, e.text, e.paidMsat])).toEqual([[A, 'hey', 2000], [OWN, 'x', 2000]]);
  });
  it('a member’s node refusing our paid copy reads as a sentence, never a code', () => {
    for (const code of ['room_binding_invalid', 'room_sender_not_member', 'room_recipient_not_member', 'room_binding_unsupported', 'room_member_no_session']) {
      const words = roomRefusalWords(`${code}: invalid room binding: room id does not commit to this roster and salt`);
      expect(words).toMatch(/^[A-Z].*\.$/);
      expect(words).not.toMatch(/room_|commit/);
    }
    expect(roomRefusalWords('price too high')).toBeNull();
    expect(roomRefusalWords(null)).toBeNull();
  });
});

describe('room cost preview', () => {
  const info = (map: Record<string, MemberInfo | undefined>) => (p: string) => map[p];
  it('each member pays their own chat price and its fee ceiling; the total is their sum', () => {
    const legs = planLegs([OWN, A, B], OWN, info({ [A]: ok, [B]: ok }), { [A]: quote(2000), [B]: quote(3000) });
    expect(legs).toEqual([
      { peer: A, state: 'pay', msat: 2500, estimate: false },
      { peer: B, state: 'pay', msat: 3500, estimate: false },
    ]);
    expect(planTotal(legs)).toBe(6000);
  });
  it('a member not connected, without the advert, or without a session is skipped and not charged', () => {
    const legs = planLegs([OWN, A, B, C], OWN, info({
      [A]: { ...ok, connected: false }, [B]: { ...ok, rooms: false }, [C]: { ...ok, session: false },
    }), { [A]: quote(2000), [B]: quote(2000), [C]: quote(2000) });
    expect(legs.map((l) => (l.state === 'skip' ? l.reason : l.state))).toEqual([SKIP.connected, SKIP.update, SKIP.session]);
    expect(planTotal(legs)).toBeNull();
  });
  it('whether the box holds a session with one member could not be read: said as that, and the others can still be written to', () => {
    const legs = planLegs([OWN, A, B], OWN, info({ [A]: ok, [B]: { ...ok, session: null } }), { [A]: quote(2000), [B]: quote(2000) });
    expect(legs.map((l) => (l.state === 'skip' ? l.reason : l.state))).toEqual(['pay', SKIP.price]);
    expect(planTotal(legs)).not.toBeNull();
  });
  it('no total while a price is still being read', () => {
    expect(planTotal(planLegs([OWN, A, B], OWN, () => ok, { [A]: quote(2000) }))).toBeNull();
  });
});

describe('room send', () => {
  const pay = (peer: string, msat: number): LegPlan => ({ peer, state: 'pay', msat, estimate: false });
  it('sends each paid leg in turn, capped at its shown price; skipped members are never sent to', async () => {
    const send = vi.fn(async (peer: string, _pt: string, max: number) => ({ ok: true as const, value: receipt(peer, max) }));
    const out = await sendRoom([pay(A, 2500), { peer: B, state: 'skip', reason: SKIP.session }, pay(C, 3500)], 'pt', send);
    expect(send.mock.calls.map((c) => [c[0], c[2]])).toEqual([[A, 2500], [C, 3500]]);
    expect(out.map((o) => [o.state, o.paidMsat])).toEqual([['sent', 2500], ['skipped', 0], ['sent', 3500]]);
  });
  it('a refusal before paying stops only that member', async () => {
    const send = vi.fn(async (peer: string, _pt: string, max: number) => (peer === A
      ? { ok: false as const, error: { code: 'price_changed' as const, message: 'Their price went up.' } }
      : { ok: true as const, value: receipt(peer, max) }));
    const out = await sendRoom([pay(A, 2500), pay(B, 3500)], 'pt', send);
    expect(out.map((o) => [o.state, o.paidMsat])).toEqual([['failed', 0], ['sent', 3500]]);
  });
  it('an unknown outcome stops the rest (counted as possibly paid), and so does a paid message not delivered', async () => {
    const unknown = await sendRoom([pay(A, 2500), pay(B, 3500)], 'pt', async () => ({ ok: false, error: { code: 'spend_unknown', message: 'unknown' } }));
    expect(unknown.map((o) => [o.state, o.paidMsat])).toEqual([['unknown', 2500], ['stopped', 0]]);
    const send = vi.fn(async () => ({ ok: false as const, error: { code: 'payment_settled_undelivered' as const, message: 'paid, not delivered', undelivered: { paid_msat: 2100 } as never } }));
    const undelivered = await sendRoom([pay(A, 2500), pay(B, 3500)], 'pt', send);
    expect(send).toHaveBeenCalledTimes(1);
    // The node reports what reached them (2,100), not the routing fee: the bound stays the confirmed all-in cap.
    expect(undelivered.map((o) => [o.state, o.paidMsat, o.principalMsat])).toEqual([['undelivered', 2500, 2100], ['stopped', 0, undefined]]);
    const refused = await sendRoom([pay(A, 2500)], 'pt', async () => ({ ok: false, error: { code: 'failed_paid', message: 'refused', undelivered: { paid_msat: 2100 } as never } }));
    expect(refused.map((o) => [o.state, o.paidMsat, o.principalMsat])).toEqual([['refused', 2500, 2100]]);
  });
  it('a re-admission above the confirmed cap is refused for that member only, with nothing paid', async () => {
    const send = vi.fn(async (peer: string, _pt: string, max: number) => (peer === A
      ? { ok: false as const, error: { code: 'readmission_capped' as const, message: 'Not sent - nothing was paid. They reconnected and ask to be admitted again.' } }
      : { ok: true as const, value: receipt(peer, max) }));
    const out = await sendRoom([pay(A, 2500), pay(B, 3500)], 'pt', send);
    expect(send.mock.calls.map((c) => [c[0], c[2]])).toEqual([[A, 2500], [B, 3500]]);
    expect(out.map((o) => [o.state, o.paidMsat])).toEqual([['failed', 0], ['sent', 3500]]);
  });
});

describe('rooms on this device', () => {
  beforeEach(() => resetRooms());
  it('a known id with another roster is not that room; a chat’s room is kept only once its id checks; leaving hides it here only', async () => {
    const room = await bind([OWN, A]);
    expect(rememberRoom(room, 1)).not.toBeNull();
    expect(rememberRoom({ ...room, roster: [OWN, B] }, 2)).toBeNull();
    expect(rememberRoom({ ...room, salt: '08'.repeat(16) }, 2)).toBeNull();
    expect(await admitRoom({ id: 'ab'.repeat(32), roster: [OWN, B], salt: SALT })).toBeNull();
    expect(await admitRoom(await bind([OWN, B]))).not.toBeNull();
    expect(localRooms().map((r) => r.roster)).toEqual([[OWN, B], [OWN, A]]);
    leaveRoom(room.id);
    expect(localRooms().map((r) => r.roster)).toEqual([[OWN, B]]);
    expect(rememberRoom(room)?.left).toBe(true);
  });
});

// ---- the shell ----------------------------------------------------------

const paired: PairingView = { state: 'paired', scopes: ['read', 'receive'], short_code: 'ABCD-EFGH', code_from_node: true, reason: null, remote: false, bootstrap: null };
const budget = (over: Partial<BudgetView> = {}): BudgetView => ({
  paused: false, waiting_for_owner: false, ceiling_msat: 500_000, max_daily_msat: 100_000_000, spent_msat: 0, unsettled_msat: 0,
  preset: 'careful', presets: [{ id: 'careful', contact_msat: 50_000, room_msat: 100_000, ceiling_msat: 500_000 }],
  rows: [A, B, C, D].map((target) => ({ target, room: false, limit_msat: 50_000, spent_msat: 0 })),
  autopay: { state: 'open', open_until_ms: Date.now() + 86_400_000, ceiling_msat: 500_000, basis: 'node_grant' },
  window_ms: 600_000, node_grant: null,
  ...over,
});
const overview = (capabilities: string[]) => ({
  node_id: OWN, status: 'ok', version: 'api v2', connected_peers: 3, e2ee_sessions: 2, pending_deliveries: 0,
  lightning_available: true, block_height: 1, uptime_secs: 1, lightning_backend: 'ldk', chain_backend: 'esplora', read_at: Date.now(), capabilities,
});
const peer = (node_id: string, label: string, over: Record<string, unknown> = {}) => ({ node_id, addr: null, label, connected: true, fingerprint: null, meetings: false, rooms: true, session: true, ...over });
const PRICES: Record<string, number> = { [A]: 2000, [B]: 3000, [C]: 4000, [D]: 5000 };

type Reply = (args?: Record<string, unknown>) => unknown;
function stubHost(overrides: Record<string, Reply> = {}) {
  const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
  const callbacks = new Map<number, (e: unknown) => void>();
  const spend: SpendView = { state: 'locked', basis: null, open_until_ms: null, pending: null, window_ms: 600_000 };
  let n = 0;
  const REPLIES: Record<string, Reply> = {
    node_status: () => ({ ready: true, node_id: OWN, error: null }),
    trust_acknowledge: () => true,
    pairing_status: () => paired,
    node_overview: () => overview(['room_binding_v1']),
    peers_list: () => [
      peer(A, 'Robin'),
      peer(B, 'Jon'),
      peer(C, 'Lee', { rooms: false }),
      peer(D, 'Ana', { session: false }),
    ],
    rooms_list: () => [],
    messages_list: () => [],
    room_thread: () => [],
    price_quote: (args) => quote(PRICES[args!.peer as string] ?? 1000),
    payments_overview: () => ({ balance_msat: 1_000_000, lightning_outbound_msat: 500_000, channels: [] }),
    fund_state: () => null,
    file_price: () => ({ principal_msat: 3000, max_routing_fee_msat: 5000, total_msat: 8000 }),
    spend_status: () => spend,
    budget_status: () => budget(),
    message_send: (args) => receipt(args!.recipient as string, args!.max_msat as number, ++n),
    live_link: () => null,
    'plugin:event|listen': () => 1,
    'plugin:event|unlisten': () => null,
    ...overrides,
  };
  vi.stubGlobal('__TAURI_INTERNALS__', {
    transformCallback: (cb: (e: unknown) => void) => { const id = callbacks.size + 1; callbacks.set(id, cb); return id; },
    invoke: (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      const reply = REPLIES[cmd];
      if (!reply) return Promise.reject(new Error(`unexpected ${cmd}`));
      try { return Promise.resolve(reply(args)); } catch (e) { return Promise.reject(e); }
    },
  });
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
  return {
    used: (cmd: string) => calls.filter((c) => c.cmd === cmd),
    emitLive: (payload: LiveEvent) => {
      const listen = calls.find((c) => c.cmd === 'plugin:event|listen');
      callbacks.get(listen!.args!.handler as number)!({ event: 'node-live', id: 1, payload });
    },
  };
}

// Each test mounts the whole app shell and walks it through trust, contacts and a room: 0.1–0.8 s alone,
// but past the 5 s default on a loaded machine running the full suite. The waits inside stay event-driven.
describe('rooms in the shell', { timeout: 20_000 }, () => {
  let AB: RoomBinding;
  let ABD: RoomBinding;
  beforeAll(async () => {
    AB = await bind(makeRoster(OWN, [A, B]));
    ABD = await bind(makeRoster(OWN, [A, B, D]));
  });
  let dispose: (() => void) | undefined;
  let mount: HTMLElement;
  beforeEach(() => {
    resetContactsForTests();
    setLanguagePref('en');
    resetRooms();
    setPetname(A, 'Robin');
    setPetname(B, 'Jon');
    setPetname(C, 'Lee');
    setPetname(D, 'Ana');
  });
  afterEach(() => {
    dispose?.();
    dispose = undefined;
    mount?.remove();
    vi.unstubAllGlobals();
    resetContactsForTests();
    resetRooms();
  });
  const $ = <T extends Element = HTMLElement>(sel: string) => mount.querySelector<T>(sel);
  const text = (sel: string) => $(sel)?.textContent ?? '';
  const click = (sel: string) => $<HTMLButtonElement>(sel)!.click();
  async function openShell() {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    dispose = render(() => <App />, mount);
    await vi.waitFor(() => expect([...mount.querySelectorAll('button')].some((b) => b.hasAttribute('data-trust-continue'))).toBe(true));
    [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.hasAttribute('data-trust-continue'))!.click();
    await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
  }
  async function openRoom(...picks: string[]) {
    await vi.waitFor(() => expect($('[data-room-new]')).not.toBeNull());
    click('[data-room-new]');
    await vi.waitFor(() => expect($('[data-room-panel="new"]')).not.toBeNull());
    for (const p of picks) $<HTMLInputElement>(`[data-room-pick="${p}"]`)!.click();
    click('[data-room-create]');
    await vi.waitFor(() => expect($('[data-room-head]')).not.toBeNull());
  }
  const typeDraft = (value: string) => {
    const t = $<HTMLTextAreaElement>('[data-room-draft]')!;
    t.value = value;
    t.dispatchEvent(new InputEvent('input', { bubbles: true }));
  };

  it('Enter opens the same confirmation as Send; Shift, composition and repeats never dispatch', async () => {
    const host = stubHost({ price_quote: () => quote(5500) });
    await openShell();
    await openRoom(A, B);
    await vi.waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('12000'));
    typeDraft('hello with Enter');
    const draft = $<HTMLTextAreaElement>('[data-room-draft]')!;
    for (const init of [{ shiftKey: true }, { isComposing: true }, { repeat: true }]) {
      draft.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }));
      expect($('[data-room-review]')).toBeNull();
    }
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    draft.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect($('[data-room-review]')).not.toBeNull();
    expect(text('[data-room-review]')).toContain('You pay up to 6 sats to each member (12 sats in all)');
    expect(host.used('message_send')).toHaveLength(0);
    click('[data-room-confirm]');
    await vi.waitFor(() => expect(host.used('message_send')).toHaveLength(2));
    await vi.waitFor(() => expect(text('[data-room-send]')).toContain('You paid up to 6 sats to each member (12 sats in all)'));
    expect(text(`[data-room-leg="${A}"]`)).toContain('To Robin');
    expect(host.used('message_send').map((c) => c.args!.max_msat)).toEqual([6000, 6000]);
    const row = $('[data-room-msg]')!;
    expect(row.classList.contains('fresh')).toBe(true);
    row.querySelector('.bubble')!.dispatchEvent(new Event('animationend', { bubbles: true }));
    expect(row.classList.contains('fresh')).toBe(false);
    const sent = host.used('message_send')[0].args!;
    host.emitLive({ type: 'message', room_id: null, message: { id: 'r1', kind: 0, sender: OWN, recipient: A, timestamp: Date.now(), plaintext: sent.plaintext as string, payment_amount_msat: 5500 } });
    await vi.waitFor(() => expect($('[data-room-msg]')).toBe(row));
    expect(row.classList.contains('fresh')).toBe(false);
    click(`[data-track="peer:${A}"]`);
    click(`[data-track="bound:${localRooms()[0].id}"]`);
    await vi.waitFor(() => expect($('[data-room-msg]')).not.toBeNull());
    expect($('[data-room-msg]')!.classList.contains('fresh')).toBe(false);
  });

  it('a room message of only emoji shows large, like the same message in a one-to-one chat; text stays a bubble', async () => {
    const host = stubHost({ price_quote: () => quote(5500) });
    await openShell();
    await openRoom(A, B);
    for (const draft of ['👍', 'ok 👍']) {
      await vi.waitFor(() => expect($('[data-cost-msat]')).not.toBeNull());
      typeDraft(draft);
      $<HTMLTextAreaElement>('[data-room-draft]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await vi.waitFor(() => expect($('[data-room-confirm]')).not.toBeNull());
      click('[data-room-confirm]');
      await vi.waitFor(() => expect([...mount.querySelectorAll('[data-room-msg] .bubble')].some((b) => b.textContent === draft)).toBe(true));
    }
    const bubbles = [...mount.querySelectorAll('[data-room-msg] .bubble')];
    const big = bubbles.find((b) => b.textContent === '👍')!;
    const text = bubbles.find((b) => b.textContent === 'ok 👍')!;
    expect(big.classList.contains('big-emoji')).toBe(true);
    expect(big.getAttribute('data-big-emoji')).toBe('1');
    expect(text.classList.contains('big-emoji')).toBe(false);
    expect(text.hasAttribute('data-big-emoji')).toBe(false);
    expect(host.used('message_send').length).toBe(4);
  });

  it.each([true, false])('Start and sidebar describe the node rooms capability (%s)', async (supported) => {
    stubHost({ node_overview: () => overview(supported ? ['room_binding_v1'] : []) });
    await openShell();
    click('[data-track="new"]');
    await vi.waitFor(() => expect($('[data-new-track]')).not.toBeNull());
    expect(mount.textContent).not.toMatch(/coming soon|not on the protocol/i);
    expect(mount.textContent?.includes('Your box cannot use rooms yet.')).toBe(!supported);
    expect($('[data-room-new]') !== null).toBe(supported);
  });

  it('does not say the node lacks rooms before the node has answered', async () => {
    stubHost({ node_overview: () => new Promise(() => {}) });
    await openShell();
    await vi.waitFor(() => expect($('[data-rooms-coming-soon]')).not.toBeNull());
    expect(text('[data-rooms-coming-soon]')).toBe('Rooms show here once your box answers.');
  });

  it('keeps the coming-soon line (and no New room) while our node does not check room bindings', async () => {
    stubHost({ node_overview: () => overview(['call_meeting_v1']) });
    await openShell();
    await vi.waitFor(() => expect($('[data-rooms-coming-soon]')).not.toBeNull());
    expect(text('[data-rooms-coming-soon]')).toMatch(/Your box cannot use rooms yet/);
    expect($('[data-room-new]')).toBeNull();
  });

  it('with the node advert, New room replaces the coming-soon line; only contacts whose node binds rooms (and who have a session) can be picked, up to 3', async () => {
    const E = '9'.repeat(64);
    const host = stubHost({
      peers_list: () => [peer(A, 'Robin'), peer(B, 'Jon'), peer(C, 'Lee', { rooms: false }), peer(D, 'Ana', { session: false }), peer(E, 'Bo', { connected: false }), peer('8'.repeat(64), 'Kim')],
    });
    setPetname(E, 'Bo');
    await openShell();
    await vi.waitFor(() => expect($('[data-room-new]')).not.toBeNull());
    expect($('[data-rooms-coming-soon]')).toBeNull();
    click('[data-room-new]');
    await vi.waitFor(() => expect($('[data-room-panel="new"]')).not.toBeNull());
    expect(text('[data-room-panel="new"]')).toMatch(/Robin/);
    expect(text(`[data-room-pick-note="${C}"]`)).toMatch(/needs update/);
    expect(text(`[data-room-pick-note="${D}"]`)).toMatch(/message them once first/);
    expect(text(`[data-room-pick-note="${E}"]`)).toMatch(/not connected/);
    for (const id of [C, D, E]) expect($<HTMLInputElement>(`[data-room-pick="${id}"]`)!.disabled).toBe(true);
    expect($<HTMLButtonElement>('[data-room-create]')!.disabled).toBe(true);
    $<HTMLInputElement>(`[data-room-pick="${A}"]`)!.click();
    $<HTMLInputElement>(`[data-room-pick="${B}"]`)!.click();
    $<HTMLInputElement>(`[data-room-pick="${'8'.repeat(64)}"]`)!.click();
    // A fourth member would exceed the roster of four.
    expect(text('[data-room-panel="new"] header')).toMatch(/up to 3 contacts/);
    click('[data-room-create]');
    await vi.waitFor(() => expect(text('[data-room-title]')).toMatch(/Robin, Jon/));
    expect(localRooms()[0].roster).toEqual(makeRoster(OWN, [A, B, '8'.repeat(64)]));
    // Creating is free and sends nothing.
    expect(host.used('message_send')).toHaveLength(0);
    expect($(`[data-track="bound:${localRooms()[0].id}"]`)).not.toBeNull();
  });

  it('a room of two unnamed members is not titled "New contact, New contact": the title and the sidebar row count them', async () => {
    setPetname(A, null);
    setPetname(B, null);
    stubHost({ peers_list: () => [peer(A, ''), peer(B, '')] });
    await openShell();
    rememberRoom(AB);
    await vi.waitFor(() => expect($(`[data-track="bound:${AB.id}"]`)).not.toBeNull());
    expect(text(`[data-track="bound:${AB.id}"]`)).toContain('Room with 2 new contacts');
    expect(text(`[data-track="bound:${AB.id}"]`)).not.toContain('New contact, New contact');
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect(text('[data-room-title]')).toBe('Room with 2 new contacts'));
    setLanguagePref('da');
    await vi.waitFor(() => expect(text('[data-room-title]')).toBe('Rum med 2 nye kontakter'));
    expect(text(`[data-track="bound:${AB.id}"]`)).toContain('Rum med 2 nye kontakter');
  });

  it('a room names at most two members, then counts the rest', async () => {
    stubHost();
    await openShell();
    rememberRoom(ABD);
    await vi.waitFor(() => expect($(`[data-track="bound:${ABD.id}"]`)).not.toBeNull());
    click(`[data-track="bound:${ABD.id}"]`);
    await vi.waitFor(() => expect(text('[data-room-title]')).toBe('Robin, Jon and 1 more'));
    expect(text(`[data-track="bound:${ABD.id}"]`)).toContain('Robin, Jon and 1 more');
  });

  it('the cost before Send is each member’s shown price, added up; the one confirm sends each leg capped at it, and skips (not charges) a member without a session', async () => {
    // Ana has no session (any more): skipped, not charged.
    const host = stubHost({ peers_list: () => [peer(A, 'Robin'), peer(B, 'Jon'), peer(D, 'Ana', { session: false })] });
    await openShell();
    await openRoom(A, B);
    const room = rememberRoom(ABD)!;
    click(`[data-track="bound:${room.id}"]`);
    await vi.waitFor(() => expect($(`[data-cost-msat]`)?.getAttribute('data-cost-msat')).toBe('6000'));
    expect($(`[data-room-cost-leg="${A}"]`)!.getAttribute('data-leg-msat')).toBe('2500');
    expect($(`[data-room-cost-leg="${B}"]`)!.getAttribute('data-leg-msat')).toBe('3500');
    expect($(`[data-room-cost-leg="${D}"]`)!.getAttribute('data-leg-plan')).toBe('skip');
    expect(text(`[data-room-cost-leg="${D}"]`)).toMatch(/No secure session.*Not charged/);
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('a room leg invalidates a deferred check without changing its confirmed cap', async () => {
    let answer!: (text: string) => void;
    const host = stubHost({
      spend_reconcile: () => new Promise<string>(resolve => { answer = resolve; }),
      message_send: () => { throw { code: 'payment_unknown', message: 'Message result unknown.' }; },
    });
    await openShell();
    const draft = $<HTMLTextAreaElement>('[data-composer] textarea')!;
    draft.value = 'An older unknown message.';
    draft.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')?.disabled).toBe(false));
    click('[data-send]');
    await vi.waitFor(() => expect($('[data-artifact="failed"] [data-spend-reconcile]')).not.toBeNull());
    click('[data-artifact="failed"] [data-spend-reconcile]');
    await vi.waitFor(() => expect(host.used('spend_reconcile')).toHaveLength(1));
    rememberRoom(AB);
    await vi.waitFor(() => expect($(`[data-track="bound:${AB.id}"]`)).not.toBeNull());
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('6000'));
    typeDraft('A newer room message.');
    click('[data-send]');
    await vi.waitFor(() => expect($('[data-room-review]')).not.toBeNull());
    expect($('[data-room-review]')!.getAttribute('data-review-msat')).toBe('6000');
    click('[data-room-confirm]');
    await vi.waitFor(() => expect($('[data-room-send]')).not.toBeNull());
    expect(host.used('message_send').map(c => [c.args!.recipient, c.args!.is_room, c.args!.max_msat])).toEqual([[A, false, 2500], [A, false, 2500]]);
    expect($(`[data-room-leg="${A}"]`)!.getAttribute('data-leg-state')).toBe('unknown');
    expect($(`[data-room-leg="${B}"]`)!.getAttribute('data-leg-state')).toBe('stopped');
    answer('An older payment settled.');
    await new Promise(resolve => setTimeout(resolve, 0));
    click(`[data-track="peer:${A}"]`);
    await vi.waitFor(() => expect($('[data-composer] textarea')).not.toBeNull());
    const next = $<HTMLTextAreaElement>('[data-composer] textarea')!;
    next.value = 'Must remain held.';
    next.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')?.disabled).toBe(false));
    $('[data-composer]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(host.used('message_send')).toHaveLength(2);
    expect(host.used('spend_reconcile')).toHaveLength(1);
  });

  it('prices, the final review and the receipt never carry a name a member chose for themselves', async () => {
    setPetname(A, null);
    setPetname(D, null);
    stubHost({ peers_list: () => [peer(A, 'Robin'), peer(B, 'Own label'), peer(D, 'Ana', { session: false })] });
    await openShell();
    rememberRoom(ABD);
    await vi.waitFor(() => expect($(`[data-track="bound:${ABD.id}"]`)).not.toBeNull());
    click(`[data-track="bound:${ABD.id}"]`);
    await vi.waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('6000'));
    const plain = (selector: string) => {
      const said = text(selector)!;
      expect(said, selector).toContain('New contact');
      expect(said, selector).toContain('Jon');
      for (const word of ['Robin', 'Own label', 'Ana', 'named by themselves']) expect(said, `${selector}: ${word}`).not.toContain(word);
    };
    plain('[data-room-cost]');
    typeDraft('hello room');
    click('[data-send]');
    await vi.waitFor(() => expect($('[data-room-review]')).not.toBeNull());
    plain('[data-room-review]');
    click('[data-room-confirm]');
    await vi.waitFor(() => expect($('[data-room-send]')).not.toBeNull());
    plain('[data-room-send]');
    // The line that only says who wrote or got a message keeps the marked name.
    await vi.waitFor(() => expect(text('[data-room-stream] .msg.out [data-room-to]')).toContain('named by themselves'));
  });

  it('Send opens a review and pays nothing; its one confirm sends each leg at its shown price, once', async () => {
    const host = stubHost({ peers_list: () => [peer(A, 'Robin'), peer(B, 'Jon'), peer(D, 'Ana', { session: false })] });
    await openShell();
    const room = rememberRoom(ABD)!;
    await vi.waitFor(() => expect($(`[data-track="bound:${ABD.id}"]`)).not.toBeNull());
    click(`[data-track="bound:${ABD.id}"]`);
    await vi.waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('6000'));
    typeDraft('hello room');
    click('[data-send]');
    await vi.waitFor(() => expect($('[data-room-review]')).not.toBeNull());
    expect($('[data-room-review]')!.getAttribute('data-review-msat')).toBe('6000');
    expect($(`[data-review-leg="${A}"]`)!.getAttribute('data-review-leg-msat')).toBe('2500');
    expect($(`[data-review-leg="${D}"]`)!.getAttribute('data-review-leg-msat')).toBe('0');
    expect(host.used('message_send')).toHaveLength(0);
    click('[data-room-confirm]');
    // The review is consumed at dispatch.
    expect($('[data-room-confirm]')).toBeNull();
    await vi.waitFor(() => expect($('[data-room-send]')).not.toBeNull());
    const sent = host.used('message_send').map((c) => c.args!);
    expect(sent.map((a) => [a.recipient, a.is_room, a.max_msat])).toEqual([[A, false, 2500], [B, false, 3500]]);
    const bodies = sent.map((a) => JSON.parse(a.plaintext as string));
    for (const body of bodies) expect(body).toEqual({ v: 1, room: { id: ABD.id, roster: room.roster, salt: SALT }, msg: expect.stringMatching(/^[0-9a-f]{32}$/), text: 'hello room' });
    // One message: the same msg on every member's copy.
    expect(new Set(bodies.map((b) => b.msg)).size).toBe(1);
    expect($(`[data-room-leg="${D}"]`)!.getAttribute('data-leg-state')).toBe('skipped');
    expect(text(`[data-room-leg="${D}"]`)).toMatch(/not charged/);
    expect($('[data-room-send] [data-room-send-msat]')!.getAttribute('data-room-send-msat')).toBe('6000');
    // Our chat shows once in the room, and not as raw text in Robin's 1:1 thread.
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-room-stream] .msg.out')).toHaveLength(1));
    expect(text('[data-room-stream] .msg.out .bubble')).toBe('hello room');
    expect($('[data-room-stream] .msg.out')!.getAttribute('data-room-copies')).toBe('2');
    expect(text('[data-room-stream] .msg.out [data-room-to]')).toMatch(/to Robin, Jon/);
    click(`[data-track="peer:${A}"]`);
    await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
    expect(mount.textContent).not.toMatch(/"roster"/);
  });

  it('a review is of the text it froze; Back, or leaving the room, withdraws it with nothing paid', async () => {
    const host = stubHost();
    await openShell();
    rememberRoom(AB);
    await vi.waitFor(() => expect($(`[data-track="bound:${AB.id}"]`)).not.toBeNull());
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect($('[data-cost-msat]')).not.toBeNull());
    typeDraft('one');
    click('[data-send]');
    await vi.waitFor(() => expect(text('[data-review-text]')).toBe('one'));
    click('[data-room-back]');
    await vi.waitFor(() => expect($('[data-room-review]')).toBeNull());
    typeDraft('two');
    click('[data-send]');
    await vi.waitFor(() => expect(text('[data-review-text]')).toBe('two'));
    click(`[data-track="peer:${A}"]`);
    await vi.waitFor(() => expect($('[data-room-review]')).toBeNull());
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect($('[data-room-draft]')).not.toBeNull());
    expect($('[data-room-review]')).toBeNull();
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('shows no available recipients, not a loading price, when every member is skipped', async () => {
    const host = stubHost({ peers_list: () => [peer(A, 'Robin', { session: false }), peer(B, 'Jon', { connected: false })] });
    await openShell();
    rememberRoom(AB);
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect($('[data-room-cost-leg]')).not.toBeNull());
    expect(text('[data-cost]')).toContain('No members can receive this message right now');
    expect(text('[data-cost]')).not.toContain('Reading');
    typeDraft('not payable');
    $('[data-room-draft]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect($('[data-room-review]')).toBeNull();
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('with spending closed (a paused budget, no window) Send is off and the one-tap gate shows; nothing is paid', async () => {
    const host = stubHost({ budget_status: () => budget({ paused: true }) });
    await openShell();
    rememberRoom(AB);
    await vi.waitFor(() => expect($(`[data-track="bound:${AB.id}"]`)).not.toBeNull());
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect($('[data-cost-msat]')).not.toBeNull());
    typeDraft('hi');
    expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(true);
    expect($('[data-room-composer] [data-spend]')).not.toBeNull();
    click('[data-send]');
    $('[data-room-draft]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect($('[data-room-review]')).toBeNull();
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('a price raised after it was shown refuses that leg only, with nothing paid for it', async () => {
    const host = stubHost({
      message_send: (args) => {
        if (args!.recipient === A) throw { code: 'price_changed', message: 'Their price went up since it was shown. Nothing was paid.' };
        return receipt(args!.recipient as string, args!.max_msat as number);
      },
    });
    await openShell();
    rememberRoom(AB);
    await vi.waitFor(() => expect($(`[data-track="bound:${AB.id}"]`)).not.toBeNull());
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('6000'));
    typeDraft('hi');
    click('[data-send]');
    await vi.waitFor(() => expect($('[data-room-confirm]')).not.toBeNull());
    click('[data-room-confirm]');
    await vi.waitFor(() => expect($('[data-room-send]')).not.toBeNull());
    expect(host.used('message_send').map((c) => [c.args!.recipient, c.args!.max_msat])).toEqual([[A, 2500], [B, 3500]]);
    expect($(`[data-room-leg="${A}"]`)!.getAttribute('data-leg-state')).toBe('failed');
    expect(text(`[data-room-leg="${A}"]`)).toMatch(/Nothing was paid/);
    expect($('[data-room-send-msat]')!.getAttribute('data-room-send-msat')).toBe('3500');
  });

  it('a chat for a room arrives: the room appears with it, unread; it is not shown in the member’s 1:1 thread', async () => {
    const host = stubHost();
    await openShell();
    const plaintext = roomChatText(AB, MSG, 'hi all');
    host.emitLive({ type: 'message', room_id: null, message: { id: 'in1', kind: 0, sender: A, recipient: OWN, timestamp: Date.now(), plaintext, payment_amount_msat: 2000 } });
    await vi.waitFor(() => expect($(`[data-track="bound:${AB.id}"] .badge`)?.textContent).toBe('1'));
    expect(text(`[data-track="bound:${AB.id}"]`)).toMatch(/Robin and Jon/);
    expect(mount.textContent).not.toMatch(/hi all/);
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect(text('[data-room-stream] .msg.in .bubble')).toBe('hi all'));
    expect(text('[data-room-stream] .msg.in .who')).toBe('Robin');
  });

  it('a bound room says only what is known: loading while its thread is read, only the error when it fails, "no messages" only after an empty read', async () => {
    let answer!: (v: unknown) => void;
    let refuse!: (e: unknown) => void;
    let n = 0;
    stubHost({
      room_thread: () => {
        n += 1;
        if (n === 1) return new Promise((resolve) => { answer = resolve; });
        return new Promise((_r, reject) => { refuse = reject; });
      },
    });
    await openShell();
    rememberRoom(AB);
    await vi.waitFor(() => expect($(`[data-track="bound:${AB.id}"]`)).not.toBeNull());
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect($('[data-room-stream] [data-thread-loading]')).not.toBeNull());
    expect(text('[data-room-stream]')).not.toMatch(/No messages here yet|Nothing here yet|first message/);
    answer([]);
    await vi.waitFor(() => expect($('[data-room-stream] [data-thread-empty="room"]')).not.toBeNull());
    // Reopen: the new read is pending again, then fails: only its error.
    click(`[data-track="peer:${A}"]`);
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect($('[data-room-stream] [data-thread-loading]')).not.toBeNull());
    expect($('[data-room-stream] [data-thread-empty]')).toBeNull();
    refuse({ code: 'node', message: 'Your node did not answer.' });
    await vi.waitFor(() => expect(text('[data-room-stream] [data-thread-error]')).toBe('Your node did not answer.'));
    expect($('[data-room-stream] [data-thread-empty]')).toBeNull();
    expect($('[data-room-stream] [data-thread-loading]')).toBeNull();
  });

  it('a technical read error in a room shows one plain line; the raw text is only behind Details', async () => {
    const raw = 'room_thread_failed: GET http://127.0.0.1:9/api/v1/rooms 503 {"error":"node_busy"}';
    stubHost({ room_thread: () => { throw { code: 'http', message: raw }; } });
    await openShell();
    rememberRoom(AB);
    await vi.waitFor(() => expect($(`[data-track="bound:${AB.id}"]`)).not.toBeNull());
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect($('[data-room-stream] [data-thread-error]')).not.toBeNull());
    const line = text('[data-room-stream] [data-thread-error] [data-soft-summary]');
    expect(line).not.toMatch(/room_thread_failed|503|http:/);
    expect(text('[data-room-stream] [data-thread-error] [data-soft-detail]')).toContain(raw);
  });

  it('a failed re-read with messages on screen says so once, after the list, not on every message', async () => {
    const theirs = (i: number): Message => ({ id: `rr${i}`, kind: 0, sender: A, recipient: OWN, timestamp: 20_000 + i, plaintext: roomChatText(AB, i.toString(16).padStart(32, '0'), `hey ${i}`), payment_amount_msat: 2000 });
    let n = 0;
    stubHost({
      room_thread: () => {
        n += 1;
        if (n === 1) return [theirs(1), theirs(2), theirs(3)];
        throw { code: 'node', message: 'Your node did not answer.' };
      },
    });
    await openShell();
    rememberRoom(AB);
    await vi.waitFor(() => expect($(`[data-track="bound:${AB.id}"]`)).not.toBeNull());
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-room-stream] .msg.in')).toHaveLength(3));
    expect($('[data-room-read-note]')).toBeNull();
    click(`[data-track="peer:${A}"]`);
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-room-stream] [data-room-read-note]')).toHaveLength(1));
    // The messages stay; the one note sits after them, outside every message.
    expect(mount.querySelectorAll('[data-room-stream] .msg.in')).toHaveLength(3);
    expect($('[data-room-stream] .msg [data-room-read-note]')).toBeNull();
    expect(text('[data-room-read-note]')).toBe('Your node did not answer.');
    expect($('[data-room-stream] [data-thread-error]')).toBeNull();
    const notes = [...mount.querySelectorAll('[data-room-stream] .msg, [data-room-stream] [data-room-read-note]')];
    expect(notes[notes.length - 1].hasAttribute('data-room-read-note')).toBe(true);
  });

  it('a failed Earlier page shows in its own room only, and that room’s next good read clears it', async () => {
    const page = (room: RoomBinding, tag: string) => Array.from({ length: 50 }, (_, i): Message => ({
      id: `${tag}${i}`, kind: 0, sender: A, recipient: OWN, timestamp: 30_000 + i, plaintext: roomChatText(room, (i + (tag === 'x' ? 0 : 100)).toString(16).padStart(32, '0'), `${tag} ${i}`), payment_amount_msat: 2000,
    }));
    let earlierFails = true;
    stubHost({
      room_thread: (args) => {
        const room = args!.room === AB.id ? AB : ABD;
        if (args!.before == null) return page(room, room === AB ? 'x' : 'y');
        if (room === AB && earlierFails) throw { code: 'node', message: 'Your node did not answer.' };
        return [];
      },
    });
    await openShell();
    rememberRoom(AB);
    rememberRoom(ABD);
    await vi.waitFor(() => expect($(`[data-track="bound:${ABD.id}"]`)).not.toBeNull());
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect($('[data-room-earlier]')).not.toBeNull());
    click('[data-room-earlier]');
    await vi.waitFor(() => expect($('[data-room-earlier-failed]')).not.toBeNull());
    expect(text('[data-room-earlier-failed]')).toMatch(/Earlier messages could not be read/);
    // Another room with its own Earlier control does not show this room's failure.
    click(`[data-track="bound:${ABD.id}"]`);
    await vi.waitFor(() => expect(text('[data-room-title]')).toMatch(/and 1 more/));
    await vi.waitFor(() => expect($('[data-room-earlier]')).not.toBeNull());
    expect($('[data-room-earlier-failed]')).toBeNull();
    // Back in the first room, its re-read succeeds: the failure is gone.
    earlierFails = false;
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect(text('[data-room-title]')).not.toMatch(/and 1 more/));
    await vi.waitFor(() => expect($('[data-room-earlier]')).not.toBeNull());
    await vi.waitFor(() => expect($('[data-room-earlier-failed]')).toBeNull());
  });

  it('a failed Earlier page that is tried again and read clears the note', async () => {
    const page = Array.from({ length: 50 }, (_, i): Message => ({
      id: `z${i}`, kind: 0, sender: A, recipient: OWN, timestamp: 40_000 + i, plaintext: roomChatText(AB, i.toString(16).padStart(32, '0'), `z ${i}`), payment_amount_msat: 2000,
    }));
    let earlier = 0;
    stubHost({
      room_thread: (args) => {
        if (args!.before == null) return page;
        earlier += 1;
        if (earlier === 1) throw { code: 'node', message: 'Your node did not answer.' };
        return page.slice(0, 50).map((m, i) => ({ ...m, id: `e${i}`, timestamp: 1_000 + i, plaintext: roomChatText(AB, (i + 200).toString(16).padStart(32, '0'), `e ${i}`) }));
      },
    });
    await openShell();
    rememberRoom(AB);
    await vi.waitFor(() => expect($(`[data-track="bound:${AB.id}"]`)).not.toBeNull());
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect($('[data-room-earlier]')).not.toBeNull());
    click('[data-room-earlier]');
    await vi.waitFor(() => expect($('[data-room-earlier-failed]')).not.toBeNull());
    click('[data-room-earlier]');
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-room-stream] .msg.in')).toHaveLength(100));
    expect($('[data-room-earlier-failed]')).toBeNull();
  });

  it('New room says the contacts are loading while they are read, and that they could not be loaded when the read fails', async () => {
    async function openBare() {
      mount = document.createElement('div');
      document.body.appendChild(mount);
      dispose = render(() => <App />, mount);
      await vi.waitFor(() => expect([...mount.querySelectorAll('button')].some((b) => b.textContent?.includes('I understand'))).toBe(true));
      [...mount.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('I understand'))!.click();
      await vi.waitFor(() => expect($('[data-room-new]')).not.toBeNull());
      click('[data-room-new]');
      await vi.waitFor(() => expect($('[data-room-panel="new"]')).not.toBeNull());
    }
    stubHost({ peers_list: () => new Promise(() => {}) });
    await openBare();
    expect(text('[data-room-panel="new"] .meeting-legs')).toMatch(/Loading/);
    expect(text('[data-room-panel="new"]')).not.toMatch(/could not load|No contacts/i);
    dispose?.();
    dispose = undefined;
    mount.remove();
    vi.unstubAllGlobals();

    stubHost({ peers_list: () => { throw { code: 'node', message: 'Your node did not answer.' }; } });
    await openBare();
    await vi.waitFor(() => expect(text('[data-room-panel="new"] .meeting-legs')).toBe('We could not load your contacts.'));
  });

  it('the thread is the node’s room thread (both directions, our copies as one message), paged by whole messages', async () => {
    const theirs = (i: number): Message => ({ id: `in${i}`, kind: 0, sender: A, recipient: OWN, timestamp: 10_000 + i, plaintext: roomChatText(AB, i.toString(16).padStart(32, '0'), `hi ${i}`), payment_amount_msat: 2000 });
    const ours: Message = {
      id: 'c2', kind: 0, sender: OWN, recipient: AB.id, timestamp: 5_000, plaintext: roomChatText(AB, MSG, 'first'), payment_amount_msat: 5000,
      copies: [{ recipient: B, id: 'c2', payment_amount_msat: 3000 }, { recipient: A, id: 'c1', payment_amount_msat: 2000 }],
    };
    const host = stubHost({
      room_thread: (args) => (args!.before == null ? Array.from({ length: 50 }, (_, i) => theirs(i)) : [ours]),
    });
    await openShell();
    rememberRoom(AB);
    await vi.waitFor(() => expect($(`[data-track="bound:${AB.id}"]`)).not.toBeNull());
    const before = host.used('messages_list').length;
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect(mount.querySelectorAll('[data-room-stream] .msg.in')).toHaveLength(50));
    expect(host.used('room_thread')[0].args).toEqual({ room: AB.id, before: null, limit: 50 });
    // Not read member by member from their 1:1 histories.
    expect(host.used('messages_list')).toHaveLength(before);
    click('[data-room-earlier]');
    await vi.waitFor(() => expect($('[data-room-stream] .msg.out')).not.toBeNull());
    expect(host.used('room_thread')[1].args).toEqual({ room: AB.id, before: 10_000, limit: 50 });
    expect($('[data-room-earlier]')).toBeNull();
    expect(mount.querySelectorAll('[data-room-stream] .msg')).toHaveLength(51);
    expect($('[data-room-stream] .msg.out')!.getAttribute('data-room-copies')).toBe('2');
    expect(text('[data-room-stream] .msg.out [data-room-to]')).toMatch(/to Robin, Jon/);
    expect(text('[data-room-stream] .msg.out .bubble')).toBe('first');
    expect(host.used('message_send')).toHaveLength(0);
  });

  it('a member refused before paying reads as the host’s plain sentence, for that member only; the next member is still sent', async () => {
    const sentence = 'Not sent - nothing was paid. There is no secure session with them yet. Message them once in their own chat first; a room never pays a first contact.';
    const host = stubHost({
      message_send: (args) => {
        if (args!.recipient === A) throw { code: 'not_dispatched', message: sentence };
        return receipt(args!.recipient as string, args!.max_msat as number, 2);
      },
    });
    await openShell();
    rememberRoom(AB);
    await vi.waitFor(() => expect($(`[data-track="bound:${AB.id}"]`)).not.toBeNull());
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('6000'));
    typeDraft('hi');
    click('[data-send]');
    await vi.waitFor(() => expect($('[data-room-confirm]')).not.toBeNull());
    click('[data-room-confirm]');
    await vi.waitFor(() => expect($('[data-room-send]')).not.toBeNull());
    expect(host.used('message_send').map((c) => c.args!.recipient)).toEqual([A, B]);
    expect(text(`[data-room-leg="${A}"] [data-room-leg-note]`)).toBe(sentence);
    expect(text('[data-room-send]')).not.toMatch(/room_|not_dispatched/);
    expect($(`[data-room-leg="${B}"]`)!.getAttribute('data-leg-state')).toBe('sent');
  });

  it('a member’s node refusing our paid copy shows in the room as a sentence, for that member', async () => {
    const host = stubHost();
    await openShell();
    rememberRoom(AB);
    await vi.waitFor(() => expect($(`[data-track="bound:${AB.id}"]`)).not.toBeNull());
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('6000'));
    typeDraft('hi');
    click('[data-send]');
    await vi.waitFor(() => expect($('[data-room-confirm]')).not.toBeNull());
    click('[data-room-confirm]');
    await vi.waitFor(() => expect($('[data-room-stream] .msg.out')).not.toBeNull());
    const robin = host.used('message_send').findIndex((c) => c.args!.recipient === A);
    host.emitLive({ type: 'delivery', message_id: `r${robin + 1}`, status: 'rejected', reason: 'room_binding_invalid: invalid room binding: room id does not commit to this roster and salt' });
    await vi.waitFor(() => expect($(`[data-room-refused="${A}"]`)).not.toBeNull());
    expect(text(`[data-room-refused="${A}"]`)).toBe('Robin: Their node could not match this room’s details, so it refused the message. It was paid; do not send it again.');
    expect($(`[data-room-refused="${B}"]`)).toBeNull();
  });

  it('a paid, undelivered leg shows its confirmed all-in maximum, not only what reached them', async () => {
    const host = stubHost({
      message_send: (args) => {
        if (args!.recipient === A) throw { code: 'payment_settled_undelivered', message: 'Paid, not delivered yet.', undelivered: { paid_msat: 2100, retry: true } };
        return receipt(args!.recipient as string, args!.max_msat as number, 2);
      },
    });
    await openShell();
    rememberRoom(AB);
    await vi.waitFor(() => expect($(`[data-track="bound:${AB.id}"]`)).not.toBeNull());
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('6000'));
    typeDraft('hi');
    click('[data-send]');
    await vi.waitFor(() => expect($('[data-room-confirm]')).not.toBeNull());
    click('[data-room-confirm]');
    await vi.waitFor(() => expect($('[data-room-send]')).not.toBeNull());
    expect(host.used('message_send')).toHaveLength(1);
    expect($(`[data-room-leg="${A}"]`)!.getAttribute('data-leg-state')).toBe('undelivered');
    expect($('[data-room-send-msat]')!.getAttribute('data-room-send-msat')).toBe('2500');
    expect(text(`[data-room-leg="${A}"]`)).toMatch(/up to about 3 sats \(about 2 sats to them, plus a network fee\)/);
    expect(text('[data-room-send] .kind')).toMatch(/up to about 3 sats in all/);
  });

  it.each([
    [true, 'Do not send it again. Deliver again pays nothing new: your node re-sends the proof it already paid for. If anything is still due (this message\'s price, or admission again after a reconnect), it stops before paying and asks you first, with the price.', 'Send den ikke igen. At levere igen koster ikke noget nyt'],
    [false, 'Do not send it again: that could pay twice. Check the pending result first.', 'Send den ikke igen: det kan betyde, at der betales to gange. Kontrollér det afventende resultat først.'],
  ])('a paid, undelivered leg reads the host sentence in Danish, warning kept (retry %s)', async (retry, suffix, danish) => {
    setLanguagePref('da');
    const host = stubHost({
      message_send: (args) => {
        if (args!.recipient === A) throw { code: 'payment_settled_undelivered', message: `Payment settled (2100 msat paid), message not yet delivered. ${suffix}`, undelivered: { paid_msat: 2100, retry } };
        return receipt(args!.recipient as string, args!.max_msat as number, 2);
      },
    });
    await openShell();
    rememberRoom(AB);
    await vi.waitFor(() => expect($(`[data-track="bound:${AB.id}"]`)).not.toBeNull());
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect($('[data-cost-msat]')?.getAttribute('data-cost-msat')).toBe('6000'));
    typeDraft('hi');
    click('[data-send]');
    await vi.waitFor(() => expect($('[data-room-confirm]')).not.toBeNull());
    click('[data-room-confirm]');
    await vi.waitFor(() => expect($('[data-room-send]')).not.toBeNull());
    const note = text(`[data-room-leg="${A}"] [data-room-leg-note]`);
    expect(note).toContain('Betalingen er gennemført (2100 msat betalt), beskeden er endnu ikke leveret.');
    expect(note).toContain(danish);
    expect(note).not.toMatch(/Payment settled|Do not send/);
  });

  it('a room chat with legal leading JSON whitespace goes to its room, never the direct chat, and stays hidden after Leave', async () => {
    const host = stubHost();
    await openShell();
    const spaced = (text: string) => `\n  ${roomChatText(AB, MSG, text)}`;
    host.emitLive({ type: 'message', room_id: null, message: { id: 'w1', kind: 0, sender: A, recipient: OWN, timestamp: Date.now(), plaintext: spaced('spaced hello'), payment_amount_msat: 2000 } });
    await vi.waitFor(() => expect($(`[data-track="bound:${AB.id}"] .badge`)?.textContent).toBe('1'));
    // Robin's direct chat is open: the binding never shows there.
    expect(mount.textContent).not.toMatch(/spaced hello|"roster"/);
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect(text('[data-room-stream] .msg.in .bubble')).toBe('spaced hello'));
    click('[data-room-leave]');
    click('[data-room-leave-yes]');
    await vi.waitFor(() => expect($(`[data-track="bound:${AB.id}"]`)).toBeNull());
    host.emitLive({ type: 'message', room_id: null, message: { id: 'w2', kind: 0, sender: A, recipient: OWN, timestamp: Date.now(), plaintext: spaced('after leave'), payment_amount_msat: 2000 } });
    click(`[data-track="peer:${A}"]`);
    await vi.waitFor(() => expect($(`[data-track="peer:${A}"]`)?.getAttribute('aria-current')).toBe('true'));
    await new Promise((r) => setTimeout(r, 30));
    expect(mount.textContent).not.toMatch(/after leave|"roster"/);
    expect($(`[data-track="bound:${AB.id}"]`)).toBeNull();
  });

  it('a chat naming a room id that does not commit to its roster never becomes a room', async () => {
    const host = stubHost();
    await openShell();
    const forged = { ...AB, roster: makeRoster(OWN, [A, C]) };
    host.emitLive({ type: 'message', room_id: null, message: { id: 'f1', kind: 0, sender: A, recipient: OWN, timestamp: Date.now(), plaintext: roomChatText(forged, MSG, 'sneaky'), payment_amount_msat: 2000 } });
    await new Promise((r) => setTimeout(r, 30));
    expect(localRooms()).toEqual([]);
    expect($(`[data-track="bound:${AB.id}"]`)).toBeNull();
    expect(mount.textContent).not.toMatch(/sneaky/);
  });

  it('Leave is local: nothing is sent, the room is hidden, and later chats to it stay hidden', async () => {
    const host = stubHost();
    await openShell();
    rememberRoom(AB);
    await vi.waitFor(() => expect($(`[data-track="bound:${AB.id}"]`)).not.toBeNull());
    click(`[data-track="bound:${AB.id}"]`);
    await vi.waitFor(() => expect($('[data-room-leave]')).not.toBeNull());
    click('[data-room-leave]');
    expect(text('[data-room-leave-confirm]')).toMatch(/this device only.*Nobody is told and nothing is paid/);
    click('[data-room-leave-yes]');
    await vi.waitFor(() => expect($(`[data-track="bound:${AB.id}"]`)).toBeNull());
    const plaintext = roomChatText(AB, MSG, 'still here?');
    host.emitLive({ type: 'message', room_id: null, message: { id: 'in2', kind: 0, sender: A, recipient: OWN, timestamp: Date.now(), plaintext, payment_amount_msat: 2000 } });
    await new Promise((r) => setTimeout(r, 20));
    expect($(`[data-track="bound:${AB.id}"]`)).toBeNull();
    expect(host.used('message_send')).toHaveLength(0);
  });
});
