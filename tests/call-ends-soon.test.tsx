import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { CallPanel } from '../src/control/Shell';
import { OnCallPill } from '../src/control/OnCallPill';
import { CALL_HANGUP, IDLE, parseSignal, type CallView } from '../src/control/call';
import { callEndLine } from '../src/control/callEnd';
import { callEndsAt, type MinutesView } from '../src/control/callMinutes';
import { setLanguagePref } from '../src/i18n';
import type { BoxBudgetView } from '../src/control/types';

// A call agreed for 20 minutes, with no renewal agreed before Ring (the beta). From two minutes before
// its held time ends, the card and the pill say when, to the second; where the box can renew, one press
// goes on for the agreed minutes again, with its most. A refusal says why; a lost answer says the end
// stays as agreed. The one who was called gets a true end line when the caller's node ends the call.

const PEER = 'ab12cd34' + '0'.repeat(48) + 'ef56ab78';
const ID = '0123456789abcdef0123456789abcdef';
const ANSWERED = 1_790_000_000_000;
const MIN = 60_000;
const BLOCK = 10_000;
const FEE = 5_000;

/** The minutes of a 20-minute hold at `at` ms after the answer: block k+1 is paid 20 s before block k ends. */
function minutesAt(at: number, over: Partial<MinutesView> = {}, held = 20): MinutesView {
  const paid = Math.min(held, at < 0 ? 0 : Math.floor((at + 20_000) / MIN) + 1);
  return {
    agreedBlockMsat: BLOCK, reservationMaxMsat: 240 * (BLOCK + FEE), renews: false, renewMinutes: null,
    reservation: { reserved_msat: held * (BLOCK + FEE), spent_msat: paid * (BLOCK + FEE), remaining_msat: (held - paid) * (BLOCK + FEE),
      per_block_msat: BLOCK, per_block_fee_msat: FEE, max_call_minutes: held, released_msat: 0, closed: false },
    confirmed: true, confirming: false, holdError: null, paidUntilMs: ANSWERED + paid * MIN, paidUntilBlocks: paid, blocks: paid,
    firstMinutes: 20, goingOn: false, goOnAnswer: null, goOnRefusal: null, heldMinutes: null, receiptsMsat: paid * (BLOCK + FEE),
    paying: false, lostMinute: false, undeliveredMinute: false, undeliveredPendingId: null, stop: null, settled: false, final: false,
    ...over,
  } as MinutesView;
}

const live = (minutes: MinutesView, over: Partial<CallView> = {}): CallView => ({
  ...IDLE, phase: 'live', state: 'live', peer: PEER, callId: ID, media: 'audio', outgoing: true, liveAt: ANSWERED, minutes, ...over,
} as CallView);

let dispose: (() => void) | null = null;
beforeEach(() => { vi.useFakeTimers(); setLanguagePref('da'); });
afterEach(() => { dispose?.(); dispose = null; document.body.innerHTML = ''; vi.useRealTimers(); setLanguagePref('en'); });
const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);

function card(view: () => CallView, goOn?: () => void, boxBudget: BoxBudgetView | null = null) {
  const noop = () => {};
  dispose = render(() => (
    <CallPanel payment={null} panelRef={noop} approvalOpen={false} approval={null} blocked={false} view={view()} routed
      streams={{ local: null, remote: null }} nameOf={() => 'Kim'} quote={(async () => ({ ok: false, error: { code: 'x', message: 'x' } })) as never}
      accept={noop} decline={noop} ignore={noop} hangup={noop} mute={noop} camera={noop}
      dismiss={noop} closeAgain={noop} endStuck={noop} callAgain={noop} goOnMinutes={goOn} boxBudget={boxBudget} />
  ), document.body);
}
const endsLine = () => $('[data-call-ends-in]')?.textContent ?? null;

