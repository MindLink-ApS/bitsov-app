/**
 * M6 A2: paying a node-routed call while it runs.
 *
 * Genome M6 N1/N3: the caller pays the callee one block (kind 404) per 60
 * seconds, at the callee's price. The caller's node holds ONE call-sized
 * reservation, made when the offer goes out, and draws every block from it.
 * Block 0 is due when the callee answers; block k+1 is due 20 seconds before
 * block k ends; after 10 seconds of grace the callee's node ends the call
 * (hangup reason `unpaid`).
 *
 * This module schedules those payments for one outgoing call and keeps the
 * running cost the card shows. Every amount it shows comes from the node's
 * call status (`reserved`, `spent`, `remaining`, `released`, per-block price,
 * `max_call_minutes`); the app never computes an authoritative amount.
 *
 * Consent is the host's: the offer carries the minutes the owner agreed to
 * before Ring, and the host pays no minute of a reservation above them (it
 * hangs up instead) and none before the owner confirmed the node's exact
 * hold, shown here as soon as the offer is out (`call_hold`). The renderer
 * never names an amount to pay. It never retries a payment whose outcome is
 * unknown, and reports every reason it stops.
 */
import { t as tr } from '../i18n';
import { provenUnpaid, sendFacts } from './paymentOutcome';
import { asActionError } from './state';
import type { ActionError, CallReceipt, CallReservation, CallStatus } from './types';

type Outcome<T> = { ok: true; value: T } | { ok: false; error: ActionError };

/** One block buys 60 seconds; the callee's node allows 10 seconds of grace after it. */
export const CALL_BLOCK_MS = 60_000;
export const BLOCK_GRACE_MS = 10_000;
/** How often the running cost is read from the node while a call runs. */
export const STATUS_POLL_MS = 5_000;
/** Pay a block this long after the node says it is due (clock skew between app and node). */
export const DUE_MARGIN_MS = 1_000;
/** A block the node did not dispatch (proven unpaid) is tried again after this wait, a few times. */
export const RETRY_MS = 2_000;
export const MAX_ATTEMPTS = 4;
/**
 * A minute refused for a passing reason is tried again for as long as paid time
 * and grace remain: 20 seconds before the boundary to 10 seconds after it.
 */
export const PASSING_MAX_ATTEMPTS = 15;
/** After the call ends, read the node until it closes the reservation, at most this long. */
export const SETTLE_POLL_MS = 1_000;
export const SETTLE_MAX_MS = 20_000;
/** The node shows the call ended: wait this long for their hangup to arrive before saying the node ended it. */
export const ENDED_CONFIRM_MS = 2_000;
/** Media waits for the node to report the first minute paid, at most the genome's initial window. */
export const PAID_POLL_MS = 1_000;
export const PAID_WAIT_MS = 30_000;

export type MinutesDeps = {
  /** `call_status`: the node's view of this call; null once it no longer lists it. Read-only. */
  status: (peer: string, callId: string) => Promise<Outcome<CallStatus | null>>;
  /**
   * `call_hold`: the host checks the node's reservation against the minutes
   * agreed before Ring (and hangs up if it is above them); with
   * `confirmReservedMsat` the owner confirms that exact hold.
   */
  hold: (peer: string, callId: string, confirmReservedMsat: number | null) => Promise<Outcome<CallStatus>>;
  /** `call_block`: pay block `seq`. The host takes the amount from the node's reservation. */
  pay: (peer: string, callId: string, seq: number) => Promise<Outcome<CallReceipt>>;
  /**
   * `call_go_on`: the owner's one press near the end of the agreed time. The host asks the
   * node to renew this call's hold once by `minutes` at its pinned price, within the most
   * agreed before Ring; true when the node did. Absent: no going on.
   */
  goOn?: (peer: string, callId: string, minutes: number) => Promise<Outcome<boolean>>;
};

/** The host refused the node's hold for this call (and hung up where it was above the consent): nothing is paid. */
export const HOLD_REFUSED = new Set(['call_no_reservation', 'call_hold_above_consent', 'call_no_consent', 'call_reservation_closed', 'call_minutes_above_hold']);
/** The host refused a minute because it would go past the hold: the hold's paid time is used up. */
const PAST_HOLD = 'call_minutes_above_hold';

/**
 * The next minute, at its whole ceiling, stays within the hold the node keeps and
 * the most the owner agreed to, by the node's spent figure and by the receipts this
 * app holds (the higher). An amount this app cannot hold exactly does not fit.
 */
export function minuteFitsHold(hold: CallReservation, agreedMaxMsat: number | null, receiptsMsat: number): boolean {
  const most = Math.max(hold.spent_msat, receiptsMsat) + hold.per_block_msat + hold.per_block_fee_msat;
  const limit = Math.min(hold.reserved_msat, agreedMaxMsat ?? hold.reserved_msat);
  return Number.isSafeInteger(most) && Number.isSafeInteger(limit) && most <= limit;
}

