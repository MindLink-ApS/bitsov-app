import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import { makeRoster, rememberRoom, resetRooms, roomIdOf } from '../src/control/room';
import { setLanguagePref } from '../src/i18n';
import type { LiveEvent, OpView } from '../src/control/types';

// UX-RT 498 in the real chat: the app starts again with nothing in memory; opening the chat
// asks the box, and the old own bubbles get their mark from its answer.
let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); dispose = undefined; document.body.innerHTML = ''; setLanguagePref('en'); vi.restoreAllMocks(); vi.unstubAllGlobals(); resetRooms(); });
const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const PEER = 'a'.repeat(64);

it('after a restart, opening the chat puts ✓ and "refused after payment" back from the box', async () => {
  setLanguagePref('da');
  const base = sampleSource();
  const own = (await base.messages(PEER)).filter((m) => m.sender === SAMPLE_OWN_ID).map((m) => m.id);
  expect(own.length).toBe(2);
  const [older, newer] = own;
  const ops: OpView[] = own.map((id, i) => ({ op_id: `00000000-0000-4000-8000-00000000000${i}`, kind: 'message', peer: PEER, call_id: null, state: 'settled', cap_msat: 5000, paid_msat: 2000, message_id: id }));
  const read = vi.fn(async (_op: string, id: string): Promise<LiveEvent | null> =>
    ({ type: 'delivery', message_id: id, status: id === newer ? 'delivered' : 'rejected', reason: null } as LiveEvent));
  const opList = vi.fn(async (peer?: string) => ({ operations: ops.filter((o) => !peer || o.peer === peer), skipped: 0, has_more: false }));
  const source = { ...base, messageDelivery: read, opList };
  dispose = render(() => <ControlCenter source={source} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />, document.body);
  await settle();
  document.querySelector<HTMLElement>(`[data-track="peer:${PEER}"]`)!.click();
  await settle(); await settle();
  expect(document.querySelector(`[data-message="${newer}"] [data-delivery="delivered"]`)?.getAttribute('aria-label')).toBe('Leveret');
  expect(document.querySelector(`[data-message="${older}"] [data-delivery="rejected"]`)).not.toBeNull();
  // Read only, the newest first, one each.
  expect(read.mock.calls.map((c) => c[1])).toEqual([newer, older]);
});

it('a box that answers nothing leaves the bubble with only its time: no mark is guessed', async () => {
  const base = sampleSource();
  const own = (await base.messages(PEER)).filter((m) => m.sender === SAMPLE_OWN_ID).map((m) => m.id);
  const read = vi.fn(async () => { throw 'operation not found'; });
  const opList = vi.fn(async () => ({ operations: own.map((id, i): OpView => ({ op_id: `00000000-0000-4000-8000-00000000000${i}`, kind: 'message', peer: PEER, call_id: null, state: 'settled', cap_msat: 5000, paid_msat: 2000, message_id: id })), skipped: 0, has_more: false }));
  dispose = render(() => <ControlCenter source={{ ...base, messageDelivery: read, opList }} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />, document.body);
  await settle();
  document.querySelector<HTMLElement>(`[data-track="peer:${PEER}"]`)!.click();
  await settle(); await settle();
  expect(read).toHaveBeenCalled();
  for (const id of own) expect(document.querySelector(`[data-message="${id}"] [data-delivery]`)).toBeNull();
});

const KIM = 'b'.repeat(64);
const opsFor = async () => {
  const base = sampleSource();
  const ops: OpView[] = [];
  for (const peer of [PEER, KIM]) {
    for (const m of (await base.messages(peer)).filter((x) => x.sender === SAMPLE_OWN_ID)) {
      ops.push({ op_id: `00000000-0000-4000-8000-${String(ops.length).padStart(12, '0')}`, kind: 'message', peer, call_id: null, state: 'settled', cap_msat: 5000, paid_msat: 2000, message_id: m.id });
    }
  }
  // A node that takes rooms, so the sample room is listed.
  const overview = base.nodeOverview;
  base.nodeOverview = async () => { const value = await overview(); return { ...value, capabilities: [...(value.capabilities ?? []), 'room_binding_v1'] }; };
  return { base, ops, ownOf: (peer: string) => ops.filter((o) => o.peer === peer).map((o) => o.message_id!) };
};
const answered = (id: string): LiveEvent => ({ type: 'delivery', message_id: id, status: 'delivered', reason: null } as LiveEvent);

