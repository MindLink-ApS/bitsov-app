/**
 * Display only: before Ring, say plainly when the box's budget for this
 * contact cannot hold the call.
 *
 * The node grant's per-contact remainder comes from the host's grant summary
 * (`recipient_left_msat_by_recipient`, lower-case keys; a contact without its
 * own budget is absent: under an ordinary approval it is bounded by the total
 * only, and where each contact has its own approval (`envelopes`) it can be
 * paid nothing without a live one). The hold is the node's own call limit
 * (`max_call_minutes`) × the shown per-minute price and routing allowance,
 * plus the offer and the closing hangup, each with its routing cap. The node
 * reserves that closing allowance inside the hold, so it counts here too. The
 * limit is the one the box pinned on an earlier call's reservation this
 * session, else the one its `/status` reports (kept in memory, never stored).
 *
 * Nothing here is sent anywhere or gates anything: Ring stays enabled and the
 * node remains the authority. (The call engine uses `callHoldMsat` to stop a
 * Ring the whole node grant cannot hold, before anything is sent.) An unknown limit, an unknown remainder, an
 * expired grant or a quote without a per-minute price shows nothing.
 */
import { Show } from 'solid-js';
import { t as tr } from '../i18n';
import { amount as fmtAmount, clock, day } from './format';
import { velocityShort } from './state';
import { betaSpendLimitsEnabled, type BetaSpendLimitsEnv } from './betaSpendLimits';
import type { CallQuote, Channel, NodeGrantSummary } from './types';

/** The node's minimum closing reserve: a hold always funds at least this for its hangup. */
const MIN_CLOSING_MSAT = 1_000;

export type RingBudgetShort = { leftMsat: number; holdMsat: number };

/** A node call limit the node could pin (1-240 whole minutes); anything else is unknown. */
export const knownCallLimit = (minutes: number | null | undefined): number | null =>
  typeof minutes === 'number' && Number.isInteger(minutes) && minutes >= 1 && minutes <= 240 ? minutes : null;

/**
 * The call limit a new call of this node is checked against: the one its
 * latest `/status` reports (the node pins that on a new call's hold), else the
 * one it pinned on an earlier hold this session (an older node that does not
 * report it). Only this node's values count; null while neither is known.
 */
export function currentCallLimit(
  ownId: string,
  status: { node_id: string; max_call_minutes?: number | null } | null | undefined,
  seen: { node: string; minutes: number } | null | undefined,
): number | null {
  if (!ownId) return null;
  const reported = status && status.node_id === ownId ? knownCallLimit(status.max_call_minutes) : null;
  return reported ?? (seen && seen.node === ownId ? knownCallLimit(seen.minutes) : null);
}

/**
 * What this call would hold with the node's call limit known (display only):
 * minutes × (per-minute price + per-minute routing allowance) + offer + offer
 * routing cap + closing allowance (hangup + its routing cap, at least the
 * node's minimum). Null when the limit or the per-minute price is unknown.
 */
export function callHoldMsat(q: CallQuote | null, callLimitMinutes: number | null): number | null {
  const minutes = knownCallLimit(callLimitMinutes);
  if (!q || minutes === null || q.block_msat == null || q.offer_msat == null) return null;
  const closing = Math.max(q.signal_msat + q.signal_max_routing_fee_msat, MIN_CLOSING_MSAT);
  return minutes * (q.block_msat + (q.block_max_routing_fee_msat ?? 0)) + q.offer_msat + q.offer_max_routing_fee_msat + closing;
}

/**
 * What the box itself holds for a call's minutes: minutes × (per-minute price
 * + its routing allowance) + the closing hangup (its price and allowance, at
 * least the node's minimum). The offer is paid before the hold and is not in
 * it. This, not `callHoldMsat`, is the most a consent to the box's hold names.
 */