/** The most minutes a node holds for one call (4 hours), renewals included. */
const CALL_MAX_MINUTES = 240;

/**
 * The minutes the host's next renewal adds to `hold`, as the host works it
 * out: the agreed renewal (`renewMinutes`), at the hold's pinned per-minute
 * price plus routing fee, never past the 4-hour ceiling or the most the owner
 * agreed to hold (`agreedMaxMsat`). Zero: the call stops at this hold.
 */
export function renewalMinutes(hold: CallReservation, renewMinutes: number | null, agreedMaxMsat: number | null, boxMost: number | null = null): number {
  if (renewMinutes === null || agreedMaxMsat === null || !Number.isSafeInteger(renewMinutes) || renewMinutes <= 0) return 0;
  const minute = hold.per_block_msat + hold.per_block_fee_msat;
  if (!Number.isSafeInteger(minute) || minute <= 0 || !Number.isSafeInteger(hold.reserved_msat)) return 0;
  const room = Math.floor(Math.max(0, agreedMaxMsat - hold.reserved_msat) / minute);
  return Math.max(0, Math.min(renewMinutes, minutesLeftToGoOn(hold, boxMost), room));
}

/**
 * The minutes one press to go on adds (beta: no renewal agreed before Ring): the first stretch's
 * minutes again, never past the most one call may last. The press is a consent of its own for them, at the
 * hold's pinned per-minute price plus routing fee: it is not held within the most agreed before Ring.
 */
export function pressMinutes(hold: CallReservation, perAsk: number | null, boxMost: number | null = null): number {
  if (perAsk === null || !Number.isSafeInteger(perAsk) || perAsk <= 0) return 0;
  const minute = hold.per_block_msat + hold.per_block_fee_msat;
  if (!Number.isSafeInteger(minute) || minute <= 0) return 0;
  return Math.max(0, Math.min(perAsk, minutesLeftToGoOn(hold, boxMost)));
}

/**
 * How many more minutes any press could still add to this call: up to the most minutes one
 * call may last: 240, or `boxMost`, sooner, on the box this app set up (its `[calls]
 * max_renewed_call_minutes`, 60) and in the app for real bitcoin (its own 60). Any other box may stop sooner too, but does not say so
 * before it refuses, so that is said only from its refusal.
 */
export function minutesLeftToGoOn(hold: CallReservation, boxMost: number | null = null): number {
  return Math.max(0, Math.min(CALL_MAX_MINUTES, boxMost ?? CALL_MAX_MINUTES) - hold.max_call_minutes);
}

/** What one press asks the box for: its own limit per ask when known, else the first hold's minutes. */
export function pressAsk(m: Pick<MinutesView, 'boxMinutes' | 'firstMinutes'>): number | null {
  return m.boxMinutes ?? m.firstMinutes ?? null;
}

/**
 * Display only: the minute paid last is the call's last one. The node's call limit
 * is reached, or the next minute would not fit the hold. Reads only the node's
 * own figures already on the view; it pays nothing and stops nothing.
 */
export function lastPaidMinute(m: MinutesView): boolean {
  return !!m.reservation && !m.reservation.closed && lastMinuteReached(m);
}

/**
 * The minute paid last was the hold's last one, whether or not the node has
 * already closed the hold (it closes it when the call ends, which can reach the
 * app before the media end). Evidence for the end only, never the live warning.
 */
function lastMinuteReached(m: MinutesView): boolean {
  const hold = m.reservation;
  if (!hold || m.blocks <= 0) return false;
  const cap = hold.max_call_minutes;
  return (Number.isSafeInteger(cap) && cap > 0 && m.blocks >= cap) || !minuteFitsHold(hold, m.reservationMaxMsat, m.receiptsMsat);
}

/**
 * Display only: when the minutes held for this call run out (node clock, Unix ms): the end of the
 * last paid minute plus the hold's minutes not yet paid. Null without a live hold or a paid-until
 * time. It moves only with the node's figures: a renewal shows once the node reports it, and after
 * a press whose answer was lost the minutes confirmed before it count (`heldMinutes`).
 */
export function callEndsAt(m: MinutesView): number | null {
  const hold = m.reservation;
  if (!hold || hold.closed || m.paidUntilMs === null || !Number.isSafeInteger(hold.max_call_minutes)) return null;
  const minutes = m.heldMinutes != null ? Math.min(m.heldMinutes, hold.max_call_minutes) : hold.max_call_minutes;
  return m.paidUntilMs + Math.max(0, minutes - m.paidUntilBlocks) * CALL_BLOCK_MS;
}

