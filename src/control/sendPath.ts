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

import { t } from '../i18n';
import type { Reach } from './offlineWords';
import { budgetStand, firstContactSend, grantPaymentMax, quoteProblemMessage, type BudgetStand } from './state';
import type { BudgetView, FirstContactQuote } from './types';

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

/**
 * A live node grant for this contact, whatever the price: what is left of it (the grant, this contact's
 * part, and the book while autopay is open), else null (no grant, ended, no envelope for them, or a read
 * that proves nothing).
 */
export function liveGrantRoom(i: GrantInput): number | null {
  const b = i.budget;
  const g = b?.node_grant;
  const peer = i.target.toLowerCase();
  if (i.budgetStale || !b || !g || b.paused || b.waiting_for_owner || i.spendPending ||
      i.noEnvelopeFor?.toLowerCase() === peer || g.expires_at_ms <= i.nowMs || (g.envelopes && (g.envelopes[peer] ?? 0) <= i.nowMs)) return null;
  let remaining = Math.min(g.remaining_msat, g.recipient_left_msat_by_recipient?.[peer] ?? Infinity);
  if (b.autopay.state === 'open') {
    const local = bookRemaining(b, i.target, i.room)!;
    remaining = Math.min(remaining, local.total, local.contact ?? Infinity);
  }
  return remaining;
}

/**
 * What this device can still use here: the smallest of what the approval and this app's own limits leave, and
 * never more than there is money for. The box's rolling day and week are no part of it, by the same rule as the
 * check before a payment (`sendPrecheck`): they leave out what a live approval already holds, so they say what
 * is left beside it. The same whether this send fits in it or not: too little is said, never hidden.
 * Null when a part was not read, or there is no live approval: a figure that could be too high is not said.
 */
export function leftToUse(i: GrantInput, spendableSats: unknown): number | null {
  const b = i.budget, grant = liveGrantRoom(i), book = bookRemaining(b, i.target, i.room);
  if (i.room || !b || grant === null || !book || typeof spendableSats !== 'number') return null;
  if (b.week_msat !== undefined && b.week_accounted_msat === undefined) return null;
  const week = b.week_msat === undefined ? Infinity : b.week_msat - b.week_accounted_msat!;
  return Math.max(0, Math.min(grant, book.total, book.contact ?? Infinity, week, spendableSats * 1000));
}

/** The current node grant covers this contact and this cost: what is left of it, else null. */
export function liveGrantLeft(i: GrantInput): number | null {
  const g = i.budget?.node_grant;
  const cost = i.costMsat;
  const remaining = liveGrantRoom(i);
  if (!g || remaining === null || cost === null) return null;
  // A first message (or a re-admission) is capped as the node caps the owner's one-time OK; a file keeps the message cap.
  const firstContact = firstContactSend(i.budget, i.target.toLowerCase(), i.room, i.readmit, i.message);
  if (grantPaymentMax(g, firstContact) < cost) return null;
  return remaining >= cost ? remaining : null;
}

/** A door quote as last read for one contact: the quote, or null with why (a failed read, or none given). */
export type DoorRead = { quote: FirstContactQuote | null; error?: unknown };

/** How long before its end a held door quote is read again, so a refresh can fail while it still holds. */
export const DOOR_REFRESH_BEFORE_MS = 15_000;

/**
 * Reads a contact's door quote on each `tick`: one read at a time, only while none is held or the one held
 * is near its end; a quote replaces whatever was held, and a failure never replaces a quote still valid.
 */
export function doorQuoteReader(
  read: (peer: string) => Promise<FirstContactQuote | null>,
  get: () => DoorRead | null, set: (d: DoorRead) => void, now: () => number,
): (peer: string) => void {
  let busy = false;
  const valid = (q: FirstContactQuote | null | undefined, margin = 0) => !!q && q.expires_at * 1000 - margin > now();
  return (peer) => {
    if (busy || valid(get()?.quote, DOOR_REFRESH_BEFORE_MS)) return;
    busy = true;
    void read(peer).then(
      (quote) => { set({ quote }); },
      (error) => { if (!valid(get()?.quote)) set({ quote: null, error }); },
    ).finally(() => { busy = false; });
  };
}

/** Whether a message or file goes through the budget (see the module note). False without a budget read. */
export function sendsViaBudget(b: BudgetView | null, windowOpen: boolean, touchGrantLive: boolean): boolean {
  if (!b) return false;
  return b.paused || b.waiting_for_owner || b.autopay.state === 'open' || (!windowOpen && !touchGrantLive);
}

