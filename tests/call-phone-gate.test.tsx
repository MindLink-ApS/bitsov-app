import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { CallPanel, ControlCenter, callLeaveNote, callStoppingId, callStoppingLive } from '../src/control/Shell';
import { IDLE, type CallView } from '../src/control/call';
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

const ANSWER_EN = 'To answer calls on this phone, approve spending on the computer next to your box first.';
const ANSWER_DA = 'For at besvare opkald på denne telefon skal du først godkende forbrug på computeren ved siden af din boks.';

/** Mount, then ring this device from the first contact. `free` makes it a call their node lets us answer free. */
async function ringMe(s: Source, shape: Shape, free = false) {
  let emit: ((e: LiveEvent) => void) | null = null;
  s.onLive = async (handler) => { emit = handler; return () => {}; };
  if (free) {
    const overview = s.nodeOverview.bind(s);
    s.nodeOverview = async () => { const o = await overview(); return { ...o, capabilities: [...(o.capabilities ?? []), 'call_reply_free_v1'] }; };
    const peers = s.peers.bind(s);
    s.peers = async () => (await peers()).map((p) => ({ ...p, connected: true, free_replies: true }));
  }
  await openChat(s, shape);
  await vi.waitFor(() => expect(emit).not.toBeNull());
  const peer = $('[data-track^="peer:"]')!.getAttribute('data-track')!.slice(5);
  emit!({ type: 'message', room_id: null, message: { id: 'live-offer', kind: 400, sender: peer, recipient: SAMPLE_OWN_ID, timestamp: Date.now(),
    plaintext: JSON.stringify({ v: 1, call_id: '0123456789abcdef0123456789abcdef', media: 'audio', sdp: 'v=0 offer' }), payment_amount_msat: 10_000 } } as LiveEvent);
  await vi.waitFor(() => expect($('[data-call-accept]')).not.toBeNull());
}
const accept = () => $<HTMLButtonElement>('[data-call-accept]')!;
const decline = () => $<HTMLButtonElement>('[data-call-decline]')!;
const answerLine = () => $('[data-call-answer-gate]');

it.each([false, true])('a phone that cannot spend still rings, but Answer waits with the words; Dismiss stops it here and sends nothing (free reply: %s)', async (free) => {
  const s = source(null);
  const sent = [vi.spyOn(s, 'callSignal'), vi.spyOn(s, 'callFreeReply'), vi.spyOn(s, 'pairingStatus')];
  const priced = vi.spyOn(s, 'callQuote');
  await ringMe(s, PHONE, free);
  await vi.waitFor(() => expect(answerLine()?.textContent).toBe(ANSWER_EN));
  // Only once the answer price is in: with no price a paid Answer is off anyway.
  await vi.waitFor(() => expect(priced).toHaveBeenCalled());
  await Promise.all(priced.mock.results.map((r) => r.value));
  await new Promise((r) => setTimeout(r, 20));
  expect(accept().disabled).toBe(true);
  expect(accept().getAttribute('aria-describedby')).toBe(answerLine()!.id);
  expect(answerLine()!.getAttribute('role')).toBe('status');
  // The Answer and Dismiss calls that run before the press read nothing they could act on.
  for (const spy of sent) spy.mockClear();
  accept().click();
  expect(decline().textContent).toBe('Dismiss');
  expect(decline().hasAttribute('data-call-dismiss-local')).toBe(true);
  decline().click();
  await vi.waitFor(() => expect($('[data-call-accept]')).toBeNull());
  await new Promise((r) => setTimeout(r, 30));
  expect(sheet()).toBeNull();
  for (const spy of sent) expect(spy).not.toHaveBeenCalled();
});

it('says it in Danish too: the answer words and Luk', async () => {
  setLanguagePref('da');
  await ringMe(source(null), PHONE);
  await vi.waitFor(() => expect(answerLine()?.textContent).toBe(ANSWER_DA));
  expect(decline().textContent).toBe('Luk');
});

it('the owner Mac and a granted phone answer and decline as before', async () => {
  for (const [s, shape] of [[source(null), OWNER_MAC], [source(GRANT()), PHONE], [source(null), { ...PHONE, spendScoped: true }]] as const) {
    await ringMe(s, shape);
    // Answer's own ask reads the pairing first; never resolves, so nothing further runs.
    const asked = vi.spyOn(s, 'pairingStatus').mockReturnValue(new Promise(() => {}));
    await vi.waitFor(() => expect(accept().disabled).toBe(false));
    expect(answerLine()).toBeNull();
    expect(accept().hasAttribute('aria-describedby')).toBe(false);
    expect(decline().textContent).toBe('Decline');
    expect(decline().hasAttribute('data-call-dismiss-local')).toBe(false);
    accept().click();
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    unmount();
  }
});

