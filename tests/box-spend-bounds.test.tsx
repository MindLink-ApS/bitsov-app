import { afterEach, describe, expect, it } from 'vitest';
import { setLanguagePref } from '../src/i18n';
import { sendPrecheck, type SendPrecheckInput } from '../src/control/sendPrecheck';
import { BETA_SPEND_BOUNDS, boxBelowBeta, DEFAULT_SPEND_BOUNDS, HARD_MAX_SPEND_BOUNDS, WEEKLY_BUDGET_TERMS_BETA, WEEKLY_BUDGET_TERMS_STANDARD, weeklyBudgetTerms, weeklyOffer, type DeviceKeysView } from '../src/control/ownerApproval';
import { allIn } from '../src/control/format';
import type { BudgetView, NodeGrantSummary, SpendBoundsView } from '../src/control/types';

const NOW = 1_800_000_000_000;
const BETA = { VITE_BETA_SPEND_LIMITS: '1' };
/** A box with the beta `[spend]` section, as it reports it. */
const bounds = (over: Partial<SpendBoundsView> = {}): SpendBoundsView => ({ ...BETA_SPEND_BOUNDS, reported: true, ...over });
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
    // 12 500 a day and 25 000 a week: two numbers, not one.
    const beta = { weekly_msat: 25_000_000, daily_msat: 12_500_000, per_call_max_msat: 6_000_000, days: 7 };
    expect(BETA_SPEND_BOUNDS).toEqual({ per_payment_max_msat: 6_010_000, daily_max_msat: 12_500_000, weekly_max_msat: 25_000_000, max_msat_per_10_minutes: 12_100_000 });
    expect(weeklyBudgetTerms(BETA, bounds())).toEqual(beta);
    // A box raised further than the beta: still the owner's figures.
    expect(weeklyBudgetTerms(BETA, HARD_MAX_SPEND_BOUNDS)).toEqual(beta);
  });

  it('a box that allows less is asked for what it allows, figure by figure, and never more', () => {
    expect(weeklyBudgetTerms(BETA, bounds({ per_payment_max_msat: 3_000_000, daily_max_msat: 10_000_000, weekly_max_msat: 20_000_000 })))
      .toEqual({ weekly_msat: 20_000_000, daily_msat: 10_000_000, per_call_max_msat: 3_000_000, days: 7 });
    expect(weeklyBudgetTerms({}, bounds({ per_payment_max_msat: 500_000, daily_max_msat: 2_000_000, weekly_max_msat: 10_000_000 })))
      .toEqual({ weekly_msat: 10_000_000, daily_msat: 2_000_000, per_call_max_msat: 500_000, days: 7 });
    // Flag off on a beta box: what it always asked.
    expect(weeklyBudgetTerms({}, bounds())).toEqual(WEEKLY_BUDGET_TERMS_STANDARD);
    for (const per of [1_000, 700_000, 2_500_000, 6_010_000]) for (const daily of [per, Math.max(per, 2_500_000), 12_500_000, 25_000_000]) for (const weekly of [daily, 25_000_000]) {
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
    expect(offer?.asked).toEqual({ weekly_msat: 25_000_000, daily_msat: 12_500_000, per_call_max_msat: 6_000_000, days: 7 });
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
    for (const [k, v] of Object.entries(BETA_SPEND_BOUNDS)) expect(grantRs).toMatch(new RegExp(`BETA: Self = Self \\{[^}]*${k}: ${rust(v)},`));
    // The section the app writes, in sats: the same numbers.
    const owner = fs.readFileSync('src-tauri/src/local_owner.rs', 'utf8');
    expect(owner).toContain('"max_per_payment_sats": 6_010, "max_daily_sats": 12_500,');
    expect(owner).toContain('"max_weekly_sats": 25_000, "breaker_sats_per_10_minutes": 12_100');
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

  it('bounds kept from before a failed read (old) are not used to refuse: any of them may have been raised since', () => {
    const low = { per_payment_max_msat: 3_000_000, daily_max_msat: 3_000_000, weekly_max_msat: 3_000_000, max_msat_per_10_minutes: 4_000_000 };
    expect(sendPrecheck(input({ budget: book({ node_grant: null, spend_bounds: bounds({ ...low, old: true }) }) }))).toBeNull();
    expect(sendPrecheck(input({ budget: book({ spend_bounds: bounds({ ...low, old: true }) }) }))).toBeNull();
    // Read now, the same figures refuse.
    expect(sendPrecheck(input({ budget: book({ node_grant: null, spend_bounds: bounds(low) }) }))?.code).toBe('per_payment');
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
    expect(boxBelowBeta({ ...HARD_MAX_SPEND_BOUNDS, reported: true }, BETA)).toBeNull();
    expect(boxBelowBeta(bounds({ per_payment_max_msat: 3_000_000 }), BETA)).toEqual({ perPaymentMsat: 3_000_000, dayMsat: 12_500_000, weekMsat: 25_000_000 });
    expect(boxBelowBeta(bounds({ weekly_max_msat: 12_500_000 }), BETA)).toEqual({ perPaymentMsat: 6_000_000, dayMsat: 12_500_000, weekMsat: 12_500_000 });
    // A lower day alone is said too.
    expect(boxBelowBeta(bounds({ daily_max_msat: 10_000_000 }), BETA)).toEqual({ perPaymentMsat: 6_000_000, dayMsat: 10_000_000, weekMsat: 25_000_000 });
    // A day bound caps the week as the box counts it.
    expect(boxBelowBeta(bounds({ daily_max_msat: 2_000_000 }), BETA)).toEqual({ perPaymentMsat: 2_000_000, dayMsat: 2_000_000, weekMsat: 14_000_000 });
    // A person's edited file with the node's defaults, reported.
    expect(boxBelowBeta({ ...DEFAULT_SPEND_BOUNDS, reported: true }, BETA)).toEqual({ perPaymentMsat: 2_500_000, dayMsat: 2_500_000, weekMsat: 17_500_000 });
  });

  it('the weekly offer carries it, and the card shows it under the limits (en, da)', async () => {
    const offer = weeklyOffer(CAPS, keys(), true, NOW, bounds({ per_payment_max_msat: 3_000_000 }), BETA)!;
    expect(offer.below).toEqual({ perPaymentMsat: 3_000_000, dayMsat: 12_500_000, weekMsat: 25_000_000 });
    expect(weeklyOffer(CAPS, keys(), true, NOW, bounds(), BETA)!.below).toBeUndefined();
    const { render } = await import('solid-js/web');
    const { WeeklyBudgetCard } = await import('../src/control/WeeklyBudget');
    const never = async () => ({ ok: false as const, error: { code: 'node' as const, message: 'x' } });
    for (const [lang, words] of [['en', 'This box allows at most 3 000 sats a payment, 12 500 sats a day and 25 000 sats a week, less than the beta’s 6 000 sats, 12 500 sats and 25 000 sats'], ['da', 'Denne boks tillader højst 3 000 sats pr. betaling, 12 500 sats om dagen og 25 000 sats om ugen']] as const) {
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

describe('the weekly card states the day and the week in one line', () => {
  it('a beta box: 12 500 a day and 25 000 in all over 7 days, 6 000 a payment (en, da)', async () => {
    const offer = weeklyOffer(CAPS, keys(), true, NOW, bounds(), BETA)!;
    const { render } = await import('solid-js/web');
    const { WeeklyBudgetCard } = await import('../src/control/WeeklyBudget');
    const never = async () => ({ ok: false as const, error: { code: 'node' as const, message: 'x' } });
    for (const [lang, words] of [
      ['en', 'Up to 12 500 sats a day and 25 000 sats in all over 7 days, at most 6 000 sats a payment.'],
      ['da', 'Op til 12 500 sats om dagen og 25 000 sats i alt over 7 dage, højst 6 000 sats pr. betaling.'],
    ] as const) {
      setLanguagePref(lang);
      const mount = document.createElement('div');
      const dispose = render(() => <WeeklyBudgetCard offer={offer} actions={{ weeklyAsk: never, weeklySelfApprove: never, weeklyOpen: never, approvalStatus: never }}
        now={NOW} other={<p />} />, mount);
      expect(mount.textContent?.replace(/\u202f/g, ' ')).toContain(words);
      dispose();
    }
  });
});

describe('the check before Confirm knows the box’s day', () => {
  const day = (over: Partial<NonNullable<BudgetView['box_budget']>> = {}): NonNullable<BudgetView['box_budget']> => ({
    daily_msat: 12_500_000, day_left_msat: 12_500_000, weekly_msat: 25_000_000, week_left_msat: 25_000_000, ...over,
  });

  it('the day is used and the week is not: said as the day, with the week left (en, da)', () => {
    const used = input({ budget: book({ node_grant: grant({ remaining_msat: 1_000_000 }), box_budget: day({ day_left_msat: 0, week_left_msat: 12_500_000 }) }) });
    const r = sendPrecheck(used);
    expect(r?.code).toBe('day_used');
    expect(r?.line.replace(/\u202f/g, ' ')).toBe('Today’s amount is used (12 500 sats a day). It opens again as the last 24 hours roll on; 12 500 sats are left this week.');
    setLanguagePref('da');
    expect(sendPrecheck(used)?.line.replace(/\u202f/g, ' '))
      .toBe('Dagens beløb er brugt (12 500 sats om dagen). Det åbner igen, efterhånden som de seneste 24 timer går; der er 12 500 sats tilbage denne uge.');
  });

  it('without an open approval too, and only for what does not fit the day', () => {
    expect(sendPrecheck(input({ budget: book({ node_grant: null, box_budget: day({ day_left_msat: 3_000_000 }) }) }))?.code).toBe('day_used');
    expect(sendPrecheck(input({ budget: book({ node_grant: null, box_budget: day({ day_left_msat: 6_000_000 }) }) }))).toBeNull();
  });

  it('a request paid with one approval is the box’s own limit, not the weekly budget: no day or week check here', () => {
    for (const box_budget of [day({ day_left_msat: 0 }), day({ day_left_msat: 0, week_left_msat: 0 })]) {
      expect(sendPrecheck(input({ oneApproval: true, budget: book({ node_grant: null, box_budget }) }))).toBeNull();
      expect(sendPrecheck(input({ oneApproval: true, budget: book({ node_grant: grant({ remaining_msat: 1_000_000 }), box_budget }) }))).toBeNull();
    }
  });

  it('what the open approval still holds is not the day’s: a payment that fits it passes', () => {
    expect(sendPrecheck(input({ budget: book({ node_grant: grant({ remaining_msat: 6_000_000 }), box_budget: day({ day_left_msat: 0 }) }) }))).toBeNull();
  });

  it('the week used up is said as the week', () => {
    const r = sendPrecheck(input({ budget: book({ node_grant: null, box_budget: day({ day_left_msat: 0, week_left_msat: 2_000_000 }) }) }));
    expect(r?.code).toBe('week_left');
    expect(r?.line.replace(/\u202f/g, ' ')).toBe('At most 2 000 sats are left to send this week.');
  });

  it('without a weekly budget at the box, nothing changes', () => {
    expect(sendPrecheck(input({ budget: book({ box_budget: undefined }) }))).toBeNull();
  });
});

describe('the box’s day or week used: said as such, never as a request to the owner', () => {
  it('the host’s refusal reads in Danish, with the 24 hours', async () => {
    const { asActionError } = await import('../src/control/state');
    setLanguagePref('da');
    const day = asActionError({ code: 'box_day_used', message: 'Today’s amount is used: your box pays at most 12,500 sats in any 24 hours. It opens again as the last 24 hours roll on. Nothing was sent or paid.' });
    expect(day.message).toBe('Dagens beløb er brugt: din boks betaler højst 12,500 sats på 24 timer. Det åbner igen, efterhånden som de seneste 24 timer går. Intet blev sendt eller betalt.');
    const week = asActionError({ code: 'box_week_used', message: 'This week’s amount is used: your box pays at most 25,000 sats in any 7 days. It opens again as the days roll on. Nothing was sent or paid.' });
    expect(week.message).toBe('Ugens beløb er brugt: din boks betaler højst 25,000 sats på 7 dage. Det åbner igen, efterhånden som dagene går. Intet blev sendt eller betalt.');
  });

  it('both are budget stops, never failed sends', async () => {
    const { isBudgetStop } = await import('../src/control/state');
    const { outboundKind } = await import('../src/control/body');
    for (const code of ['box_day_used', 'box_week_used'] as const) {
      expect(isBudgetStop({ code, message: 'x' })).toBe(true);
      expect(outboundKind({ code, message: 'x' })).toBe('setpoint');
    }
  });

  it('a call whose approval ran out inside a weekly budget: the day, the week, or Call again; never the owner', async () => {
    const { grantUsedHint } = await import('../src/control/callEnd');
    const box = (day: number, week: number) => ({ daily_msat: 12_500_000, day_left_msat: day, weekly_msat: 25_000_000, week_left_msat: week });
    expect(grantUsedHint(null)).toBe('Ask the owner to approve a new node grant, then call again.');
    expect(grantUsedHint(box(0, 12_500_000))).toBe('Your box’s amount for the last 24 hours is used. Calls can be paid again as the 24 hours roll on.');
    expect(grantUsedHint(box(5_000_000, 0))).toBe('Your box’s amount for the last 7 days is used. Calls can be paid again as the days roll on.');
    expect(grantUsedHint(box(4_000_000, 9_000_000)).replace(/\u202f/g, ' ')).toBe('Your box has 4 000 sats left for the last 24 hours. Call again: it opens a new approval inside the weekly budget by itself.');
    setLanguagePref('da');
    expect(grantUsedHint(box(0, 12_500_000))).toBe('Din boks’ beløb for de seneste 24 timer er brugt. Der kan betales for opkald igen, efterhånden som de 24 timer går.');
  });

  it('a call ended by the box’s day says the day', async () => {
    const { callEndLine } = await import('../src/control/callEnd');
    const { IDLE } = await import('../src/control/call');
    const v = { ...IDLE, phase: 'ended' as const, minutes: { stop: { code: 'payment_failed', message: 'x', limit: { code: 'box_day_used', message: 'y' } } } } as never;
    expect(callEndLine(v, 'Robin').text).toBe('Your box’s amount for the last 24 hours cannot cover the next minute, so the call ended. Nothing was paid for that minute.');
  }, 30_000);
});

describe('a box that did not answer its terms just now: its last report is old, and nothing is approved on it', () => {
  it('the offer is quiet: no terms asked, no approval; the card says the box is not answering (en, da)', async () => {
    const offer = weeklyOffer(CAPS, keys(), true, NOW, bounds({ old: true }), BETA)!;
    expect(offer.quiet).toBe(true);
    expect(offer.asked).toBeUndefined();
    // Read and no bounds (an older box), or read with bounds: never quiet.
    expect(weeklyOffer(CAPS, keys(), true, NOW, { ...DEFAULT_SPEND_BOUNDS, reported: false }, BETA)!.quiet).toBeUndefined();
    expect(weeklyOffer(CAPS, keys(), true, NOW, bounds(), BETA)!.quiet).toBeUndefined();
    const { render } = await import('solid-js/web');
    const { WeeklyBudgetCard } = await import('../src/control/WeeklyBudget');
    let asked = 0;
    const never = async () => { asked++; return { ok: false as const, error: { code: 'node' as const, message: 'x' } }; };
    for (const [lang, words] of [['en', 'Your box is not answering right now.'], ['da', 'Boksen svarer ikke lige nu.']] as const) {
      setLanguagePref(lang);
      const mount = document.createElement('div');
      const dispose = render(() => <WeeklyBudgetCard offer={offer} actions={{ weeklyAsk: never, weeklySelfApprove: never, weeklyOpen: never, approvalStatus: never }}
        now={NOW} other={<p />} />, mount);
      expect(mount.querySelector('[data-weekly-quiet]')?.textContent).toContain(words);
      // No figures from an old report, and no button that would approve on it.
      expect(mount.querySelector('[data-weekly-terms-line]')).toBeNull();
      expect(mount.querySelector('[data-weekly-ask]')).toBeNull();
      dispose();
    }
    expect(asked).toBe(0);
  });
});
