import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { ControlCenter } from '../src/control/Shell';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import type { Source } from '../src/control/source';
import type { BudgetView, LiveEvent, NodeGrantSummary } from '../src/control/types';
import { setLanguagePref } from '../src/i18n';

// A phone paired to a box (not the owner), with no `spend` on its token and no
// node grant, cannot place a paid call: the box refuses it, and the approval
// sheet Ring would open cannot be approved from the phone. So Call and Ring wait
// with the reason, and no sheet opens. On node-routed calls a phone with `spend`
// but no live grant to carry the call (callReadiness `no_grant`) waits too.

const EN = 'Approve spending on the computer next to your box to call from this phone.';
const DA = 'Godkend forbrug på computeren ved siden af din boks for at ringe fra denne telefon.';

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); dispose = undefined; document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); setLanguagePref('en'); });

/** Ends one mount so the next case starts clean. */
function unmount() { dispose?.(); dispose = undefined; document.body.replaceChildren(); vi.restoreAllMocks(); }
const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
type Shape = { phone: boolean; remote: boolean; localApproval: boolean; spendScoped?: boolean };
const PHONE: Shape = { phone: true, remote: true, localApproval: false };
const OWNER_MAC: Shape = { phone: false, remote: false, localApproval: true };

const GRANT = (): NodeGrantSummary => ({
  expires_at_ms: Date.now() + 3_600_000, budget_msat: 200_000, remaining_msat: 200_000, per_call_max_msat: 100_000, message_per_payment_max_msat: 10_000,
} as NodeGrantSummary);

/** The owner's autopay budget is open in every case: only the phone's own authority differs. */
function source(grant: NodeGrantSummary | null): Source {
  const s = sampleSource();
  const read = s.budgetStatus.bind(s);
  s.budgetStatus = async () => ({ ...await read(), paused: false, waiting_for_owner: false,
    autopay: { state: 'open', open_until_ms: Date.now() + 86_400_000, ceiling_msat: 500_000, basis: 'node_grant' },
    node_grant: grant } as BudgetView);
  // A node-routed call needs the callee's minute price, from a session whose node reserves the minutes.
  const quote = s.callQuote.bind(s);
  s.callQuote = async (peer: string) => ({ ...await quote(peer), block_msat: 10_000, block_max_routing_fee_msat: 5_000, reservation_max_msat: 3_600_000, minutes_payable: true });
  return s;
}

async function openChat(s: Source, shape: Shape) {
  if (shape.phone) vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone');
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  dispose = render(() => (
    <ControlCenter source={s} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null}
      phone={shape.phone} remote={shape.remote} localApproval={shape.localApproval} spendScoped={shape.spendScoped ?? false} />
  ), document.body);
  await vi.waitFor(() => expect($('[data-track^="peer:"]')).not.toBeNull());
  $<HTMLButtonElement>('[data-track^="peer:"]')!.click();
  await vi.waitFor(() => expect($('[data-call-buttons] [data-call="audio"]')).not.toBeNull());
}
const call = () => $<HTMLButtonElement>('[data-call-buttons] [data-call="audio"]')!;
const ring = () => $<HTMLButtonElement>('[data-call-confirm="audio"]');
const sheet = () => $('[data-call-approve]');
const gateLines = () => [...document.querySelectorAll('[data-call-phone-gate]')];

/** Call opens the confirm and Ring is ready to press. */
async function ringable() {
  await vi.waitFor(() => expect(call().disabled).toBe(false));
  expect(call().title).not.toBe(EN);
  expect(gateLines()).toHaveLength(0);
  expect(call().hasAttribute('aria-describedby')).toBe(false);
  call().click();
  await vi.waitFor(() => expect(ring()?.disabled).toBe(false));
}