const NO_CHANNEL_EN = 'Your box can’t pay to answer calls yet: it has no open channel. Dismiss stops the ringing here.';
const NO_CHANNEL_DA = 'Din boks kan ikke betale for at besvare opkald endnu: den har ingen åben kanal. Luk stopper ringningen her.';

/** A box whose wallet reads with no channel and no outbound; `then` answers every later read. */
/** A box whose wallet reads say "no channel". `then`: what a later read answers instead, once it answers anything. */
function noChannel(s: Source, then?: () => Promise<never> | null) {
  const wallet = s.wallet.bind(s);
  let reads = 0;
  s.wallet = async () => {
    const later = reads++ > 0 && then ? then() : null;
    if (later) return later;
    return { ...await wallet(), channels: [], lightning_outbound_msat: 0 };
  };
  return s;
}

it('node-routed, a box with no channel: a paid Answer waits with the words, and Dismiss sends nothing', async () => {
  vi.stubEnv('VITE_CALL_MEDIA', 'node');
  const s = noChannel(source(null));
  const sent = [vi.spyOn(s, 'callSignal'), vi.spyOn(s, 'callFreeReply')];
  await ringMe(s, OWNER_MAC);
  await vi.waitFor(() => expect(answerLine()?.textContent).toBe(NO_CHANNEL_EN));
  expect(accept().disabled).toBe(true);
  expect(accept().getAttribute('aria-describedby')).toBe(answerLine()!.id);
  accept().click();
  expect(decline().hasAttribute('data-call-dismiss-local')).toBe(true);
  decline().click();
  await vi.waitFor(() => expect($('[data-call-accept]')).toBeNull());
  await new Promise((r) => setTimeout(r, 30));
  for (const spy of sent) expect(spy).not.toHaveBeenCalled();
  unmount();
  setLanguagePref('da');
  await ringMe(noChannel(source(null)), OWNER_MAC);
  await vi.waitFor(() => expect(answerLine()?.textContent).toBe(NO_CHANNEL_DA));
});

it('node-routed, no channel but a free answer: nothing is paid, so Answer is not held', async () => {
  vi.stubEnv('VITE_CALL_MEDIA', 'node');
  await ringMe(noChannel(source(null)), OWNER_MAC, true);
  await vi.waitFor(() => expect(accept().disabled).toBe(false));
  expect(answerLine()).toBeNull();
});

it('node-routed: an empty read followed by a failed one (not_ready after a restart) does not hold Answer on the old read', async () => {
  vi.stubEnv('VITE_CALL_MEDIA', 'node');
  // The box restarts after the reads that said "no channel" (an open chat with no channel asks again by itself).
  let restarted = false;
  const s = noChannel(source(null), () => (restarted ? Promise.reject({ code: 'not_ready', message: 'starting' }) : null));
  await ringMe(s, OWNER_MAC);
  await vi.waitFor(() => expect(answerLine()?.textContent).toBe(NO_CHANNEL_EN));
  restarted = true;
  // The wallet tab, then its page: opening the page reads the wallet again.
  $<HTMLButtonElement>('[data-tab="wallet"]')!.click();
  await vi.waitFor(() => expect($('[data-open-wallet-page]')).not.toBeNull());
  $<HTMLButtonElement>('[data-open-wallet-page]')!.click();
  await vi.waitFor(() => expect(answerLine()).toBeNull());
});

it('node-routed: a wallet that has not been read never holds Answer', async () => {
  vi.stubEnv('VITE_CALL_MEDIA', 'node');
  const s = source(null);
  s.wallet = () => Promise.reject({ code: 'not_ready', message: 'starting' });
  await ringMe(s, OWNER_MAC);
  await new Promise((r) => setTimeout(r, 30));
  expect(answerLine()).toBeNull();
});

