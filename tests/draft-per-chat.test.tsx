// What was typed to one friend and not sent waits in that chat while the app runs. Only the plain
// text: an amount, an invoice, a file, a quote or an approval of the chat that was left never comes back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal, Show } from 'solid-js';
import { render } from 'solid-js/web';
import { ControlCenter, setShowLegacyRoomsUi } from '../src/control/Shell';
import { createChatDrafts } from '../src/control/chatDrafts';
import { RoomThread } from '../src/control/RoomPanel';
import { sampleSource, SAMPLE_OWN_ID, SAMPLE_PRESETS, SAMPLE_ROOM_ID } from '../src/control/sample';
import { OWNER_DEVICE_APPROVAL } from '../src/control/ownerApproval';
import { setLanguagePref } from '../src/i18n';
import type { Peer } from '../src/control/types';
import type { LocalRoom } from '../src/control/room';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const OTHER_BOX = 'e'.repeat(64);
let dispose: (() => void) | undefined;
let mount: HTMLElement;
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); setLanguagePref('en'); });
afterEach(() => { dispose?.(); dispose = undefined; mount?.remove(); setShowLegacyRoomsUi(false); vi.restoreAllMocks(); });
const $ = <T extends HTMLElement = HTMLElement>(s: string) => mount.querySelector<T>(s);
const area = () => $<HTMLTextAreaElement>('[data-composer] textarea')!;
const put = (el: HTMLInputElement | HTMLTextAreaElement, text: string) => { el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); };
const type = (text: string) => put(area(), text);
const go = async (key: string) => {
  await vi.waitFor(() => expect($(`[data-track="${key}"]`)).not.toBeNull());
  $(`[data-track="${key}"]`)!.click();
  await vi.waitFor(() => expect($(`[data-track="${key}"]`)?.getAttribute('aria-current')).toBe('true'));
};
const cards = () => [...mount.querySelectorAll('[data-unsent] .bubble')].map((b) => b.textContent);
const later = (ms = 30) => new Promise((r) => setTimeout(r, ms));

type Pending = { text: string; settle: (v: unknown) => void; fail: (e: unknown) => void };
function setup(tune?: (source: ReturnType<typeof sampleSource>) => void, remote = false) {
  const source = sampleSource({ firstLiveMs: 1e9 });
  source.spendStatus = async () => ({ state: 'open', basis: 'node_grant', open_until_ms: Date.now() + 600000, pending: null, window_ms: 600000 });
  source.priceQuote = async () => ({ kind: 0, own_msat: 9000, peer_msat: 2250, peer_age_secs: 30, peer_stale: false, max_routing_fee_msat: 7500 });
  const pending: Pending[] = [];
  source.send = vi.fn((_to: string, _room: boolean, text: string) => new Promise((settle, fail) => pending.push({ text, settle, fail }))) as never;
  tune?.(source);
  const drafts = createChatDrafts();
  const [own, setOwn] = createSignal<string | null>(SAMPLE_OWN_ID);
  const [shown, setShown] = createSignal(true);
  mount = document.createElement('div'); document.body.appendChild(mount);
  dispose = render(() => <Show when={shown()}>
    <ControlCenter source={source} drafts={drafts} remote={remote} active ready error={null} ownId={own()} firstRun={<span />} />
  </Show>, mount);
  return { source, drafts, pending, setOwn, setShown };
}