/** From this long before the held time ends, the card, the pill and one banner say when, to the second. */
export const ENDS_SOON_MS = 120_000;

/** An end this close to the end of the paid time (app and node clocks) counts as the paid time running out. */
export const TIME_UP_SLACK_MS = 15_000;

/**
 * Display only: the call ended because its paid time was used up. The last
 * minute was paid and either the paid time had (about) run out, or paying
 * stopped because the next minute would go past the hold. The paid minutes,
 * or null for any other end (a drop while paid time remained is not one, nor
 * a hold refused for another reason, such as one above the consent).
 */
export function paidTimeUsedUp(m: MinutesView, now: number): number | null {
  if (!lastMinuteReached(m)) return null;
  // The paid-until time says the time ran out only if it covers the minute
  // paid last: a receipt can land before the status read that moves it.
  const ranOut = m.paidUntilMs !== null && m.paidUntilBlocks >= m.blocks && now >= m.paidUntilMs - TIME_UP_SLACK_MS;
  return ranOut || (m.stop?.code === 'hold_refused' && m.stop.pastHold === true) ? m.blocks : null;
}

/**
 * Refused before anything was paid, for a reason that passes by itself: their
 * node or this one is catching up, a rate breaker, a channel read that failed. Each attempt is a new operation, so nothing is paid twice.
 */
// `call_uplink_silent`: this device hands the host no call audio right now. Audio again, and the minute is paid.
const PASSING_REFUSAL = new Set(['not_ready', 'peer_not_ready', 'grant_rate_limited', 'grant_velocity', 'call_liquidity_unavailable', 'call_uplink_silent']);
/** A limit the owner set: it stays reached until the owner raises it, so trying again cannot help. */
const LIMIT_REFUSAL = new Set(['budget_exhausted', 'ceiling_exhausted', 'week_exhausted', 'box_day_used', 'box_week_used']);

/**
 * Why paying stopped. `unpaid`: the paid time ran out and the node ended the
 * call. `node_ended`: the node ended the call for another reason.
 * `payment_failed`: a block was refused (nothing paid for it).
 * `budget_limit`: the owner's budget has no room for the next block.
 * `payment_unknown`: a block's outcome is not known. `price_changed`: their
 * node asks more per minute than the owner agreed to. `hold_refused`: the
 * node holds no reservation for the call, or more than the owner agreed to.
 */
export type MinutesStopCode = 'unpaid' | 'node_ended' | 'payment_failed' | 'budget_limit' | 'payment_unknown' | 'price_changed' | 'hold_refused';
export type MinutesStop = {
  code: MinutesStopCode;
  message: string;
  /** The node's own words when they are not plain: shown only under Details. */
  detail?: string;
  /**
   * Display only, kept apart from `message` (which is worded in the language of the moment it stopped):
   * the node's own text for this stop, and whether their box refused the minute. The ended card words the
   * cause from `code` in the current language and shows `raw` only under Details.
   */
  raw?: string;
  theirBox?: boolean;
  /** The node grant or separate app limit that refused the minute, including its accounted amount. */
  limit?: Pick<ActionError, 'code' | 'message' | 'opens_at_ms'>;
  /** Display only: a `hold_refused` stop because the next minute would go past the hold (its paid time used up). */
  pastHold?: true;
};

