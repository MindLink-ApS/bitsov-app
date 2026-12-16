/**
 * Display only: before Ring, say plainly when the box's budget for this
 * contact cannot hold the call.
 *
 * The node grant's per-contact remainder comes from the host's grant summary
 * (`recipient_left_msat_by_recipient`, lower-case keys; a contact without its
 * own budget is absent). The hold is the node's own call limit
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
import { amount as fmtAmount } from './format';
import type { CallQuote, Channel, NodeGrantSummary } from './types';

/** The node's minimum closing reserve: a hold always funds at least this for its hangup. */
const MIN_CLOSING_MSAT = 1_000;

// Only older quotes without either explicit field use the legacy signal fallback.
// A new quote with missing/invalid closure data cannot become priced via kind 401.
function closingBounds(q: CallQuote): { minimum: number; maximum: number } | null {
  const explicit = q.closing_allowance_msat !== undefined || q.closing_min_msat !== undefined;
  const minimum = explicit ? q.closing_min_msat : Math.max(q.signal_msat, MIN_CLOSING_MSAT);
  const maximum = explicit ? q.closing_allowance_msat : Math.max(q.signal_msat + q.signal_max_routing_fee_msat, MIN_CLOSING_MSAT);
  if (typeof minimum !== 'number' || typeof maximum !== 'number'
      || !Number.isSafeInteger(minimum) || !Number.isSafeInteger(maximum)
      || minimum < MIN_CLOSING_MSAT || maximum < minimum) return null;
  return { minimum, maximum };
}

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
  const closing = closingBounds(q);
  if (!closing) return null;
  const total = minutes * (q.block_msat + (q.block_max_routing_fee_msat ?? 0)) + q.offer_msat + q.offer_max_routing_fee_msat + closing.maximum;
  return Number.isSafeInteger(total) ? total : null;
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
  const closing = closingBounds(q);
  if (!closing) return null;
  const total = minutes * q.block_msat + closing.minimum + q.offer_msat;
  return Number.isSafeInteger(total) ? total : null;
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
  const explicit = q.closing_min_msat !== undefined || q.closing_allowance_msat !== undefined;
  const closing = explicit ? closingBounds(q) : null;
  if (explicit && !closing) return null;
  const need = Math.max(q.offer_msat + q.block_msat, closing?.minimum ?? 0);
  if (!Number.isSafeInteger(need)) return null;
  return channels.some((c) => c.active && c.peer_pubkey.toLowerCase() === key && c.local_balance_msat >= need);
}

/** The contact's remainder and the call's hold when the hold is higher; otherwise null. */
export function ringBudgetShort(grant: NodeGrantSummary | null, peer: string, q: CallQuote | null, callLimitMinutes: number | null, now: number): RingBudgetShort | null {
  if (!grant || grant.expires_at_ms <= now) return null;
  const left = grant.recipient_left_msat_by_recipient?.[peer.toLowerCase()];
  if (typeof left !== 'number' || !Number.isFinite(left) || left < 0) return null;
  const hold = callHoldMsat(q, callLimitMinutes);
  if (hold === null || hold <= left) return null;
  return { leftMsat: left, holdMsat: hold };
}

export const ringBudgetText = (name: string, s: RingBudgetShort) =>
  tr('uiRingContactBudgetShort', fmtAmount(s.leftMsat, 'down'), name, fmtAmount(s.holdMsat, 'up'));

/** The warning line in the call confirm; renders nothing unless a known hold is above the remainder. */
export function RingBudgetNote(props: { grant: NodeGrantSummary | null; peer: string; name: string; quote: CallQuote | null; callLimitMinutes: number | null; now?: number }) {
  const short = () => ringBudgetShort(props.grant, props.peer, props.quote, props.callLimitMinutes, props.now ?? Date.now());
  return (
    <Show when={short()}>
      {(s) => <p class="hint" role="note" data-call-contact-budget-short>{ringBudgetText(props.name, s())}</p>}
    </Show>
  );
}