// On a phone the header is one line, 56 px high: the reason sits under it, the full width,
// not in that row where it pushed the call buttons off.
it('a phone that cannot spend: the reason sits under the chat header, not in its row', async () => {
  await openChat(source(null), PHONE);
  await vi.waitFor(() => expect(gateLines()).toHaveLength(1));
  const line = gateLines()[0] as HTMLElement;
  const head = $('.track-head')!;
  expect(head.contains(line)).toBe(false);
  expect(line.previousElementSibling).toBe(head);
  expect(line.classList.contains('call-gate-line')).toBe(true);
  expect(call().getAttribute('aria-describedby')).toBe(line.id);
  expect(line.textContent).toBe(EN);
});

// An ended call offers Call again and then Ring. On a phone that cannot spend, placing it is
// refused before any sheet, so both wait with the same words instead of doing nothing.
const PEER = 'ab12cd34' + '0'.repeat(48) + 'ef56ab78';
const ENDED = (): CallView => ({ ...IDLE, phase: 'ended', state: 'ended', peer: PEER, callId: '0123456789abcdef0123456789abcdef', media: 'audio', outgoing: true,
  close: { status: 'closed', message: null }, pendingCount: 0, unknownCount: 0 } as CallView);
function endedCard(gate: string | null, callAgain = vi.fn()) {
  const noop = () => {};
  dispose = render(() => (
    <CallPanel payment={null} panelRef={noop} approvalOpen={false} approval={null} blocked={false} view={ENDED()}
      streams={{ local: null, remote: null }} nameOf={() => 'Robin'}
      quote={async (peer) => ({ ok: true, value: await sampleSource().callQuote(peer) }) as never}
      accept={noop} decline={noop} ignore={noop} hangup={noop} mute={noop} camera={noop} dismiss={noop} closeAgain={noop} endStuck={noop}
      callAgain={callAgain} callGate={gate} />
  ), document.body);
  return callAgain;
}
const again = () => $<HTMLButtonElement>('[data-call-again]');
const againGate = () => $('[data-call-again-gate]');

it('an ended call on a phone that cannot spend: Call again waits with the words', async () => {
  const placed = endedCard(EN);
  await vi.waitFor(() => expect(again()).not.toBeNull());
  expect(again()!.disabled).toBe(true);
  expect(againGate()?.textContent).toBe(EN);
  expect(againGate()!.getAttribute('role')).toBe('status');
  expect(again()!.getAttribute('aria-describedby')).toBe(againGate()!.id);
  again()!.click();
  await new Promise((r) => setTimeout(r, 30));
  expect($('[data-call-again-confirm]')).toBeNull();
  expect(placed).not.toHaveBeenCalled();
});

it('an ended call with no gate: Call again offers Ring as before, with no words', async () => {
  endedCard(null);
  await vi.waitFor(() => expect(again()?.disabled).toBe(false));
  expect(againGate()).toBeNull();
  expect(again()!.hasAttribute('aria-describedby')).toBe(false);
  again()!.click();
  await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-again-confirm]')?.disabled).toBe(false));
});

