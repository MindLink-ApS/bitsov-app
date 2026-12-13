import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import type { Source } from '../src/control/source';
import type { BudgetView, NodeGrantSummary } from '../src/control/types';
import { resetRooms } from '../src/control/room';
import { setLanguagePref } from '../src/i18n';

// A phone paired to a box (not the owner), with no `spend` on its token and no
// node grant, is refused by the box on every leg of a room send, even while the
// owner's autopay budget is open. So the room's Send waits with the same words
// as a one-to-one send, instead of 403s per leg after the press.

const EN = 'Approve spending on the computer next to your box to send from this phone.';
const DA = 'Godkend forbrug på computeren ved siden af din boks for at sende fra denne telefon.';

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); dispose = undefined; document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); setLanguagePref('en'); resetRooms(); });

/** Ends one mount so the next case starts clean. */
function unmount() { dispose?.(); dispose = undefined; document.body.replaceChildren(); resetRooms(); vi.restoreAllMocks(); }
const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
type Shape = { phone: boolean; remote: boolean; localApproval: boolean; spendScoped?: boolean };
const PHONE: Shape = { phone: true, remote: true, localApproval: false };
const OWNER_MAC: Shape = { phone: false, remote: false, localApproval: true };

const GRANT: NodeGrantSummary = {
  expires_at_ms: Date.now() + 3_600_000, budget_msat: 200_000, remaining_msat: 200_000, per_call_max_msat: 10_000, message_per_payment_max_msat: 10_000,
} as NodeGrantSummary;

/** The owner's autopay budget is open in every case: only the phone's own authority differs. */
function source(grant: NodeGrantSummary | null): Source {
  const s = sampleSource({ rooms: true });
  // Contacts that can join a room: connected, on a node that holds rooms, with a session.
  const peers = s.peers.bind(s);
  s.peers = async () => (await peers()).map((p) => ({ ...p, connected: true, rooms: true, session: true }));
  const read = s.budgetStatus.bind(s);
  s.budgetStatus = async () => {
    const b = await read();
    return { ...b, paused: false, waiting_for_owner: false,
      autopay: { state: 'open', open_until_ms: Date.now() + 86_400_000, ceiling_msat: 500_000, basis: 'node_grant' },
      node_grant: grant } as BudgetView;
  };
  return s;
}

async function openRoom(s: Source, shape: Shape) {
  if (shape.phone) vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone');
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  dispose = render(() => (
    <ControlCenter source={s} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null}
      phone={shape.phone} remote={shape.remote} localApproval={shape.localApproval} spendScoped={shape.spendScoped ?? false} />
  ), document.body);
  await vi.waitFor(() => expect($('[data-room-new]')).not.toBeNull());
  $<HTMLButtonElement>('[data-room-new]')!.click();
  await vi.waitFor(() => expect(document.querySelectorAll('[data-room-pick]:not(:disabled)').length).toBeGreaterThan(1));
  [...document.querySelectorAll<HTMLInputElement>('[data-room-pick]:not(:disabled)')].slice(0, 2).forEach((p) => p.click());
  $<HTMLButtonElement>('[data-room-create]')!.click();
  await vi.waitFor(() => expect($('[data-room-draft]')).not.toBeNull());
  const draft = $<HTMLTextAreaElement>('[data-room-draft]')!;
  draft.value = 'hello room';
  draft.dispatchEvent(new InputEvent('input', { bubbles: true }));
}
const send = () => $<HTMLButtonElement>('[data-room-draft]')!.closest('form')!.querySelector<HTMLButtonElement>('[data-send]')!;
const gateWords = () => $('[data-room-phone-gate]')?.textContent ?? null;

it('a phone that cannot spend: the room Send waits with the phone gate words, while the owner autopay is open', async () => {
  const s = source(null);
  const sent = vi.spyOn(s, 'send');
  await openRoom(s, PHONE);
  await vi.waitFor(() => expect(gateWords()).toBe(EN));
  expect(send().disabled).toBe(true);
  expect($('[data-room-phone-gate]')!.getAttribute('role')).toBe('status');
  // Not the approval sheet this phone cannot give.
  expect($('[data-room-draft]')!.closest('form')!.querySelector('[data-spend-bar], [data-spend-approve]')).toBeNull();
  send().closest('form')!.requestSubmit();
  await Promise.resolve();
  expect($('[data-room-review]')).toBeNull();
  expect(sent).not.toHaveBeenCalled();
});

it('says it in Danish too', async () => {
  setLanguagePref('da');
  await openRoom(source(null), PHONE);
  await vi.waitFor(() => expect(gateWords()).toBe(DA));
  expect(send().disabled).toBe(true);
});

it('the owner Mac with autopay open can send to the room', async () => {
  await openRoom(source(null), OWNER_MAC);
  await vi.waitFor(() => expect(send().disabled).toBe(false));
  expect(gateWords()).toBeNull();
});

it('a phone with a node grant, or with spend on its token, can send to the room', async () => {
  await openRoom(source(GRANT), PHONE);
  await vi.waitFor(() => expect(send().disabled).toBe(false));
  expect(gateWords()).toBeNull();
  unmount();
  await openRoom(source(null), { ...PHONE, spendScoped: true });
  await vi.waitFor(() => expect(send().disabled).toBe(false));
  expect(gateWords()).toBeNull();
});
