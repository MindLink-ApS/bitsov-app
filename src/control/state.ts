import { cleanSelfName, shownSelfName } from './selfName';
import { hostText, markJoined, RECIPIENT_OFFLINE } from './hostCopy';
import { offlineLine, recipientOffline, type Reach } from './offlineWords';
import { t as tr } from '../i18n';
import { betaSpendLimitsEnabled, type BetaSpendLimitsEnv } from './betaSpendLimits';
import { t, possessive } from '../i18n';
import { isChainUnavailable, MONEY_NOT_READY } from './readiness';
import { clock, day, feeCeiling } from './format';
import { PAY_REFUSAL_REASONS } from './payOnce';
// Control-center state as pure functions over plain data, so the rules are
// testable without a window: which track a live message belongs to, how history
// and live traffic merge, what a send would cost and on what basis, and how
// fresh the node's figures are.

import { ago, estimatedSats, exactAmount, sats, satUnit, shortId } from './format';
import { contactRevision, petnameOf, petnameShownOf } from './petnames';
import { isStarterHub } from './starterHub';
import type {
  ActionError,
  AdmissionPrice,
  Undelivered,
  BudgetView,
  Artifact,
  Delivery,
  LinkState,
  LiveEvent,
  Message,
  NodeGrantSummary,
  NodeOverview,
  Peer,
  PriceQuote,
  RoomQuote,
  FileReceipt,
  SendReceipt,
  SpendView,
  TrackRef,
} from './types';

export type Threads = Record<string, Message[]>;
export type Unread = Record<string, number>;

export const trackKey = (t: TrackRef): string =>
  t.kind === 'peer' || t.kind === 'room' || t.kind === 'bound' || t.kind === 'assistant' ? `${t.kind}:${t.id.toLowerCase()}` : t.kind;

/**
 * Display name for a contact: the owner's local petname; else the contact's own name, always
 * quoted and marked "named by themselves" so it travels marked everywhere it appears alone
 * (lists, headers, call cards, notifications; D7, 15 Dec); else a plain "New contact".
 * A self-chosen name that could pass for one the owner uses is hidden ({@link shownSelfName}).
 * Never the node id (that stays under the contact's Technical details).
 */
export const peerName = (peer: Peer | undefined, id: string): string => peerKnownName(peer, id) ?? t('contactNew');

/** As {@link peerName}, but null for a contact with no name at all, so a list can count them instead. */
export const peerKnownName = (peer: Peer | undefined, id: string): string | null => {
  contactRevision();
  const own = petnameShownOf(id);
  if (own) return own;
  // The starter hub, known by its configured id: named in the owner's language, never by its label.
  if (isStarterHub(id)) return t('contactStarterHub');
  const self = shownSelfName(id, peer ? peer.label : undefined);
  return self ? t('contactSelfNamed', self) : null;
};

/**
 * The name a sentence about money uses for a contact: the owner's own name for them, else a
 * plain "New contact". Never the contact's self-chosen name: it is the other side's text, and
 * it must not be able to put words into a sentence that says what was paid or sent.
 */
export const peerPlainName = (id: string): string => {
  contactRevision();
  return petnameShownOf(id) || t('contactNew');
};

/**
 * The name the row's round avatar takes its letters from: as {@link peerName}, but the contact's
 * own name without the quotes and the mark, which would otherwise become the letters.
 */
export const peerAvatarName = (peer: Peer | undefined, id: string): string => {
  contactRevision();
  return petnameOf(id) || shownSelfName(id, peer ? peer.label : undefined) || t('contactNew');
};

/**
 * Display name for someone who is not a contact (a paid knock, an introduction): the owner's
 * own name for them if they gave one, else a plain "Someone new". Never the node id, which
 * stays under Details, and never a name they claim.
 */
export const strangerName = (id: string): string => {
  contactRevision();
  return petnameShownOf(id) ?? t('strangerSomeoneNew');
};

/** Remote-supplied name (peer label / profile card), cleaned. Suggestion only, never truth. */
export const claimedName = (peer: Peer | undefined): string | null => cleanSelfName(peer?.label);

/** History + live, deduplicated by id, oldest first. */
export function mergeMessages(existing: Message[], incoming: Message[]): Message[] {
  const byId = new Map<string, Message>();
  for (const m of existing) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
}

/** Porch protocol payloads belong to the page reader, never to a conversation. */
export const isPorchKind = (kind: number): boolean => kind === 500 || kind === 501 || kind === 510;

/** The track a live message belongs to. Broadcasts and Porch traffic have no chat track. */
export function trackOf(message: Message, roomId: string | null, ownId: string): TrackRef | null {
  if (isPorchKind(message.kind)) return null;
  if (roomId) return { kind: 'room', id: roomId.toLowerCase() };
  if (message.recipient === 'broadcast') return null;
  const own = ownId.toLowerCase();
  const counterpart = message.sender.toLowerCase() === own ? message.recipient : message.sender;
  return { kind: 'peer', id: counterpart.toLowerCase() };
}

export const isOutgoing = (m: Message, ownId: string) => m.sender.toLowerCase() === ownId.toLowerCase();

/**
 * Fold one live event into the threads. A message for a track that is not open
 * bumps its unread count; the open track stays at zero.
 */
