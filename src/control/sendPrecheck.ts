import { t } from '../i18n';
import { groupDigits } from './format';
import type { BudgetView } from './types';

/**
 * The checks before Confirm on an explicit payment (Wallet → Send, and the
 * pay card in a chat). Everything here is a number the app already holds; the
 * host and the node check again and stay the authority. A figure the app does
 * not know is not guessed: that check is skipped, never failed.
 */
export type SendPrecheckInput = {
  /** The box can send money now, and no earlier payment's result is unknown. */
  ready: boolean;
  /** Device approvals are paused after an owner device change. */
  cooldown: boolean;
  /** The amount plus its routing fee ceiling: what the host reserves. */
  allInMsat: number;
  /** Lightning spendable now, whole sats; null when not known. */
  spendableSats: number | null;
  budget: BudgetView | null;
  /** The book row this payment is charged to (`app:invoice-payments` or `app:keysend-payments`). */
  target: string;
  nowMs: number;
  /** The invoice was read, has not expired, and its amount is this amount (true for a direct payment). */
  invoiceOk: boolean;
};

export type SendPrecheckCode =
  | 'not_ready' | 'paused' | 'cooldown' | 'spendable' | 'per_payment' | 'speed' | 'speed_wait'
  | 'rate_minute' | 'rate_hour' | 'unsettled' | 'failures' | 'day_used' | 'grant_left' | 'week_left' | 'day_left' | 'invoice';
export type SendPrecheck = { code: SendPrecheckCode; line: string };

export const INVOICE_PAYMENTS_TARGET = 'app:invoice-payments';
export const KEYSEND_PAYMENTS_TARGET = 'app:keysend-payments';

const satsDown = (msat: number) => groupDigits(String(Math.floor(Math.max(0, msat) / 1000)));

/**
 * What is left to pay a contact now, msat, by the same sums as Send: the live grant and this contact's
 * part of it, the book's rolling week, the day's total and this contact's own row. Null without a
 * budget read. A figure the app does not hold is not a limit.
 */
export function budgetLeftFor(b: BudgetView | null, peer: string, nowMs: number): number | null {
  if (!b) return null;
  const id = peer.toLowerCase();
  const g = b.node_grant && b.node_grant.expires_at_ms > nowMs ? b.node_grant : null;
  const theirs = g?.recipient_left_msat_by_recipient?.[id];
  const total = b.accounted_msat ?? b.spent_msat + b.unsettled_msat;
  const ceiling = Math.min(b.autopay?.ceiling_msat ?? Infinity, b.ceiling_msat);
  const row = b.rows.find((r) => !r.room && r.target.toLowerCase() === id);
  const left = Math.min(
    g ? g.remaining_msat : Infinity,
    theirs ?? Infinity,
    b.week_msat !== undefined ? b.week_msat - (b.week_accounted_msat ?? 0) : Infinity,
    ceiling - total,
    row && row.limit_msat !== null ? row.limit_msat - (row.accounted_msat ?? row.spent_msat + (row.unsettled_msat ?? 0)) : Infinity,
  );
  return Number.isFinite(left) ? Math.max(0, left) : null;
}

