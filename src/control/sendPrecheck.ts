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
  | 'not_ready' | 'paused' | 'cooldown' | 'spendable' | 'per_payment' | 'speed' | 'speed_wait' | 'week_left' | 'day_left' | 'invoice';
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
  if (b?.paused || g?.breakers?.paused) return fail('paused', t('precheckPaused'));
  if (i.cooldown) return fail('cooldown', t('precheckCooldown'));
  // 2. All-in against what the box can send over Lightning now.
  if (i.spendableSats !== null && i.allInMsat > i.spendableSats * 1000) {
    return fail('spendable', t('precheckSpendable', groupDigits(String(i.spendableSats))));
  }
  // 3. All-in against the signed per-payment limit, and the node's 10-minute room.
  if (g && i.allInMsat > g.per_call_max_msat) return fail('per_payment', t('precheckPerPayment', satsDown(g.per_call_max_msat)));
  if (g?.breakers) {
    const most = g.breakers.limits.max_msat_per_10_minutes;
    // Larger than the whole 10-minute room: waiting never helps, so it is never said.
    if (i.allInMsat > most) return fail('speed', t('precheckSpeed', satsDown(most)));
    if (i.allInMsat > Math.max(0, most - g.breakers.reserved_msat_last_10_minutes)) return fail('speed_wait', t('precheckSpeedWait'));
  }
  // 4. All-in against what is left: the grant's week and the book's rolling week, then the app's own day (and this row's).
  const bookWeekLeft = b && b.week_msat !== undefined ? b.week_msat - (b.week_accounted_msat ?? 0) : Infinity;
  const weekLeft = Math.min(g ? g.remaining_msat : Infinity, bookWeekLeft);
  if (i.allInMsat > weekLeft) return fail('week_left', t('precheckWeekLeft', satsDown(weekLeft)));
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
