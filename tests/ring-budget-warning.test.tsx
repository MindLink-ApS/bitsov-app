/**
 * Display only: the call confirm warns before Ring when the box's budget for
 * this contact is below what the call may hold, and the post-Ring
 * `grant_recipient` refusal says the same thing plainly: Ring then asks one
 * approval sized for the call, never "on the box's own computer". And the
 * call is sized before Ring from what the box takes now (`callFit`).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'solid-js/web';
import { setLanguagePref } from '../src/i18n';
import { callRefusal } from '../src/control/call';
import { amount, clock, day } from '../src/control/format';
import { callFit, callHoldMsat, callWaitText, knownCallLimit, ringBudgetShort, RingBudgetNote, TEN_MINUTES_MS } from '../src/control/ringBudget';
import { t } from '../src/i18n';
import type { ActionError, CallQuote, NodeGrantSummary } from '../src/control/types';

const A = 'a'.repeat(64);
const BLOCK = 10_000;
const FEE = 5_000;
const QUOTE: CallQuote = {
  offer_msat: 10_000, offer_max_routing_fee_msat: 5_000, signal_msat: 1_000, signal_max_routing_fee_msat: 5_000, call_total_msat: 21_000,
  block_msat: BLOCK, block_max_routing_fee_msat: FEE, reservation_max_msat: 240 * (BLOCK + FEE), minutes_payable: true,
};
// A box that caps calls at 10 minutes: 10 × (price + routing allowance) = 150 sats, plus the offer and its
// routing cap (15) and the closing hangup and its routing cap (6): 171 sats.
const LIMIT = 10;
const HOLD = 171_000;
const NOW = 1_800_000_000_000;
const grant = (left?: Record<string, number>, expiresAt = NOW + 86_400_000): NodeGrantSummary => ({
  expires_at_ms: expiresAt, budget_msat: 500_000_000, remaining_msat: 500_000_000, per_call_max_msat: 5_000_000,
  ...(left ? { recipient_left_msat_by_recipient: left } : {}),
});

let dispose: (() => void) | undefined;
let mount: HTMLElement | undefined;
afterEach(() => {
  setLanguagePref('en');
  dispose?.();
  dispose = undefined;
  mount?.remove();
  mount = undefined;
});
function note(g: NodeGrantSummary | null, limit: number | null = LIMIT, quote: CallQuote | null = QUOTE, peer = A) {
  dispose?.();
  mount?.remove();
  mount = document.createElement('div');
  document.body.appendChild(mount);
  dispose = render(() => <RingBudgetNote grant={g} peer={peer} name="Robin" quote={quote} callLimitMinutes={limit} now={NOW} />, mount);
  return mount.querySelector('[data-call-contact-budget-short]');
}

describe('the contact-budget line before Ring', () => {
  it('the hold is the known call limit × (price + routing allowance) plus the offer and the closing hangup, each with its routing cap', () => {
    expect(callHoldMsat(QUOTE, LIMIT)).toBe(LIMIT * (BLOCK + FEE) + 10_000 + 5_000 + 1_000 + 5_000);
    expect(callHoldMsat(QUOTE, LIMIT)).toBe(HOLD);
    expect(callHoldMsat(QUOTE, null)).toBeNull();
    expect(callHoldMsat({ ...QUOTE, block_msat: null }, LIMIT)).toBeNull();
    expect(callHoldMsat({ ...QUOTE, offer_msat: null }, LIMIT)).toBeNull();
    expect(callHoldMsat(null, LIMIT)).toBeNull();
  });

  it('warns at the exact boundary: 165 and 168 sats left are short of the 171 the node needs, 171 is not', () => {
    expect(ringBudgetShort(grant({ [A]: 165_000 }), A, QUOTE, LIMIT, NOW)).toEqual({ leftMsat: 165_000, holdMsat: 171_000 });
    expect(ringBudgetShort(grant({ [A]: 168_000 }), A, QUOTE, LIMIT, NOW)).toEqual({ leftMsat: 168_000, holdMsat: 171_000 });
    expect(ringBudgetShort(grant({ [A]: 170_999 }), A, QUOTE, LIMIT, NOW)).toEqual({ leftMsat: 170_999, holdMsat: 171_000 });
    expect(ringBudgetShort(grant({ [A]: 171_000 }), A, QUOTE, LIMIT, NOW)).toBeNull();
  });

  it('the closing allowance is at least the node’s 1-sat minimum, even when the hangup is quoted cheaper', () => {
    const cheap = { ...QUOTE, signal_msat: 100, signal_max_routing_fee_msat: 0 };
    expect(callHoldMsat(cheap, LIMIT)).toBe(LIMIT * (BLOCK + FEE) + 15_000 + 1_000);
  });

  it('only a limit a node could pin counts as known', () => {
    expect(knownCallLimit(10)).toBe(10);
    expect(knownCallLimit(240)).toBe(240);
    for (const bad of [null, undefined, 0, -1, 241, 2.5, Number.NaN]) expect(knownCallLimit(bad)).toBeNull();
  });

  it('shows with a known 10-minute limit when the box has less left than the hold (EN)', () => {
    const left = 50_000;
    const el = note(grant({ [A]: left }));
    expect(el?.textContent).toBe(
      `Your box has only ${amount(left, 'up')} left for Robin right now. A call holds up to ${amount(HOLD, 'up')}, so your box will likely turn it down. Ring first asks one approval for exactly this call.`);
    expect(el?.getAttribute('role')).toBe('note');
  });

  it('says it in Danish too', () => {
    setLanguagePref('da');
    const left = 50_000;
    expect(note(grant({ [A]: left }))?.textContent).toBe(
      `Din boks har kun ${amount(left, 'up')} tilbage til Robin lige nu. Et opkald holder op til ${amount(HOLD, 'up')}, så boksen vil sandsynligvis afvise det. Ring beder først om én godkendelse til netop dette opkald.`);
  });

  it('shows nothing while the call limit is unknown, however little is left', () => {
    expect(note(grant({ [A]: 0 }), null)).toBeNull();
    expect(ringBudgetShort(grant({ [A]: 0 }), A, QUOTE, null, NOW)).toBeNull();
  });

  it('reads the contact lower-cased, as the host keys it', () => {
    expect(note(grant({ [A]: 0 }), LIMIT, QUOTE, A.toUpperCase())).not.toBeNull();
  });

  it('is absent when the box has enough left for the whole hold', () => {
    expect(note(grant({ [A]: HOLD }))).toBeNull();
    expect(note(grant({ [A]: HOLD + 1 }))).toBeNull();
  });

  it('is absent when the remainder is unknown: no grant, no per-contact entry, an older host, or an expired grant', () => {
    expect(ringBudgetShort(null, A, QUOTE, LIMIT, NOW)).toBeNull();
    expect(ringBudgetShort(grant({ ['b'.repeat(64)]: 0 }), A, QUOTE, LIMIT, NOW)).toBeNull();
    expect(ringBudgetShort(grant(), A, QUOTE, LIMIT, NOW)).toBeNull();
    expect(ringBudgetShort(grant({ [A]: 0 }, NOW), A, QUOTE, LIMIT, NOW)).toBeNull();
    expect(note(null)).toBeNull();
  });

  it('where each contact has an approval of its own, one without a live approval has nothing left', () => {
    const B = 'b'.repeat(64);
    const own = (envelopes: Record<string, number> | null, left?: Record<string, number>) => ({ ...grant(left ?? {}), envelopes });
    expect(ringBudgetShort(own({ [B]: NOW + 9 }), A, QUOTE, LIMIT, NOW)).toEqual({ leftMsat: 0, holdMsat: HOLD });
    expect(ringBudgetShort(own({}), A, QUOTE, LIMIT, NOW)).toEqual({ leftMsat: 0, holdMsat: HOLD });
    expect(ringBudgetShort(own({ [A]: NOW }, { [A]: HOLD }), A, QUOTE, LIMIT, NOW), 'its approval has ended').toEqual({ leftMsat: 0, holdMsat: HOLD });
    expect(ringBudgetShort(own({ [A]: NOW + 9 }, { [A]: HOLD }), A, QUOTE, LIMIT, NOW)).toBeNull();
    // An ordinary approval pays any contact within its total: no entry there is no limit, never nothing left.
    expect(ringBudgetShort(own(null), A, QUOTE, LIMIT, NOW)).toBeNull();
  });

  it('is absent without a per-minute price on the quote', () => {
    expect(ringBudgetShort(grant({ [A]: 0 }), A, { ...QUOTE, block_msat: null }, LIMIT, NOW)).toBeNull();
    expect(ringBudgetShort(grant({ [A]: 0 }), A, null, LIMIT, NOW)).toBeNull();
  });

  it('reports the remainder and the hold it compared', () => {
    expect(ringBudgetShort(grant({ [A]: 50_000 }), A, QUOTE, LIMIT, NOW)).toEqual({ leftMsat: 50_000, holdMsat: HOLD });
  });
});

describe('the grant_recipient refusal after Ring', () => {
  const refusal = { code: 'grant_recipient', message: 'Your node’s budget for this recipient has 50 sats left, less than this costs. Nothing was sent.' } as ActionError;

  it('says what to do, in plain English', () => {
    expect(callRefusal(refusal)).toBe('Your box turned the call down: this contact’s budget on your box can’t hold the call. Nothing was paid. Press Ring again to approve exactly this call once.');
  });

  it('and in Danish', () => {
    setLanguagePref('da');
    expect(callRefusal(refusal)).toBe('Din boks afviste opkaldet: kontaktens budget på boksen kan ikke rumme opkaldet. Der er ikke betalt noget. Tryk Ring igen for at godkende netop dette opkald én gang.');
  });

  it('leaves the other grant refusals as they were', () => {
    const perCall = { code: 'grant_per_call', message: 'host words' } as ActionError;
    expect(callRefusal(perCall)).toContain('reserves the call’s minutes when it rings');
    expect(callRefusal(perCall)).toContain('host words');
  });

  it('no line promises a raise the app or a live grant cannot do', () => {
    for (const lang of ['en', 'da'] as const) {
      setLanguagePref(lang);
      const words = [callRefusal(refusal), note(grant({ [A]: 0 }))?.textContent ?? ''];
      for (const text of words) {
        expect(text).not.toMatch(/Raise this contact|Hæv kontaktens/);
        // On the box's own computer that would point nowhere: one approval for the call, asked by Ring.
        expect(text).not.toMatch(/own computer|egen computer/);
        expect(text).toMatch(/Ring/);
      }
    }
  });
});

describe('sizing a call before Ring from what the box takes now', () => {
  // A box that caps calls at 60 minutes: 60 × 15 + 15 + 6 = 921 sats held at once with the offer.
  const BOX = 60;
  const HOLD60 = 921_000;
  const breakers = (limit: number, setAside: number) => ({
    limits: { max_payments_per_minute: 10, max_payments_per_hour: 60, max_consecutive_failures: 5, max_msat_per_10_minutes: limit },
    payments_last_minute: 0, payments_last_hour: 0, reserved_msat_last_10_minutes: setAside, consecutive_failures: 0, unresolved_payments: 0, paused: false,
  });
  const window = (limit: number, setAside: number, remaining = 25_000_000): NodeGrantSummary => ({
    expires_at_ms: NOW + 7 * 86_400_000, budget_msat: 25_000_000, remaining_msat: remaining, per_call_max_msat: 6_010_000, breakers: breakers(limit, setAside),
  });
  const BETA = { per_payment_max_msat: 6_010_000, daily_max_msat: 25_000_000, weekly_max_msat: 25_000_000, max_msat_per_10_minutes: 12_100_000, reported: true };

  it('one true most: the card, the contact check and the request all say 921 sats for 60 minutes and 321 for 20', () => {
    // 60 × 15 (price and routing) + 15 (the offer with its routing) + 6 (one closing hangup, kept inside the hold).
    expect(callHoldMsat(QUOTE, BOX)).toBe(HOLD60);
    expect(callFit(QUOTE, BOX, window(12_100_000, 0), BETA, NOW, false)).toMatchObject({ minutes: 60, mostMsat: 921_000, untilMs: null, why: null });
    expect(callHoldMsat(QUOTE, 20)).toBe(321_000);
    expect(callFit(QUOTE, 20, window(12_100_000, 0), BETA, NOW, false)?.mostMsat).toBe(321_000);
    // Its parts are on the same basis and add up, routed and on a direct channel (no routing at all).
    for (const [minutes, direct] of [[10, false], [20, false], [10, true], [20, true]] as const) {
      const f = callFit(QUOTE, minutes, window(12_100_000, 0), BETA, NOW, direct)!;
      expect(f.parts.mostMsat).toBe(f.mostMsat);
      expect(minutes * (f.parts.minuteMsat + f.parts.routingMsat) + f.parts.ringMsat).toBe(f.mostMsat);
      expect(f.parts.routingMsat).toBe(direct ? 0 : QUOTE.block_max_routing_fee_msat);
      expect(f.parts.ringMsat).toBeGreaterThan(0);
    }
    // The contact check sizes the same figure: 320 sats left for this contact is one short.
    const capped = (left: number): NodeGrantSummary => ({ ...window(12_100_000, 0), recipient_left_msat_by_recipient: { [A]: left } });
    expect(ringBudgetShort(capped(320_000), A, QUOTE, 20, NOW, false)).toEqual({ leftMsat: 320_000, holdMsat: 321_000 });
    expect(ringBudgetShort(capped(321_000), A, QUOTE, 20, NOW, false)).toBeNull();
    expect(ringBudgetShort(capped(920_000), A, QUOTE, 60, NOW, false)).toEqual({ leftMsat: 920_000, holdMsat: 921_000 });
  });

  it('beta bounds: a second call within ten minutes fits next to the first one\'s hold', () => {
    // First call: nothing set aside yet. Second call: the first call's 921 sats are still counted in the window.
    expect(callFit(QUOTE, BOX, window(12_100_000, 0), BETA, NOW, false)?.untilMs).toBeNull();
    expect(callFit(QUOTE, BOX, window(12_100_000, HOLD60), BETA, NOW + 60_000, false)?.untilMs).toBeNull();
    // Even a third and a fourth: 4 × 921 = 3,684 of 12,100.
    expect(callFit(QUOTE, BOX, window(12_100_000, 3 * HOLD60), BETA, NOW + 120_000, false)?.untilMs).toBeNull();
    // Thirteen holds fill it: 13 × 921 = 11,973; a fourteenth (12,894) waits.
    expect(callFit(QUOTE, BOX, window(12_100_000, 13 * HOLD60), BETA, NOW, false)).toMatchObject({ untilMs: NOW + TEN_MINUTES_MS, why: 'ten_minutes' });
  });

  it('today\'s defaults (1,000 sats per 10 minutes): the first call fits, the second says when it will', () => {
    expect(callFit(QUOTE, BOX, window(1_000_000, 0), null, NOW, false)?.untilMs).toBeNull();
    const second = callFit(QUOTE, BOX, window(1_000_000, HOLD60), null, NOW, false)!;
    expect(second).toMatchObject({ minutes: 60, mostMsat: 921_000, untilMs: NOW + TEN_MINUTES_MS, why: 'ten_minutes' });
    expect(callWaitText(second)).toBe(`Your box has set aside as much as it may for 10 minutes. There is room for this call again by ${clock(NOW + TEN_MINUTES_MS)}. Nothing has been paid.`);
    setLanguagePref('da');
    expect(callWaitText(second)).toBe(`Din boks har sat så meget til side, som den må på 10 minutter. Der er plads til opkaldet igen senest kl. ${clock(NOW + TEN_MINUTES_MS)}. Der er ikke betalt noget.`);
  });

  it('without a grant, the bound the box reports counts; an unreported default never blocks', () => {
    expect(callFit(QUOTE, BOX, null, BETA, NOW, false)?.untilMs).toBeNull();
    expect(callFit(QUOTE, BOX, null, { max_msat_per_10_minutes: 1_000_000, reported: false }, NOW, false)?.untilMs).toBeNull();
  });

  it('an approval with too little left says when it ends; a hold above the whole window is left to the engine', () => {
    expect(callFit(QUOTE, BOX, window(12_100_000, 0, 900_000), BETA, NOW, false)).toMatchObject({ untilMs: NOW + 7 * 86_400_000, why: 'approval' });
    // 240 minutes hold 3,621 sats: above a 1,000-sat window whatever waits.
    expect(callFit(QUOTE, 240, window(1_000_000, 0), null, NOW, false)?.untilMs).toBeNull();
  });

  it('unknown limit or price: no sizing', () => {
    expect(callFit(QUOTE, null, window(1_000_000, 0), null, NOW, false)).toBeNull();
    expect(callFit({ ...QUOTE, block_msat: null }, BOX, window(1_000_000, 0), null, NOW, false)).toBeNull();
  });

  it('the one cost line: price a minute, then the true most for the box\'s minutes', () => {
    const f = callFit(QUOTE, 20, window(12_100_000, 0), BETA, NOW, false)!;
    expect(f.mostMsat).toBe(321_000);
    setLanguagePref('da');
    expect(t('callCostOne', amount(BLOCK, 'up'), amount(f.mostMsat, 'up'), String(f.minutes))).toBe(`${amount(BLOCK, 'up')} i minuttet. Højst ${amount(321_000, 'up')} for 20 minutter.`);
  });

  it('a contact budget one approval already tried to lift on this approval: Ring says when it ends, never the approval again', () => {
    const ends = NOW + 7 * 86_400_000;
    const f = callFit(QUOTE, 20, window(12_100_000, 0), BETA, NOW, false, ends)!;
    expect(f).toMatchObject({ untilMs: ends, why: 'contact' });
    expect(callWaitText(f, 'Robin')).toBe(`You can call Robin again ${day(ends)} ${clock(ends)}, when your approval ends. Nothing has been paid.`);
    setLanguagePref('da');
    expect(callWaitText(f, 'Robin')).toBe(`Du kan ringe til Robin igen ${day(ends)} ${clock(ends)}, når din godkendelse udløber. Der er ikke betalt noget.`);
    // Not tried yet: the ordinary sizing.
    expect(callFit(QUOTE, 20, window(12_100_000, 0), BETA, NOW, false)?.untilMs).toBeNull();
  });
});