export function applyLive(
  threads: Threads,
  unread: Unread,
  openKey: string | null,
  event: LiveEvent,
  ownId: string,
): { threads: Threads; unread: Unread; key: string | null } {
  if (event.type !== 'message') return { threads, unread, key: null };
  const track = trackOf(event.message, event.room_id, ownId);
  if (!track) return { threads, unread, key: null };
  const key = trackKey(track);
  const before = threads[key] ?? [];
  const after = mergeMessages(before, [event.message]);
  const isNew = after.length > before.length;
  const bump = isNew && key !== openKey && !isOutgoing(event.message, ownId);
  return {
    threads: { ...threads, [key]: after },
    unread: bump ? { ...unread, [key]: (unread[key] ?? 0) + 1 } : unread,
    key,
  };
}

export type Cost = {
  msat: number;
  /** Plain-language source of the figure, shown under it. */
  basis: string;
  /** True when the figure is not the recipient's own advertised price. */
  estimate: boolean;
};

/** The node floors every message payment at one sat. */
export const MIN_PAYMENT_MSAT = 1000;

/** First contact pays the recipient's admission price, which the node caps here. */
export const ADMISSION_MAX_MSAT = 100_000;

/**
 * The parts of a peer message ceiling, for display only. Returned only when the
 * peer's own fresh price plus the routing allowance is exactly the ceiling the
 * composer shows; any other case (estimate, stale table, door or readmission
 * price, rooms) has no breakdown, so nothing is shown rather than a guess.
 */
export function priceBreakdown(
  quote: PriceQuote | null,
  ceilingMsat: number | null,
): { priceMsat: number; routingMsat: number; ceilingMsat: number } | null {
  if (!quote || ceilingMsat === null || quote.peer_msat === null || quote.peer_stale) return null;
  const routing = quote.max_routing_fee_msat;
  if (!Number.isSafeInteger(quote.peer_msat) || quote.peer_msat < 0) return null;
  if (routing === undefined || !Number.isSafeInteger(routing) || routing < 0) return null;
  const price = Math.max(quote.peer_msat, MIN_PAYMENT_MSAT);
  if (price + routing !== ceilingMsat) return null;
  return { priceMsat: price, routingMsat: routing, ceilingMsat };
}

/**
 * What one text message on this track costs before it is sent. The recipient
 * sets the price; when the node has not cached the peer's table the figure is
 * this node's own price, labelled as an estimate — never passed off as theirs.
 * A room costs the sum of each member's own price, from `room_quote`.
 */
export function costToSend(
  track: TrackRef,
  quote: PriceQuote | null,
  opts: { name?: string; room?: RoomQuote | null; nowMs?: number } = {},
): Cost | null {
  if (track.kind === 'peer') {
    if (!quote) return null;
    if (quote.peer_msat !== null && !quote.peer_stale) {
      const age = quote.peer_age_secs ?? 0;
      const when = ago((opts.nowMs ?? Date.now()) - age * 1000, opts.nowMs ?? Date.now());
      return {
        msat: Math.max(quote.peer_msat, MIN_PAYMENT_MSAT) + (quote.max_routing_fee_msat ?? 0),
        basis: opts.name === undefined
          ? t('extraTheirPriceUpdated', when, feeCeiling(quote.max_routing_fee_msat ?? 0))
          : t('extraPriceUpdated', possessive(opts.name), when, feeCeiling(quote.max_routing_fee_msat ?? 0)),
        estimate: quote.peer_stale,
      };
    }
    return {
      msat: Math.max(quote.own_msat, MIN_PAYMENT_MSAT) + (quote.max_routing_fee_msat ?? 0),
      basis: (quote.peer_stale ? t('extraEstimateFromYourOwnPriceThePeerTable') : t('extraEstimateFromYourOwnPriceHasNotShared', opts.name ?? t('extraThisPeer'))) + `; ${feeCeiling(quote.max_routing_fee_msat ?? 0)}`,
      estimate: true,
    };
  }
  if (track.kind === 'room') {
    const room = opts.room;
    if (!room) return null;
    const n = room.members.length;
    const own = room.members.filter((m) => !m.advertised).length;
    return {
      msat: room.total_msat,
      basis:
        t('extraEachPaidTheirOwnPrice', n, n === 1 ? t('member') : t('members')) +
        (own > 0 ? t('extraEstimatedFromYours', own) : '') + t('extraAcrossAllMembers', feeCeiling(room.max_routing_fee_msat ?? 0)),
      estimate: room.estimate,
    };
  }
  return null;
}

/** Only typed peer refusals (or the host's canonical quote error) get this copy. */
export function peerNotReadyMessage(error: unknown, name: string): string | null {
  let reason: unknown;
  if (error && typeof error === 'object' && 'code' in error && error.code === 'peer_not_ready') {
    reason = 'reason' in error ? error.reason : undefined;
  } else if (typeof error === 'string' && error.startsWith('peer_not_ready:')) {
    reason = error.slice('peer_not_ready:'.length);
  }
  return reason === 'chain_unavailable' ? t('extraTheirBoxCannotReachBitcoin', possessive(name))
    : reason === 'not_synced' ? t('extraTheirBoxIsCatchingUp', possessive(name)) : null;
}

/**
 * A failed price read in plain words, in the app's language: the chain, the
 * peer's readiness or an offline recipient. Null for anything else, so the
 * caller says its own generic line; host text never reaches the composer.
 */
export function quoteProblemMessage(error: unknown, name: string, now: Reach = { connected: false, reached: true }): string | null {
  if (isChainUnavailable(error)) return tr('chainUnavailable');
  if (recipientOffline(error)) return offlineLine('price', now, name);
  return peerNotReadyMessage(error, name);
}