export type SendPath =
  | { via: 'budget'; stand: BudgetStand }
  /** `left`: what is left for this price; 0 when the grant is too small for it; null while the price is not known. */
  | { via: 'grant'; left: number | null }
  | { via: 'window'; open: boolean };

/**
 * The way one message to this contact would be paid now, as Send decides it. A live Touch ID grant is told
 * apart from none even before the price is known: with one, Send asks for no new approval, so neither does
 * the page; whether it is too small is known only with the price.
 */
export function messageSendPath(i: GrantInput & { windowOpen: boolean; touchable: boolean }): SendPath {
  const live = i.touchable && !i.room ? liveGrantRoom(i) : null;
  const fits = live !== null ? liveGrantLeft(i) : null;
  const forced = !!i.budget && (i.budget.paused || i.budget.waiting_for_owner || i.budget.autopay.state === 'open');
  if (!forced && !i.windowOpen && live !== null && fits === null) {
    // A live grant with the price unknown, or too small for it (Send asks for a fresh Touch ID then).
    return { via: 'grant', left: i.costMsat === null ? null : 0 };
  }
  if (sendsViaBudget(i.budget, i.windowOpen, fits !== null)) {
    return { via: 'budget', stand: budgetStand(i.budget, i.target, i.room, i.costMsat, i.readmit, i.message) };
  }
  return fits !== null && !i.windowOpen ? { via: 'grant', left: fits } : { via: 'window', open: i.windowOpen };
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

/**
 * Whether a message to this contact is a first contact, priced by their door quote (admission, message
 * and fee ceiling): while the budget decides, exactly when it has no line for them; else when they were
 * never written to. A re-admission is one; a resumed admission is not (its cap is already set).
 */
export function firstContactWanted(b: BudgetView | null, target: string, room: boolean, readmit: boolean, resume: boolean, neverWritten: boolean): boolean {
  if (room || resume) return false;
  if (readmit) return true;
  const kind = budgetStand(b, target, false, null).kind;
  if (kind === 'first') return true;
  if (kind === 'ok' || kind === 'contact_used' || kind === 'total_used') return false;
  return neverWritten;
}

/**
 * What one message costs, msat, as Send stands it against the budget and the grant: a resumed
 * admission's cap; nothing while the price has a problem; a re-admission's total; a first contact's
 * door quote total (admission included); else the plain price with its fee ceiling (`costToSend`).
 */
export function messageCostMsat(i: {
  resumeCapMsat: number | null; problem: boolean; readmitTotalMsat: number | null;
  doorWanted: boolean; doorQuote: FirstContactQuote | null; plainMsat: number | null;
}): number | null {
  if (i.resumeCapMsat !== null) return i.resumeCapMsat;
  if (i.problem) return null;
  if (i.readmitTotalMsat !== null) return i.readmitTotalMsat;
  if (i.doorWanted && i.doorQuote) return i.doorQuote.total_msat;
  return i.plainMsat;
}

/**
 * The figure the page after an accept goes by: Send's (`messageCostMsat`), but for a first contact only
 * once their door quote is read, valid and not past its expiry. Until then it promises nothing.
 */
export function meetMessageCost(i: { doorWanted: boolean; doorQuote: FirstContactQuote | null; plainMsat: number | null; nowMs: number }): number | null {
  const q = i.doorQuote;
  const fresh = q && Number.isSafeInteger(q.total_msat) && q.total_msat > 0 && q.expires_at * 1000 > i.nowMs ? q : null;
  if (i.doorWanted && !fresh) return null;
  return messageCostMsat({ resumeCapMsat: null, problem: false, readmitTotalMsat: null, doorWanted: i.doorWanted, doorQuote: fresh, plainMsat: i.plainMsat });
}

/**
 * A first contact's door quote read that gives no figure, in Send's own words (the composer and the page
 * after an accept both say this): the read failed, their box gave none, or its total is not a price.
 */
export function doorQuoteProblem(d: { quote: FirstContactQuote | null; error?: unknown }, name: string, reach?: Reach): string | null {
  if (!d.quote) return quoteProblemMessage(d.error, name, reach) ?? t('uiPriceUnavailableFirstContactQuoteUnavailable');
  if (!Number.isSafeInteger(d.quote.total_msat) || d.quote.total_msat <= 0) return t('uiPriceUnavailableInvalidPrice');
  return null;
}