describe('when the held time ends', () => {
  it('is the end of the last paid minute plus the held minutes not yet paid', () => {
    expect(callEndsAt(minutesAt(18 * MIN))).toBe(ANSWERED + 20 * MIN);
    expect(callEndsAt(minutesAt(19 * MIN + 59_000))).toBe(ANSWERED + 20 * MIN);
    // Not known without a paid-until time or with the hold closed.
    expect(callEndsAt(minutesAt(0, { paidUntilMs: null }))).toBeNull();
    expect(callEndsAt(minutesAt(0, { reservation: { ...minutesAt(0).reservation!, closed: true } }))).toBeNull();
    // A lost answer: a hold the node reports grown later still ends where the owner's minutes end.
    const grown = minutesAt(19 * MIN, {}, 40);
    expect(callEndsAt({ ...grown, heldMinutes: 20 })).toBe(ANSWERED + 20 * MIN);
    expect(callEndsAt(grown)).toBe(ANSWERED + 40 * MIN);
  });
});

describe('the card in the last two minutes', () => {
  it('17:59: nothing yet; 18:00: one line that ticks and the press with its most', async () => {
    vi.setSystemTime(ANSWERED + 17 * MIN + 59_000);
    const [view, setView] = createSignal(live(minutesAt(17 * MIN + 59_000)));
    const goOn = vi.fn();
    card(view, goOn);
    expect(endsLine()).toBeNull();
    expect($('[data-call-go-on-press]')).toBeNull();
    // The card's own clock ticks to 18:00.
    setView(live(minutesAt(18 * MIN)));
    await vi.advanceTimersByTimeAsync(1000);
    expect(endsLine()).toBe('Opkaldet slutter om 2:00.');
    const press = $<HTMLButtonElement>('[data-call-go-on-press]')!;
    expect(press.textContent).toBe('Fortsæt 20 minutter mere, højst 300 sats');
    // No "cirka", and the old last-minute line does not show beside it.
    expect(document.body.textContent).not.toMatch(/cirka|about/);
    expect($('[data-call-time-warning]')).toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect(endsLine()).toBe('Opkaldet slutter om 1:59.');
    press.click();
    expect(goOn).toHaveBeenCalledTimes(1);
  });

  it('19:59 says 0:01 with the press still there; 20:00 says 0:00 with no press', async () => {
    vi.setSystemTime(ANSWERED + 19 * MIN + 59_000);
    const [view] = createSignal(live(minutesAt(19 * MIN + 59_000)));
    card(view, () => {});
    expect(endsLine()).toBe('Opkaldet slutter om 0:01.');
    expect($('[data-call-go-on-press]')).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect(endsLine()).toBe('Opkaldet slutter om 0:00.');
    expect($('[data-call-go-on-press]')).toBeNull();
  });

  it('no press where the box cannot make a call longer; the line still ticks', () => {
    vi.setSystemTime(ANSWERED + 18 * MIN + 30_000);
    card(() => live(minutesAt(18 * MIN + 30_000)), undefined);
    expect(endsLine()).toBe('Opkaldet slutter om 1:30.');
    expect($('[data-call-go-on-press]')).toBeNull();
  });

  it('nothing of it when a renewal was agreed before Ring: the host renews by itself there', () => {
    vi.setSystemTime(ANSWERED + 18 * MIN + 30_000);
    card(() => live(minutesAt(18 * MIN + 30_000, { renews: true })), () => {});
    expect(endsLine()).toBeNull();
    expect($('[data-call-go-on-press]')).toBeNull();
  });

  it('after the press: the new end and the most the minutes cost in all (the offer, paid before, is not in it)', () => {
    vi.setSystemTime(ANSWERED + 19 * MIN);
    // Renewed at 19:00 by 20 minutes: the node's hold is 40 minutes now.
    const m = minutesAt(19 * MIN, { goOnAnswer: 'gone_on' }, 40);
    card(() => live({ ...m, paidUntilMs: ANSWERED + 20 * MIN, paidUntilBlocks: 20, blocks: 20 }), () => {});
    const end = new Date(ANSWERED + 40 * MIN);
    const hhmm = `${String(end.getHours()).padStart(2, '0')}.${String(end.getMinutes()).padStart(2, '0')}`;
    expect($('[data-call-gone-on]')!.textContent).toBe(`Du kan tale til ${hhmm}. Minutterne koster højst 600 sats i alt.`);
    expect(endsLine()).toBeNull();
    expect($('[data-call-go-on-press]')).toBeNull();
  });

  it('a refusal says why from what the box said, and the end stays as agreed', () => {
    vi.setSystemTime(ANSWERED + 18 * MIN + 10_000);
    const end = new Date(ANSWERED + 20 * MIN);
    const hhmm = `${String(end.getHours()).padStart(2, '0')}.${String(end.getMinutes()).padStart(2, '0')}`;
    const cases: [string, string, boolean][] = [
      ['grant_recipient', 'dit budget til Kim rækker ikke.', false],
      ['grant_exhausted', 'dit budget i boksen er brugt.', false],
      ['call_total_cap', 'din boks tillader ikke længere opkald.', false],
      ['grant_velocity', 'for mange betalinger på kort tid. Prøv igen om lidt.', true],
      ['call_renew_not_applied', 'din boks forlængede ikke opkaldet.', false],
    ];
    for (const [code, why, again] of cases) {
      card(() => live(minutesAt(18 * MIN + 10_000, { goOnAnswer: 'refused', goOnRefusal: { code, message: '' } })), () => {});
      expect($('[data-call-go-on-refused]')!.textContent, code).toBe(`Ikke forlænget: ${why} Opkaldet slutter kl. ${hhmm}. Intet er betalt.`);
      expect(document.body.textContent, code).not.toContain('Ikke forlænget.');
      // Only a refusal that passes by itself offers the press again.
      expect(!!$('[data-call-go-on-press]'), code).toBe(again);
      dispose?.(); dispose = null;
    }
  });

  it('the box\'s own day or week is said as such; a used approval inside a weekly budget says what is next', () => {
    vi.setSystemTime(ANSWERED + 18 * MIN + 10_000);
    const end = new Date(ANSWERED + 20 * MIN);
    const hhmm = `${String(end.getHours()).padStart(2, '0')}.${String(end.getMinutes()).padStart(2, '0')}`;
    const box = (day: number, week: number): BoxBudgetView => ({ daily_msat: 12_500_000, day_left_msat: day, weekly_msat: 25_000_000, week_left_msat: week });
    const cases: [string, BoxBudgetView | null, string, string | null][] = [
      ['box_day_used', null, 'boksens beløb for de seneste 24 timer er brugt.', null],
      ['box_week_used', null, 'boksens beløb for de seneste 7 dage er brugt.', null],
      // A used approval: the day or week with no room left, else the approval, and #974's next step.
      ['grant_exhausted', box(500, 9_000_000), 'boksens beløb for de seneste 24 timer er brugt.', 'Din boks’ beløb for de seneste 24 timer er brugt.'],
      ['grant_exhausted', box(500, 500), 'boksens beløb for de seneste 7 dage er brugt.', 'Din boks’ beløb for de seneste 7 dage er brugt.'],
      ['grant_exhausted', box(4_000_000, 9_000_000), 'dit budget i boksen er brugt.', 'Din boks har 4\u202f000 sats tilbage'],
      ['grant_exhausted', null, 'dit budget i boksen er brugt.', null],
    ];
    for (const [code, budget, why, next] of cases) {
      card(() => live(minutesAt(18 * MIN + 10_000, { goOnAnswer: 'refused', goOnRefusal: { code, message: '' } })), () => {}, budget);
      expect($('[data-call-go-on-refused]')!.textContent, code).toBe(`Ikke forlænget: ${why} Opkaldet slutter kl. ${hhmm}. Intet er betalt.`);
      if (next) expect($('[data-call-go-on-next]')!.textContent, code).toContain(next);
      else expect($('[data-call-go-on-next]'), code).toBeNull();
      // Only a refusal that passes by itself offers the press again.
      expect($('[data-call-go-on-press]'), code).toBeNull();
      dispose?.(); dispose = null;
    }
    setLanguagePref('en');
    card(() => live(minutesAt(18 * MIN + 10_000, { goOnAnswer: 'refused', goOnRefusal: { code: 'box_week_used', message: '' } })), () => {});
    expect($('[data-call-go-on-refused]')!.textContent).toContain('your box’s amount for the last 7 days is used.');
    dispose?.(); dispose = null;
    setLanguagePref('da');
  });

  it('a lost answer is neither renewed nor refused: the end as agreed, no second ask', () => {
    vi.setSystemTime(ANSWERED + 19 * MIN);
    // The node may have grown the hold meanwhile; the owner did not see it confirmed.
    card(() => live(minutesAt(19 * MIN, { goOnAnswer: 'unknown', heldMinutes: 20 }, 40)), () => {});
    const end = new Date(ANSWERED + 20 * MIN);
    const hhmm = `${String(end.getHours()).padStart(2, '0')}.${String(end.getMinutes()).padStart(2, '0')}`;
    expect($('[data-call-go-on-unknown]')!.textContent).toBe(`Svaret fra boksen kom ikke frem. Indtil den siger andet, slutter opkaldet kl. ${hhmm}.`);
    expect(endsLine()).toBe('Opkaldet slutter om 1:00.');
    expect($('[data-call-go-on-refused]')).toBeNull();
    expect($('[data-call-gone-on]')).toBeNull();
    expect($('[data-call-go-on-press]')).toBeNull();
  });
});