/** Any rejection from the host, as an action error. */
export function asActionError(e: unknown): ActionError {
  if (e === 'not_ready:chain_unavailable') return { code: 'not_ready', reason: 'chain_unavailable', message: tr('chainUnavailable') };
  if (e === MONEY_NOT_READY) return { code: 'not_ready', message: MONEY_NOT_READY };
  if (e && typeof e === 'object' && 'code' in e && 'message' in e) {
    const { code, message, undelivered, admission, pending_id, reason, remaining_msat, required_msat, operation_id, opens_at_ms } = e as ActionError;
    // Host refusals with their own plain words, in the app's language.
    const out: ActionError = { code, message: isChainUnavailable(e) ? tr('chainUnavailable') : code === 'not_ready' ? MONEY_NOT_READY
      : code === 'grant_messaging' ? tr('caGrantMessagingPayment')
      : code === 'call_price_unknown' ? tr('caCallPriceUnreadNothingPaid')
      : code === 'call_hangup_unpayable' ? tr('caCallHangupUnpayable')
      : code === 'call_hangup_above_message_max' ? tr('caCallHangupAboveMessageMax')
      : code === 'call_unsupported' ? tr('caTheirNodeDoesNotTakeCallsYetNothingWas') : hostText(String(message)) };
    if (code === 'not_dispatched' && message === RECIPIENT_OFFLINE) out.recipient_offline = true;
    if (typeof pending_id === 'string' && pending_id) out.pending_id = pending_id;
    if (typeof operation_id === 'string' && operation_id) out.operation_id = operation_id;
    // Owner approval refusals: only the node's known reasons, and an amount that is one.
    if (isChainUnavailable(e) || (typeof reason === 'string' && APPROVAL_OFF_REASONS.has(reason))) out.reason = reason;
    // A one-approval refusal: the box's own reason, and for an earlier open payment
    // from when it can end as unknown (the box's clock); the operation is kept above.
    if (code === 'pay_refused' && typeof reason === 'string' && PAY_REFUSALS.has(reason)) {
      out.reason = reason;
      if (reason === 'payment_unresolved' && msat(opens_at_ms) && opens_at_ms > 0) out.opens_at_ms = opens_at_ms;
    }
    if (msat(remaining_msat)) out.remaining_msat = remaining_msat;
    if (msat(required_msat)) out.required_msat = required_msat;
    // The rolling week: when it has room again, in the person's words, when the host knows.
    if (code === 'week_exhausted' && msat(opens_at_ms) && opens_at_ms > 0) {
      out.opens_at_ms = opens_at_ms;
      // Joined from the host's line and the app's own: judged as that line was (`markJoined`).
      out.message = markJoined(out.message, `${out.message} ${tr('budgetWeekOpensAt', day(opens_at_ms), clock(opens_at_ms))}`);
    }
    if (undelivered && msat(undelivered.paid_msat)) {
      out.undelivered = {
        paid_msat: undelivered.paid_msat,
        retry: undelivered.retry === true,
        ...(msat(undelivered.message_due_msat) ? { message_due_msat: undelivered.message_due_msat } : {}),
      };
    }
    if (admission && msat(admission.admission_msat) && msat(admission.message_msat) && msat(admission.total_msat)
      && msat(admission.max_routing_fee_msat ?? 0)
      && admission.total_msat === admission.admission_msat + admission.message_msat + (admission.max_routing_fee_msat ?? 0)) {
      out.admission = {
        admission_msat: admission.admission_msat,
        message_msat: admission.message_msat,
        max_routing_fee_msat: admission.max_routing_fee_msat ?? 0,
        total_msat: admission.total_msat,
        quoted: admission.quoted === true,
        ...(admission.total_only === true ? { total_only: true } : {}),
      };
    }
    return out;
  }
  return { code: 'node', message: hostText(typeof e === 'string' ? e : String((e as Error)?.message ?? e)) };
}

const msat = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
const PAY_REFUSALS: ReadonlySet<string> = new Set(PAY_REFUSAL_REASONS);
const APPROVAL_OFF_REASONS = new Set(['seed_not_encrypted', 'seed_password_not_typed', 'owner_key_unavailable']);

/**
 * Paid, not delivered (node 502 `payment_settled_send_incomplete`). Never "not
 * sent", never "send again": a second send could pay twice.
 */
export function undeliveredCopy(u: Undelivered): { title: string; body: string; detail: string; messageDue?: string } {
  const paid = `${sats(u.paid_msat, 'up')} ${satUnit(u.paid_msat, 'up')}`;
  const due = u.message_due_msat;
  return {
    title: t('undeliveredTitle', paid),
    body: t(u.retry ? 'undeliveredRetryBody' : 'undeliveredStopBody'),
    detail: t(u.retry ? 'undeliveredRetryDetail' : 'undeliveredStopDetail'),
    ...(u.retry && due !== undefined && due > 0
      ? { messageDue: t('undeliveredMessageDue', `${sats(due, 'up')} ${satUnit(due, 'up')}`) }
      : {}),
  };
}