export function callReservationMsat(q: CallQuote | null, callLimitMinutes: number | null): number | null {
  const all = callHoldMsat(q, callLimitMinutes);
  return all === null || !q || q.offer_msat == null ? null : all - q.offer_msat - q.offer_max_routing_fee_msat;
}

/**
 * The least a call can take from the budget with the node's call limit known:
 * minutes × per-minute price + the closing hangup (its price, at least the
 * node's minimum) + the offer, with no routing allowance at all (a direct
 * channel pins every fee to zero). Below this the node refuses the call
 * whatever the route; between this and `callHoldMsat` it depends on the
 * route. Null when the limit or a price is unknown.
 */
export function callMinHoldMsat(q: CallQuote | null, callLimitMinutes: number | null): number | null {
  const minutes = knownCallLimit(callLimitMinutes);
  if (!q || minutes === null || q.block_msat == null || q.offer_msat == null) return null;
  return minutes * q.block_msat + Math.max(q.signal_msat, MIN_CLOSING_MSAT) + q.offer_msat;
}

/**
 * The call's most on one route, in its parts, so a card can say them and they add up:
 * `mostMsat` = minutes × (`minuteMsat` + `routingMsat`) + `ringMsat`, exactly
 * `callHoldBounds(...).most`. On a known direct channel (`direct` true) every routing
 * allowance is zero (`callMinHoldMsat`); otherwise the routed hold (`callHoldMsat`).
 * Null when the limit or a price is unknown.
 */
export type CallHoldParts = { minutes: number; minuteMsat: number; routingMsat: number; ringMsat: number; mostMsat: number };
export function callHoldParts(q: CallQuote | null, callLimitMinutes: number | null, direct: boolean | null): CallHoldParts | null {
  const minutes = knownCallLimit(callLimitMinutes);
  if (!q || minutes === null || q.block_msat == null || q.offer_msat == null) return null;
  const routed = direct !== true;
  const routingMsat = routed ? q.block_max_routing_fee_msat ?? 0 : 0;
  // The offer and the closing hangup keep their ceilings on any route: that is what Ring authorises
  // for them (the call engine's consent and signal ceilings), so the card's most is exactly that.
  const ringMsat = q.offer_msat + q.offer_max_routing_fee_msat + Math.max(q.signal_msat + q.signal_max_routing_fee_msat, MIN_CLOSING_MSAT);
  return { minutes, minuteMsat: q.block_msat, routingMsat, ringMsat, mostMsat: minutes * (q.block_msat + routingMsat) + ringMsat };
}

/**
 * Whether the callee is a direct channel peer, as the node judges it before an
 * offer: the peer's Lightning key (node-reported on the contact) is the
 * counterparty of an active channel whose outbound side carries the offer and
 * one minute. Then the node pins every routing fee to zero. Null when the app
 * cannot tell (no key reported, no channel list, no price): a call is then
 * treated as routed.
 */
export function directChannelTo(
  peer: { ln_pubkey?: string | null } | null | undefined,
  channels: readonly Channel[] | null | undefined,
  q: CallQuote | null,
): boolean | null {
  const key = peer?.ln_pubkey?.toLowerCase();
  if (!key || !channels || !q || q.offer_msat == null || q.block_msat == null) return null;
  const need = q.offer_msat + q.block_msat;
  return channels.some((c) => c.active && c.peer_pubkey.toLowerCase() === key && c.local_balance_msat >= need);
}

/**
 * The call's hold by route, one figure for the call engine, the Ring gate and
 * the note. `direct`: true on a known direct channel (the node pins every
 * fee to zero), false when routed, null when the app cannot tell.
 * - `least` / `hold`: `callMinHoldMsat` / `callHoldMsat`.
 * - `checked`: what the engine checks the whole grant against before Ring
 *   (the least hold only on a known direct channel, else the routed hold).
 * - `floor`: below this the call cannot go on this route; an unknown route
 *   may still be direct, so only the least hold is a sure refusal.
 */
