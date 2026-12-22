import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref } from '../src/i18n';
import { sendPrecheck, type SendPrecheckInput } from '../src/control/sendPrecheck';
import { boxBelowBeta, DEFAULT_SPEND_BOUNDS, HARD_MAX_SPEND_BOUNDS, WEEKLY_BUDGET_TERMS_BETA, WEEKLY_BUDGET_TERMS_STANDARD, weeklyBudgetTerms, weeklyOffer, type DeviceKeysView } from '../src/control/ownerApproval';
import { allIn } from '../src/control/format';
import type { BudgetView, NodeGrantSummary, SpendBoundsView } from '../src/control/types';

const NOW = 1_800_000_000_000;
const BETA = { VITE_BETA_SPEND_LIMITS: '1' };
const bounds = (over: Partial<SpendBoundsView> = {}): SpendBoundsView => ({ ...HARD_MAX_SPEND_BOUNDS, reported: true, ...over });
const grant = (over: Partial<NodeGrantSummary> = {}): NodeGrantSummary => ({
  expires_at_ms: NOW + 86_400_000, budget_msat: 25_000_000, remaining_msat: 25_000_000, per_call_max_msat: 6_000_000, ...over,
});
const book = (over: Partial<BudgetView> = {}): BudgetView => ({
  paused: false, waiting_for_owner: false, ceiling_msat: 25_000_000, max_daily_msat: 100_000_000, spent_msat: 0, unsettled_msat: 0,
  preset: 'careful', presets: [{ id: 'careful', contact_msat: 50_000, room_msat: 100_000, ceiling_msat: 500_000 }],
  rows: [], autopay: { state: 'off', open_until_ms: null, ceiling_msat: null, basis: null },
  window_ms: 600_000, node_grant: grant(), spend_bounds: bounds(), ...over,
});
const input = (over: Partial<SendPrecheckInput> = {}): SendPrecheckInput => ({
  ready: true, cooldown: false, allInMsat: allIn(5_000_000), spendableSats: 40_000, budget: book(), target: 'app:invoice-payments',
  nowMs: NOW, invoiceOk: true, ...over,
});
const keys = (over: Partial<DeviceKeysView> = {}): DeviceKeysView => ({
  device_approvals: 'enabled', owner_device_count: 2, owner_key_cooldown_until: null,
  device_keys: [{ key_id: 'a', fingerprint: 'aa', name: 'Mac', registered_at: 1 }, { key_id: 'b', fingerprint: 'bb', name: 'iPhone', registered_at: 1 }],
  ...over,
});
const CAPS = ['owner_device_approval_v1', 'owner_device_approval_weekly_budget_v1', 'spend_bounds_v1'];

afterEach(() => setLanguagePref('en'));