/** The approval a paid, undelivered message needs once Deliver again paid nothing new. Nothing is paid until the owner approves. */
export function admissionCopy(a: AdmissionPrice): { body: string; detail: string; action: string } {
  const s = (m: number) => `${sats(m, 'up')} ${satUnit(m, 'up')}`;
  // Estimated copy already puts "about" / "cirka" before the figure, so avoid repeating it on rounded amounts.
  const est = (m: number) => `${estimatedSats(m, true, 'up').replace(/^≈ /, '')} ${satUnit(m, 'up')}`;
  // Details keep exact amounts so the parts visibly add up to the total.
  const x = (m: number) => exactAmount(m);
  if (a.total_only) {
    return {
      body: t('messageDueTotalBody', s(a.total_msat)),
      detail: t('messageDueTotalDetail', x(a.total_msat)),
      action: t('messageDueAction', s(a.total_msat)),
    };
  }
  const fee = a.max_routing_fee_msat ?? 0;
  if (a.admission_msat === 0) {
    return {
      body: fee > 0 ? t('messageDueBody', s(a.message_msat), s(fee)) : t('messageDueBodyNoFee', s(a.message_msat)),
      detail: t('messageDueDetail', x(a.message_msat), x(fee), x(a.total_msat)),
      action: t('messageDueAction', s(a.total_msat)),
    };
  }
  const principal = a.admission_msat + a.message_msat;
  return {
    body: a.quoted
      ? (fee > 0 ? t('admissionQuotedBody', s(principal), s(fee)) : t('admissionQuotedBodyNoFee', s(principal)))
      : (fee > 0 ? t('admissionEstimatedBody', est(principal), s(fee)) : t('admissionEstimatedBodyNoFee', est(principal))),
    detail: a.quoted
      ? t('admissionQuotedDetail', x(a.admission_msat), x(a.message_msat), x(fee), x(a.total_msat))
      : t('admissionEstimatedDetail', x(a.message_msat), x(a.admission_msat), x(fee), x(a.total_msat)),
    action: t('admissionAction', s(a.total_msat)),
  };
}

/** Errors that mean "the owner must approve (again)", not "the send failed". */
export const needsApproval = (e: ActionError) =>
  e.code === 'spend_locked' || e.code === 'spend_expired';

/** The host stopped a message on a budget rule: explain in the composer, not as a failed send. */
export const isBudgetStop = (e: ActionError) =>
  ['budget_paused', 'budget_exhausted', 'ceiling_exhausted', 'week_exhausted', 'box_day_used', 'box_week_used', 'first_contact', 'budget_needed'].includes(e.code) || isGrantStop(e);

/** A G1 node refused under its spend grant before any payment. Nothing was sent. */
export const isGrantStop = (e: ActionError) => e.code.startsWith('grant_');

/** Where one track stands against its budget and the daily total, before sending. */
export type BudgetStand =
  | { kind: 'unknown' }
  | { kind: 'paused' }
  | { kind: 'waiting' }
  | { kind: 'off' }
  /** `perPaymentMsat`: the per-payment cap this send is under (a first contact's, or the message cap). */
  | { kind: 'grant_limited'; perPaymentMsat: number }
  | { kind: 'first'; suggest: number; ceiling: number; again?: boolean }
  /**
   * A first Send whose budget cannot hold this very message: the most it may get
   * (`mostMsat`, the app all-in limit, or the budget a contact admitted again keeps)
   * is below what it costs (`needMsat`). The host would refuse it before anything is
   * signed, so it is not offered. `raiseTo`: the all-in limit that would hold it.
   */
  | { kind: 'first_short'; needMsat: number; mostMsat: number; raiseTo: number | null; again?: boolean }
  | { kind: 'contact_used'; limit: number; spent: number; raiseTo: number | null }
  | { kind: 'total_used'; ceiling: number; spent: number; raiseTo: number | null }
  | { kind: 'ok'; limit: number; spent: number; ceiling: number; totalSpent: number };

/**
 * `readmit`: the node asked the owner's OK to admit this known contact again
 * after a reconnect (its grant does not budget them yet). The door card comes
 * back once, with their budget as it stands.
 */
/**
 * The grant's cap on each non-call payment (messages, files, rooms and
 * payments), as the host reports it: at most 6 sats, whatever per-payment
 * limit the owner signed. A summary without the field is read from the signed value.
 */
export const messagePerPaymentMax = (grant: NodeGrantSummary): number =>
  grant.message_per_payment_max_msat ?? grant.per_call_max_msat;

/** The node's ceiling on one first-contact send (admission, the first message and their fees). */
export const FIRST_CONTACT_MAX_MSAT = 100_000;

/**
 * The node's cap on one payment to a single contact. A first contact (or a re-admission) goes out
 * under the owner's one-time OK for exactly that send's total, which the node caps at min(total,
 * 100 sats, the signed per-payment limit): so the send fits when its total is at most 100 sats and
 * the signed limit. A relation grant's envelope maximum is not reported here, so there the message
 * cap stands. Every other message keeps the message cap.
 */
export const grantPaymentMax = (grant: NodeGrantSummary, firstContact: boolean): number =>
  firstContact && !grant.envelopes
    ? Math.min(FIRST_CONTACT_MAX_MSAT, grant.per_call_max_msat)
    : messagePerPaymentMax(grant);

/**
 * What the app may still pay, in total, in the rolling 24 hours, as the host counts it:
 * the book's ceiling (narrowed by an open window's ceiling) minus accounted_msat, which is
 * the same spent_total the host checks (reservations and unknown fees included), and never
 * more than a live node grant has left. Never more room than the host allows: when the host
 * or the node would refuse every send (paused, ledger full, grant ended, a tripped breaker)
 * there is no figure, only why.
 *
 * Without a node grant (null) the figure is the app's own book only; the node may bound it
 * further, which the app cannot see, so the words say "up to".
 */