export function callHoldBounds(q: CallQuote | null, callLimitMinutes: number | null, direct: boolean | null) {
  const least = callMinHoldMsat(q, callLimitMinutes);
  const hold = callHoldMsat(q, callLimitMinutes);
  return {
    least,
    hold,
    checked: direct === true ? least : hold,
    floor: direct === false ? hold : least,
    /** What Ring authorises on this route (`callHoldParts`): the routed hold unless the route is known to be direct. */
    most: callHoldParts(q, callLimitMinutes, direct)?.mostMsat ?? (direct === true ? least : hold),
  };
}

/** The most the call card suggests for one contact's day in this app: an hour's call and a little beside it. */
export const CALL_CONTACT_DAY_MSAT = 1_000_000;

/** What is left for this contact on a live grant; null when unknown. */
function contactLeftMsat(grant: NodeGrantSummary | null, peer: string, now: number): number | null {
  if (!grant || grant.expires_at_ms <= now) return null;
  if (grant.envelopes && !((grant.envelopes[peer.toLowerCase()] ?? 0) > now)) return 0;
  const left = grant.recipient_left_msat_by_recipient?.[peer.toLowerCase()];
  return typeof left === 'number' && Number.isFinite(left) && left >= 0 ? left : null;
}

/** The contact's remainder and the call's hold for this route when the hold is higher; otherwise null. */
export function ringBudgetShort(grant: NodeGrantSummary | null, peer: string, q: CallQuote | null, callLimitMinutes: number | null, now: number, direct: boolean | null = false): RingBudgetShort | null {
  const left = contactLeftMsat(grant, peer, now);
  const most = callHoldBounds(q, callLimitMinutes, direct).most;
  if (left === null || most === null || most <= left) return null;
  return { leftMsat: left, holdMsat: most };
}

/**
 * With VITE_BETA_SPEND_LIMITS, Ring is off while a known hold is above what is
 * left for this contact: the node would refuse it after the press. Without the
 * flag the note only warns, as before. Unknown figures never block.
 */
export function ringBlockedByContactBudget(grant: NodeGrantSummary | null, peer: string, q: CallQuote | null, callLimitMinutes: number | null, now: number, direct: boolean | null, env?: BetaSpendLimitsEnv): boolean {
  if (!betaSpendLimitsEnabled(env)) return false;
  // Off only below what the call needs for sure on this route; an unknown route may be direct,
  // so between the least and the routed hold the note warns and Ring stays on.
  const left = contactLeftMsat(grant, peer, now);
  const floor = callHoldBounds(q, callLimitMinutes, direct).floor;
  return left !== null && floor !== null && left < floor;
}

export const ringBudgetText = (name: string, s: RingBudgetShort) =>
  tr('uiRingContactBudgetShort', fmtAmount(s.leftMsat, 'down'), name, fmtAmount(s.holdMsat, 'up'));

/** The warning line in the call confirm; renders nothing unless a known hold is above the remainder. */
export function RingBudgetNote(props: { grant: NodeGrantSummary | null; peer: string; name: string; quote: CallQuote | null; callLimitMinutes: number | null; direct?: boolean | null; now?: number }) {
  const short = () => ringBudgetShort(props.grant, props.peer, props.quote, props.callLimitMinutes, props.now ?? Date.now(), props.direct ?? false);
  return (
    <Show when={short()}>
      {(s) => <p class="hint" role="note" data-call-contact-budget-short>{ringBudgetText(props.name, s())}</p>}
    </Show>
  );
}

/**
 * Before Ring: the node's 10-minute spending window cannot take even the least
 * this call would reserve (`callMinHoldMsat`, or the bare offer while the call
 * limit is unknown), so the node would refuse it for spending speed. The engine
 * checks the same window against the call's full hold when Ring is pressed;
 * this lower bound never warns about a call that could still go through.
 */