describe('the words typed in a chat', () => {
  it('wait there for a person and for a room, each its own, and nothing is sent by coming back', async () => {
    setShowLegacyRoomsUi(true);
    const s = setup((source) => { source.rooms = async () => [{ id: SAMPLE_ROOM_ID, name: 'Test room', created_by: SAMPLE_OWN_ID, created_at: null }]; });
    await go(`peer:${A}`);
    type('for A');
    await go(`peer:${B}`);
    expect(area().value).toBe('');
    type('for B');
    await go(`room:${SAMPLE_ROOM_ID}`);
    expect(area().value).toBe('');
    type('for the room');
    await go(`peer:${A}`);
    expect(area().value).toBe('for A');
    await go(`peer:${B}`);
    expect(area().value).toBe('for B');
    await go(`room:${SAMPLE_ROOM_ID}`);
    expect(area().value).toBe('for the room');
    // Deleted by hand is deleted.
    type('');
    await go(`peer:${A}`);
    await go(`room:${SAMPLE_ROOM_ID}`);
    expect(area().value).toBe('');
    await later();
    expect(s.source.send).not.toHaveBeenCalled();
  });

  it('wait while the shell is away (a locked box), and end with another box', async () => {
    const s = setup();
    await go(`peer:${A}`);
    type('still here');
    s.setShown(false); s.setShown(true);
    await go(`peer:${A}`);
    expect(area().value).toBe('still here');
    // A moment with no name is still this box.
    s.setOwn(null);
    expect(area().value).toBe('still here');
    s.setOwn(OTHER_BOX);
    expect(area().value).toBe('');
    s.setOwn(SAMPLE_OWN_ID);
    await go(`peer:${A}`);
    expect(area().value).toBe('');
  });

  it('go with a contact the box no longer lists', async () => {
    let gone = false;
    const s = setup((source) => {
      const peers = source.peers.bind(source);
      source.peers = async () => (await peers()).filter((p: Peer) => !gone || p.node_id !== A);
    });
    await go(`peer:${A}`);
    type('for A');
    await go(`peer:${B}`);
    type('for B');
    expect(s.drafts.text(`peer:${A}`)).toBe('for A');
    gone = true;
    // The list is read again when the box is back.
    s.setShown(false); s.setShown(true);
    await vi.waitFor(() => expect(s.drafts.text(`peer:${A}`)).toBe(''));
    await go(`peer:${B}`);
    expect(area().value).toBe('for B');
  });

  it('never reach storage or a log', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    const s = setup();
    await go(`peer:${A}`);
    type('a private sentence');
    await go(`peer:${B}`);
    s.setShown(false);
    expect(JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })).not.toContain('private sentence');
    expect(JSON.stringify(logs.flatMap((l) => l.mock.calls.map((c) => c.map(String))))).not.toContain('private sentence');
  });
});

describe('a message that was pressed', () => {
  it('is no draft: not on its way, not when sent, not when refused after a chat switch', async () => {
    const s = setup();
    await go(`peer:${A}`);
    for (const text of ['goes', 'refused']) {
      type(text);
      await vi.waitFor(() => expect($('[data-send-price]')?.textContent).toMatch(/^up to/));
      $<HTMLButtonElement>('[data-send]')!.click();
      await vi.waitFor(() => expect(s.pending[s.pending.length - 1]?.text).toBe(text));
      await go(`peer:${B}`);
      await go(`peer:${A}`);
      expect(area().value).toBe('');
      if (text === 'goes') s.pending[0].settle({ message_id: 'm1', recipient: A, is_room: false, delivered: true, amount_msat: 2250, fee_paid_msat: 0, max_routing_fee_msat: 7500, total_msat: 9750, sent_at_ms: Date.now() });
      else s.pending[1].fail({ code: 'price_changed', message: 'The price changed.' });
      await later();
    }
    // Refused: its card has the words, once.
    expect(area().value).toBe('');
    expect(cards()).toEqual(['refused']);
  });

  it('left while its first contact waits for approval: on its card, not in the field too', async () => {
    const s = setup((source) => {
      source.budgetStatus = async () => ({
        paused: false, waiting_for_owner: false, preset: 'careful', autopay: { state: 'open', open_until_ms: Date.now() + 861400000, ceiling_msat: 500000, basis: 'node_grant' },
        ceiling_msat: 500000, spent_msat: 0, unsettled_msat: 0, rows: [], presets: SAMPLE_PRESETS, window_ms: 861400000, max_daily_msat: 100000000, node_grant: null,
      }) as never;
      const overview = source.nodeOverview.bind(source);
      source.nodeOverview = async () => ({ ...await overview(), capabilities: [OWNER_DEVICE_APPROVAL] });
      const view = {
        op_id: 'op-fc', node: 'n', client_id: 'this-mac', client_pubkey: 'ef'.repeat(32), epoch: 1, grant_op: 'g-fc',
        request: { kind: 'first_contact', terms: { recipient: A, max_total_msat: 14000, budget_msat: 100000 } },
        nonce: '22'.repeat(16), expires_at: Math.floor(Date.now() / 1000) + 300, approval_message: 'm', status: 'pending', owner_action: 'x',
      };
      source.approvalRequest = vi.fn(async () => view as never);
      source.approvalStatus = vi.fn(async () => view as never);
    }, true);
    await go(`peer:${A}`);
    await vi.waitFor(() => expect($('[data-door-quote]')?.getAttribute('data-door-quote')).toBe('14000'));
    type('waits for approval');
    $<HTMLButtonElement>('[data-send]')!.click();
    await vi.waitFor(() => expect($('[data-owner-approval-wait="pending"]')).not.toBeNull());
    await go(`peer:${B}`);
    await go(`peer:${A}`);
    expect(cards()).toEqual(['waits for approval']);
    expect(area().value).toBe('');
    expect($('[data-owner-approval-wait]')).toBeNull();
    expect(s.source.send).not.toHaveBeenCalled();
  });
});