export type AppRoomBlocked = 'paused' | 'ledger_full' | 'grant_ended' | 'breaker';
export type AppRoom = { kind: 'blocked'; why: AppRoomBlocked } | { kind: 'left'; leftMsat: number; ceilingMsat: number; asks: boolean };
export function appRoomLeft(view: BudgetView | null, nowMs: number): AppRoom | null {
  if (!view) return null;
  if (view.paused) return { kind: 'blocked', why: 'paused' };
  if (view.ledger_full) return { kind: 'blocked', why: 'ledger_full' };
  const grant = view.node_grant;
  if (grant && grant.expires_at_ms <= nowMs) return { kind: 'blocked', why: 'grant_ended' };
  if (grant?.breakers && breakerTripped(grant.breakers)) return { kind: 'blocked', why: 'breaker' };
  const ceiling = view.autopay.state === 'open' && view.autopay.ceiling_msat != null
    ? Math.min(view.ceiling_msat, view.autopay.ceiling_msat)
    : view.ceiling_msat;
  const used = view.accounted_msat ?? view.spent_msat + view.unsettled_msat;
  let left = Math.max(0, ceiling - used);
  if (grant) left = Math.min(left, Math.max(0, grant.remaining_msat));
  // Without an open budget approval each payment needs the owner's OK.
  return { kind: 'left', leftMsat: left, ceilingMsat: ceiling, asks: view.autopay.state !== 'open' };
}

/**
 * The node's own refusal (konsensus-api spend_budget.rs, the breaker checks before a charge),
 * for one payment of at least MIN_PAYMENT_MSAT. Copied, not interpreted: every limit must be
 * above 0 (BreakerLimits::valid), the grant must not be paused, and each limit minus what is
 * used (saturating at 0) must leave room. Unknown outcomes count as possible failures.
 */
function breakerTripped(b: NonNullable<NonNullable<BudgetView['node_grant']>['breakers']>): boolean {
  const l = b.limits;
  const room = (max: number, used: number) => Math.max(0, max - used);
  if (!(l.max_payments_per_minute > 0 && l.max_payments_per_hour > 0 && l.max_consecutive_failures > 0 && l.max_msat_per_10_minutes > 0)) return true;
  if (b.paused) return true;
  return room(l.max_consecutive_failures, b.consecutive_failures + b.unresolved_payments) < 1
    || room(l.max_payments_per_minute, b.payments_last_minute) < 1
    || room(l.max_payments_per_hour, b.payments_last_hour) < 1
    || room(l.max_msat_per_10_minutes, b.reserved_msat_last_10_minutes) < MIN_PAYMENT_MSAT;
}

/**
 * The node's 10-minute spending window (`max_msat_per_10_minutes` minus what it
 * reserved in it, as `breakerTripped` reads it) cannot take `needMsat`: the node
 * would refuse it as `velocity_limit`. A call reserves its whole hold at once, so
 * a call is checked against its own hold, not against one message's sat. False
 * when the grant carries no breaker state: the node stays the authority.
 */
export function velocityShort(b: NonNullable<BudgetView['node_grant']>['breakers'] | null | undefined, needMsat: number): boolean {
  if (!b) return false;
  return Math.max(0, b.limits.max_msat_per_10_minutes - b.reserved_msat_last_10_minutes) < needMsat;
}

/**
 * Does this send go out under the owner's one-time first-contact OK? Only a message to one
 * contact does: someone new, or a known contact the node asks to admit again. A room never
 * pays one, and a file (or any other send) keeps the message cap at the host and the node.
 * `session`: the box holds a session with them. Then it is no first contact at the box, whatever this
 * app's own book says: the box raises its message cap only where there is no session.
 */
export const firstContactSend = (view: BudgetView | null | undefined, target: string, room: boolean, readmit: boolean, message: boolean, session = false): boolean => {
  if (room || !message || session) return false;
  const row = view?.rows.find((r) => r.target.toLowerCase() === target.toLowerCase() && !r.room);
  return readmit || !row || row.limit_msat === null;
};

export function budgetStand(view: BudgetView | null, target: string, room: boolean, costMsat: number | null, readmit = false, message = true, session = false): BudgetStand {
  if (!view) return { kind: 'unknown' };
  if (view.paused) return { kind: 'paused' };
  if (view.waiting_for_owner) return { kind: 'waiting' };
  if (view.autopay.state !== 'open') return { kind: 'off' };
  const cost = costMsat ?? 0;
  const grant = view.node_grant;
  const row = view.rows.find((r) => r.target === target.toLowerCase() && r.room === room);
  // A first message, or a known contact the node asks to admit again, goes out under the
  // owner's one-time OK for this total; a room or a file never does.
  const perPayment = grant ? grantPaymentMax(grant, firstContactSend(view, target, room, readmit, message, session)) : 0;
  if (grant && (grant.remaining_msat === 0 || perPayment === 0 || cost > grant.remaining_msat || cost > perPayment)) {
    return { kind: 'grant_limited', perPaymentMsat: perPayment };
  }
  const ceiling = Math.min(view.autopay.ceiling_msat ?? 0, view.ceiling_msat);
  const preset = view.presets.find((p) => p.id === view.preset) ?? view.presets[0];
  // The first budget (`firstBudgetDefault`) never goes past `most`: one below this message's cost
  // could never pay it, so it is said before Send, never refused after it.
  const short = (most: number, again: boolean): BudgetStand | null => {
    if (cost <= most) return null;
    const want = Math.min(Math.max(ceiling * 2, cost), view.max_daily_msat);
    // A contact admitted again keeps their own budget: a wider all-in limit does not change it.
    return { kind: 'first_short', needMsat: cost, mostMsat: most, raiseTo: !again && want >= cost && want > ceiling ? want : null, ...(again ? { again } : {}) };
  };
  if (!row || row.limit_msat === null) {
    const suggest = Math.min(Math.max(room ? preset?.room_msat ?? 0 : preset?.contact_msat ?? 0, cost), ceiling);
    return short(Math.min(ceiling, grant?.budget_msat ?? Infinity), false) ?? { kind: 'first', suggest, ceiling };
  }
  if (readmit && !room) {
    const keeps = Math.min(row.limit_msat, ceiling);
    return short(keeps, true) ?? { kind: 'first', suggest: keeps, ceiling, again: true };
  }
  const rowAccounted = row.accounted_msat ?? row.spent_msat + (row.unsettled_msat ?? 0);
  const totalAccounted = view.accounted_msat ?? view.spent_msat + view.unsettled_msat;
  if (rowAccounted + cost > row.limit_msat) {
    const want = Math.max(row.limit_msat * 2, rowAccounted + cost);
    return { kind: 'contact_used', limit: row.limit_msat, spent: row.spent_msat, raiseTo: want <= ceiling ? want : ceiling > row.limit_msat ? ceiling : null };
  }
  if (totalAccounted + cost > ceiling) {
    const want = Math.min(Math.max(ceiling * 2, totalAccounted + cost), view.max_daily_msat);
    return { kind: 'total_used', ceiling, spent: view.spent_msat, raiseTo: want > ceiling ? want : null };
  }
  return { kind: 'ok', limit: row.limit_msat, spent: row.spent_msat, ceiling, totalSpent: view.spent_msat };
}