export function ringVelocityShort(grant: NodeGrantSummary | null, q: CallQuote | null, callLimitMinutes: number | null, now: number): boolean {
  if (!grant || grant.expires_at_ms <= now || !q || q.offer_msat == null) return false;
  return velocityShort(grant.breakers, callMinHoldMsat(q, callLimitMinutes) ?? q.offer_msat);
}

/** A call's room is counted in the box's 10-minute window: what it set aside there is free again within this. */
export const TEN_MINUTES_MS = 10 * 60_000;

/** The spend bounds the box reports (`spend_bounds_v1`), as the host passes them on; only `reported` ones count here. */
export type ReportedBounds = { max_msat_per_10_minutes: number; reported: boolean } | null | undefined;

/**
 * Before Ring: does this call, at the box's own call limit, fit what the box
 * takes now? The call's most is `callHoldBounds(...).most`, the same figure
 * the contact check uses and the host asks the approval for: the offer with
 * its routing allowance, every minute at its price and routing allowance, and
 * one closing hangup, which the node keeps inside the minutes' hold. The box
 * sets the hold aside at once, in its 10-minute window and in what is left of
 * the approval. The 10-minute bound is the live grant's own breaker, else the
 * bound the box reports, else unknown (never blocks).
 * Not fitting says when it will: the 10-minute window frees within ten
 * minutes; an approval that has too little left, when it ends; a contact whose
 * budget one approval already tried to lift on this same approval
 * (`contactUntilMs`), when that approval ends, so Ring never asks the same
 * approval twice. The node holds a call for its whole limit, never fewer
 * minutes, so a call that does not fit at that limit waits. Null while the
 * limit or the price is unknown.
 */
export function callFit(
  q: CallQuote | null, boxMinutes: number | null,
  grant: NodeGrantSummary | null, bounds: ReportedBounds, now: number, direct: boolean | null,
  contactUntilMs: number | null = null,
): { minutes: number; mostMsat: number; parts: CallHoldParts; untilMs: number | null; why: 'ten_minutes' | 'approval' | 'contact' | null } | null {
  const minutes = knownCallLimit(boxMinutes);
  const bound = callHoldBounds(q, minutes, direct);
  const hold = bound.checked;
  // The most and its parts on one price basis: the card's line and its Details always agree.
  const parts = callHoldParts(q, minutes, direct);
  if (!q || minutes === null || hold === null || parts === null) return null;
  const mostMsat = parts.mostMsat;
  const live = grant && grant.expires_at_ms > now ? grant : null;
  const tenMinutes = live?.breakers?.limits.max_msat_per_10_minutes ?? (bounds?.reported ? bounds.max_msat_per_10_minutes : null);
  const setAside = live?.breakers?.reserved_msat_last_10_minutes ?? 0;
  if (live && hold > live.remaining_msat) return { minutes, mostMsat, parts, untilMs: live.expires_at_ms, why: 'approval' };
  if (live && contactUntilMs !== null) return { minutes, mostMsat, parts, untilMs: contactUntilMs, why: 'contact' };
  // More than the whole window: waiting never helps, and the engine says so after Ring.
  if (tenMinutes !== null && hold <= tenMinutes && hold > tenMinutes - setAside) return { minutes, mostMsat, parts, untilMs: now + TEN_MINUTES_MS, why: 'ten_minutes' };
  return { minutes, mostMsat, parts, untilMs: null, why: null };
}

/** A call that does not fit yet, in words: why, and when it will. Nothing is paid. */
export function callWaitText(f: { untilMs: number | null; why: 'ten_minutes' | 'approval' | 'contact' | null }, name = ''): string {
  if (f.untilMs === null) return '';
  if (f.why === 'contact') return tr('callWaitContact', name, `${day(f.untilMs)} ${clock(f.untilMs)}`);
  return f.why === 'approval' ? tr('callWaitApproval', `${day(f.untilMs)} ${clock(f.untilMs)}`) : tr('callWaitTenMinutes', clock(f.untilMs));
}
