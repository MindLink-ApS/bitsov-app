import { t as tr } from '../i18n';
import type { CallView } from './call';
import type { BoxBudgetView } from './types';
import { sats, satUnit } from './format';
import { STOP_MESSAGE, type MinutesStopCode } from './callMinutes';

/**
 * Why a call ended, as one plain line for the ended card, and the host's or
 * node's own words (often protocol English) for Details only.
 *
 * The line is worded from structured causes (the end reason, the minutes stop
 * code and limit code) in the current language, so changing the language
 * re-words it and never moves raw text out of Details. Money is named only on
 * money evidence: a budget or limit the node reported, or an `unpaid` end.
 */
export type CallEndLine = { text: string; detail: string | null };

const FREE_DECLINE = {
  sending: 'caDeclineFreeSending', delivered: 'caDeclineFreeDelivered', not_sent: 'caDeclineFreeNotSent', unknown: 'caDeclineFreeUnknown',
} as const;

/** Stops that the paid time running out can explain: the node ended it, or the next minute did not fit the hold. */
const TIME_UP_STOPS = new Set<MinutesStopCode>(['node_ended', 'unpaid', 'hold_refused']);

/**
 * The call ended because its paid time was used up: the engine found the last minute paid and its time run out
 * at the end, and the end itself was the node's or the link's (never a hangup by a person, a seal or a payment refusal).
 * Never while a payment may still be open (a signal or minute of unknown outcome, settling or in flight): the
 * headline then says nothing about the time being used up, so it cannot read as settled.
 */
export function timeUsedUp(v: CallView): boolean {
  if (!v.timeUsedUp || v.errorKey) return false;
  const m = v.minutes;
  if (v.unknownCount > 0 || v.pendingCount > 0 || m?.paying || m?.lostMinute || m?.undeliveredMinute) return false;
  const stop = v.minutes?.stop;
  if (stop && (!TIME_UP_STOPS.has(stop.code) || stop.theirBox || stop.limit)) return false;
  return v.reason === 'failed' || v.reason === 'unpaid' || v.reason === null || (v.reason === 'hangup' && stop?.code === 'node_ended');
}

/**
 * Display only: the most this call cost, as one "up to" figure: its paid signals, those still settling, and its
 * minutes (the node's spent figure or the receipts this app holds, the higher). Each is a ceiling, never a settled amount.
 */
export function callTotalMsat(v: CallView): number {
  const m = v.minutes;
  const minutes = m ? Math.max(m.reservation?.spent_msat ?? 0, m.receiptsMsat) : 0;
  return v.paidMsat + v.pendingMsat + minutes;
}

export function callEndLine(v: CallView, name: string): CallEndLine {
  const extra = (text: string, ...more: (string | null | undefined)[]): CallEndLine => {
    const detail = more.filter((m): m is string => !!m && m !== text).join(' ');
    return { text, detail: detail || null };
  };
  if (v.stuck) return { text: tr('uiACallToIsStillClosingAtYour', name), detail: null };
  // The box itself was gone: whatever a minute or the link met on the way says less.
  if (v.errorKey === 'caCallEndBoxStopped') return extra(tr(v.errorKey));
  // Called, and the caller's node said the held time ran out: the call ended as agreed, nothing went wrong.
  if (v.calleeTimeUp && !v.outgoing) return { text: tr('callTimeUpCallee', name), detail: null };
  const stop = v.minutes?.stop;
  // Cut after the box approval ran out, on a node that does not keep the call: said as that, not as a minute or a link.
  if (v.budgetEnded) return extra(tr('caCallEndedBudgetRanOut'), stop?.raw);
  // A free Decline: only what is known of its delivery. It was never paid.
  if (v.reason === 'declined' && v.freeDecline) return extra(tr(FREE_DECLINE[v.freeDecline]), v.error);
  // Hung up here, but no hangup could reach them: they may still be on the line.
  if (v.hangupOverTold) return { text: tr('callHangupOverTold'), detail: null };
  if (v.hangupUnsent) return extra(tr('caHangupNotSent'), v.error);
  // A limit the owner set: the evidence is the node's own limit code.
  const limit = stop?.limit?.code;
  if (limit === 'budget_exhausted') return extra(tr('caCallEndedContactLimit'), stop?.raw);
  if (limit === 'ceiling_exhausted') return extra(tr('caCallEndedTotalLimit'), stop?.raw);
  if (limit === 'week_exhausted' || limit === 'box_week_used') return extra(tr('caCallEndedWeekLimit'), stop?.raw);
  if (limit === 'box_day_used') return extra(tr('caCallEndedDayLimit'), stop?.raw);
  if (limit === 'grant_exhausted') return extra(tr('caCallEndedGrantLimit'), stop?.raw);
  // The paid minutes were used up (the node's call limit, or the hold's end): said as that, never as a lost connection.
  if (timeUsedUp(v)) return extra(tr('caCallEndTimeUsedUp', String(v.timeUsedUp)), stop?.raw ?? v.error);
  // Their box refusing a minute, a price or hold change, an unknown result: worded from the stop's code.
  if (stop) return extra(stop.theirBox ? tr('caMinutesTheirBoxStopped') : STOP_MESSAGE[stop.code](), stop.raw);
  // A sealed call that could not stay (or become) sealed: its own plain words, never "connection lost".
  // Likewise a call this app ended because no sound had come for half a minute.
  if (v.errorKey) return extra(tr(v.errorKey, name));
  // An end without a reason that the engine worded: worded again now, with the host's own words under Details.
  if (v.endWords) return extra(v.endWords(), v.endRaw);
  switch (v.reason) {
    case 'declined': return extra(tr('callDeclined'), v.error);
    case 'busy': return extra(tr('callBusy'), v.error);
    case 'timeout': return extra(tr('callNoAnswer'), v.error);
    case 'hangup': return extra(tr('callHungUp'), v.error);
    // The node's own unpaid end: before the call went live, its first minute was not paid in time.
    case 'unpaid': return extra(v.liveAt === null ? tr('caMinutesNotPaidInTime') : tr('caCallEndedUnpaid'));
    // A connectivity end: the connection was lost, or never made. The engine's own words go under Details.
    case 'failed': return extra(v.liveAt === null ? tr('caCallEndCouldNotConnect', name) : tr('caCallEndConnectionLost', name), v.error);
    // An end nobody worded: a plain generic line; whatever was said goes under Details.
    default: return v.error === null ? extra(tr('callEnded')) : extra(tr('caCallEndStopped'), v.error);
  }
}

/**
 * A call's approval used up. Inside a live weekly budget the box opens the
 * next one by itself, so the owner is never the answer: the box's day or week
 * when it has no room left (less than a sat), else Call again with what is
 * left today. Without one: ask the owner, as before.
 */
export function grantUsedHint(box: BoxBudgetView | null | undefined): string {
  if (!box) return tr('caCallNodeGrantApproval');
  if (box.week_left_msat < 1_000) return tr('caCallBoxWeekUsed');
  if (box.day_left_msat < 1_000) return tr('caCallBoxDayUsed');
  return tr('caCallBoxAgain', `${sats(box.day_left_msat, 'down')} ${satUnit(box.day_left_msat, 'down')}`);
}