/** The daily budget a first Send gives a new contact or room (100 sats), unless that very message costs more. */
export const FIRST_CONTACT_DEFAULT_MSAT = 100_000;
/** With VITE_BETA_SPEND_LIMITS: 500 sats, so a first call's hold fits. A cap on what may be spent, never a spend. */
export const BETA_FIRST_CONTACT_DEFAULT_MSAT = 500_000;
export const firstContactDefaultMsat = (env?: BetaSpendLimitsEnv): number =>
  betaSpendLimitsEnabled(env) ? BETA_FIRST_CONTACT_DEFAULT_MSAT : FIRST_CONTACT_DEFAULT_MSAT;

/**
 * The budget a first Send gives a new contact (or room), with no picker:
 * 100 sats a day, or this first message's all-in cost when that is more (the
 * price shown before Send, covering exactly that one message). Never above the
 * app all-in limit (`ceiling`) or the node grant's total. A contact admitted
 * again keeps the budget they already have. The host clamps it to its own
 * all-in limit again, and every per-payment cap still applies.
 */
/**
 * Whether this stand keeps Send off. With Touch ID ahead (`touch`) only a first message its
 * budget cannot hold stays off: approving the contact never makes the day's limit hold it.
 * Every reader of a stand that stops Send asks here, never a list of its own.
 */
export function sendStopsAt(stand: BudgetStand, touch: boolean): boolean {
  if (stand.kind === 'first_short') return true;
  return !touch && ['waiting', 'contact_used', 'total_used', 'grant_limited', 'unknown'].includes(stand.kind);
}

/** A room member the budget would refuse before paying is skipped, never charged: why, or null to pay. */
export function roomSkipFor(stand: BudgetStand): 'first' | 'first_short' | 'contact_used' | null {
  return stand.kind === 'first' || stand.kind === 'first_short' || stand.kind === 'contact_used' ? stand.kind : null;
}

export function firstBudgetDefault(st: Extract<BudgetStand, { kind: 'first' }>, view: Pick<BudgetView, 'node_grant'> | null, costMsat: number | null): number {
  if (st.again) return st.suggest;
  return Math.min(Math.max(firstContactDefaultMsat(), costMsat ?? 0), st.ceiling, view?.node_grant?.budget_msat ?? Infinity);
}

/** A budget in the recipient's own price as the unit: "about 25 messages". */
export function messagesWorth(budgetMsat: number, priceMsat: number | null): string | null {
  if (!priceMsat || priceMsat <= 0) return null;
  const n = Math.floor(budgetMsat / priceMsat);
  return tr(n === 1 ? 'caMessageOne' : 'caMessageMany', n);
}

export type Deliveries = Record<string, Delivery>;

/**
 * A send's first status, from the node's reply. Accepted (the recipient's node
 * stored it) is stronger than sent (handed over); queued is paid, not handed over.
 */
export const deliveryFromReceipt = (r: { delivered: boolean; accepted?: boolean; state?: string }): Delivery =>
  r.accepted || r.state === 'acked' ? { status: 'accepted', reason: null }
    : r.state === 'failed_paid' ? { status: 'rejected', reason: null, paid: true }
    : r.delivered ? { status: 'sent', reason: null } : { status: 'queued', reason: null };

/**
 * Fold a delivery event in. The recipient's node decides; its reason is kept as sent, for
 * Details only. `provenPaid`: the event came from the box's own `failed_paid` operation state
 * (the delivery poll). Proof already held for this message is never dropped by a later event.
 */
export function applyDelivery(deliveries: Deliveries, event: LiveEvent, provenPaid = false): Deliveries {
  if (event.type !== 'delivery') return deliveries;
  const status = event.status === 'delivered' ? 'delivered' : event.status === 'rejected' ? 'rejected' : null;
  if (!status) return deliveries;
  if (status !== 'rejected') return { ...deliveries, [event.message_id]: { status, reason: null } };
  const paid = provenPaid || deliveries[event.message_id]?.paid === true;
  return { ...deliveries, [event.message_id]: { status, reason: event.reason ?? tr('caNoReasonGiven'), ...(paid ? { paid: true as const } : {}) } };
}

