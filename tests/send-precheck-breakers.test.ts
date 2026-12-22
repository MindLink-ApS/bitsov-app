import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref } from '../src/i18n';
import { sendPrecheck, type SendPrecheckInput } from '../src/control/sendPrecheck';
import { allIn } from '../src/control/format';
import type { BreakerStatus } from '../src/control/ownerApproval';
import type { BudgetView, NodeGrantSummary } from '../src/control/types';

const NOW = 1_800_000_000_000;
const breakers = (over: Partial<BreakerStatus> = {}): BreakerStatus => ({
  limits: { max_payments_per_minute: 5, max_payments_per_hour: 60, max_consecutive_failures: 3, max_msat_per_10_minutes: 12_100_000 },
  payments_last_minute: 0, payments_last_hour: 0, reserved_msat_last_10_minutes: 0, consecutive_failures: 0, unresolved_payments: 0, paused: false,
  ...over,
});
const grant = (over: Partial<NodeGrantSummary> = {}): NodeGrantSummary => ({
  expires_at_ms: NOW + 86_400_000, budget_msat: 25_000_000, remaining_msat: 25_000_000, per_call_max_msat: 6_000_000, breakers: breakers(), ...over,
});
const book = (over: Partial<BudgetView> = {}): BudgetView => ({
  paused: false, waiting_for_owner: false, ceiling_msat: 25_000_000, max_daily_msat: 100_000_000, spent_msat: 0, unsettled_msat: 0,
  preset: 'careful', presets: [{ id: 'careful', contact_msat: 50_000, room_msat: 100_000, ceiling_msat: 500_000 }],
  rows: [], autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null },
  window_ms: 600_000, node_grant: grant(), ...over,
});
const input = (over: Partial<SendPrecheckInput> = {}): SendPrecheckInput => ({
  ready: true, cooldown: false, allInMsat: allIn(5_000_000), spendableSats: 40_000, budget: book(), target: 'app:invoice-payments',
  nowMs: NOW, invoiceOk: true, ...over,
});
const withBreakers = (over: Partial<BreakerStatus>) => input({ budget: book({ node_grant: grant({ breakers: breakers(over) }) }) });

afterEach(() => setLanguagePref('en'));

describe('the box’s other breakers, before Confirm', () => {
  it('a full minute or hour of payments is said before Confirm, as the box counts it', () => {
    expect(sendPrecheck(withBreakers({ payments_last_minute: 4 }))).toBeNull();
    const minute = sendPrecheck(withBreakers({ payments_last_minute: 5 }));
    expect(minute?.code).toBe('rate_minute');
    expect(minute?.line).toBe('Your box sends at most 5 payments a minute. Wait a minute.');
    const hour = sendPrecheck(withBreakers({ payments_last_hour: 60 }));
    expect(hour?.code).toBe('rate_hour');
    expect(hour?.line).toBe('Your box sends at most 60 payments an hour. Try again later.');
    setLanguagePref('da');
    expect(sendPrecheck(withBreakers({ payments_last_minute: 5 }))?.line).toBe('Din boks sender højst 5 betalinger i minuttet. Vent et minut.');
    expect(sendPrecheck(withBreakers({ payments_last_hour: 61 }))?.line).toBe('Din boks sender højst 60 betalinger i timen. Prøv igen senere.');
  });

  it('failures in a row and unsettled payments count together, as the box counts them', () => {
    expect(sendPrecheck(withBreakers({ consecutive_failures: 1, unresolved_payments: 1 }))).toBeNull();
    const unsettled = sendPrecheck(withBreakers({ consecutive_failures: 1, unresolved_payments: 2 }));
    expect(unsettled?.code).toBe('unsettled');
    expect(unsettled?.line).toBe('Earlier payments are not settled yet. Wait for them, then try again.');
    const failed = sendPrecheck(withBreakers({ consecutive_failures: 3 }));
    expect(failed?.code).toBe('failures');
    expect(failed?.line).toBe('Your box holds payments after 3 failed in a row.');
    setLanguagePref('da');
    expect(sendPrecheck(withBreakers({ unresolved_payments: 3 }))?.line).toBe('Tidligere betalinger er ikke afgjort endnu. Vent på dem, og prøv igen.');
    expect(sendPrecheck(withBreakers({ consecutive_failures: 3 }))?.line).toBe('Din boks holder betalinger efter 3 mislykkede i træk.');
  });

  it('limits the box would not accept refuse, as the box refuses them', () => {
    expect(sendPrecheck(withBreakers({ limits: { ...breakers().limits, max_payments_per_hour: 0 } }))?.code).toBe('paused');
  });
});

