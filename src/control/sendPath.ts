/**
 * Which way a message to one contact would be paid, and what is left that way: the one decision
 * the composer's Send makes, also read by the page after an accept ("You can write now").
 *
 * - Through the budget (the book): when it is paused or waits for the owner, when autopay is open,
 *   or when neither the ten-minute window nor a live Touch ID grant for this contact carries it.
 *   Then `budgetStand` says whether it may go.
 * - Else through a live Touch ID grant for this contact (its remainder), or the ten-minute window,
 *   which does not go through the book at all.
 */

import { budgetStand, firstContactSend, grantPaymentMax, type BudgetStand } from './state';
import type { BudgetView } from './types';

/** What the book still allows a target today: the day's total and its own row (null: no row limit). */
export function bookRemaining(b: BudgetView | null, target: string, room: boolean): { total: number; contact: number | null } | null {
  if (!b) return null;
  const used = b.accounted_msat ?? b.spent_msat + b.unsettled_msat;
  const ceiling = b.autopay.state === 'open' ? Math.min(b.ceiling_msat, b.autopay.ceiling_msat ?? 0) : b.ceiling_msat;
  const row = b.rows.find((r) => r.target.toLowerCase() === target.toLowerCase() && r.room === room);
  const contact = row?.limit_msat == null ? null
    : Math.max(0, row.limit_msat - (row.accounted_msat ?? row.spent_msat + (row.unsettled_msat ?? 0)));
  return { total: Math.max(0, ceiling - used), contact };
}

export type GrantInput = {
  budget: BudgetView | null;
  target: string;
  room: boolean;
  /** The most this send costs, msat; null while not known. */
  costMsat: number | null;
  nowMs: number;
  /** A budget read known to be stale proves nothing. */
  budgetStale: boolean;
  spendPending: boolean;
  /** The contact the node said has no envelope, if any. */
  noEnvelopeFor: string | null;
  readmit: boolean;
  /** A message (not a file). */
  message: boolean;
};

/** The current node grant covers this contact and this cost: what is left of it, else null. */
export function liveGrantLeft(i: GrantInput): number | null {
  const b = i.budget;
  const g = b?.node_grant;
  const peer = i.target.toLowerCase();
  const cost = i.costMsat;
  // A first message (or a re-admission) is capped as the node caps the owner's one-time OK; a file keeps the message cap.
  const firstContact = firstContactSend(b, peer, i.room, i.readmit, i.message);
  if (i.budgetStale || !b || !g || b.paused || b.waiting_for_owner || i.spendPending ||
      i.noEnvelopeFor?.toLowerCase() === peer || g.expires_at_ms <= i.nowMs || cost === null ||
      grantPaymentMax(g, firstContact) < cost || (g.envelopes && (g.envelopes[peer] ?? 0) <= i.nowMs)) return null;
  let remaining = Math.min(g.remaining_msat, g.recipient_left_msat_by_recipient?.[peer] ?? Infinity);
  if (b.autopay.state === 'open') {
    const local = bookRemaining(b, i.target, i.room)!;
    remaining = Math.min(remaining, local.total, local.contact ?? Infinity);
  }
  return remaining >= cost ? remaining : null;
}

/** Whether a message or file goes through the budget (see the module note). False without a budget read. */
export function sendsViaBudget(b: BudgetView | null, windowOpen: boolean, touchGrantLive: boolean): boolean {
  if (!b) return false;
  return b.paused || b.waiting_for_owner || b.autopay.state === 'open' || (!windowOpen && !touchGrantLive);
}

export type SendPath =
  | { via: 'budget'; stand: BudgetStand }
  | { via: 'grant'; left: number }
  | { via: 'window'; open: boolean };

/** The way one message to this contact would be paid now, as Send decides it. */
export function messageSendPath(i: GrantInput & { windowOpen: boolean; touchable: boolean }): SendPath {
  const grant = i.touchable && !i.room ? liveGrantLeft(i) : null;
  if (sendsViaBudget(i.budget, i.windowOpen, grant !== null)) {
    return { via: 'budget', stand: budgetStand(i.budget, i.target, i.room, i.costMsat, i.readmit, i.message) };
  }
  return grant !== null && !i.windowOpen ? { via: 'grant', left: grant } : { via: 'window', open: i.windowOpen };
}

/**
 * For the page after an accept: whether an amount is approved on that path, and what is left on it
 * (null: nothing to compare, the path itself decides). A budget the stand finds used up leaves 0.
 */
export function payFacts(path: SendPath): { approved: boolean; left: number | null } {
  if (path.via === 'window') return { approved: path.open, left: null };
  if (path.via === 'grant') return { approved: true, left: path.left };
  switch (path.stand.kind) {
    case 'ok': case 'first': return { approved: true, left: null };
    case 'contact_used': case 'total_used': case 'grant_limited': return { approved: true, left: 0 };
    default: return { approved: false, left: null };
  }
}

/** `payFacts`, with this device's own gate: a device that may not spend has nothing approved on any path. */
export function gatedPay(deviceMaySpend: boolean, path: SendPath): { approved: boolean; left: number | null } {
  return deviceMaySpend ? payFacts(path) : { approved: false, left: null };
}