/**
 * The one line under a message their box refused after it was paid. Said only when the payment
 * is proven: this send's own receipt amount, or the box's `failed_paid` state. Otherwise null,
 * and the bubble keeps its plain "Rejected". The name is the owner's own (`peerPlainName`).
 * "Does not come back" is true while the box makes no refund; it lives in one copy key.
 */
export function paidRefusedLine(d: Delivery | undefined, paidMsat: number | undefined, peer: string | null): string | null {
  if (!d || d.status !== 'rejected' || !peer) return null;
  const receiptPaid = typeof paidMsat === 'number' && Number.isSafeInteger(paidMsat) && paidMsat > 0;
  if (d.paid !== true && !receiptPaid) return null;
  return `${tr('chatPaidButNotAccepted', peerPlainName(peer))} ${tr('chatMoneyDoesNotComeBack')} ${tr('chatDoNotSendItAgain')}`;
}

/** The message a send just produced, shown until `/ws` echoes the real one. */
export function sentMessage(receipt: SendReceipt, ownId: string, plaintext: string): Message {
  return {
    id: receipt.message_id,
    kind: 0,
    sender: ownId,
    recipient: receipt.recipient,
    timestamp: receipt.sent_at_ms,
    plaintext,
    payment_amount_msat: receipt.amount_msat,
  };
}

/** A just-sent file, shown as a bubble until `/ws` / history echo it. KIND_FILE_REF = 200. */
export function sentFileMessage(receipt: FileReceipt, ownId: string): Message {
  return {
    id: receipt.message_id,
    kind: 200,
    sender: ownId,
    recipient: receipt.recipient,
    timestamp: receipt.sent_at_ms,
    plaintext: receipt.filename,
    payment_amount_msat: receipt.amount_msat,
  };
}

export type StreamItem = { type: 'message'; at: number; message: Message } | { type: 'artifact'; at: number; artifact: Artifact };

/** How far back a first-contact door card reaches for the message it admitted (sender clocks drift). */
const DOOR_REACH_MS = 10 * 60_000;

/** Messages and this track's artifacts, in time order. */
export function streamItems(messages: Message[], artifacts: Artifact[]): StreamItem[] {
  // A first contact's door card stands just before the stranger's first message
  // near it, whichever clock (theirs on the message, the node's on the card) is earlier.
  const sortAt = (a: Artifact) => {
    if (a.type !== 'door' || a.door.side !== 'in' || a.door.verdict !== 'admitted') return a.at;
    const sender = a.door.sender;
    const theirs = messages.filter((m) => m.sender.toLowerCase() === sender && Math.abs(m.timestamp - a.at) <= DOOR_REACH_MS).map((m) => m.timestamp);
    return Math.min(a.at, ...theirs) - 0.5;
  };
  // A live echo claimed by a message still sending shows once, as that bubble.
  const claimed = new Set(artifacts.flatMap((a) => (a.type === 'sending' ? (a.echoes ?? []).map((e) => e.id) : [])));
  if (claimed.size) messages = messages.filter((m) => !claimed.has(m.id));
  const items: (StreamItem & { key: number })[] = [
    ...messages.map((message) => ({ type: 'message' as const, at: message.timestamp, key: message.timestamp, message })),
    ...artifacts.map((artifact) => ({ type: 'artifact' as const, at: artifact.at, key: sortAt(artifact), artifact })),
  ];
  // Messages still sending stay last, in the order pressed, until they settle:
  // a settled message never jumps behind a later pending one.
  const pending = (i: StreamItem) => i.type === 'artifact' && i.artifact.type === 'sending';
  return items.sort((a, b) => Number(pending(a)) - Number(pending(b)) || a.key - b.key).map(({ key: _key, ...item }) => item as StreamItem);
}

/** The composer's spend line. */
export function spendLine(view: SpendView | null, nowMs: number): { open: boolean; text: string } {
  if (!view) return { open: false, text: t('extraCheckingSpendingApproval') };
  switch (view.state) {
    case 'open': {
      const left = Math.max(0, Math.ceil(((view.open_until_ms ?? nowMs) - nowMs) / 60_000));
      return { open: left > 0, text: t('extraSpendingApprovedMinLeft', left) };
    }
    case 'pending':
      return { open: false, text: t('extraWaitingForYourApprovalAtTheNode') };
    case 'unavailable':
      return { open: false, text: t('extraThisNodeCannotGrantSpendingToTheApp') };
    case 'expired':
      return { open: false, text: t('extraSpendingApprovalExpired') };
    default:
      return { open: false, text: t('extraSpendingNeedsYourApproval') };
  }
}

/** Figures older than this are marked stale in the panels. */
export const STALE_AFTER_MS = 60_000;

export function freshness(readAt: number | null, nowMs: number): { label: string; stale: boolean } {
  if (readAt === null) return { label: tr('caNotReadYet'), stale: true };
  return { label: tr('extraRead', ago(readAt, nowMs)), stale: nowMs - readAt > STALE_AFTER_MS };
}

/** `stuck`: the box cannot be reached or stopped; Box settings then opens on what to do. */
export type Pill = { tone: 'ok' | 'warn' | 'err' | 'idle'; text: string; live: boolean; stuck?: true };

/**
 * Pill hysteresis (display only). One status read that comes back unreachable
 * or timed out is not an outage: the pill says the node is not answering only
 * after this many failed reads in a row, spanning at least this long. The
 * first good read clears it. Polling, node calls and money gates are unchanged.
 */
export const NOT_ANSWERING_AFTER_MISSES = 3;
export const NOT_ANSWERING_AFTER_MS = 5_000;