it("chat A, then chat B, with A's record read ending last: only B is asked, and B's marks come back", async () => {
  const { base, ops, ownOf } = await opsFor();
  // Every record read while chat A is open is held until chat B is open.
  let holding = true;
  const heldA: Array<() => void> = [];
  const opList = vi.fn((_peer?: string) => {
    const reply = { operations: ops, skipped: 0, has_more: false };
    if (!holding) return Promise.resolve(reply);
    return new Promise<typeof reply>((r) => { heldA.push(() => r(reply)); });
  });
  const read = vi.fn(async (_op: string, id: string): Promise<LiveEvent | null> => answered(id));
  dispose = render(() => <ControlCenter source={{ ...base, messageDelivery: read, opList }} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />, document.body);
  await settle();
  // The desktop opens the first connected contact, A, by itself.
  expect(document.querySelector(`[data-track="peer:${PEER}"]`)?.getAttribute('aria-current')).toBe('true');
  expect(heldA.length).toBeGreaterThan(0);
  holding = false;
  document.querySelector<HTMLElement>(`[data-track="peer:${KIM}"]`)!.click();
  await settle(); await settle();
  expect(read.mock.calls.map((c) => c[1])).toEqual(ownOf(KIM));
  heldA.splice(0).forEach((go) => go()); await settle(); await settle();
  // A's record came last: not taken, A is not asked, B's mark stays.
  expect(read.mock.calls.map((c) => c[1])).toEqual(ownOf(KIM));
  expect(document.querySelector(`[data-message="${ownOf(KIM)[0]}"] [data-delivery="delivered"]`)).not.toBeNull();
});

/** The chat's read is held; `leave` closes the chat; the held answer then comes and must not be applied. */
async function leftWhileAsking(leave: () => Promise<void>, phone = false) {
  const { base, ops, ownOf } = await opsFor();
  const held: Array<() => void> = [];
  let answer = true;
  const read = vi.fn((_op: string, id: string) => new Promise<LiveEvent | null>((r) => { if (answer) held.push(() => r(answered(id))); }));
  const opList = vi.fn(async () => ({ operations: ops, skipped: 0, has_more: false }));
  dispose = render(() => <ControlCenter source={{ ...base, messageDelivery: read, opList }} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null} />, document.body);
  await settle();
  const list = phone ? '[data-phone-list] ' : '';
  // The desktop opens the first connected contact (this chat) by itself; the phone starts on the list.
  if (phone) document.querySelector<HTMLElement>(`${list}[data-track="peer:${PEER}"]`)!.click();
  await settle(); await settle();
  expect(document.querySelector(`[data-track="peer:${PEER}"][aria-current="true"]`)).not.toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
  await leave();
  held.splice(0).forEach((go) => go()); await settle(); await settle();
  // Stopped: the late answer is dropped and nothing more is asked.
  expect(read).toHaveBeenCalledTimes(1);
  // Back in the chat: no mark from the stopped recall; it asks again (and gets no answer here).
  answer = false;
  document.querySelector<HTMLElement>(`${list}[data-track="peer:${PEER}"]`)!.click();
  await settle(); await settle();
  for (const id of ownOf(PEER)) expect(document.querySelector(`[data-message="${id}"] [data-delivery="delivered"]`)).toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
}

it('a room opened while the chat was asking: the recall stops', async () => {
  const roster = makeRoster(SAMPLE_OWN_ID, [PEER, KIM]);
  const salt = '07'.repeat(16);
  const id = await roomIdOf(roster, salt);
  expect(rememberRoom({ id, roster, salt })).not.toBeNull();
  await leftWhileAsking(async () => {
    document.querySelector<HTMLElement>(`[data-track="bound:${id}"]`)!.click();
    await settle();
  });
});

it('phone back while the chat was asking: the recall stops', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone');
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  await leftWhileAsking(async () => {
    document.querySelector<HTMLElement>('[data-ios-back="thread"]')!.click();
    await settle();
  }, true);
});