describe('the box reports its spend bounds', () => {
  it('without the report, the compiled-in defaults: the cards ask what they asked before', () => {
    expect(DEFAULT_SPEND_BOUNDS).toEqual({ per_payment_max_msat: 2_500_000, daily_max_msat: 2_500_000, weekly_max_msat: 17_500_000, max_msat_per_10_minutes: 1_000_000 });
    expect(HARD_MAX_SPEND_BOUNDS).toEqual({ per_payment_max_msat: 6_010_000, daily_max_msat: 25_000_000, weekly_max_msat: 25_000_000, max_msat_per_10_minutes: 12_100_000 });
    expect(weeklyBudgetTerms({})).toEqual(WEEKLY_BUDGET_TERMS_STANDARD);
    expect(weeklyBudgetTerms(BETA)).toEqual(WEEKLY_BUDGET_TERMS_BETA);
    expect(weeklyBudgetTerms(BETA, null)).toEqual(WEEKLY_BUDGET_TERMS_BETA);
    const unreported: SpendBoundsView = { ...DEFAULT_SPEND_BOUNDS, reported: false };
    expect(weeklyBudgetTerms(BETA, unreported)).toEqual(WEEKLY_BUDGET_TERMS_BETA);
  });

  it('flag on: the weekly card asks the owner’s figures on a box that allows them, never the box’s 6 010', () => {
    expect(weeklyBudgetTerms(BETA, bounds())).toEqual({ weekly_msat: 25_000_000, daily_msat: 25_000_000, per_call_max_msat: 6_000_000, days: 7 });
  });

  it('a box that allows less is asked for what it allows, figure by figure, and never more', () => {
    expect(weeklyBudgetTerms(BETA, bounds({ per_payment_max_msat: 3_000_000, daily_max_msat: 10_000_000, weekly_max_msat: 20_000_000 })))
      .toEqual({ weekly_msat: 20_000_000, daily_msat: 10_000_000, per_call_max_msat: 3_000_000, days: 7 });
    expect(weeklyBudgetTerms({}, bounds({ per_payment_max_msat: 500_000, daily_max_msat: 2_000_000, weekly_max_msat: 10_000_000 })))
      .toEqual({ weekly_msat: 10_000_000, daily_msat: 2_000_000, per_call_max_msat: 500_000, days: 7 });
    // Flag off on a beta box: what it always asked.
    expect(weeklyBudgetTerms({}, bounds())).toEqual(WEEKLY_BUDGET_TERMS_STANDARD);
    for (const per of [1_000, 700_000, 2_500_000, 6_010_000]) for (const daily of [per, Math.max(per, 2_500_000), 25_000_000]) for (const weekly of [daily, 25_000_000]) {
      const b = bounds({ per_payment_max_msat: per, daily_max_msat: daily, weekly_max_msat: weekly });
      for (const env of [{}, BETA]) {
        const t = weeklyBudgetTerms(env, b);
        expect(t.per_call_max_msat).toBeLessThanOrEqual(per);
        expect(t.daily_msat).toBeLessThanOrEqual(daily);
        expect(t.weekly_msat).toBeLessThanOrEqual(weekly);
        expect(t.weekly_msat).toBeLessThanOrEqual(t.daily_msat * t.days);
      }
    }
  });

  it('the weekly offer carries the terms the card asks for on this box', () => {
    const offer = weeklyOffer(CAPS, keys(), true, NOW, bounds(), BETA);
    expect(offer?.asked).toEqual({ weekly_msat: 25_000_000, daily_msat: 25_000_000, per_call_max_msat: 6_000_000, days: 7 });
    expect(weeklyOffer(CAPS, keys(), true, NOW)?.asked).toEqual(weeklyBudgetTerms());
  });

  it('the Rust host states the same clamp and the same bounds', async () => {
    const fs = await import('node:fs');
    const rs = fs.readFileSync('src-tauri/src/weekly_budget.rs', 'utf8');
    const grantRs = fs.readFileSync('src-tauri/src/grant.rs', 'utf8');
    expect(rs).toContain('pub(crate) const fn asked(beta: bool, bounds: grant::SpendBounds) -> Terms');
    const rust = (v: number) => v.toLocaleString('en').replace(/,/g, '_');
    for (const [k, v] of Object.entries(DEFAULT_SPEND_BOUNDS)) expect(grantRs).toMatch(new RegExp(`DEFAULT: Self = Self \\{[^}]*${k}: ${rust(v)},`));
    for (const [k, v] of Object.entries(HARD_MAX_SPEND_BOUNDS)) expect(grantRs).toMatch(new RegExp(`HARD_MAX: Self = Self \\{[^}]*${k}: ${rust(v)},`));
  });
});

describe('the checks before Confirm use the reported figures', () => {
  it('a payment above what the box takes for one payment is said with the box’s number', () => {
    const r = sendPrecheck(input({ budget: book({ node_grant: null, spend_bounds: bounds({ per_payment_max_msat: 3_000_000, daily_max_msat: 3_000_000, weekly_max_msat: 3_000_000 }) }) }));
    expect(r?.code).toBe('per_payment');
    expect(r?.line).toBe('One payment can be at most 3\u202f000 sats.');
  });

  it('the box’s 10-minute bound binds without a grant’s breaker view', () => {
    const r = sendPrecheck(input({ budget: book({ spend_bounds: bounds({ max_msat_per_10_minutes: 4_000_000 }) }) }));
    expect(r?.code).toBe('speed');
    expect(r?.line).toBe('Your box sends at most 4\u202f000 sats per 10 minutes.');
  });

  it('defaults the box did not report are not used to refuse: the box stays the authority', () => {
    expect(sendPrecheck(input({ budget: book({ node_grant: null, spend_bounds: { ...DEFAULT_SPEND_BOUNDS, reported: false } }) }))).toBeNull();
    expect(sendPrecheck(input({ budget: book({ node_grant: null, spend_bounds: undefined }) }))).toBeNull();
  });

  it('a 5 000-sat payment passes on a beta box with a beta grant', () => {
    expect(sendPrecheck(input())).toBeNull();
  });
});