export type MinutesView = {
  /** The per-minute price the owner agreed to before dialling (their node's advert). */
  agreedBlockMsat: number;
  /** The most the caller's node would hold, shown before dialling. */
  reservationMaxMsat: number | null;
  /**
   * The owner agreed before dialling that the call goes on past that hold: the host renews it near
   * its end, at the agreed per-minute price, and checks every renewed hold against that consent.
   * Renewals never raise `reservationMaxMsat`.
   */
  renews?: boolean;
  /** The minutes each renewal asks for (`MinutesConsent.renew_minutes`); null when none is agreed. */
  renewMinutes?: number | null;
  /** The node's reservation for this call, as last read; null until the node reports one. */
  reservation: CallReservation | null;
  /** The owner confirmed the node's hold (its exact total, at the host). No minute is paid before. */
  confirmed: boolean;
  /** The confirmation is with the host. */
  confirming: boolean;
  /**
   * The app is confirming this hold by itself: it is within the most the owner agreed to
   * at Ring, so the Ring tap already was the consent. No button is shown meanwhile.
   */
  autoConfirming?: boolean;
  /** Why the last confirmation did not go through (the hold changed, or the host could not be reached). */
  holdError: string | null;
  /** End of the last paid minute (node clock, Unix ms), as of the last status read. */
  paidUntilMs: number | null;
  /**
   * The minutes `paidUntilMs` covers: the node's next block sequence in the
   * status read it came from. A receipt advances `blocks` before the next
   * status read moves `paidUntilMs`, so the two can describe different minutes.
   */
  paidUntilBlocks: number;
  /** Minutes paid so far (the node's next block sequence). */
  blocks: number;
  /** The minutes of the first hold: the agreed time. */
  firstMinutes?: number | null;
  /**
   * The box's call limit (`max_call_minutes` in its status): the most one press may add, since
   * the box refuses a renewal of more. Null when not known (then the first hold's minutes).
   */
  boxMinutes?: number | null;
  /** The most minutes this box lets one call last in all, renewals included; null when not known. */
  boxMostMinutes?: number | null;
  /** The press to go on is with the host. */
  goingOn?: boolean;
  /**
   * How the last press to go on ended: the node renewed the hold, it did not (`goOnRefusal` says
   * why), or the answer was lost (`unknown`: neither renewed nor refused, so the end stays as agreed).
   */
  goOnAnswer?: 'gone_on' | 'refused' | 'unknown' | null;
  /** Why the last press to go on was not renewed: the host's code and words. */
  goOnRefusal?: { code: string; message: string } | null;
  /**
   * After a press whose answer was lost: the hold's minutes as confirmed before it. A hold the
   * node reports grown later was not confirmed by the owner, so the call still ends here.
   */
  heldMinutes?: number | null;
  /** Sum of block receipts (each a ceiling), for a node that keeps no reservation (an owner session). */
  receiptsMsat: number;
  /** A block payment is in flight. */
  paying: boolean;
  /**
   * The call ended while a minute was being paid, and that minute's result is not
   * known (paid and proven unpaid are both known). Nothing was ended at the host for it (their hangup closes the
   * admission by itself), so its pending result holds every paid action until checked.
   */
  lostMinute: boolean;
  /** The same, with the minute paid and not delivered: known money, and still pending at the host. */
  undeliveredMinute: boolean;
  /** The pending record the host named for that undelivered minute, when it did. */
  undeliveredPendingId: string | null;
  /** That minute's settled price (principal, no routing fee), when the host reported it: a floor, never a ceiling. */
  undeliveredPaidMsat?: number;
  stop: MinutesStop | null;
  /** The call ended and the node closed the reservation (or no longer lists the call). */
  settled: boolean;
  /** The call ended and the node was read until it settled or the wait ran out. */
  final: boolean;
};

export type CallMinutes = {
  view: () => MinutesView;
  /** Read the reservation the node made with the offer (while ringing), checked by the host. */
  refresh: () => Promise<void>;
  /** The owner confirms the node's hold as shown; then minutes may be paid. */
  confirm: () => Promise<void>;
  /** Their answer arrived: pay block 0 now and keep paying while the call runs. */
  start: () => void;
  /** The call ended: stop paying; read the node until it closes the reservation. */
  finish: () => void;
  /** Stop everything (no further reads). */
  dispose: () => void;
  /** The owner's press to go on for the agreed time again (`MinutesDeps.goOn`). */
  goOn: () => Promise<void>;
};

export const STOP_MESSAGE: Record<MinutesStopCode, () => string> = {
  unpaid: () => tr('caMinutesUnpaid'),
  node_ended: () => tr('caMinutesNodeEnded'),
  payment_failed: () => tr('caMinutesPaymentFailed'),
  budget_limit: () => tr('caMinutesBudgetLimit'),
  payment_unknown: () => tr('caMinutesPaymentUnknown'),
  price_changed: () => tr('caMinutesPriceChanged'),
  hold_refused: () => tr('caMinutesHoldRefused'),
};

/**
 * The callee's box refused the minute (for example its approval ran out, so it
 * no longer takes this call's media). The node says so in protocol words.
 */
export function theirBoxRefused(error: Pick<ActionError, 'message'> & { reason?: string | null }): boolean {
  return error.reason === 'call_block_unpayable' || /callee refused the call block invoice/i.test(error.message);
}

