import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { CallPanel, ControlCenter } from '../src/control/Shell';
import { createCallEngine, IDLE, refusalWords, type CallDeps, type CallView } from '../src/control/call';
import { velocityShort } from '../src/control/state';
import { sampleSource, SAMPLE_OWN_ID } from '../src/control/sample';
import type { Source } from '../src/control/source';
import type { BreakerStatus } from '../src/control/ownerApproval';
import type { ActionError, BudgetView, CallQuote, CallReceipt, NodeGrantSummary } from '../src/control/types';
import type { MinutesDeps } from '../src/control/callMinutes';
import { setLanguagePref } from '../src/i18n';
import { resetContactsForTests, setPetname } from '../src/control/petnames';

// A failed call says why, in plain words, before more taps are spent: the call
// button and its confirm never show the host's raw text, a node with no payment
// path to the contact and a redial refused for spending speed each get their own
// line, and a redial the node's 10-minute window cannot hold is said before Ring.

afterEach(() => { resetContactsForTests(); setLanguagePref('en'); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); document.body.replaceChildren(); });

const A = 'a'.repeat(64);
const ID = '0123456789abcdef0123456789abcdef';
const BLOCK = 10_000;
const FEE = 5_000;
const QUOTE: CallQuote = {
  offer_msat: 10_000, offer_max_routing_fee_msat: 5_000, signal_msat: 1_000, signal_max_routing_fee_msat: 5_000, call_total_msat: 21_000,
  block_msat: BLOCK, block_max_routing_fee_msat: FEE, reservation_max_msat: 240 * (BLOCK + FEE), minutes_payable: true,
};
type Outcome<T> = { ok: true; value: T } | { ok: false; error: ActionError };
const ok = <T,>(value: T): Outcome<T> => ({ ok: true, value });
const fail = (code: string, message: string): Outcome<never> => ({ ok: false, error: { code, message } as ActionError });

const breakers = (max: number, reserved: number): BreakerStatus => ({
  limits: { max_payments_per_minute: 10, max_payments_per_hour: 100, max_consecutive_failures: 5, max_msat_per_10_minutes: max },
  payments_last_minute: 0, payments_last_hour: 0, reserved_msat_last_10_minutes: reserved, consecutive_failures: 0, unresolved_payments: 0, paused: false,
});
const grantWith = (b?: BreakerStatus): NodeGrantSummary => ({
  expires_at_ms: Date.now() + 86_400_000, budget_msat: 5_000_000, remaining_msat: 5_000_000, per_call_max_msat: 5_000_000,
  message_per_payment_max_msat: 6_000, call_per_payment_max_msat: 5_000_000, ...(b ? { breakers: b } : {}),
});

// 60 minutes at QUOTE: 60 × 15,000 + the offer with its allowance (15,000) + the closing hangup (6,000).
const HOLD_60 = 921_000;

const stream = () => {
  const tracks = [{ kind: 'audio', enabled: true, stop: vi.fn() }];
  return { getTracks: () => tracks, getAudioTracks: () => tracks, getVideoTracks: () => [], addTrack: () => {}, removeTrack: () => {} } as unknown as MediaStream;
};
// The node's hold is never read back here: these calls end before it, or the test ends while it rings.
const minutes = (): MinutesDeps => ({ status: vi.fn(async () => ok(null)), hold: vi.fn(() => new Promise(() => {})), pay: vi.fn() }) as unknown as MinutesDeps;