/**
 * Safety net while the status poll answers: the 60 s stale-overview rule
 * flashed "not answering" while the node was still answering; 180 s
 * keeps a hung box (status answers, its overview read never returns) visible.
 */
export const STALE_OVERVIEW_NOT_ANSWERING_MS = 180_000;

/** Host errors that mean "could not reach the node right now", not a verdict from it. */
const TRANSIENT_NODE_ERROR = /connection[ _](refused|lost|closed)|\bECONN|network[ _]error|failed to fetch|timed?[ _]out|unreachable|remote unavailable|remote handshake limit or endpoint unavailable|remote_handshake_unavailable|Boksen tager ikke imod flere fjernforbindelser lige nu/i;

export function transientNodeError(error: string | null | undefined): boolean {
  return !!error && TRANSIENT_NODE_ERROR.test(error);
}

/** Failed status reads in a row, and when the first of them came back. */
export type StatusChecks = { misses: number; since: number | null };
export const NO_MISSES: StatusChecks = { misses: 0, since: null };

/** The ready/error pair the pill shows, debounced from the status poll. */
export type PillStatus = { ready: boolean; error: string | null; quiet: boolean; checks: StatusChecks };
export const INITIAL_PILL_STATUS: PillStatus = { ready: false, error: null, quiet: false, checks: NO_MISSES };

export function notAnswering(checks: StatusChecks, nowMs: number): boolean {
  return checks.misses >= NOT_ANSWERING_AFTER_MISSES && checks.since !== null && nowMs - checks.since >= NOT_ANSWERING_AFTER_MS;
}

/**
 * Fold one status read into what the pill shows. Only a transient miss is
 * debounced: a locked node, a host cooldown, a refused pairing or any other
 * error shows at once, as does every good read. While misses are unconfirmed
 * the pill keeps what it said before (on first load: still connecting).
 */
export function pillStatusAfter(
  prev: PillStatus,
  read: { ready: boolean; error: string | null; locked?: boolean; retry_after_secs?: number | null },
  refused: boolean,
  nowMs: number,
): PillStatus {
  const missed = !refused && !read.locked && !read.retry_after_secs && !read.ready && transientNodeError(read.error);
  if (!missed) return { ready: read.ready, error: read.error, quiet: false, checks: NO_MISSES };
  const checks = { misses: prev.checks.misses + 1, since: prev.checks.since ?? nowMs };
  if (notAnswering(checks, nowMs)) return { ready: read.ready, error: read.error, quiet: true, checks };
  return { ...prev, checks };
}

/** The rail's node pill: one glance at whether this seat is connected to its node. */
export function nodePill(input: {
  remote?: boolean;
  /** A phone has no local node: until it is paired to a remote one it is simply not connected. */
  phone?: boolean;
  /** The box this app started has ended by itself: the host saw its process go. */
  stopped?: boolean;
  /** ...and the app is starting it again by itself. */
  restarting?: boolean;
  retryAfterSecs?: number | null;
  ready: boolean;
  error: string | null;
  overview: NodeOverview | null;
  link: LinkState | null;
  nowMs: number;
  /** Status reads have failed long enough to say so (see `pillStatusAfter`). */
  quiet?: boolean;
  /**
   * `ready`/`error` come from the debounced status poll. Its answer then
   * outranks the overview's age up to STALE_OVERVIEW_NOT_ANSWERING_MS: a late
   * overview read says the node is not answering only past that safety net.
   */
  statusChecked?: boolean;
}): Pill {
  if (input.restarting) return { tone: 'idle', text: t('uiStartingNode'), live: false };
  if (input.stopped) return { tone: 'err', text: t('uiNodeStopped'), live: false, stuck: true };
  if (input.phone && !input.remote) return { tone: 'idle', text: t('uiConnectToYourNode'), live: false };
  // One short line: the wait and its seconds are said once, where the retry is (the offline card's note).
  if (input.retryAfterSecs) return { tone: 'warn', text: t('uiNotConnected'), live: false, stuck: true };
  if (input.quiet) return { tone: 'warn', text: t('uiNodeNotAnswering'), live: false, stuck: true };
  if (input.remote && input.error) return { tone: 'warn', text: t('uiRemoteConnectionUnavailable'), live: false, stuck: true };
  if (input.remote && !input.ready) return { tone: 'idle', text: t('uiConnectingToRemoteNode'), live: false };
  if (input.error) return { tone: 'err', text: t('uiNodeStopped'), live: false, stuck: true };
  if (!input.ready) return { tone: 'idle', text: t('uiStartingNode'), live: false };
  if (!input.overview) return { tone: 'ok', text: t('uiNodeRunning'), live: false };
  const overviewAge = input.nowMs - input.overview.read_at;
  if (input.statusChecked ? overviewAge > STALE_OVERVIEW_NOT_ANSWERING_MS : freshness(input.overview.read_at, input.nowMs).stale) {
    return { tone: 'warn', text: t('uiNodeNotAnswering'), live: false, stuck: true };
  }
  // One short line that says what it means for him; the detail (retries, times) stays in the panel (UX-RT 281).
  if (input.overview.money_ready === false) return { tone: 'warn', text: input.overview.readiness?.state === 'synchronizing' ? t('pillWaitingForNextBlock') : t('pillPaymentsPaused'), live: input.link === 'open' };
  if (input.overview.money_ready === true && input.link === 'open') return { tone: 'ok', text: t('uiLocalOKMoneyReady'), live: true };
  if (input.link === 'open') return { tone: 'ok', text: t('uiConnectedToYourNode'), live: true };
  return { tone: 'warn', text: t('uiNodeUpLiveFeedReconnecting'), live: false };
}
