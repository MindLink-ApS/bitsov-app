import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref } from '../src/i18n';
import { sendPrecheck, type SendPrecheckInput } from '../src/control/sendPrecheck';
import {
  BETA_BOOK_CEILING_MSAT,
  BETA_PER_PAYMENT_MSAT,
  BETA_WEEK_MSAT,
  betaSpendLimitsEnabled,
} from '../src/control/betaSpendLimits';
import { WEEKLY_BUDGET_TERMS, WEEKLY_BUDGET_TERMS_BETA, WEEKLY_BUDGET_TERMS_STANDARD, weeklyBudgetTerms } from '../src/control/ownerApproval';
import { allIn } from '../src/control/format';
import type { BudgetView, NodeGrantSummary } from '../src/control/types';
import { betaSpendLimitsFlag } from '../vite.config';

const NOW = 1_800_000_000_000;
const grant = (over: Partial<NodeGrantSummary> = {}): NodeGrantSummary => ({
  expires_at_ms: NOW + 86_400_000, budget_msat: 17_500_000, remaining_msat: 17_500_000, per_call_max_msat: 700_000, ...over,
});
const book = (over: Partial<BudgetView> = {}): BudgetView => ({
  paused: false, waiting_for_owner: false, ceiling_msat: 500_000, max_daily_msat: 100_000_000, spent_msat: 0, unsettled_msat: 0,
  preset: 'careful', presets: [{ id: 'careful', contact_msat: 50_000, room_msat: 100_000, ceiling_msat: 500_000 }],
  rows: [], autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null },
  window_ms: 600_000, node_grant: grant(), ...over,
});
const FIVE_THOUSAND = allIn(5_000_000);
const input = (over: Partial<SendPrecheckInput> = {}): SendPrecheckInput => ({
  ready: true, cooldown: false, allInMsat: FIVE_THOUSAND, spendableSats: 40_000, budget: book(), target: 'app:invoice-payments',
  nowMs: NOW, invoiceOk: true, ...over,
});
/** What a box with the beta defaults holds: a weekly grant at the beta figures, a new book at the beta limit. */
const betaBook = (over: Partial<NodeGrantSummary> = {}) => book({
  ceiling_msat: BETA_BOOK_CEILING_MSAT,
  node_grant: grant({ budget_msat: BETA_WEEK_MSAT, remaining_msat: BETA_WEEK_MSAT, per_call_max_msat: BETA_PER_PAYMENT_MSAT, ...over }),
});

afterEach(() => setLanguagePref('en'));

describe('build flag VITE_BETA_SPEND_LIMITS', () => {
  it('is on only for the exact value "1"', () => {
    expect(betaSpendLimitsEnabled({ VITE_BETA_SPEND_LIMITS: '1' })).toBe(true);
    for (const v of [undefined, '', '0', 'true', 'on', ' 1']) expect(betaSpendLimitsEnabled({ VITE_BETA_SPEND_LIMITS: v }), String(v)).toBe(false);
    expect(betaSpendLimitsEnabled()).toBe(false);
    expect(betaSpendLimitsFlag({ VITE_BETA_SPEND_LIMITS: '1' })).toBe('1');
    expect(betaSpendLimitsFlag({})).toBe('0');
    expect(betaSpendLimitsFlag({ VITE_BETA_SPEND_LIMITS: 'yes' })).toBe('0');
  });

  it('flag off: the weekly card asks for exactly what it asked before', () => {
    expect(WEEKLY_BUDGET_TERMS_STANDARD).toEqual({ weekly_msat: 17_500_000, daily_msat: 2_500_000, per_call_max_msat: 700_000, days: 7 });
    expect(weeklyBudgetTerms({})).toEqual(WEEKLY_BUDGET_TERMS_STANDARD);
    expect(WEEKLY_BUDGET_TERMS).toEqual(WEEKLY_BUDGET_TERMS_STANDARD);
  });

  it('flag on: the weekly card asks for the beta figures as far as the node signs them', () => {
    expect(BETA_PER_PAYMENT_MSAT).toBe(6_000_000);
    expect(BETA_WEEK_MSAT).toBe(25_000_000);
    expect(BETA_BOOK_CEILING_MSAT).toBe(BETA_WEEK_MSAT);
    const t = weeklyBudgetTerms({ VITE_BETA_SPEND_LIMITS: '1' });
    expect(t).toEqual(WEEKLY_BUDGET_TERMS_BETA);
    // The node signs a weekly budget only with a daily cap of at most 2 500
    // sats, a per-payment cap of at most the daily cap, and a week of at most
    // the daily cap times the days.
    expect(t.daily_msat).toBeLessThanOrEqual(2_500_000);
    expect(t.per_call_max_msat).toBeLessThanOrEqual(t.daily_msat);
    expect(t.weekly_msat).toBeLessThanOrEqual(t.daily_msat * t.days);
    expect(t.per_call_max_msat).toBe(Math.min(BETA_PER_PAYMENT_MSAT, 2_500_000));
    expect(t.weekly_msat).toBe(Math.min(BETA_WEEK_MSAT, 2_500_000 * 7));
    // Never lower than what the card asked before.
    expect(t.per_call_max_msat).toBeGreaterThanOrEqual(WEEKLY_BUDGET_TERMS_STANDARD.per_call_max_msat);
    expect(t.weekly_msat).toBeGreaterThanOrEqual(WEEKLY_BUDGET_TERMS_STANDARD.weekly_msat);
  });
});