function engine(opts: { refuse?: () => Promise<Outcome<CallReceipt>>; grant?: NodeGrantSummary; minutes?: MinutesDeps | null } = {}) {
  const views: CallView[] = [];
  const signals: number[] = [];
  const deps: CallDeps = {
    routed: true,
    minutes: opts.minutes === null ? undefined : opts.minutes ?? minutes(),
    ...(opts.grant ? { grant: () => opts.grant! } : {}),
    callLimitMinutes: () => 60,
    nameOf: () => 'Bo',
    quote: async () => ok(QUOTE),
    signal: async (_peer, kind) => {
      signals.push(kind);
      if (opts.refuse) return opts.refuse();
      return ok({ operation_id: `op-${kind}`, message_id: 'm', kind, amount_msat: 1, total_msat: 1, max_routing_fee_msat: 0, delivered: true, accepted: true, sent_at_ms: 0 });
    },
    getUserMedia: async () => stream(),
    peerConnection: () => {
      const conn = { connectionState: 'new', onconnectionstatechange: null, localDescription: null as unknown };
      return Object.assign(conn, {
        iceGatheringState: 'complete', iceConnectionState: 'new',
        addTrack: () => ({}), createOffer: async () => ({ type: 'offer', sdp: 'x' }), createAnswer: async () => ({ type: 'answer', sdp: 'x' }),
        setLocalDescription: async (d: unknown) => { conn.localDescription = d; },
        setRemoteDescription: async () => {}, addIceCandidate: async () => {}, getStats: async () => new Map(), close: () => {}, restartIce: () => {},
        addEventListener: () => {}, removeEventListener: () => {},
      }) as unknown as RTCPeerConnection;
    },
    now: () => Date.now(),
    onView: (v) => views.push(v),
    onStreams: () => {},
    newCallId: () => ID,
    endCall: async () => ok({ op_id: 'end', kind: 'call_hangup', peer: A, call_id: ID, state: 'settled', cap_msat: 6_000, paid_msat: 6_000, message_id: 'h' } as never),
  };
  return { engine: createCallEngine(deps), signals, last: () => views[views.length - 1] };
}

const VELOCITY_HOST = 'Spending is too fast for this grant. Nothing was sent. Wait before trying again.';
const VELOCITY = {
  en: 'Your box has set aside as much as it may in 10 minutes. Nothing was paid. Try again shortly.',
  da: 'Din boks har sat så meget til side, som den må på 10 minutter. Intet er betalt. Prøv igen om lidt.',
} as const;
const NO_ROUTE_UNKNOWN = 'Outcome unknown; another spend is blocked until reconciled. /messages/compose failed (502): failed to pay recipient invoice: no route';
const NO_ROUTE = {
  en: 'Your box cannot reach Bo yet. Try again shortly.',
  da: 'Din boks kan endnu ikke nå Bo. Prøv igen om lidt.',
} as const;
const NO_ROUTE_UNPAID = {
  en: 'Your box cannot reach Bo yet. Nothing was paid. Try again shortly.',
  da: 'Din boks kan endnu ikke nå Bo. Intet er betalt. Prøv igen om lidt.',
} as const;

describe('why a placed call failed', () => {
  it('has its own words for a velocity refusal', () => {
    expect(refusalWords({ code: 'grant_velocity', message: VELOCITY_HOST } as ActionError)).not.toBeNull();
  });

  it.each(['en', 'da'] as const)('a redial refused for spending speed says so, with or without a minutes session (%s)', async (lang) => {
    setLanguagePref(lang);
    for (const m of [undefined, null] as const) {
      const e = engine({ minutes: m, refuse: async () => fail('grant_velocity', VELOCITY_HOST) });
      await e.engine.place(A, 'audio', QUOTE);
      expect(e.last()).toMatchObject({ phase: 'ended', error: VELOCITY[lang], endRaw: VELOCITY_HOST, paidMsat: 0, unknownCount: 0 });
    }
  });

  it.each(['en', 'da'] as const)('no payment path with an unknown outcome names the contact and claims nothing about money (%s)', async (lang) => {
    setLanguagePref(lang);
    setPetname(A, 'Bo');
    const e = engine({ refuse: async () => fail('spend_unknown', NO_ROUTE_UNKNOWN) });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.last()).toMatchObject({ phase: 'ended', error: NO_ROUTE[lang], endRaw: NO_ROUTE_UNKNOWN });
    expect(e.last().error).not.toMatch(/Nothing was paid|Intet er betalt/);
  });

  it.each(['en', 'da'] as const)('no payment path the host proved unpaid says nothing was paid (%s)', async (lang) => {
    setLanguagePref(lang);
    const raw = 'Not sent - nothing was paid. failed to pay recipient invoice: no route';
    setPetname(A, 'Bo');
    const e = engine({ refuse: async () => fail('not_dispatched', raw) });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.last()).toMatchObject({ phase: 'ended', error: NO_ROUTE_UNPAID[lang], endRaw: raw, paidMsat: 0, unknownCount: 0 });
  });

  it('the no-route money line uses the owner\'s own name for them, never their self-chosen name or an id', async () => {
    // engine() wires nameOf to their self-chosen 'Bo'; with no name of the owner's own the line says "New contact".
    const e = engine({ refuse: async () => fail('spend_unknown', NO_ROUTE_UNKNOWN) });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.last().error).toBe('Your box cannot reach New contact yet. Try again shortly.');
    expect(e.last().error).not.toContain(A.slice(0, 8));
  });

  it('any other failure keeps the generic line with the host text under Details', async () => {
    const e = engine({ refuse: async () => fail('spend_unknown', 'Outcome unknown; another spend is blocked until reconciled. boom') });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.last()).toMatchObject({ phase: 'ended', error: 'Outcome unknown; another spend is blocked until reconciled. boom' });
    expect(e.last().endWords?.()).toBe('The call could not be placed.');
  });
});