/** The first check that fails, in one sentence; null when every known check passes. */
export function sendPrecheck(i: SendPrecheckInput): SendPrecheck | null {
  const fail = (code: SendPrecheckCode, line: string): SendPrecheck => ({ code, line });
  const b = i.budget;
  const g = b?.node_grant && b.node_grant.expires_at_ms > i.nowMs ? b.node_grant : null;
  // 1. The box is ready, not paused, no cooldown.
  if (!i.ready) return fail('not_ready', t('precheckNotReady'));
  const br = g?.breakers;
  const l = br?.limits;
  // As the box: limits it would not accept refuse every payment (konsensus-api BreakerLimits::valid).
  const invalid = l && !(l.max_payments_per_minute > 0 && l.max_payments_per_hour > 0 && l.max_consecutive_failures > 0 && l.max_msat_per_10_minutes > 0);
  if (b?.paused || br?.paused || invalid) return fail('paused', t('precheckPaused'));
  if (i.cooldown) return fail('cooldown', t('precheckCooldown'));
  // 2. All-in against what the box can send over Lightning now.
  if (i.spendableSats !== null && i.allInMsat > i.spendableSats * 1000) {
    return fail('spendable', t('precheckSpendable', groupDigits(String(i.spendableSats))));
  }
  // 3. All-in against the signed per-payment limit, and the node's 10-minute room;
  // then against what the box itself takes, only as far as it reported it.
  if (g && i.allInMsat > g.per_call_max_msat) return fail('per_payment', t('precheckPerPayment', satsDown(g.per_call_max_msat)));
  const box = b?.spend_bounds?.reported ? b.spend_bounds : null;
  if (box && i.allInMsat > box.per_payment_max_msat) return fail('per_payment', t('precheckPerPayment', satsDown(box.per_payment_max_msat)));
  if (box && !g?.breakers && i.allInMsat > box.max_msat_per_10_minutes) return fail('speed', t('precheckSpeed', satsDown(box.max_msat_per_10_minutes)));
  if (g?.breakers) {
    const most = g.breakers.limits.max_msat_per_10_minutes;
    // Larger than the whole 10-minute room: waiting never helps, so it is never said.
    if (i.allInMsat > most) return fail('speed', t('precheckSpeed', satsDown(most)));
    if (i.allInMsat > Math.max(0, most - g.breakers.reserved_msat_last_10_minutes)) return fail('speed_wait', t('precheckSpeedWait'));
  }
  // The box's other breakers, counted as it counts them: payments in the last
  // minute and hour, and failures in a row together with unsettled payments.
  if (br && l) {
    if (br.payments_last_minute >= l.max_payments_per_minute) return fail('rate_minute', t('precheckRateMinute', l.max_payments_per_minute));
    if (br.payments_last_hour >= l.max_payments_per_hour) return fail('rate_hour', t('precheckRateHour', l.max_payments_per_hour));
    if (br.consecutive_failures + br.unresolved_payments >= l.max_consecutive_failures) {
      return br.unresolved_payments > 0 ? fail('unsettled', t('precheckUnsettled')) : fail('failures', t('precheckFailures', l.max_consecutive_failures));
    }
  }
  // 4. All-in against what is left: of the approval (the grant), then of the
  // book's rolling week, then of the app's own day (and this row's). A week
  // whose spending is not known makes no claim.
  // The box's weekly budget: a payment the open approval cannot take needs a
  // new one inside the box's rolling day. When the day has no room for it but
  // the week has, say so: it is the day, not the week, and nobody is asked.
  const wk = b?.box_budget;
  if (wk && !(g && i.allInMsat <= g.remaining_msat)) {
    if (i.allInMsat > wk.week_left_msat) return fail('week_left', t('precheckWeekLeft', satsDown(wk.week_left_msat)));
    if (i.allInMsat > wk.day_left_msat) return fail('day_used', t('precheckDayUsed', satsDown(wk.daily_msat), satsDown(wk.week_left_msat)));
  }
  if (g && i.allInMsat > g.remaining_msat) return fail('grant_left', t('precheckGrantLeft', satsDown(g.remaining_msat)));
  if (b && b.week_msat !== undefined && b.week_accounted_msat !== undefined) {
    const weekLeft = b.week_msat - b.week_accounted_msat;
    if (i.allInMsat > weekLeft) return fail('week_left', t('precheckWeekLeft', satsDown(weekLeft)));
  }
  if (b) {
    const total = b.accounted_msat ?? b.spent_msat + b.unsettled_msat;
    let left = b.ceiling_msat - total;
    const row = b.rows.find((r) => !r.room && r.target === i.target);
    if (row && row.limit_msat !== null) left = Math.min(left, row.limit_msat - (row.accounted_msat ?? row.spent_msat + (row.unsettled_msat ?? 0)));
    if (i.allInMsat > left) return fail('day_left', t('precheckDayLeft', satsDown(left)));
  }
  // 5. The invoice is valid and its amount is this amount.
  if (!i.invoiceOk) return fail('invoice', t('precheckInvoice'));
  return null;
}