describe('a box whose reported limits are below the beta’s says so in one line', () => {
  it('only with the flag, only from figures the box reported, only when one is lower', () => {
    expect(boxBelowBeta(bounds(), BETA)).toBeNull();
    expect(boxBelowBeta(bounds({ per_payment_max_msat: 6_000_000 }), BETA)).toBeNull();
    expect(boxBelowBeta(bounds({ per_payment_max_msat: 3_000_000 }), {})).toBeNull();
    expect(boxBelowBeta({ ...DEFAULT_SPEND_BOUNDS, reported: false }, BETA)).toBeNull();
    expect(boxBelowBeta(null, BETA)).toBeNull();
    expect(boxBelowBeta(undefined, BETA)).toBeNull();
    expect(boxBelowBeta(bounds({ per_payment_max_msat: 3_000_000 }), BETA)).toEqual({ perPaymentMsat: 3_000_000, weekMsat: 25_000_000 });
    expect(boxBelowBeta(bounds({ weekly_max_msat: 10_000_000 }), BETA)).toEqual({ perPaymentMsat: 6_000_000, weekMsat: 10_000_000 });
    // A day bound caps the week as the box counts it.
    expect(boxBelowBeta(bounds({ daily_max_msat: 2_000_000 }), BETA)).toEqual({ perPaymentMsat: 2_000_000, weekMsat: 14_000_000 });
    // A person's edited file with the node's defaults, reported.
    expect(boxBelowBeta({ ...DEFAULT_SPEND_BOUNDS, reported: true }, BETA)).toEqual({ perPaymentMsat: 2_500_000, weekMsat: 17_500_000 });
  });

  it('the weekly offer carries it, and the card shows it under the limits (en, da)', async () => {
    const offer = weeklyOffer(CAPS, keys(), true, NOW, bounds({ per_payment_max_msat: 3_000_000 }), BETA)!;
    expect(offer.below).toEqual({ perPaymentMsat: 3_000_000, weekMsat: 25_000_000 });
    expect(weeklyOffer(CAPS, keys(), true, NOW, bounds(), BETA)!.below).toBeUndefined();
    const { render } = await import('solid-js/web');
    const { WeeklyBudgetCard } = await import('../src/control/WeeklyBudget');
    const never = async () => ({ ok: false as const, error: { code: 'node' as const, message: 'x' } });
    for (const [lang, words] of [['en', 'This box allows at most 3 000 sats a payment and 25 000 sats a week'], ['da', 'Denne boks tillader højst 3 000 sats pr. betaling og 25 000 sats om ugen']] as const) {
      setLanguagePref(lang);
      const mount = document.createElement('div');
      const dispose = render(() => <WeeklyBudgetCard offer={offer} actions={{ weeklyAsk: never, weeklySelfApprove: never, weeklyOpen: never, approvalStatus: never }}
        now={NOW} other={<p />} />, mount);
      const line = mount.querySelector('[data-weekly-box-below]');
      expect(line?.textContent?.replace(/\u202f/g, ' ')).toContain(words);
      dispose();
      const plain = document.createElement('div');
      const gone = render(() => <WeeklyBudgetCard offer={{ ...offer, below: null }} actions={{ weeklyAsk: never, weeklySelfApprove: never, weeklyOpen: never, approvalStatus: never }}
        now={NOW} other={<p />} />, plain);
      expect(plain.querySelector('[data-weekly-box-below]')).toBeNull();
      gone();
    }
  });
});