it('a phone that cannot spend: Call waits with the words, Ring never shows, and no approval sheet opens', async () => {
  const s = source(null);
  const placed = vi.spyOn(s, 'callSignal');
  await openChat(s, PHONE);
  await vi.waitFor(() => { expect(call().disabled).toBe(true); expect(call().title).toBe(EN); });
  // One visible line under the row, not one per button; every held call button points to it.
  expect(gateLines()).toHaveLength(1);
  const line = gateLines()[0];
  expect(line.textContent).toBe(EN);
  expect(line.getAttribute('role')).toBe('status');
  expect(line.classList.contains('hint')).toBe(true);
  expect(line.closest('[data-call-buttons]')).toBeNull();
  const held = [...document.querySelectorAll<HTMLButtonElement>('[data-call-buttons] [data-call]')];
  expect(held.length).toBeGreaterThan(1);
  for (const b of held) { expect(b.disabled).toBe(true); expect(b.getAttribute('aria-describedby')).toBe(line.id); }
  call().click();
  await new Promise((r) => setTimeout(r, 50));
  expect(ring()).toBeNull();
  expect($('[data-call-confirm-box]')).toBeNull();
  expect(sheet()).toBeNull();
  expect(placed).not.toHaveBeenCalled();
});

it('says it in Danish too', async () => {
  setLanguagePref('da');
  await openChat(source(null), PHONE);
  await vi.waitFor(() => { expect(call().disabled).toBe(true); expect(call().title).toBe(DA); });
  expect(gateLines().map((l) => l.textContent)).toEqual([DA]);
});

it('the owner Mac, with no grant of its own, can still call and ring', async () => {
  await openChat(source(null), OWNER_MAC);
  await ringable();
});

it('a phone with a node grant, or with spend on its token, can call and ring', async () => {
  await openChat(source(GRANT()), PHONE);
  await ringable();
  unmount();
  await openChat(source(null), { ...PHONE, spendScoped: true });
  await ringable();
});

it('node-routed: a phone with spend but no live grant to carry the call waits too; with a grant it rings', async () => {
  vi.stubEnv('VITE_CALL_MEDIA', 'node');
  await openChat(source(null), { ...PHONE, spendScoped: true });
  await vi.waitFor(() => { expect(call().disabled).toBe(true); expect(call().title).toBe(EN); });
  expect(sheet()).toBeNull();
  unmount();
  await openChat(source(GRANT()), { ...PHONE, spendScoped: true });
  await ringable();
  unmount();
  // The owner's own computer is never held by the phone gate, grant or none.
  await openChat(source(null), OWNER_MAC);
  await ringable();
});

it('a phone that cannot spend: Call waits even while the price is still being read, and a meeting cannot start', async () => {
  const s = source(null);
  // A price that never arrives: the header would otherwise let Call open the confirm while it is read.
  s.callQuote = () => new Promise(() => {});
  await openChat(s, PHONE);
  await vi.waitFor(() => { expect(call().disabled).toBe(true); expect(call().title).toBe(EN); });
  unmount();
  const priced = source(null);
  const read = vi.spyOn(priced, 'callQuote');
  await openChat(priced, PHONE);
  // Only once the price is in: with no price the meeting button is off anyway.
  await vi.waitFor(() => expect(read).toHaveBeenCalled());
  await read.mock.results[0].value;
  await new Promise((r) => setTimeout(r, 20));
  expect($<HTMLButtonElement>('[data-call-buttons] [data-call="meeting"]')!.disabled).toBe(true);
});

it('answering an incoming call on a phone that cannot spend asks as it did before: the call gate does not hold Answer', async () => {
  const s = source(null);
  let emit: ((e: LiveEvent) => void) | null = null;
  s.onLive = async (handler) => { emit = handler; return () => {}; };
  await openChat(s, PHONE);
  await vi.waitFor(() => expect(emit).not.toBeNull());
  const peer = $('[data-track^="peer:"]')!.getAttribute('data-track')!.slice(5);
  // Read after mount: Answer's own ask reads the pairing first. Never resolves, so nothing further runs.
  const asked = vi.spyOn(s, 'pairingStatus').mockReturnValue(new Promise(() => {}));
  emit!({ type: 'message', room_id: null, message: { id: 'live-offer', kind: 400, sender: peer, recipient: SAMPLE_OWN_ID, timestamp: Date.now(),
    plaintext: JSON.stringify({ v: 1, call_id: '0123456789abcdef0123456789abcdef', media: 'audio', sdp: 'v=0 offer' }), payment_amount_msat: 10_000 } } as LiveEvent);
  await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-accept]')?.disabled).toBe(false));
  $<HTMLButtonElement>('[data-call-accept]')!.click();
  await vi.waitFor(() => expect(asked).toHaveBeenCalled());
});