it.each([true, false])('Call again says before Ring what leaving the app does to money set aside, on a phone only (phone: %s)', async (phone) => {
  setLanguagePref('en');
  const noop = () => {};
  dispose = render(() => (
    <CallPanel payment={null} panelRef={noop} approvalOpen={false} approval={null} blocked={false} view={ENDED()} routed phone={phone}
      streams={{ local: null, remote: null }} nameOf={() => 'Robin'}
      quote={async (peer) => ({ ok: true, value: { ...await sampleSource().callQuote(peer), block_msat: 10_000, block_max_routing_fee_msat: 5_000, reservation_max_msat: 240_000, minutes_payable: true } }) as never}
      accept={noop} decline={noop} ignore={noop} hangup={noop} mute={noop} camera={noop} dismiss={noop} closeAgain={noop} endStuck={noop}
      callAgain={noop} callGate={null} />
  ), document.body);
  await vi.waitFor(() => expect(again()?.disabled).toBe(false));
  expect($('[data-call-leave-note]')).toBeNull();
  again()!.click();
  await vi.waitFor(() => expect($('[data-call-again-confirm]')).not.toBeNull());
  const notes = document.querySelectorAll('[data-call-leave-note="before"]');
  expect(notes).toHaveLength(phone ? 1 : 0);
  if (!phone) return;
  expect(notes[0].textContent).toContain('Leaving BitSov or locking the phone ends the call. Money set aside');
  expect(notes[0].compareDocumentPosition($('[data-call-again-confirm]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

// Phones: leaving the app ends the call. The app says so before and during a call, not first
// when the countdown is running; and it never says the money comes back "at once".
const LIVE = (extra: Partial<CallView> = {}): CallView => ({ ...IDLE, phase: 'live', state: 'live', peer: PEER,
  callId: '0123456789abcdef0123456789abcdef', media: 'audio', outgoing: true, ...extra } as CallView);
const HELD = { reservation: null, reservationMaxMsat: 240_000 } as unknown as CallView['minutes'];

it('asks to keep the app open while a call rings, on a phone only, and leaves the answered call to the sheet\'s own hint', () => {
  setLanguagePref('en');
  // While it rings, leaving does not end the call by the 20-second rule, so the line only asks.
  for (const phase of ['incoming', 'calling', 'ringing'] as const) {
    expect(callLeaveNote(LIVE({ phase }), true), phase).toBe('Keep BitSov open during the call.');
    expect(callLeaveNote(LIVE({ phase, minutes: HELD }), true), phase).toBe('Keep BitSov open during the call.');
    expect(callLeaveNote(LIVE({ phase }), false), phase).toBeNull();
  }
  // From the answer on, the sheet's keep-open hint says that leaving ends the call; with no
  // money set aside this line has nothing to add, so the same thing is never said twice.
  for (const phase of ['connecting', 'live', 'reconnecting'] as const) {
    expect(callLeaveNote(LIVE({ phase }), true), phase).toBeNull();
    expect(callLeaveNote(LIVE({ phase, minutes: HELD }), false), phase).toBeNull();
  }
  expect(callLeaveNote(LIVE({ phase: 'ended' }), true)).toBeNull();
  expect(callLeaveNote({ ...IDLE } as CallView, true)).toBeNull();
  // The countdown has its own line: the two are never shown together.
  expect(callLeaveNote(LIVE({ stopped: { cause: 'background', endsAt: 5 } }), true)).toBeNull();
});

it.each(['en', 'da'] as const)('with money set aside (%s) it says what happens to it, and never "at once"', lang => {
  setLanguagePref(lang);
  const text = callLeaveNote(LIVE({ minutes: HELD }), true)!;
  expect(text).toBe(lang === 'en'
    ? 'If the call ends this way, money set aside for it and not used is freed again, usually within a minute or two. Minutes already paid stay paid.'
    : 'Slutter opkaldet på den måde, frigives penge, der er sat til side til det og ikke brugt, igen, som regel inden for et minut eller to. Minutter, der allerede er betalt, forbliver betalt.');
  // It does not repeat that the call ends: the sheet's own hint says that.
  expect(text).not.toMatch(/ends the call|slutter opkaldet/);
  for (const never of ['at once', 'immediately', 'instantly', 'straks', 'med det samme', 'refund', 'refunder']) expect(text.toLowerCase()).not.toContain(never);
  // A call with nothing set aside makes no claim about money.
  expect(callLeaveNote(LIVE(), true)).toBeNull();
});

it('draws the line on the call sheet of a phone, and not on a computer', () => {
  setLanguagePref('en');
  // The phone flag is test-only. The app never passes it (pinned below): there the line follows the same platform
  // check as the keep-open hint, so the money sentence is never shown without the line it points back to.
  const shell = readFileSync('src/control/Shell.tsx', 'utf8');
  for (const part of shell.split('<CallPanel').slice(1)) {
    // Each call sheet the shell draws, up to the prop every one of them ends its list with.
    const props = part.slice(0, part.indexOf('callAgain={'));
    expect(props.length).toBeGreaterThan(0);
    expect(props).not.toMatch(/\sphone=/);
  }
  expect(shell.split('<CallPanel').length).toBe(3);
  const noop = () => {};
  const sheet = (phone: boolean) => {
    dispose?.(); document.body.replaceChildren();
    dispose = render(() => (
      <CallPanel phone={phone} payment={null} panelRef={noop} approvalOpen={false} approval={null} blocked={false} view={LIVE({ minutes: HELD })}
        streams={{ local: null, remote: null }} nameOf={() => 'Robin'}
        quote={async (peer) => ({ ok: true, value: await sampleSource().callQuote(peer) }) as never}
        accept={noop} decline={noop} ignore={noop} hangup={noop} mute={noop} camera={noop} dismiss={noop} closeAgain={noop} endStuck={noop}
        callAgain={noop} callGate={null} />
    ), document.body);
  };
  sheet(true);
  expect($('[data-call-leave-note]')?.textContent).toBe('If the call ends this way, money set aside for it and not used is freed again, usually within a minute or two. Minutes already paid stay paid.');
  sheet(false);
  expect($('[data-call-leave-note]')).toBeNull();
});

it('on a phone the answered call shows both lines, the keep-open hint first and the money sentence right under it', () => {
  setLanguagePref('en');
  const noop = () => {};
  const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X)');
  // The app reads its platform from its own runtime: the phone app's webview, here.
  const g = globalThis as Record<string, unknown>;
  const hadTauri = '__TAURI_INTERNALS__' in g;
  if (!hadTauri) g.__TAURI_INTERNALS__ = {};
  try {
    dispose = render(() => (
      <CallPanel payment={null} panelRef={noop} approvalOpen={false} approval={null} blocked={false} view={LIVE({ minutes: HELD })}
        streams={{ local: null, remote: null }} nameOf={() => 'Robin'}
        quote={async (peer) => ({ ok: true, value: await sampleSource().callQuote(peer) }) as never}
        accept={noop} decline={noop} ignore={noop} hangup={noop} mute={noop} camera={noop} dismiss={noop} closeAgain={noop} endStuck={noop}
        callAgain={noop} callGate={null} />
    ), document.body);
    const keep = $('[data-call-keep-open]')!;
    const money = $('[data-call-leave-note]')!;
    expect(keep.textContent).toBe('Keep BitSov open. Leaving the app or locking the phone ends the call.');
    expect(money.textContent).toBe('If the call ends this way, money set aside for it and not used is freed again, usually within a minute or two. Minutes already paid stay paid.');
    // "This way" needs the line it points back to: directly above, nothing between them.
    expect(keep.nextElementSibling).toBe(money);
  } finally {
    ua.mockRestore();
    if (!hadTauri) delete g.__TAURI_INTERNALS__;
  }
});

it('names one countdown for leaving the app, and nothing for any other stop', () => {
  const id = callStoppingId(LIVE({ stopped: { cause: 'background', endsAt: 5000 } }));
  expect(id).toBe(`${PEER}:0123456789abcdef0123456789abcdef:5000`);
  // Leaving again later is a new countdown: a new id, so it is said again.
  expect(callStoppingId(LIVE({ stopped: { cause: 'background', endsAt: 9000 } }))).not.toBe(id);
  // A silenced microphone has its own line in the app; already stopped (no end time) is not a countdown.
  expect(callStoppingId(LIVE({ stopped: { cause: 'microphone', endsAt: 5000 } }))).toBeNull();
  expect(callStoppingId(LIVE({ stopped: { cause: 'background', endsAt: null } }))).toBeNull();
  expect(callStoppingId(LIVE())).toBeNull();
});

it('the shell hands each leaving countdown to the notification, in one place only', async () => {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const shell = readFileSync(join(__dirname, '..', 'src', 'control', 'Shell.tsx'), 'utf8');
  // Deleting this line makes the countdown silent again; doubling it says it twice.
  expect(shell.split('notifications?.callStopping(').length - 1).toBe(1);
  // The alert is handed a check that is asked again just before it is sent.
  expect(shell).toContain("const stopping = callStoppingId(view);\n      if (stopping) notifications?.callStopping(stopping, () => callStoppingLive(callView(), stopping, Date.now()));");
});

it('a countdown is live only while it is the same call, the same leaving, and has time left', () => {
  const running = LIVE({ stopped: { cause: 'background', endsAt: 5000 } });
  const id = callStoppingId(running)!;
  expect(callStoppingLive(running, id, 4999)).toBe(true);
  // Ran out, to the millisecond.
  expect(callStoppingLive(running, id, 5000)).toBe(false);
  // She came back (the countdown cleared), the call ended for it, or it ended altogether.
  expect(callStoppingLive(LIVE(), id, 1000)).toBe(false);
  expect(callStoppingLive(LIVE({ stopped: { cause: 'background', endsAt: null } }), id, 1000)).toBe(false);
  expect(callStoppingLive({ ...running, phase: 'ended', callId: null }, id, 1000)).toBe(false);
  // A later leaving in the same call is another countdown.
  expect(callStoppingLive(LIVE({ stopped: { cause: 'background', endsAt: 9000 } }), id, 1000)).toBe(false);
});