describe('the small call pill', () => {
  it('adds the end to the second in the last two minutes only', async () => {
    vi.setSystemTime(ANSWERED + 17 * MIN + 59_000);
    const [view, setView] = createSignal(live(minutesAt(17 * MIN + 59_000)));
    dispose = render(() => <OnCallPill view={view()} onReturn={() => {}} />, document.body);
    expect(document.body.textContent).toBe('I gang · 17:59');
    await vi.advanceTimersByTimeAsync(1000);
    setView(live(minutesAt(18 * MIN)));
    expect(document.body.textContent).toBe('I gang · 18:00 · slutter om 2:00');
    // A call she received has no hold of hers: no end there.
    setView(live(minutesAt(18 * MIN), { outgoing: false }));
    expect(document.body.textContent).toBe('I gang · 18:00');
  });
});

describe('the one who was called, when the time is up', () => {
  it('reads the caller node\'s end notice and says it truly, with no pay button', () => {
    const s = parseSignal(CALL_HANGUP, JSON.stringify({ v: 1, call_id: ID, reason: 'duration_cap' }));
    expect(s).toMatchObject({ reason: 'hangup', timeUp: true });
    const ended = { ...IDLE, phase: 'ended', state: 'ended', peer: PEER, callId: ID, media: 'audio', outgoing: false, liveAt: ANSWERED,
      reason: 'hangup', calleeTimeUp: true, close: null, pendingCount: 0, unknownCount: 0 } as CallView;
    expect(callEndLine(ended, 'Kim').text).toBe('Opkaldstiden er brugt. Kim kan ringe op igen.');
    card(() => ended, undefined);
    expect(document.body.textContent).toContain('Opkaldstiden er brugt.');
    expect($('[data-call-again]')).toBeNull();
    // Without the notice (it did not arrive), the end is an ordinary hangup.
    expect(callEndLine({ ...ended, calleeTimeUp: false }, 'Kim').text).not.toContain('Opkaldstiden');
  });
});