export function createCallMinutes(opts: {
  peer: string;
  callId: string;
  agreedBlockMsat: number;
  reservationMaxMsat: number | null;
  /** The call may go on past its first hold, this many minutes per renewal (see `MinutesView.renews`). */
  renewMinutes?: number | null;
  /** The box's call limit now (see `MinutesView.boxMinutes`), read when a status comes in. */
  boxMinutes?: () => number | null;
  /** The most minutes this box lets one call last in all (see `MinutesView.boxMostMinutes`). */
  boxMostMinutes?: () => number | null;
  /** Outgoing: pay the blocks. Incoming: only watch the node end the call (the caller pays). */
  pays: boolean;
  deps: MinutesDeps;
  now: () => number;
  onChange: (view: MinutesView) => void;
  /** Paying stopped while the call was running: the call must end now. */
  onStop: (stop: MinutesStop) => void;
  /** The call this session pays for is still going on (checked right before every payment). */
  canPay?: () => boolean;
  /**
   * One action is enough: the owner's own Ring tap showed the most this call may hold, so a
   * hold within it is confirmed without a second tap. Only the call the owner's tap placed
   * sets this; any other session keeps the confirm button. A hold above the agreed most, a
   * higher minute price, or a failed confirmation always asks.
   */
  confirmWithinAgreed?: boolean;
}): CallMinutes {
  const { peer, callId, deps, now } = opts;
  const whole = (n: number | null | undefined): number | null => (n != null && Number.isSafeInteger(n) && n > 0 ? n : null);
  const boxLimit = () => whole(opts.boxMinutes?.());
  // The host's own word with each read of the call is what it renews to; the overview's figure may be missing or older.
  let hostMost: number | null = null;
  const boxMost = () => { const known = [hostMost, whole(opts.boxMostMinutes?.())].filter((n): n is number => n !== null); return known.length ? Math.min(...known) : null; };
  let view: MinutesView = {
    agreedBlockMsat: opts.agreedBlockMsat, reservationMaxMsat: opts.reservationMaxMsat, renews: (opts.renewMinutes ?? 0) > 0, renewMinutes: (opts.renewMinutes ?? 0) > 0 ? opts.renewMinutes! : null,
    boxMinutes: boxLimit(), boxMostMinutes: boxMost(),
    reservation: null, confirmed: false, confirming: false, autoConfirming: false, holdError: null,
    paidUntilMs: null, paidUntilBlocks: 0, blocks: 0, receiptsMsat: 0, paying: false, lostMinute: false, undeliveredMinute: false, undeliveredPendingId: null, stop: null, settled: false, final: false,
  };
  /** Paying blocks (between answer and end). */
  let running = false;
  /** Reading the node after the call ended. */
  let settling = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let passingAttempts = 0;
  let settleUntil = 0;
  let inFlight = false;
  /** A status read of `tick` is in progress: a second tick would pay the same block twice. */
  let reading = false;
  let stopped = false;
  let endedSeen = false;

  const emit = (patch: Partial<MinutesView>) => {
    view = { ...view, ...patch };
    if (!disposed) opts.onChange(view);
  };
  const schedule = (ms: number, run: () => void) => {
    clearTimeout(timer);
    timer = setTimeout(() => { timer = undefined; run(); }, Math.max(0, ms));
  };
  /** The node's clock: has the paid time (plus grace) run out? */
  const lapsed = () => view.paidUntilMs !== null && now() > view.paidUntilMs + BLOCK_GRACE_MS;
  // The node's latest view replaces the last one: a reservation it no longer reports is not shown as still held.
  const apply = (status: CallStatus) => {
    hostMost = whole(status.host_most_minutes) ?? hostMost;
    emit({
      ...(view.firstMinutes == null && status.reservation ? { firstMinutes: status.reservation.max_call_minutes } : {}),
      reservation: status.reservation ?? null,
      paidUntilMs: status.paid_until_ms ?? view.paidUntilMs,
      paidUntilBlocks: status.paid_until_ms != null ? status.next_block_seq : view.paidUntilBlocks,
      blocks: Math.max(view.blocks, status.next_block_seq),
      boxMinutes: boxLimit(), boxMostMinutes: boxMost(),
    });
    takeHostRaise(status);
    confirmWithinAgreed();
  };
  /**
   * The host raised this call's most by a pressed stretch the box applied, and confirmed that
   * hold: also after a press whose answer was lost, once a later read found exactly the asked
   * hold. The page follows the host: the call goes on, and the card says so.
   */
  const takeHostRaise = (status: CallStatus) => {
    const most = status.host_most_msat;
    const hold = status.reservation;
    if (typeof most !== 'number' || !Number.isSafeInteger(most) || view.reservationMaxMsat === null || most <= view.reservationMaxMsat) return;
    if (!hold || hold.closed || status.host_confirmed_msat !== hold.reserved_msat) return;
    emit({
      reservationMaxMsat: most,
      ...(view.goOnAnswer === 'unknown' ? { goOnAnswer: 'gone_on' as const, goOnRefusal: null, heldMinutes: null } : {}),
    });
  };
  /**
   * What the app has confirmed by itself for this call, in total. It never passes the most
   * agreed at Ring, however the node's holds change; and after one confirmation of its own
   * that did not go through, the app confirms nothing more for this call.
   */
  let autoConfirmedMsat = 0;
  let autoOff = false;
  const confirmWithinAgreed = () => {
    if (!opts.confirmWithinAgreed || !opts.pays || disposed || settling || stopped) return;
    const hold = view.reservation;
    if (!hold || hold.closed || view.confirmed || view.confirming) return;
    const most = view.reservationMaxMsat;
    // Above what Ring showed, or a dearer minute: never without the owner.
    if (most === null || !Number.isSafeInteger(hold.reserved_msat) || hold.reserved_msat > most) return;
    if (hold.per_block_msat > view.agreedBlockMsat) return;
    if (autoOff) return;
    const sum = autoConfirmedMsat + hold.reserved_msat;
    if (!Number.isSafeInteger(sum) || sum > most) return;
    const total = hold.reserved_msat;
    // Off until this one is known to have gone through: a failure, or a call that ended meanwhile, leaves it off.
    autoOff = true;
    emit({ autoConfirming: true });
    void confirm().finally(() => {
      if (view.confirmed && view.reservation?.reserved_msat === total) { autoConfirmedMsat = sum; autoOff = false; }
      if (!disposed && view.autoConfirming) emit({ autoConfirming: false });
    });
  };
  /**
   * Paying may go on. Publishing a view runs the call's own checks, which can
   * end the call there and then (`finish` or `dispose`): every step after an
   * `emit` or an `await` asks again before it pays or schedules anything.
   */
  const payable = () => running && !disposed && !settling && !stopped && (opts.canPay?.() ?? true);
  const read = async (): Promise<Outcome<CallStatus | null>> => {
    try { return await deps.status(peer, callId); } catch (error) { return { ok: false, error: asActionError(error) }; }
  };

  /** Stops while ringing (the hold was refused) or while paying; never after the call ended. */
  const stopWith = (code: MinutesStopCode, detail: string | null = null, limit?: Pick<ActionError, 'code' | 'message' | 'opens_at_ms'>, refusal?: ActionError, pastHold = false) => {
    if (stopped || disposed || settling) return;
    stopped = true;
    running = false;
    clearTimeout(timer);
    timer = undefined;
    // Their box stopping the call is said in plain words; its protocol text stays under Details.
    const stop: MinutesStop = code === 'payment_failed' && detail && refusal && theirBoxRefused(refusal)
      ? { code, message: tr('caMinutesTheirBoxStopped'), detail, raw: detail, theirBox: true }
      : { code, message: detail ? `${STOP_MESSAGE[code]()} ${detail}` : STOP_MESSAGE[code](), ...(detail ? { raw: detail } : {}) };
    if (limit) stop.limit = { code: limit.code, message: limit.message, ...(limit.opens_at_ms ? { opens_at_ms: limit.opens_at_ms } : {}) };
    if (code === 'hold_refused' && pastHold) stop.pastHold = true;
    emit({ stop });
    opts.onStop(stop);
  };

  const tick = async () => {
    if (!running || inFlight || reading) return;
    reading = true;
    const r = await read();
    reading = false;
    if (!running) return;
    // A failed read is not evidence of anything: read again shortly. The node's grace ends the call if paying is impossible.
    if (!r.ok) { schedule(RETRY_MS, () => void tick()); return; }
    const status = r.value;
    if (status) apply(status);
    // Publishing the status may have ended the call (a stop deadline that passed while the app was suspended).
    if (!running) return;
    if (!status || status.state === 'ended') {
      // Their hangup may be on its way: give it a moment to name the end first.
      if (!endedSeen && !lapsed()) { endedSeen = true; schedule(ENDED_CONFIRM_MS, () => void tick()); return; }
      stopWith(lapsed() ? 'unpaid' : 'node_ended');
      return;
    }
    endedSeen = false;
    if (!opts.pays) { schedule(STATUS_POLL_MS, () => void tick()); return; }
    const hold = status.reservation;
    if (hold && hold.per_block_msat > view.agreedBlockMsat) { stopWith('price_changed'); return; }
    const due = status.next_block_due_ms;
    // No block due (the node's duration cap): keep the running cost fresh until the call ends.
    if (due === null) { schedule(STATUS_POLL_MS, () => void tick()); return; }
    // The host pays no minute before the owner confirmed the node's hold; confirm() ticks again.
    if (!view.confirmed) { schedule(STATUS_POLL_MS, () => void tick()); return; }
    // Block 0 is payable from the answer on; a renewal waits a little past its due time (clock skew).
    const wait = due + (status.next_block_seq > 0 ? DUE_MARGIN_MS : 0) - now();
    if (wait > 0) { schedule(Math.min(wait, STATUS_POLL_MS), () => void tick()); return; }
    if (!payable()) return;
    // A renewed hold may pass the first one, never the most agreed before Ring (renewals included).
    if (hold && !minuteFitsHold(hold, view.reservationMaxMsat, view.receiptsMsat)) { stopWith('hold_refused', tr('caMinutesPastHold'), undefined, undefined, true); return; }
    await payBlock(status.next_block_seq);
  };

  const payBlock = async (seq: number) => {
    inFlight = true;
    emit({ paying: true });
    // The view just published can end the call: no block is paid for a call that ended.
    if (!payable()) {
      inFlight = false;
      emit({ paying: false });
      return;
    }
    let r: Outcome<CallReceipt>;
    try { r = await deps.pay(peer, callId, seq); } catch (error) { r = { ok: false, error: asActionError(error) }; }
    inFlight = false;
    // A receipt is counted even if the call ended meanwhile: it was paid.
    emit({ paying: false, ...(r.ok ? { receiptsMsat: view.receiptsMsat + r.value.total_msat, blocks: Math.max(view.blocks, seq + 1) }
      : running || sendFacts(r.error.code).fenceCleared ? {}
      : sendFacts(r.error.code).paymentKnown ? {
        undeliveredMinute: true, undeliveredPendingId: r.error.pending_id ?? null,
        ...(Number.isSafeInteger(r.error.undelivered?.paid_msat) && r.error.undelivered!.paid_msat > 0 ? { undeliveredPaidMsat: r.error.undelivered!.paid_msat } : {}),
      } : { lostMinute: true }) });
    if (!running) return;
    if (r.ok) { attempts = 0; passingAttempts = 0; void tick(); return; }
    const code = r.error.code;
    if (code === 'call_price_changed' || code === 'price_cap_exceeded' || code === 'price_changed') { stopWith('price_changed'); return; }
    // No reservation, or one above the consent: the host hung up and pays none of it.
    if (HOLD_REFUSED.has(code)) { stopWith('hold_refused', r.error.message, undefined, undefined, code === PAST_HOLD); return; }
    // The host has no confirmation of this hold (it changed): show it again, pay nothing until confirmed.
    if (code === 'call_hold_unconfirmed' || code === 'call_hold_changed') {
      emit({ confirmed: false });
      if (running) schedule(STATUS_POLL_MS, () => void tick());
      return;
    }
    // The node no longer runs the call: read it once more, so their hangup (or the lapse) names the end.
    if (code === 'call_not_live') {
      if (++attempts < MAX_ATTEMPTS) { schedule(0, () => void tick()); return; }
      stopWith(lapsed() ? 'unpaid' : 'node_ended');
      return;
    }
    // The node's time limit for this call: refused before this minute was paid, and no later minute can be.
    if (code === 'call_duration_cap') { stopWith('node_ended', r.error.message); return; }
    if (LIMIT_REFUSAL.has(code)) { stopWith('budget_limit', null, r.error); return; }
    if (PASSING_REFUSAL.has(code)) {
      if (++passingAttempts < PASSING_MAX_ATTEMPTS && !lapsed()) { schedule(RETRY_MS, () => void tick()); return; }
      stopWith('payment_failed', r.error.message);
      return;
    }
    if (provenUnpaid(code)) {
      // Not dispatched (for example the node's clock says it is not due yet): nothing was paid, try again a few times.
      const retryable = code === 'not_dispatched' || code === 'call_block_not_due';
      attempts++;
      if (retryable && attempts < MAX_ATTEMPTS && !lapsed()) { schedule(RETRY_MS, () => void tick()); return; }
      stopWith('payment_failed', r.error.message, code === 'grant_exhausted' ? r.error : undefined, r.error);
      return;
    }
    // Paid or not is unknown: never pay again on top of it.
    stopWith('payment_unknown', r.error.message);
  };

  const settle = async () => {
    if (!settling || disposed) return;
    const r = await read();
    if (!settling || disposed) return;
    if (r.ok) {
      const status = r.value;
      // The node no longer lists the call: its last reservation snapshot is retired, never shown as still held.
      if (!status) { settling = false; emit({ reservation: null, settled: true, final: true }); return; }
      apply(status);
      if (!status.reservation || status.reservation.closed) { settling = false; emit({ settled: true, final: true }); return; }
    }
    if (now() >= settleUntil) { settling = false; emit({ final: true }); return; }
    schedule(SETTLE_POLL_MS, () => void settle());
  };

  /** The host's check of the node's hold. A refused hold stops the call now; a failed read is tried again. */
  const checkHold = async (attempt: number): Promise<void> => {
    if (disposed || settling || stopped || !opts.pays) return;
    let r: Outcome<CallStatus>;
    try { r = await deps.hold(peer, callId, null); } catch (error) { r = { ok: false, error: asActionError(error) }; }
    if (disposed || settling || stopped) return;
    if (r.ok) { apply(r.value); return; }
    if (HOLD_REFUSED.has(r.error.code)) { stopWith('hold_refused', r.error.message, undefined, undefined, r.error.code === PAST_HOLD); return; }
    if (attempt + 1 < MAX_ATTEMPTS && !running) await new Promise((resolve) => setTimeout(resolve, RETRY_MS)).then(() => checkHold(attempt + 1));
  };

  const confirm = async (): Promise<void> => {
    const hold = view.reservation;
    if (disposed || settling || stopped || !opts.pays || !hold || view.confirmed || view.confirming) return;
    emit({ confirming: true, holdError: null });
    let r: Outcome<CallStatus>;
    try { r = await deps.hold(peer, callId, hold.reserved_msat); } catch (error) { r = { ok: false, error: asActionError(error) }; }
    if (disposed || settling || stopped) return;
    if (r.ok) {
      apply(r.value);
      emit({ confirming: false, confirmed: true });
      if (running) { clearTimeout(timer); timer = undefined; void tick(); }
      return;
    }
    emit({ confirming: false, holdError: r.error.message });
    if (HOLD_REFUSED.has(r.error.code)) stopWith('hold_refused', r.error.message, undefined, undefined, r.error.code === PAST_HOLD);
    else if (r.error.code === 'call_hold_changed') void checkHold(0);
  };

  const goOn = async (): Promise<void> => {
    // Taken before the wait: the status poll may replace the reservation meanwhile.
    const hold = view.reservation;
    // Exactly what the button shows: what the box can add now, never a fixed figure.
    const minutes = hold ? pressMinutes(hold, pressAsk(view), view.boxMostMinutes) : 0;
    if (!deps.goOn || !payable() || !view.confirmed || view.goingOn || !hold || minutes <= 0) return;
    const heldBefore = hold.max_call_minutes;
    const stretchMsat = minutes * (hold.per_block_msat + hold.per_block_fee_msat);
    const mostBefore = view.reservationMaxMsat;
    emit({ goingOn: true, goOnAnswer: null });
    let r: Outcome<boolean>;
    try { r = await deps.goOn(peer, callId, minutes); } catch (error) { r = { ok: false, error: asActionError(error) }; }
    if (disposed) return;
    // A read while the press was out may already have taken the host's raise (`takeHostRaise`): the
    // host confirmed the box's renewed hold, so the press went through, whatever its own answer says
    // later. A raise once taken is never undone, and never taken twice.
    const raised = mostBefore !== null && view.reservationMaxMsat !== null && view.reservationMaxMsat > mostBefore;
    const renewed = (r.ok && r.value) || raised;
    // Lost, or a yes whose longer hold the box does not show yet: either way the end stays as agreed until a read shows it.
    const lost = !renewed && !r.ok && (r.error.code === 'call_go_on_unknown' || r.error.code === 'call_go_on_pending');
    emit({
      goingOn: false,
      goOnAnswer: renewed ? 'gone_on' : lost ? 'unknown' : 'refused',
      goOnRefusal: renewed || r.ok ? null : { code: r.error.code, message: r.error.message },
      ...(lost && view.heldMinutes == null ? { heldMinutes: heldBefore } : {}),
      ...(renewed ? { heldMinutes: null } : {}),
      // The press was its own consent for this stretch: the most this call may hold grows by exactly it, once.
      ...(renewed && !raised && mostBefore !== null ? { reservationMaxMsat: mostBefore + stretchMsat } : {}),
    });
    // The renewed hold is read at once: its next minute is due as before.
    if (renewed && running && !inFlight && !reading) { clearTimeout(timer); timer = undefined; void tick(); }
  };

  return {
    view: () => view,
    refresh: () => checkHold(0),
    confirm,
    goOn,
    start: () => {
      if (running || disposed || settling || stopped) return;
      running = true;
      attempts = 0;
      passingAttempts = 0;
      void tick();
    },
    finish: () => {
      if (disposed || settling || view.final) return;
      running = false;
      clearTimeout(timer);
      timer = undefined;
      settling = true;
      settleUntil = now() + SETTLE_MAX_MS;
      // Let an in-flight block settle first; then read until the node closes the reservation.
      schedule(inFlight ? SETTLE_POLL_MS : 0, () => void settle());
    },
    dispose: () => {
      disposed = true;
      running = false;
      settling = false;
      clearTimeout(timer);
      timer = undefined;
    },
  };
}

/**
 * The node admits call audio (the media socket) only once the call is live
 * and its first minute is paid. Resolves true when the node reports that,
 * false when the call ended or the initial window ran out unpaid.
 */
export async function waitUntilPaid(
  status: MinutesDeps['status'], peer: string, callId: string, now: () => number,
  closed: () => boolean = () => false, timeoutMs = PAID_WAIT_MS,
): Promise<boolean> {
  const until = now() + timeoutMs;
  for (;;) {
    if (closed()) return false;
    let r: Outcome<CallStatus | null>;
    try { r = await status(peer, callId); } catch (error) { r = { ok: false, error: asActionError(error) }; }
    if (r.ok && r.value) {
      if (r.value.state === 'ended') return false;
      if (r.value.state === 'live' && r.value.paid_until_ms !== null) return true;
    }
    if (closed() || now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, PAID_POLL_MS));
  }
}
