/**
 * One action is enough, within limits: whether a call is large for this
 * person, so the Ring tap asks first instead of placing it.
 *
 * Display only. Nothing here spends or permits anything: the box decides
 * every hold and every payment. No number of its own: every limit compared
 * is one the owner already set or approved.
 *
 * The amount judged is what the box will hold for the call when the app
 * knows the box's call limit (never more than the ceiling shown), else the
 * ceiling shown on the button.
 *
 * - A device with a live grant: large when the amount is above the grant's
 *   limit for one call, or more than half of what is left of the grant, or
 *   more than half of what is left for this contact.
 * - No grant (the owner's own session): the contact's limit in the app's
 *   budget book by the same half rule, and what is left under the approved
 *   spending ceiling when one is open.
 */
import type { BudgetView, NodeGrantSummary } from './types';

export type CallLargeInput = {
  /** The ceiling the call button shows. */
  ceilingMsat: number;
  /** What the box will hold with its call limit known; null when unknown. */
  holdMsat: number | null;
  grant: NodeGrantSummary | null;
  book: BudgetView | null;
  peer: string;
  now: number;
};

const left = (limit: number, used: number) => Math.max(0, limit - used);

export function callLargeForYou(a: CallLargeInput): boolean {
  const amount = a.holdMsat !== null && a.holdMsat >= 0 && a.holdMsat <= a.ceilingMsat ? a.holdMsat : a.ceilingMsat;
  if (!Number.isSafeInteger(amount)) return true;
  const peer = a.peer.toLowerCase();
  const grant = a.grant && a.grant.expires_at_ms > a.now ? a.grant : null;
  if (grant) {
    if (amount > grant.per_call_max_msat) return true;
    if (2 * amount > grant.remaining_msat) return true;
    const forThem = grant.recipient_left_msat_by_recipient?.[peer];
    return typeof forThem === 'number' && Number.isFinite(forThem) && 2 * amount > forThem;
  }
  const book = a.book;
  if (!book) return false;
  const row = book.rows.find((r) => r.target === peer && !r.room);
  if (row && row.limit_msat !== null) {
    const used = row.accounted_msat ?? row.spent_msat + (row.unsettled_msat ?? 0);
    if (2 * amount > left(row.limit_msat, used)) return true;
  }
  if (book.autopay.state === 'open' && book.autopay.ceiling_msat != null) {
    const used = book.accounted_msat ?? book.spent_msat + book.unsettled_msat;
    if (amount > left(Math.min(book.ceiling_msat, book.autopay.ceiling_msat), used)) return true;
  }
  return false;
}