describe('the checks before Confirm', () => {
  it('flag on: a 5 000-sat send passes every check on a box with the beta defaults', () => {
    expect(FIVE_THOUSAND).toBe(5_010_000);
    expect(sendPrecheck(input({ budget: betaBook() }))).toBeNull();
  });

  it('flag off: the defaults refuse the same send before Confirm, with the limit in words', () => {
    const r = sendPrecheck(input());
    expect(r?.code).toBe('per_payment');
    expect(r?.line).toBe('One payment can be at most 700 sats.');
  });

  it('an existing grant is never raised by the flag: its own signed number still binds', () => {
    // A grant the owner approved before the beta build: 700 per payment.
    const r = sendPrecheck(input({ budget: book({ ceiling_msat: BETA_BOOK_CEILING_MSAT }) }));
    expect(r?.code).toBe('per_payment');
    expect(r?.line).toBe('One payment can be at most 700 sats.');
  });

  it('a small payment under today’s defaults still passes', () => {
    expect(sendPrecheck(input({ allInMsat: allIn(100_000) }))).toBeNull();
  });

  it('unknown figures are not guessed: the host and the node stay the authority', () => {
    expect(sendPrecheck(input({ budget: null, spendableSats: null }))).toBeNull();
  });

  const cases: [string, Partial<SendPrecheckInput>, string, string][] = [
    ['not_ready', { ready: false }, 'Your box is not ready to send yet.', 'Din boks er ikke klar til at sende endnu.'],
    ['paused', { budget: { ...betaBook(), paused: true } }, 'Payments from this device are paused.', 'Betalinger fra dette apparat er sat på pause.'],
    ['paused', { budget: betaBook({ breakers: breakers({ paused: true }) }) }, 'Payments from this device are paused.', 'Betalinger fra dette apparat er sat på pause.'],
    ['cooldown', { cooldown: true }, 'Payments wait a while after a device change.', 'Betalinger venter lidt efter en enhedsændring.'],
    ['spendable', { spendableSats: 3_000 }, 'Your box can send at most 3 000 sats now.', 'Din boks kan højst sende 3 000 sats nu.'],
    ['per_payment', { budget: betaBook({ per_call_max_msat: 2_500_000 }) }, 'One payment can be at most 2 500 sats.', 'Én betaling kan højst være 2 500 sats.'],
    ['speed', { budget: betaBook({ breakers: breakers() }) }, 'Your box sends at most 1 000 sats per 10 minutes.', 'Din boks sender højst 1 000 sats pr. 10 minutter.'],
    ['week_left', { budget: betaBook({ remaining_msat: 4_000_000 }) }, 'At most 4 000 sats are left to send this week.', 'Der er højst 4 000 sats tilbage at sende denne uge.'],
    ['day_left', { budget: { ...betaBook(), ceiling_msat: 500_000 } }, 'At most 500 sats are left to send today.', 'Der er højst 500 sats tilbage at sende i dag.'],
    ['day_left', { budget: { ...betaBook(), rows: [{ target: 'app:invoice-payments', room: false, limit_msat: 2_000_000, spent_msat: 0 }] } }, 'At most 2 000 sats are left to send today.', 'Der er højst 2 000 sats tilbage at sende i dag.'],
    ['invoice', { invoiceOk: false }, 'The invoice does not fit this amount, or it has expired.', 'Fakturaen passer ikke til beløbet, eller den er udløbet.'],
  ];
  it.each(cases)('%s: the first failure is said in one sentence, Danish first', (code, over, en, da) => {
    setLanguagePref('da');
    const r = sendPrecheck(input({ budget: betaBook(), ...over }));
    expect(r?.code).toBe(code);
    expect(r?.line).toBe(da);
    expect(da.split(/\s+/).length).toBeLessThanOrEqual(12);
    setLanguagePref('en');
    expect(sendPrecheck(input({ budget: betaBook(), ...over }))?.line).toBe(en);
  });

  it('the breaker room counts what was already sent in the last 10 minutes', () => {
    const used = { ...breakers(), limits: { ...breakers().limits, max_msat_per_10_minutes: 12_000_000 }, reserved_msat_last_10_minutes: 8_000_000 };
    const r = sendPrecheck(input({ budget: betaBook({ breakers: used }) }));
    expect(r?.code).toBe('speed');
    expect(r?.line).toBe('Your box sends at most 12 000 sats per 10 minutes.');
    expect(sendPrecheck(input({ budget: betaBook({ breakers: { ...used, reserved_msat_last_10_minutes: 0 } }) }))).toBeNull();
  });

  it('the day counts what the book already holds', () => {
    const r = sendPrecheck(input({ budget: { ...betaBook(), accounted_msat: 22_000_000 } }));
    expect(r?.code).toBe('day_left');
    expect(r?.line).toBe('At most 3 000 sats are left to send today.');
  });

  it('runs in the stated order: ready, pause, cooldown, spendable, per payment, week, invoice', () => {
    const all: Partial<SendPrecheckInput> = {
      ready: false, cooldown: true, spendableSats: 10, invoiceOk: false,
      budget: { ...betaBook({ per_call_max_msat: 1_000_000, remaining_msat: 1_000_000 }), paused: true },
    };
    const fixes: Record<string, Partial<SendPrecheckInput>> = {
      not_ready: { ready: true },
      paused: { budget: { ...betaBook({ per_call_max_msat: 1_000_000, remaining_msat: 1_000_000 }) } },
      cooldown: { cooldown: false },
      spendable: { spendableSats: 40_000 },
      per_payment: { budget: betaBook({ remaining_msat: 1_000_000 }) },
      week_left: { budget: betaBook() },
      invoice: { invoiceOk: true },
    };
    const order: string[] = [];
    let over: Partial<SendPrecheckInput> = { ...all };
    for (let i = 0; i < 10; i++) {
      const r = sendPrecheck(input({ ...over }));
      if (!r) break;
      order.push(r.code);
      over = { ...over, ...fixes[r.code] };
    }
    expect(order).toEqual(['not_ready', 'paused', 'cooldown', 'spendable', 'per_payment', 'week_left', 'invoice']);
  });

  it('an ended grant is the host’s to explain, not a number', () => {
    expect(sendPrecheck(input({ budget: book({ ceiling_msat: BETA_BOOK_CEILING_MSAT, node_grant: grant({ expires_at_ms: NOW - 1 }) }) }))).toBeNull();
  });
});

function breakers(over: { paused?: boolean } = {}): NonNullable<NodeGrantSummary['breakers']> {
  return {
    limits: { max_payments_per_minute: 10, max_payments_per_hour: 60, max_consecutive_failures: 5, max_msat_per_10_minutes: 1_000_000 },
    payments_last_minute: 0, payments_last_hour: 0, reserved_msat_last_10_minutes: 0, consecutive_failures: 0, unresolved_payments: 0,
    paused: over.paused ?? false,
  };
}
