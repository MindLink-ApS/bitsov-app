import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { setLanguagePref } from '../src/i18n';
import { sendPrecheck, type SendPrecheckInput } from '../src/control/sendPrecheck';
import { DEFAULT_SPEND_BOUNDS, HARD_MAX_SPEND_BOUNDS, WEEKLY_BUDGET_TERMS_BETA, WEEKLY_BUDGET_TERMS_STANDARD, weeklyBudgetTerms, weeklyOffer, type ApprovalView, type DeviceKeysView } from '../src/control/ownerApproval';
import { INVOICE_GRANT_APPROVALS_ADDED, INVOICE_GRANT_WINDOW_SECS, InvoiceGrantButton, askOtherDevice, invoiceGrantFits, invoiceGrantOffer } from '../src/control/invoiceGrant';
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

describe('an invoice above the weekly window: a device spend grant, its own press', () => {
  const view = (status: ApprovalView['status'], over: Partial<ApprovalView> = {}): ApprovalView => ({
    op_id: 'op1', node: 'n', client_id: 'c', client_pubkey: 'p', epoch: 1, grant_op: null, nonce: 'x', expires_at: NOW / 1000 + 300,
    request: { kind: 'spend_grant', terms: { budget_msat: allIn(5_000_000), per_call_max_msat: allIn(5_000_000), window_secs: INVOICE_GRANT_WINDOW_SECS } },
    approval_message: 'm', status, owner_action: null, ...over,
  });

  it('offered only where another owner device can approve, at most what the box allows for one payment', () => {
    expect(invoiceGrantOffer(CAPS, keys(), 'aa', bounds(), NOW)).toEqual({ names: ['iPhone'], perPaymentMaxMsat: 6_010_000 });
    // Never self-approved: this device alone, approvals off, a key-change pause, or no device approvals at all.
    expect(invoiceGrantOffer(CAPS, keys({ owner_device_count: 1, device_keys: [keys().device_keys[0]] }), 'aa', bounds(), NOW)).toBeNull();
    expect(invoiceGrantOffer(CAPS, keys({ device_approvals: 'disabled' }), 'aa', bounds(), NOW)).toBeNull();
    expect(invoiceGrantOffer(CAPS, keys({ owner_key_cooldown_until: NOW / 1000 + 60 }), 'aa', bounds(), NOW)).toBeNull();
    expect(invoiceGrantOffer(['owner_device_approval_weekly_budget_v1'], keys(), 'aa', bounds(), NOW)).toBeNull();
    expect(invoiceGrantOffer(CAPS, null, 'aa', bounds(), NOW)).toBeNull();
    // A box that does not report bounds: the defaults.
    expect(invoiceGrantOffer(CAPS, keys(), 'aa', null, NOW)?.perPaymentMaxMsat).toBe(2_500_000);
  });

  it('fits an invoice the open window cannot pay, never one above the box', () => {
    const offer = { names: [], perPaymentMaxMsat: 6_010_000 };
    expect(invoiceGrantFits(offer, 'invoice', allIn(5_000_000), 'per_payment', true)).toBe(true);
    expect(invoiceGrantFits(offer, 'invoice', allIn(5_000_000), 'grant_left', true)).toBe(true);
    expect(invoiceGrantFits(offer, 'invoice', allIn(5_000_000), null, false)).toBe(true);
    expect(invoiceGrantFits(offer, 'invoice', allIn(5_000_000), null, true)).toBe(false);
    expect(invoiceGrantFits(offer, 'invoice', allIn(6_001_000), 'per_payment', true)).toBe(false);
    expect(invoiceGrantFits(offer, 'keysend', allIn(5_000_000), 'per_payment', true)).toBe(false);
    expect(invoiceGrantFits(offer, 'invoice', allIn(5_000_000), 'spendable', true)).toBe(false);
    expect(invoiceGrantFits(null, 'invoice', allIn(5_000_000), 'per_payment', true)).toBe(false);
  });

  it('asks for exactly the all-in amount, waits for the other device, then opens: one more approval', async () => {
    vi.useFakeTimers();
    try {
      const statuses: ApprovalView['status'][] = ['pending', 'consumed'];
      const actions = {
        request: vi.fn(async (_msat: number) => ({ ok: true as const, value: view('pending') })),
        status: vi.fn(async (_op: string) => ({ ok: true as const, value: view(statuses.shift() ?? 'consumed') })),
        open: vi.fn(async (_op: string) => ({ ok: true as const, value: { state: 'open' } as never })),
      };
      const done = askOtherDevice(actions, allIn(5_000_000), () => true);
      await vi.advanceTimersByTimeAsync(10_000);
      const r = await done;
      expect(r.ok).toBe(true);
      expect(actions.request).toHaveBeenCalledWith(5_010_000);
      expect(actions.open).toHaveBeenCalledWith('op1');
      expect(actions.open).toHaveBeenCalledTimes(1);
      expect(INVOICE_GRANT_APPROVALS_ADDED).toBe(1);
      expect(INVOICE_GRANT_WINDOW_SECS).toBe(600);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an expired request opens nothing and says so', async () => {
    vi.useFakeTimers();
    try {
      const actions = {
        request: vi.fn(async (_msat: number) => ({ ok: true as const, value: view('pending') })),
        status: vi.fn(async (_op: string) => ({ ok: true as const, value: view('expired') })),
        open: vi.fn(async (_op: string) => ({ ok: true as const, value: { state: 'open' } as never })),
      };
      const done = askOtherDevice(actions, allIn(5_000_000), () => true);
      await vi.advanceTimersByTimeAsync(10_000);
      const r = await done;
      expect(r.ok).toBe(false);
      expect(actions.open).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the press says who approves and how much, in plain words, Danish too', () => {
    const host = document.createElement('div');
    const dispose = render(() => <InvoiceGrantButton offer={{ names: ['iPhone'], perPaymentMaxMsat: 6_010_000 }} allInMsat={5_010_000} busy={false} onAsk={() => undefined} />, host);
    expect(host.querySelector('[data-send-other-device]')?.textContent).toBe('Ask iPhone to approve this payment of 5\u202f010 sats');
    dispose();
    setLanguagePref('da');
    const da = render(() => <InvoiceGrantButton offer={{ names: [], perPaymentMaxMsat: 6_010_000 }} allInMsat={5_010_000} busy={false} onAsk={() => undefined} />, host);
    expect(host.querySelector('[data-send-other-device]')?.textContent).toBe('Bed din anden enhed godkende denne betaling på 5\u202f010 sats');
    da();
  });
});
