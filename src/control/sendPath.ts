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
import { hostText, UPGRADE_FOR_ALL_IN } from './hostCopy';
import { recipientOffline, type Reach } from './offlineWords';
import { budgetStand, costToSend, firstContactSend, grantPaymentMax, quoteProblemMessage, type BudgetStand } from './state';
import type { BudgetView, FirstContactQuote, PriceQuote } from './types';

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
  /** The box holds a session with this contact (`firstContactSend`). */
  session?: boolean;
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
  const firstContact = firstContactSend(i.budget, i.target.toLowerCase(), i.room, i.readmit, i.message, i.session);
  if (grantPaymentMax(g, firstContact) < cost) return null;
  return remaining >= cost ? remaining : null;
}

/** A door quote as last read for one contact: the quote, or null with why (a failed read, or none given). */
export type DoorRead = { quote: FirstContactQuote | null; error?: unknown };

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
    return { via: 'budget', stand: budgetStand(i.budget, i.target, i.room, i.costMsat, i.readmit, i.message, i.session) };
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
 * `known`: the box holds a session with them. Then it is none, also where this app has no line for them yet
 * (a new phone, an accepted invite never written to) or their plain price is not in yet (it is waited for;
 * their door's total would be refused): the box takes the plain price, and says so before paying if their box wants an entry fee after all.
 */
export function firstContactWanted(b: BudgetView | null, target: string, room: boolean, readmit: boolean, resume: boolean, neverWritten: boolean, known = false): boolean {
  if (room || resume) return false;
  if (readmit) return true;
  if (known) return false;
  const kind = budgetStand(b, target, false, null).kind;
  if (kind === 'first') return true;
  if (kind === 'ok' || kind === 'contact_used' || kind === 'total_used') return false;
  return neverWritten;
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

/** Why there is no figure. `reading`: not answered yet. `unread`: the app has no words of its own for the reason. `retry`: asking again may bring it. */
export type PriceProblem = { text: string; reading?: true; unread?: true; retry?: true };
/** One message's price: a figure, or why there is none; never both. */
export type MessagePrice = { msat: number; problem: null } | { msat: null; problem: PriceProblem };

/** Whether their price could be read at all. Until it could, no figure counts, their door's least of all. */
export function priceReadProblem(quote: PriceQuote | null, error: { error: unknown } | undefined, name: string, reach?: Reach): PriceProblem | null {
  // Someone who is offline is asked again when they are back, not on a clock; one the contacts list never saw leave, on the clock.
  const words = (text: string, why: unknown): PriceProblem => ({ text, ...(recipientOffline(why) && !reach?.connected ? {} : { retry: true as const }) });
  if (error) {
    const known = quoteProblemMessage(error.error, name, reach);
    return known ? words(known, error.error) : { text: t('caPriceCannotBeReadNow'), unread: true, retry: true };
  }
  if (!quote) return { text: t('uiPriceLoading'), reading: true };
  const reason = quote.send_unavailable;
  if (!reason) return null;
  const known = quoteProblemMessage(reason, name, reach);
  if (known) return words(known, reason);
  // A fixed host line with its own Danish row (`hostCopy`): the app's words, not the host's.
  if (reason === UPGRADE_FOR_ALL_IN) return { text: t('uiPriceUnavailable', hostText(UPGRADE_FOR_ALL_IN)) };
  return { text: t('caPriceCannotBeReadNow'), unread: true, retry: true };
}

/**
 * What one message to a contact costs, or why that cannot be said: the one decision of the message box and
 * of the page after an accept, so what the page promises is what Send takes. In order: their price read
 * (`priceReadProblem`); for a first contact their door's own quote, once it is asked for; else the plain
 * price with its fee ceiling (`costToSend`).
 */
export function messagePrice(i: {
  quote: PriceQuote | null; error?: { error: unknown };
  /** The box holds a session with them: their plain price is the one that counts, and one not in yet is waited for. */
  session: boolean;
  /** Whether it does could not be read, and it decides the price: no figure of either kind, asked for again. */
  sessionUnread?: boolean;
  doorWanted: boolean;
  /** Their door as last read; null: not asked. */
  door: (DoorRead & { loading?: boolean }) | null;
  /** Their box refused this total before and nothing lifted that. */
  doorRefused: (total: number) => boolean;
  name: string; reach?: Reach;
}): MessagePrice {
  const no = (problem: PriceProblem): MessagePrice => ({ msat: null, problem });
  const unread = priceReadProblem(i.quote, i.error, i.name, i.reach);
  if (unread) return no(unread);
  if (i.sessionUnread) return no({ text: t('caPriceCannotBeReadNow'), retry: true });
  if (i.doorWanted && i.door) {
    if (i.door.loading) return no({ text: t('uiPriceLoading'), reading: true });
    const problem = doorQuoteProblem(i.door, i.name, i.reach);
    if (problem !== null) return no({ text: problem });
    const total = i.door.quote!.total_msat;
    return i.doorRefused(total) ? no({ text: t('uiFirstContactRefusedAtThisTotal') }) : { msat: total, problem: null };
  }
  const q = i.quote!;
  if (i.session && (q.peer_msat === null || q.peer_stale)) return no({ text: t('meetWaitPrice'), retry: true });
  if (q.peer_msat === null) return no({ text: t('uiPriceUnavailablePeerHasNotSharedAPrice') });
  if (!Number.isSafeInteger(q.peer_msat) || q.peer_msat < 0) return no({ text: t('uiPriceUnavailableInvalidPeerPrice') });
  if (q.peer_stale) return no({ text: t('uiPriceUnavailablePeerPriceIsStale') });
  if (!Number.isSafeInteger(q.max_routing_fee_msat) || q.max_routing_fee_msat! < 0) return no({ text: t('uiPriceUnavailableRoutingFeeAllowanceMissing') });
  const msat = costToSend({ kind: 'peer', id: '' }, q)?.msat;
  return msat !== undefined && Number.isSafeInteger(msat) ? { msat, problem: null } : no({ text: t('uiPriceUnavailableInvalidPrice') });
}