describe('everything else of the chat that was left', () => {
  it('is dropped as before: an amount, a pasted invoice and a file; only the text comes back', async () => {
    setup();
    const reopen = async () => { await go(`peer:${B}`); await go(`peer:${A}`); expect($('[data-composer]')!.dataset.mode).toBe('message'); expect(area().value).toBe('my text'); };
    await go(`peer:${A}`);
    type('my text');
    $('[data-composer-mode="request"]')!.click();
    put($<HTMLInputElement>('[data-request-amount]')!, '400');
    put($<HTMLInputElement>('[data-request-note]')!, 'dinner');
    await reopen();
    $('[data-composer-mode="request"]')!.click();
    expect($<HTMLInputElement>('[data-request-amount]')!.value).toBe('');
    expect($<HTMLInputElement>('[data-request-note]')!.value).toBe('');
    $('[data-composer-mode="pay"]')!.click();
    put($<HTMLTextAreaElement>('[data-pay-invoice]')!, 'lnbcrt1pasted');
    await reopen();
    $('[data-composer-mode="pay"]')!.click();
    expect($<HTMLTextAreaElement>('[data-pay-invoice]')!.value).toBe('');
    await go(`peer:${A}`);
    $('[data-composer-mode="file"]')!.click();
    const input = $<HTMLInputElement>('[data-file-input]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'a.txt', { type: 'text/plain' })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect($('[data-composer]')!.textContent).toContain('a.txt'));
    await reopen();
    expect($('[data-composer]')!.textContent).not.toContain('a.txt');
  });

  it('an invoice "Send in chat" put in the field, still waiting there, does not come back', async () => {
    const s = setup((source) => {
      // The message price is not known any more at the press, so the invoice stays in the field.
      source.send = vi.fn(async () => { throw { code: 'spend_refused', message: 'no' }; }) as never;
    });
    await go(`peer:${A}`);
    $('[data-composer-mode="request"]')!.click();
    put($<HTMLInputElement>('[data-request-amount]')!, '400');
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    $<HTMLButtonElement>('[data-send]')!.click();
    await vi.waitFor(() => expect($('[data-send-in-chat]')).not.toBeNull());
    s.source.priceQuote = async () => null as never;
    $<HTMLButtonElement>('[data-send-in-chat]')!.click();
    await later();
    const chat = `peer:${A}`;
    const invoice = area()?.value || s.drafts.text(chat);
    await go(`peer:${B}`);
    await go(chat);
    expect(area().value, `was ${invoice}`).toBe('');
  });
});

describe('a room on chat', () => {
  const room = (id: string): LocalRoom => ({ id, roster: [SAMPLE_OWN_ID, A], salt: '00', at: 0 }) as LocalRoom;
  function open(send: () => Promise<never[]> = async () => []) {
    const drafts = createChatDrafts();
    const [at, setAt] = createSignal<LocalRoom | null>(room('r1'));
    mount = document.createElement('div'); document.body.appendChild(mount);
    dispose = render(() => <Show when={at()}>{(r) => <RoomThread read="ok" drafts={drafts} room={r()} ownId={SAMPLE_OWN_ID} name="Room" nameOf={() => 'Ada'} messages={[]} deliveries={{}}
      earlier={false} loadingEarlier={false} onEarlier={() => {}} sends={[]} fresh={{}} seenEntrances={new Set()}
      info={() => ({ contact: true, connected: true, rooms: true, session: true })}
      quote={async () => ({ kind: 0, own_msat: 1000, peer_msat: 5500, peer_age_secs: 1, peer_stale: false, max_routing_fee_msat: 500 })}
      moneyBlocked={false} canSpend now={Date.now()} send={send} onLeave={() => {}} onContext={() => {}} />}</Show>, mount);
    return { drafts, setAt };
  }
  const field = () => $<HTMLTextAreaElement>('[data-room-draft]')!;

  it('keeps its own words, and never shows those of the room before it', () => {
    const { setAt } = open();
    put(field(), 'for the first');
    setAt(room('r2'));
    expect(field().value).toBe('');
    setAt(null); setAt(room('r1'));
    expect(field().value).toBe('for the first');
  });

  it('left while its message is on its way: the words are not offered again', async () => {
    const { drafts, setAt } = open(() => new Promise(() => {}));
    put(field(), 'on its way');
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-send]')!.disabled).toBe(false));
    $<HTMLButtonElement>('[data-send]')!.click();
    await vi.waitFor(() => expect($('[data-room-confirm]')).not.toBeNull());
    $<HTMLButtonElement>('[data-room-confirm]')!.click();
    setAt(null);
    expect(drafts.text('bound:r1')).toBe('');
    setAt(room('r1'));
    expect(field().value).toBe('');
  });
});