describe('the 10-minute spending window before Ring', () => {
  it('compares the window’s room with the amount asked, not a fixed sat', () => {
    expect(velocityShort(undefined, HOLD_60)).toBe(false);
    expect(velocityShort(breakers(1_000_000, 0), HOLD_60)).toBe(false);
    expect(velocityShort(breakers(1_000_000, 100_000), HOLD_60)).toBe(true);
    // Room for a message (1 sat) is not room for a call.
    expect(velocityShort(breakers(1_000_000, 900_000), HOLD_60)).toBe(true);
    expect(velocityShort(breakers(1_000_000, 79_000), HOLD_60)).toBe(false);
  });

  it.each(['en', 'da'] as const)('a call whose hold the window cannot take is not sent, and says why (%s)', async (lang) => {
    setLanguagePref(lang);
    const e = engine({ grant: grantWith(breakers(10_000_000, 9_500_000)) });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.signals).toEqual([]);
    expect(e.last()).toMatchObject({ phase: 'ended', error: VELOCITY[lang], paidMsat: 0 });
  });

  it('a call whose hold fits the window is placed', async () => {
    const e = engine({ grant: grantWith(breakers(10_000_000, 10_000_000 - HOLD_60)) });
    await e.engine.place(A, 'audio', QUOTE);
    expect(e.signals).toEqual([400]);
    e.engine.dismiss();
  });
});

describe('the call button says why in one visible line', () => {
  let dispose: (() => void) | undefined;
  afterEach(() => { dispose?.(); dispose = undefined; });
  const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
  const call = () => $<HTMLButtonElement>('[data-call-buttons] [data-call="audio"]')!;

  function source(grant: NodeGrantSummary | null, quote?: Source['callQuote']): Source {
    const s = sampleSource();
    const read = s.budgetStatus.bind(s);
    s.budgetStatus = async () => ({ ...await read(), paused: false, waiting_for_owner: false,
      autopay: { state: 'open', open_until_ms: Date.now() + 86_400_000, ceiling_msat: 5_000_000, basis: 'node_grant' },
      node_grant: grant } as BudgetView);
    const priced = s.callQuote.bind(s);
    s.callQuote = quote ?? (async (peer: string) => ({ ...await priced(peer), block_msat: 10_000, block_max_routing_fee_msat: 5_000, reservation_max_msat: 3_600_000, minutes_payable: true }));
    return s;
  }
  async function open(s: Source, phone: boolean) {
    if (phone) vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone');
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    dispose = render(() => (
      <ControlCenter source={s} active ready error={null} ownId={SAMPLE_OWN_ID} firstRun={null}
        phone={phone} remote={phone} localApproval={!phone} spendScoped={phone} />
    ), document.body);
    await vi.waitFor(() => expect($('[data-track^="peer:"]')).not.toBeNull());
    $<HTMLButtonElement>('[data-track^="peer:"]')!.click();
    await vi.waitFor(() => expect($('[data-call-buttons] [data-call="audio"]')).not.toBeNull());
  }
  const RAW = 'Quote unavailable: /calls/quote failed (500): internal boom';

  it.each([
    ['en', false, 'The price can’t be read right now.'],
    ['da', false, 'Prisen kan ikke hentes lige nu.'],
    ['en', true, 'The price can’t be read right now.'],
  ] as const)('a failed price read is a plain visible line, never the host text (%s, phone %s)', async (lang, phone, words) => {
    setLanguagePref(lang);
    await open(source(grantWith(), async () => { throw RAW; }), phone);
    await vi.waitFor(() => expect($('[data-call-why]')?.textContent).toBe(words));
    expect(call().title).not.toContain('failed (500)');
    expect(call().getAttribute('aria-describedby')).toBe($('[data-call-why]')!.id);
    expect(document.body.textContent).not.toContain('internal boom');
  });

  it.each(['en', 'da'] as const)('a call the 10-minute window cannot take is said in the confirm, and Ring waits (%s)', async (lang) => {
    setLanguagePref(lang);
    vi.stubEnv('VITE_CALL_MEDIA', 'node');
    // 5 sats of room: enough for a message, not for the 10-sat offer.
    await open(source(grantWith(breakers(1_000_000, 995_000))), false);
    await vi.waitFor(() => expect(call().disabled).toBe(false));
    call().click();
    const words = lang === 'en' ? 'Your box has set aside as much as it may in 10 minutes. Try again shortly.' : 'Din boks har sat så meget til side, som den må på 10 minutter. Prøv igen om lidt.';
    await vi.waitFor(() => expect($('[data-call-velocity]')?.textContent).toBe(words));
    expect($<HTMLButtonElement>('[data-call-confirm="audio"]')!.disabled).toBe(true);
  });

  it('with room in the window the confirm says nothing about it and Ring is ready', async () => {
    await open(source(grantWith(breakers(10_000_000, 0))), false);
    await vi.waitFor(() => expect(call().disabled).toBe(false));
    call().click();
    await vi.waitFor(() => expect($<HTMLButtonElement>('[data-call-confirm="audio"]')?.disabled).toBe(false));
    expect($('[data-call-velocity]')).toBeNull();
  });
});

