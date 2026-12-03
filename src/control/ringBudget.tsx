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
 * Nothing here is sent anywhere. The warning gates nothing: Ring stays enabled
 * and the node remains the authority. Only `callMinutesFit`, on a node that
 * takes asked minutes, shortens the call (and turns Ring off when not even one
 * minute fits); the node still checks every limit itself. (The call engine uses `callHoldMsat` to stop a
 * Ring the whole node grant cannot hold, before anything is sent.) An unknown limit, an unknown remainder, an
 * expired grant or a quote without a per-minute price shows nothing.
 */
import { Show } from 'solid-js';
import { t as tr } from '../i18n';
import { amount as fmtAmount } from './format';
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

/** A node that takes `max_call_minutes` on an offer: the hold is sized to fewer minutes than its call limit. */
export const CALL_MINUTES_REQUEST_CAPABILITY = 'call_minutes_request_v1';
export const callMinutesRequest = (caps: readonly string[] | null | undefined): boolean =>
  Array.isArray(caps) && caps.includes(CALL_MINUTES_REQUEST_CAPABILITY);

/**
 * How many whole minutes the box can hold for this call right now: `minutes`
 * (0 up to `limit`, the node's call limit). The hold must fit what is left of
 * the box approval, of this contact's own budget (when it has one) and of the
 * approval's 10-minute spending breaker (when the node reports it):
 * offer + offer routing cap + closing allowance + N × (minute + its routing cap).
 * Every routing allowance counts, so a direct channel only ever holds less.
 * Null when nothing limits the call below `limit`'s check: no live approval,
 * an unknown limit, or a quote without a per-minute price.
 */
export type CallMinutesFit = { minutes: number; limit: number };
export function callMinutesFit(grant: NodeGrantSummary | null, peer: string, q: CallQuote | null, callLimitMinutes: number | null, now: number): CallMinutesFit | null {
  const limit = knownCallLimit(callLimitMinutes);
  if (!grant || grant.expires_at_ms <= now || limit === null || !q || q.block_msat == null || q.offer_msat == null) return null;
  const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  const room: number[] = [];
  if (finite(grant.remaining_msat)) room.push(grant.remaining_msat);
  const contact = grant.recipient_left_msat_by_recipient?.[peer.toLowerCase()];
  if (finite(contact)) room.push(contact);
  const b = grant.breakers;
  if (b && finite(b.limits?.max_msat_per_10_minutes) && finite(b.reserved_msat_last_10_minutes)) {
    room.push(Math.max(0, b.limits.max_msat_per_10_minutes - b.reserved_msat_last_10_minutes));
  }
  if (room.length === 0) return null;
  const closing = Math.max(q.signal_msat + q.signal_max_routing_fee_msat, MIN_CLOSING_MSAT);
  const fixed = q.offer_msat + q.offer_max_routing_fee_msat + closing;
  const perMinute = q.block_msat + (q.block_max_routing_fee_msat ?? 0);
  if (!(perMinute > 0)) return null;
  const free = Math.min(...room) - fixed;
  const minutes = free <= 0 ? 0 : Math.min(limit, Math.floor(free / perMinute));
  return { minutes, limit };
}

/** The plain line before Ring: how long this call can last, when that is less than the node's own limit. */
export const callMinutesFitText = (minutes: number) =>
  minutes === 1 ? tr('uiCallMinutesFitOne') : tr('uiCallMinutesFit', String(minutes));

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

/**
 * Before Ring, when the box cannot hold the call for its full limit: how many
 * minutes it can last, in plain words. With no minute at all, Ring is off, the
 * reason is said, and "Allow longer calls" opens the existing budget request.
 */
export function CallMinutesFitNote(props: { fit: { minutes: number; limit: number }; name: string; quote: CallQuote; limitMinutes: number | null; ask?: (amountMsat: number | null) => void }) {
  return (
    <Show when={props.fit.minutes > 0} fallback={
      <div data-call-minutes-none>
        <p class="hint" role="note">{tr('uiCallMinutesNone', props.name)}</p>
        <Show when={props.ask}>
          <button type="button" class="soft" data-call-allow-longer onClick={() => props.ask?.(callHoldMsat(props.quote, props.limitMinutes))}>{tr('uiAllowLongerCalls')}</button>
        </Show>
      </div>
    }>
      <p class="hint" role="note" data-call-minutes-fit={props.fit.minutes}>{callMinutesFitText(props.fit.minutes)}</p>
    </Show>
  );
}