describe('a yes whose longer hold the box does not show yet', () => {
  it.each(['da', 'en'] as const)('says the box said yes, and the end stays as agreed until it shows it (%s)', (lang) => {
    setLanguagePref(lang);
    vi.setSystemTime(ANSWERED + 18 * MIN + 30_000);
    card(() => live(minutesAt(18 * MIN + 30_000, { goOnAnswer: 'unknown', heldMinutes: 20, goOnRefusal: { code: 'call_go_on_pending', message: 'x' } })), vi.fn());
    const end = new Date(ANSWERED + 20 * MIN);
    const hhmm = `${String(end.getHours()).padStart(2, '0')}${lang === 'da' ? '.' : ':'}${String(end.getMinutes()).padStart(2, '0')}`;
    expect($('[data-call-go-on-unknown="call_go_on_pending"]')!.textContent).toBe(lang === 'da'
      ? `Boksen sagde ja, men viser ikke det længere opkald endnu. Indtil da slutter opkaldet kl. ${hhmm}.`
      : `Your box said yes, but does not show the longer call yet. Until it does, the call ends at ${hhmm}.`);
    expect($('[data-call-go-on-press]')).toBeNull();
  });
});

describe('what the press offers, from the box', () => {
  it('a box whose call limit is 10 offers and asks for 10, not the first hold\'s 20', () => {
    vi.setSystemTime(ANSWERED + 18 * MIN);
    card(() => live(minutesAt(18 * MIN, { boxMinutes: 10 })), vi.fn());
    const press = $('[data-call-go-on-press]')!;
    expect(press.getAttribute('data-call-go-on-minutes')).toBe('10');
    expect(press.textContent).toMatch(/^Fortsæt 10 minutter mere, højst/);
    expect($('[data-call-go-on-last]')).toBeNull();
  });

  it('only in the last two minutes', () => {
    vi.setSystemTime(ANSWERED + 17 * MIN);
    card(() => live(minutesAt(17 * MIN, { boxMinutes: 10 })), vi.fn());
    expect($('[data-call-go-on-press]')).toBeNull();
  });

  it.each(['da', 'en'] as const)('the last stretch any call can have is said before the press, and at the most there is no button (%s)', (lang) => {
    setLanguagePref(lang);
    // 230 minutes held: 10 more reach the most minutes a call may last.
    const at = 228 * MIN;
    vi.setSystemTime(ANSWERED + at);
    const [view, setView] = createSignal(live(minutesAt(at, { boxMinutes: 20 }, 230)));
    card(view, vi.fn());
    expect($('[data-call-go-on-press]')!.getAttribute('data-call-go-on-minutes')).toBe('10');
    expect($('[data-call-go-on-last]')!.textContent).toBe(lang === 'da' ? 'Det er sidste gang, opkaldet kan forlænges.' : 'This is the last time the call can go on longer.');
    expect($('[data-call-go-on-cap]')).toBeNull();
    // At 240 minutes held: no press, one true line.
    const end = 238 * MIN;
    vi.setSystemTime(ANSWERED + end);
    setView(live(minutesAt(end, { boxMinutes: 20 }, 240)));
    expect($('[data-call-go-on-press]')).toBeNull();
    expect($('[data-call-go-on-last]')).toBeNull();
    expect($('[data-call-go-on-cap]')!.textContent).toBe(lang === 'da' ? 'Opkaldet kan ikke forlænges mere. Det slutter til den aftalte tid.' : 'This call cannot go on any longer. It ends at its agreed time.');
  });

  // This app's own box ends a call at 60 minutes in all: the last stretch is said before the
  // press, and a press the box would refuse is never offered.
  it('a box known to end a call at 60 minutes offers up to 60 and nothing past it', () => {
    vi.setSystemTime(ANSWERED + 38 * MIN);
    const [view, setView] = createSignal(live(minutesAt(38 * MIN, { boxMinutes: 10, boxMostMinutes: 60 }, 40)));
    card(view, vi.fn());
    expect($('[data-call-go-on-press]')!.getAttribute('data-call-go-on-minutes')).toBe('10');
    expect($('[data-call-go-on-last]')).toBeNull();
    // 55 held: only the 5 the box still takes.
    vi.setSystemTime(ANSWERED + 53 * MIN);
    setView(live(minutesAt(53 * MIN, { boxMinutes: 10, boxMostMinutes: 60 }, 55)));
    expect($('[data-call-go-on-press]')!.getAttribute('data-call-go-on-minutes')).toBe('5');
    expect($('[data-call-go-on-last]')).not.toBeNull();
    vi.setSystemTime(ANSWERED + 58 * MIN);
    setView(live(minutesAt(58 * MIN, { boxMinutes: 10, boxMostMinutes: 60 }, 60)));
    expect($('[data-call-go-on-press]')).toBeNull();
    expect($('[data-call-go-on-cap]')).not.toBeNull();
  });

  it('a box that stops sooner than 240 minutes says so only in its refusal, and the press is not offered again', () => {
    vi.setSystemTime(ANSWERED + 18 * MIN);
    card(() => live(minutesAt(18 * MIN, { boxMinutes: 10, goOnAnswer: 'refused', goOnRefusal: { code: 'call_total_cap', message: 'x' } })), vi.fn());
    expect($('[data-call-go-on-press]')).toBeNull();
    expect($('[data-call-go-on-refused="call_total_cap"]')).not.toBeNull();
  });
});

