import { t } from '../i18n';
import { groupDigits } from './format';
import { pausedHoursLeft } from './pauseHours';
import type { BudgetView } from './types';
import type { SpendNow } from './wallet';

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
  /** The box's own report of when that pause ends (unix ms), counted in its running time; null or absent when none. */
  cooldownUntilMs?: number | null;
  /** The amount plus its routing fee ceiling: what the host reserves. */
  allInMsat: number;
  /** Lightning spendable now, whole sats; null when not known; or the channel is only waiting for its connection. */
  spendableSats: SpendNow;
  budget: BudgetView | null;
  /** The book row this payment is charged to (`app:invoice-payments` or `app:keysend-payments`). */
  target: string;
  nowMs: number;
  /** The invoice was read, has not expired, and its amount is this amount (true for a direct payment). */
  invoiceOk: boolean;
  /**
   * Paid by one approval for exactly this request (payOnce.ts): no messaging
   * grant or message budget applies, only the box's own bounds and what can
   * be sent. The box checks its day and week itself before anything is signed.
   */
  oneApproval?: boolean;
  /** The host's decode of the invoice: its network and the node it pays. Absent for a direct payment. */
  bill?: { network: string; payee: string } | null;
  /** The box's own network and Lightning key, as it reports them; unknown skips that check. */
  homeNetwork?: string | null;
  ownLightningKey?: string | null;
};

export type SendPrecheckCode =
  | 'not_ready' | 'paused' | 'cooldown' | 'connecting' | 'spendable' | 'per_payment' | 'speed' | 'speed_wait'
  | 'rate_minute' | 'rate_hour' | 'unsettled' | 'failures' | 'day_used' | 'grant_left' | 'week_left' | 'day_left' | 'invoice'
  | 'wrong_network' | 'own_bill';
export type SendPrecheck = { code: SendPrecheckCode; line: string };

export const INVOICE_PAYMENTS_TARGET = 'app:invoice-payments';
export const KEYSEND_PAYMENTS_TARGET = 'app:keysend-payments';

const satsDown = (msat: number) => groupDigits(String(Math.floor(Math.max(0, msat) / 1000)));

/** The first check that fails, in one sentence; null when every known check passes. */
export function sendPrecheck(i: SendPrecheckInput): SendPrecheck | null {
  const fail = (code: SendPrecheckCode, line: string): SendPrecheck => ({ code, line });
  const b = i.budget;
  const g = !i.oneApproval && b?.node_grant && b.node_grant.expires_at_ms > i.nowMs ? b.node_grant : null;
  // 0. A bill no box here could pay: another network, or this very box's own.
  if (i.bill && i.homeNetwork && i.bill.network !== i.homeNetwork) return fail('wrong_network', t('chatThisInvoiceIsForAnotherBitcoinNetwork'));
  if (i.bill && i.ownLightningKey && i.bill.payee.toLowerCase() === i.ownLightningKey.toLowerCase()) return fail('own_bill', t('payBeforeOwn'));
  // 1. The box is ready, not paused, no cooldown.
  if (!i.ready) return fail('not_ready', t('precheckNotReady'));
  const br = g?.breakers;
  const l = br?.limits;
  // As the box: limits it would not accept refuse every payment (konsensus-api BreakerLimits::valid).
  const invalid = l && !(l.max_payments_per_minute > 0 && l.max_payments_per_hour > 0 && l.max_consecutive_failures > 0 && l.max_msat_per_10_minutes > 0);
  if (b?.paused || br?.paused || invalid) return fail('paused', t('precheckPaused'));
  const until = i.cooldownUntilMs ?? null;
  if (until !== null && until > i.nowMs) return fail('cooldown', t('precheckCooldownHours', pausedHoursLeft(until, i.nowMs)));
  if (i.cooldown) return fail('cooldown', t('precheckCooldown'));
  // 2. All-in against what the box can send over Lightning now.
  // While its channel is getting its connection there is no such figure, and never too little.
  if (i.spendableSats === 'connecting') return fail('connecting', t('walletConnecting'));
  if (i.spendableSats !== null && i.allInMsat > i.spendableSats * 1000) {
    return fail('spendable', t('precheckSpendable', groupDigits(String(i.spendableSats))));
  }
  // 3. All-in against the signed per-payment limit, and the node's 10-minute room;
  // then against what the box itself takes, only as far as it reported it.
  if (g && i.allInMsat > g.per_call_max_msat) return fail('per_payment', t('precheckPerPayment', satsDown(g.per_call_max_msat)));
  // Bounds kept from before a failed read (`old`) refuse nothing: every one is the box's own
  // setting and may have been raised since, so none is known to still hold. The box refuses itself.
  const box = b?.spend_bounds?.reported && b.spend_bounds.old !== true ? b.spend_bounds : null;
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
  // A request paid with one approval is held to the box's own payment limits, not to this budget.
  const wk = i.oneApproval ? undefined : b?.box_budget;
  if (wk && !(g && i.allInMsat <= g.remaining_msat)) {
    if (i.allInMsat > wk.week_left_msat) return fail('week_left', t('precheckWeekLeft', satsDown(wk.week_left_msat)));
    if (i.allInMsat > wk.day_left_msat) return fail('day_used', t('precheckDayUsed', satsDown(wk.daily_msat), satsDown(wk.week_left_msat)));
  }
  if (g && i.allInMsat > g.remaining_msat) return fail('grant_left', t('precheckGrantLeft', satsDown(g.remaining_msat)));
  if (!i.oneApproval && b && b.week_msat !== undefined && b.week_accounted_msat !== undefined) {
    const weekLeft = b.week_msat - b.week_accounted_msat;
    if (i.allInMsat > weekLeft) return fail('week_left', t('precheckWeekLeft', satsDown(weekLeft)));
  }
  if (!i.oneApproval && b) {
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