describe('Ring again on an ended call', () => {
  let dispose: (() => void) | undefined;
  afterEach(() => { dispose?.(); dispose = undefined; });
  const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
  const ENDED = (): CallView => ({ ...IDLE, phase: 'ended', state: 'ended', peer: A, callId: ID, media: 'audio', outgoing: true,
    close: { status: 'closed', message: null }, pendingCount: 0, unknownCount: 0 } as CallView);
  function card(quote: () => Promise<Outcome<CallQuote>>, ringShort?: (peer: string, q: CallQuote) => string | null) {
    const noop = () => {};
    const callAgain = vi.fn();
    dispose = render(() => (
      <CallPanel payment={null} panelRef={noop} approvalOpen={false} approval={null} blocked={false} view={ENDED()}
        streams={{ local: null, remote: null }} nameOf={() => 'Bo'} quote={quote as never}
        accept={noop} decline={noop} ignore={noop} hangup={noop} mute={noop} camera={noop} dismiss={noop} closeAgain={noop} endStuck={noop}
        callAgain={callAgain} callGate={null} ringShort={ringShort} />
    ), document.body);
    return callAgain;
  }

  it('a redial the window cannot take says so instead of offering Ring', async () => {
    const placed = card(async () => ok(QUOTE), () => 'Your box has set aside as much as it may in 10 minutes. Try again shortly.');
    await vi.waitFor(() => expect($('[data-call-again]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-again]')!.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Your box has set aside as much as it may in 10 minutes. Try again shortly.'));
    expect($('[data-call-again-confirm]')).toBeNull();
    expect(placed).not.toHaveBeenCalled();
  });

  it('asks the same Ring check with this call’s peer, so a short contact budget stops Call again too', async () => {
    const short = vi.fn(() => 'Your box has only 100 sats left for Bo right now.');
    const placed = card(async () => ok(QUOTE), short);
    await vi.waitFor(() => expect($('[data-call-again]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-again]')!.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Your box has only 100 sats left for Bo right now.'));
    expect(short).toHaveBeenCalledWith(A, QUOTE);
    expect(placed).not.toHaveBeenCalled();
  });

  it('a failed price read says it in plain words, never the host text', async () => {
    card(async () => fail('node', 'Quote unavailable: /calls/quote failed (500): internal boom'));
    await vi.waitFor(() => expect($('[data-call-again]')).not.toBeNull());
    $<HTMLButtonElement>('[data-call-again]')!.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Their call price could not be read, so this was not sent. Nothing was paid.'));
    expect(document.body.textContent).not.toContain('internal boom');
  });
});