describe('what is left: the approval and the week are two things', () => {
  it('an ordinary grant with 100 sats left says the approval, never "this week"', () => {
    const r = sendPrecheck(input({ allInMsat: allIn(200_000), budget: book({ node_grant: grant({ remaining_msat: 100_000 }) }) }));
    expect(r?.code).toBe('grant_left');
    expect(r?.line).toBe('At most 100 sats are left in this approval.');
    expect(r?.line).not.toMatch(/week/);
    setLanguagePref('da');
    expect(sendPrecheck(input({ allInMsat: allIn(200_000), budget: book({ node_grant: grant({ remaining_msat: 100_000 }) }) }))?.line)
      .toBe('Der er højst 100 sats tilbage i denne godkendelse.');
  });

  it('the book’s rolling week says the week', () => {
    const r = sendPrecheck(input({ budget: book({ week_msat: 25_000_000, week_accounted_msat: 22_000_000 }) }));
    expect(r?.code).toBe('week_left');
    expect(r?.line).toBe('At most 3\u202f000 sats are left to send this week.');
  });

  it('a week whose spending is not known makes no claim', () => {
    expect(sendPrecheck(input({ budget: book({ week_msat: 4_000_000 }) }))).toBeNull();
    expect(sendPrecheck(input({ budget: book({ week_msat: 4_000_000, week_accounted_msat: 0 }) }))?.code).toBe('week_left');
  });

});

describe('a payment by one approval', () => {
  const spent = book({
    ceiling_msat: 500_000, spent_msat: 500_000, week_msat: 25_000_000, week_accounted_msat: 25_000_000,
    node_grant: grant({ remaining_msat: 0, per_call_max_msat: 1_000, breakers: breakers({ payments_last_minute: 5, paused: false }) }),
  });
  const bounds = { reported: true, per_payment_max_msat: 6_010_000, daily_max_msat: 25_000_000, weekly_max_msat: 25_000_000, max_msat_per_10_minutes: 12_100_000 };

  it('a used-up message grant and message budget do not block it', () => {
    expect(sendPrecheck(input({ budget: spent }))?.code).toBe('per_payment');
    expect(sendPrecheck(input({ budget: spent, oneApproval: true }))).toBeNull();
  });

  it('the box per-payment bound and its 10-minute bound still apply', () => {
    const over = book({ ...spent, spend_bounds: { ...bounds, per_payment_max_msat: 1_000_000 } });
    expect(sendPrecheck(input({ budget: over, oneApproval: true }))?.code).toBe('per_payment');
    const fast = book({ ...spent, spend_bounds: { ...bounds, max_msat_per_10_minutes: 1_000_000 } });
    expect(sendPrecheck(input({ budget: fast, oneApproval: true }))?.code).toBe('speed');
  });

  it('readiness, the app pause, cooldown, spendable and the invoice still apply', () => {
    expect(sendPrecheck(input({ budget: spent, oneApproval: true, ready: false }))?.code).toBe('not_ready');
    expect(sendPrecheck(input({ budget: book({ ...spent, paused: true }), oneApproval: true }))?.code).toBe('paused');
    expect(sendPrecheck(input({ budget: spent, oneApproval: true, cooldown: true }))?.code).toBe('cooldown');
    expect(sendPrecheck(input({ budget: spent, oneApproval: true, spendableSats: 10 }))?.code).toBe('spendable');
    expect(sendPrecheck(input({ budget: spent, oneApproval: true, invoiceOk: false }))?.code).toBe('invoice');
  });
});
