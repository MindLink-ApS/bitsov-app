import { t as tr, type CopyKey } from '../i18n';
/**
 * 1:1 calls (regtest prototype). Media runs peer to peer over WebRTC in this
 * webview and never touches the node. By default no ICE server is contacted:
 * host candidates only, so calls connect on one network (or a VPN). Calls
 * across NAT need a STUN server the owner chooses in Settings (for example one
 * run on their own node later); the app ships none. Signalling is four paid
 * UKM kinds through the node: the offer (400) is the per-call admission at
 * the callee's `call_msat`; answer (401), ICE (402) and hangup (403) pay the
 * realtime price. Each signal is one `call_signal` host command: same budget,
 * approval and journaled exactly-once path as a message. ICE is gathered
 * before the offer/answer is sent (vanilla ICE), so a call normally costs
 * one offer and one hangup for the caller, one answer for the callee.
 */
import { appPlatform, type AppPlatform } from '../platform';
import { MESSAGE_PAYMENT_CAP_MSAT } from './ownerApproval';
import { provenUnpaid } from './paymentOutcome';
import { asActionError, messagePerPaymentMax, peerPlainName, velocityShort } from './state';
import { engineText, hostPart, type HostLine } from '../textMark';
import { amount } from './format';
import { createCallMinutes, paidTimeUsedUp, STATUS_POLL_MS, type CallMinutes, type MinutesDeps, type MinutesView } from './callMinutes';
import { callHoldBounds, callReservationMsat } from './ringBudget';
import { NO_MEDIA_DEVICES } from '../capture';
import { missedOnHide } from './quitGuard';
import { NO_SOUND, SEAL_ENDED, SEAL_NOT_AGREED, SEAL_REFUSED } from './nodeRoutedConnection';
import type { AudioCodecName, CallAudioDiagnostics } from './callAudio';
import type { ToldMost, ActionError, CallQuote, CallReceipt, CallStatus, Message, MinutesConsent, NodeGrantSummary, OpView } from './types';

export const CALL_OFFER = 400;
export const CALL_ANSWER = 401;
export const CALL_ICE = 402;
export const CALL_HANGUP = 403;
/** How long an offer rings before either side gives up (genome: 60 s). */
export const RING_MS = 60_000;
/**
 * M6: how often an outgoing call that rings reads its node's view of it. The
 * node can end it first (no answer, callee unreachable); the card follows.
 */
export const RING_WATCH_MS = STATUS_POLL_MS;
/** Bound the renderer wait; the host journal still owns any unresolved payment. */
export const SIGNAL_TIMEOUT_MS = 30_000;
/** Backoff before a reconnect's price is read again after a failed read; then no more for that drop. */
const PRICE_RETRY_MS = [2_000, 5_000, 10_000];
/** How long to wait for ICE gathering before sending what we have. */
export const GATHER_MS = 3_000;
/** A permission prompt may never settle; release the call after this wait. */
export const MEDIA_TIMEOUT_MS = 15_000;
/** After Answer, how long the microphone may take before the card says it waits for it. */
export const MIC_WAIT_SHOWN_MS = 700;
const MEDIA_ERROR = () => tr('caCameraMicrophoneNotAvailableCheckSystemSettingsPrivacy');
/** The webview has no microphone or camera to ask for at all (e.g. a build without media access). */
export { NO_MEDIA_DEVICES };

/** Where this platform's owner allows the microphone and camera. */
export const permissionPlace = (platform: AppPlatform = appPlatform()) =>
  platform === 'ios' ? tr('caSettingsBitSov') : platform === 'android' ? tr('caSettingsAppsBitSovPermissions') : tr('caSystemSettingsPrivacySecurity');

/** The owner (or the OS) refused the microphone or camera, as opposed to a missing or busy device. */
export const mediaDenied = (error: unknown): boolean => {
  const name = error && typeof error === 'object' && 'name' in error ? error.name : '';
  return name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError';
};

export function mediaError(error: unknown, media: CallMedia, platform: AppPlatform = appPlatform()): string {
  const name = error && typeof error === 'object' && 'name' in error ? error.name : '';
  const devices = media === 'video' ? tr('caMicrophoneOrCamera') : tr('caMicrophone');
  if (name === SEAL_REFUSED) return tr('caCallSealRefused');
  if (name === NO_MEDIA_DEVICES) return media === 'video' ? tr('caThisBuildCannotUseTheMicrophoneOrCameraYet') : tr('caThisBuildCannotUseTheMicrophoneYet');
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return tr('caPermissionToUseTheWasDeniedAllowAccessIn', devices, permissionPlace(platform));
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return tr('caNoWasFoundConnectADeviceAndTryAgain', devices);
  if (name === 'NotReadableError' || name === 'TrackStartError') return tr('caTheIsUnavailableOrInUseCloseOtherApps', devices);
  return platform === 'desktop' ? MEDIA_ERROR() : tr('caCameraMicrophoneNotAvailableCheck', permissionPlace(platform));
}

/** How long a dropped connection may take to come back before the call ends. */
export const DISCONNECT_GRACE_MS = 10_000;
/**
 * Phones only: how long a call may stay locked, backgrounded or with a
 * silenced microphone before it is hung up. The phone OS silences the
 * microphone of an app it does not show, while the call (and its paid
 * minutes) would otherwise go on. Coming back within this time continues the
 * call; after it, the call ends through the normal hangup and no further
 * minute is paid.
 */
export const SILENCED_GRACE_MS = 20_000;
/** Why a phone call stopped (or is about to): the app went out of view, or the microphone went quiet. */
export type CallStopCause = 'background' | 'microphone';
/** `endsAt`: while the grace runs, when the call ends; null once it ended for this cause. */
export type CallStop = { cause: CallStopCause; endsAt: number | null };
/** 1:1 recovery includes gathering and paid signalling; meetings keep their own grace. */
export const RECONNECT_GRACE_MS = 30_000;
const RESTART_DELAY_MS = 2_000;
// App-to-app conventions within the node's existing v1 schema. A new admission
// is required: the node deliberately rejects repeated 400/401 for one call id.
const RESTART_REQUEST_MID = 'bitsov-restart-v1';
const RESTART_ATTRIBUTE = 'a=x-bitsov-restart-of:';
/** Plain end copy the ended card re-words in the current language (a sealed call that could not stay sealed). */
export type EndKey = 'caCallSealEnded' | 'caCallSealNotAgreed' | 'caCallEndBoxStopped' | 'callEndNoSound';
/** The phase the card and pill show: a live call whose node-routed media is interrupted reads as Reconnecting. */
export const shownPhase = (v: Pick<CallView, 'phase' | 'interruptedUntil'>): Phase =>
  v.phase === 'live' && v.interruptedUntil != null ? 'reconnecting' : v.phase;
/** Display only: when a reconnecting card's call ends if nothing comes back. */
export const shownDropAt = (v: Pick<CallView, 'phase' | 'dropAt' | 'interruptedUntil'>): number | null =>
  v.phase === 'reconnecting' ? v.dropAt : v.interruptedUntil ?? null;
export const restartParent = (sdp: string) => sdp.split(/\r?\n/).find(line => line.startsWith(RESTART_ATTRIBUTE))?.slice(RESTART_ATTRIBUTE.length);
const withoutRestart = (sdp: string) => sdp.split(/\r?\n/).filter(line => !line.startsWith(RESTART_ATTRIBUTE)).join('\r\n');
/** How long an accepted call may stay 'connecting' before it ends. */
export const CONNECT_TIMEOUT_MS = 30_000;

/**
 * The owner's STUN server, if any: `stun:host` or `stun:host:port` (IPv6 in
 * brackets). No TURN (a relay would carry media), no credentials, nothing else.
 */
export function stunServer(url: string | null | undefined): RTCIceServer[] {
  const v = (url ?? '').trim();
  return /^stun:(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9.-]*[a-z0-9])?)(:\d{1,5})?$/i.test(v) ? [{ urls: v }] : [];
}

export const isCallKind = (kind: number) => kind >= CALL_OFFER && kind <= CALL_HANGUP;
/** M6: the caller pays one minute block per 60 s as its own message (genome N1/N3). */
export const CALL_BLOCK = 404;
/** A call's signals and its paid minute blocks: call traffic, never chat bubbles. */
export const isCallTrafficKind = (kind: number) => isCallKind(kind) || kind === CALL_BLOCK;

export type CallMedia = 'audio' | 'video';
/** `unpaid` (M6): only received, from the callee's node, when the paid minutes ran out. */
export type HangupReason = 'hangup' | 'declined' | 'busy' | 'timeout' | 'failed' | 'unpaid';

export type Signal = {
  v: 1;
  call_id: string;
  media?: CallMedia;
  sdp?: string;
  candidate?: string;
  sdp_mid?: string | null;
  sdp_mline_index?: number | null;
  reason?: HangupReason;
  /**
   * 403 only: the caller's node ended the call at the end of its held time (`duration_cap`, read
   * as a hangup). The node tries to send it; when it does not arrive the callee cannot tell.
   */
  timeUp?: boolean;
  /** 400 only: this call is one leg of a mesh meeting (see meeting.ts). */
  meeting?: { id: string; roster: string[] };
};

const CALL_ID = /^[0-9a-f]{32}$/;
const REASONS: HangupReason[] = ['hangup', 'declined', 'busy', 'timeout', 'failed', 'unpaid'];

/** A received signal, checked the way the node checks it. Anything else is ignored. */
export function parseSignal(kind: number, plaintext: string | null): Signal | null {
  if (!isCallKind(kind) || !plaintext) return null;
  let s: Signal;
  try {
    s = JSON.parse(plaintext);
  } catch {
    return null;
  }
  if (!s || typeof s !== 'object' || s.v !== 1 || typeof s.call_id !== 'string' || !CALL_ID.test(s.call_id)) return null;
  switch (kind) {
    case CALL_OFFER:
      return (s.media === 'audio' || s.media === 'video') && typeof s.sdp === 'string' && s.sdp.length > 0 ? s : null;
    case CALL_ANSWER:
      return typeof s.sdp === 'string' && s.sdp.length > 0 ? s : null;
    case CALL_ICE:
      return typeof s.candidate === 'string' ? s : null;
    default:
      if ((s.reason as string) === 'duration_cap') return { ...s, reason: 'hangup', timeUp: true };
      return s.reason === undefined || REASONS.includes(s.reason) ? s : null;
  }
}

export function newCallId(random: (a: Uint8Array<ArrayBuffer>) => Uint8Array = (a) => crypto.getRandomValues(a)): string {
  return [...random(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Ordinary admission ceiling: offer and one hangup. 1:1 recovery can add one more. */
export const callCost = (q: CallQuote) => q.call_total_msat;
/** What one answer/ICE/hangup costs at most, all-in. */
export const signalCost = (q: CallQuote) => q.signal_msat + q.signal_max_routing_fee_msat;
/**
 * The most an answer or hangup can cost under this quote, or null: without their
 * live answer the signal price is only this node's tariff, and an amount this app
 * cannot hold exactly is no amount.
 */
export const answerCost = (q: CallQuote): number | null =>
  q.offer_msat === null || !Number.isSafeInteger(signalCost(q)) ? null : signalCost(q);
/**
 * The most signals the one who takes a call can send in it: the answer; one request to reconnect
 * (`restartRequested`) and one answer to the caller's restart (`restartAttempted`); and a hangup for
 * the call and for its restart (`hangup`, one per admission).
 */
export const CALLEE_SIGNALS = 5;
/** The most taking this call can cost in all, less the answer where that is free: what the card says and the host holds. */
export const calleeMost = (q: CallQuote | null, free: boolean): number | null => {
  const one = q && answerCost(q);
  return one ? one * (CALLEE_SIGNALS - (free ? 1 : 0)) : null;
};
/** The host refused a signal that would cost more than the card said: nothing was sent or paid. */
const TOLD_MOST = 'call_told_most';
/** Why a press pays nothing: the live price is missing or above what the button showed, price or routing ceiling. */
const answerRefusal = (shown: CallQuote, live: Outcome<CallQuote>): string | null => {
  if (!live.ok || answerCost(live.value) === null) return tr('caCallPriceUnreadNothingPaid');
  return live.value.signal_msat > shown.signal_msat || live.value.signal_max_routing_fee_msat > shown.signal_max_routing_fee_msat
    ? tr('caCallPriceRoseNothingPaid') : null;
};

/**
 * The grant's limit on each call payment, as the host reports it: the signed
 * per-payment value, never the 6-sat cap on other payments. Null for a
 * relation grant, where each envelope's per-act maximum binds instead (the
 * host checks it). A summary without the field is read from the signed value.
 */
export const callPerPaymentMax = (grant: NodeGrantSummary): number | null =>
  grant.call_per_payment_max_msat ?? (grant.envelopes ? null : grant.per_call_max_msat);
/**
 * What the call per-payment limit must allow, as the host checks it: the
 * larger of the offer (all-in) and one agreed minute at its PRICE. The node
 * pins no routing fee for a usable direct channel and refuses a minute whose
 * ceiling does not fit before any hold or payment; the routing allowance
 * stays in the hold and the budget checks. Answer, ICE and hangup are
 * bounded like messages instead (`hangupOverMessageCap`).
 */
export const callPerPaymentNeed = (q: CallQuote, minutes: boolean): number =>
  Math.max(
    (q.offer_msat ?? 0) + q.offer_max_routing_fee_msat,
    minutes && q.block_msat != null ? q.block_msat : 0,
  );
/** The message cap a hangup exceeds, or null: a call that could not be ended is never placed. */
export const hangupOverMessageCap = (q: CallQuote, grant: NodeGrantSummary | null | undefined): number | null => {
  if (!grant) return null;
  const cap = messagePerPaymentMax(grant);
  return signalCost(q) > cap ? cap : null;
};
/**
 * Why a hangup does not fit (`hangupOverMessageCap`), in words: a lower signed
 * limit the owner could raise, or the 6-sat most any message payment may
 * carry, which no approval raises.
 */
export const hangupOverMessageCapCopy = (q: CallQuote, cap: number): string =>
  signalCost(q) > MESSAGE_PAYMENT_CAP_MSAT
    ? tr('caHangingUpThisCallCostsMoreThanMessageMax', amount(signalCost(q), 'up'), amount(MESSAGE_PAYMENT_CAP_MSAT, 'down'))
    : tr('caHangingUpThisCallCostsMoreThanMessageCap', amount(signalCost(q), 'up'), amount(cap, 'down'));

export type CallState = 'idle' | 'ringing' | 'connecting' | 'live' | 'reconnecting' | 'ended';
/** Detailed card phase; consumers can use CallView.state for the shared lifecycle. */
export type Phase = CallState | 'calling' | 'incoming';
const callState = (phase: Phase): CallState => phase === 'calling' ? 'connecting' : phase === 'incoming' ? 'ringing' : phase;

/**
 * The one Ring being set up, from the press until its own call card is up (or it is refused,
 * cancelled or fails). Owned by the engine alone: no other call's changes touch it.
 * `startedFrom` names the press's place on the page (which call buttons), for display only.
 */
export type RingSetup = { id: number; peer: string; media: CallMedia; startedFrom: string | null; mostMsat: number | null };

export type CallView = {
  /** Stop the alert immediately while a requested decline obtains its quote. */
  silenced?: boolean;
  phase: Phase;
  state: CallState;
  peer: string | null;
  callId: string | null;
  media: CallMedia;
  outgoing: boolean;
  /** When media started flowing. */
  liveAt: number | null;
  muted: boolean;
  camera: boolean;
  /** Sum of receipt ceilings (the host does not expose settled call fees). */
  paidMsat: number;
  /**
   * What was paid for certain: the prices on this call's receipts, without their routing fees.
   * A floor only ("at least"), never a total; a paid signal without a receipt adds nothing here.
   */
  paidFloorMsat?: number;
  /**
   * Signals whose payment outcome is not known (spend_unknown /
   * payment_unknown, including a 30 s timeout), and the sum of their caps.
   * Never cleared by ending the call: the ended panel must say so.
   */
  unknownCount: number;
  unknownMsat: number;
  /**
   * Signals still in flight (sent to the host, not settled yet), and the sum
   * of their caps. Each moves into paid or unknown (or drops, proven unpaid)
   * when it settles, even after the call ended.
   */
  pendingCount: number;
  pendingMsat: number;
  /** Candidate types only: never expose addresses from the stats report. */
  connection: { local: string; remote: string } | null;
  /**
   * Node-routed audio, for the call report: the codecs each way over the
   * whole call (in the order first used) and the audio context's rate.
   * Codec names and a number only. Null where the engine reports none.
   */
  audio?: { sent: AudioCodecName[]; received: AudioCodecName[]; contextRate: number | null } | null;
  reason: HangupReason | null;
  /** A refusal to show (nothing was paid for the refused step). */
  error: string | null;
  /**
   * The browser reports no network (display only). Never read by the call's
   * own logic: recovery stays ICE-driven (restart after its delay, or ended
   * after the grace), whatever this says.
   */
  offline: boolean;
  /** Display only: while reconnecting, when the call ends if the connection has not come back. */
  dropAt: number | null;
  /**
   * Display only: node-routed media is frozen or its link is down (the phase stays `live`), and when
   * the link's own grace ends the call. Never read by the call's logic: it starts no recovery and pays nothing.
   */
  interruptedUntil?: number | null;
  /** Display only: `error` is this plain copy, so the ended card can word it in the current language. */
  errorKey?: EndKey | null;
  /**
   * Display only: the ended card's line, worded when it is shown (so in the current language), for an end
   * without a reason. `endRaw`: the host's or node's own words for it, shown only under Details.
   */
  endWords?: (() => string) | null;
  endRaw?: string | null;
  /**
   * Display only: the call ended because its paid minutes were used up (the node's call limit, or the
   * hold's end); the minutes paid. Set when the call ends, from the minutes view as it was then.
   */
  timeUsedUp?: number | null;
  /**
   * Display only, incoming calls: the caller's node said the call's held time ran out
   * (`duration_cap`). Without that notice the callee cannot tell it from another end.
   */
  calleeTimeUp?: boolean;
  /**
   * Display only: while our paid-minutes call rings, the most its Cancel can cost: the hangup
   * ceiling sent with the offer (the host saves no higher one for End). Null when not known.
   */
  hangupMaxMsat?: number | null;
  /** Display only: this call has used its one recovery attempt (a restart offer, or a restart request or answer). */
  recoveryUsed: boolean;
  /** Display only: the one recovery was already used when this drop began, so none is tried this time. */
  recoveryUsedBefore: boolean;
  /** Display only: why a recovery could not start (recoveryRefused), apart from any other error (a camera, a hangup). */
  recoveryError: string | null;
  /** H2: ending this call's own admissions at the host; null when none was ours. */
  close: CallClose | null;
  /** H2: an earlier call to this peer is still open at the host (`call_admission_open`). */
  stuck: { opId: string | null } | null;
  /**
   * M6 node-routed calls: the paid minutes (an outgoing call pays them; an
   * incoming one only watches the node end it). Amounts are the node's own.
   */
  minutes: MinutesView | null;
  /**
   * Phones only: the call is out of view or its microphone is silenced
   * (`endsAt` set: it ends then unless that clears), or it ended for that.
   */
  stopped: CallStop | null;
  /** Computers: our microphone has given exactly nothing for ten seconds (never while the owner muted it). Said, no more. */
  micSilent: boolean;
  /**
   * The owner refused the microphone (or camera) for this call. Asked on the
   * tap of Call or Accept, before anything is sent or paid, so nothing was.
   */
  mediaDenied: boolean;
  /**
   * Answer was pressed and the microphone (or camera) has not been given yet: most often the
   * system is asking the owner. Set only after a short wait, so a quick grant shows nothing.
   */
  micWait: boolean;
  /**
   * A Decline sent as a free reply (both nodes take them): `sending`, then
   * `delivered` (their node accepted it), `not_sent` (our node refused it before
   * sending) or `unknown`. Null for the local Ignore. Never paid either way.
   */
  freeDecline: 'sending' | 'delivered' | 'not_sent' | 'unknown' | null;
  /**
   * On a node without call continuity: the call was cut after the box
   * approval it was admitted under ran out (its media refused, or a minute
   * refused). The ended card says the budget ran out.
   */
  budgetEnded: boolean;
  /**
   * A call answered free was hung up here, but no hangup could be sent: no
   * live price for it could be read. Their side may still be on the line until
   * the call ends by itself. Nothing was paid for it.
   */
  hangupUnsent: boolean;
  /** ...because it would have cost more than the ringing card said, not for want of a price. */
  hangupOverTold?: boolean;
};

/** `closed`: the host ended it (or nothing was owed); `unknown`: check pending result; `refused`: still open. */
export type CallClose = { status: 'closing' | 'closed' | 'unknown' | 'refused'; message: string | null };

const CLOSE_UNKNOWN = () => tr('caEndingTheCallTheResultIsNotKnownYet');
/** What one `op_end_call` answer means for the owner. A failed read never says "ended". */
export function closeOutcome(r: Outcome<OpView>): CallClose {
  if (r.ok) return r.value.state === 'dispatching' || r.value.state === 'unknown'
    ? { status: 'unknown', message: CLOSE_UNKNOWN() } : { status: 'closed', message: null };
  switch (r.error.code) {
    // Nothing of this call is recorded at the host: nothing is open.
    case 'call_not_found': return { status: 'closed', message: null };
    case 'spend_unknown': case 'payment_unknown': return { status: 'unknown', message: CLOSE_UNKNOWN() };
    case 'price_changed': case 'price_cap_exceeded':
      return { status: 'refused', message: tr('caCouldnTEndTheCallTheirNodeNowAsks') };
    default: return { status: 'refused', message: engineText(tr('caCouldnTEndTheCall', hostPart(r.error.message))) };
  }
}
const CLOSE_RANK = { closed: 0, closing: 1, refused: 2, unknown: 3 } as const;
/**
 * Their hangup, bound by the host to one exact admission (`confirmed`, its
 * wire call id): the host closes that admission itself on that evidence, so it
 * is not ended from here. Every other admission of ours is still ended.
 */
const peerEnd = (confirmed: string) => ({ record: false, confirmed }) as const;

export const RECOVERY_CLOSING = 'Your last call is still closing. End it, then call again.';
/** A live call's error line: a recovery that could not start is framed as one; any other error as it is. */
export function callErrorLine(v: { recoveryError: string | null; phase: string; error: string | null }): string | HostLine {
  if (v.recoveryError === RECOVERY_CLOSING) return tr('caRecoveryClosing');
  if (v.phase === 'reconnecting' && v.recoveryError !== null) return tr('uiRecoveryCouldNotStartStillWaitingForThe', hostPart(v.recoveryError));
  return v.error ?? '';
}
/** A failed call recovery: the app's line around the host's, judged as the host's part was. */
export function recoveryFailed(error: unknown): string {
  return engineText(tr('caCallRecoveryFailed', hostPart(asActionError(error).message)));
}

/** The node-routed adapter's end detail when the node never admitted audio because the first minute was not paid. */
export const NOT_PAID = 'not_paid';

/**
 * M6: why a node-routed call could not be placed, in plain words. The node
 * reserves the call's minutes when the offer goes out; a refusal there names
 * the grant, the channel or the price, and says nothing was paid.
 */
export function callRefusal(error: ActionError): string {
  // The node checked the offer against the minutes agreed before Ring (genome N3) and refused it.
  if (error.code === 'call_offer_price_above_consent') return tr('caMinutesOfferPriceAboveConsent');
  if (error.code === 'call_offer_hold_above_consent') return tr('caMinutesOfferHoldAboveConsent');
  // Also what a node says while its Lightning link comes back after a restart: not only a lack of capacity.
  if (error.code === 'call_liquidity_insufficient') return tr('caMinutesLiquidityRefused');
  // The box's budget for this contact could not hold the call's reservation: say what to do, plainly.
  if (error.code === 'grant_recipient') return tr('caCallContactBudgetRefused');
  if (error.code === 'grant_velocity') return tr('caCallVelocity');
  // The grant refusals name a per-payment limit; for a call it is the reservation that did not fit.
  return ['grant_per_call', 'grant_exhausted'].includes(error.code)
    ? engineText(tr('caMinutesGrantRefused', hostPart(error.message))) : error.message;
}

/** `callRefusal`'s plain line, worded on each read, when the app has its own words for the refusal; else null. */
export function refusalWords(error: ActionError): (() => string) | null {
  if (error.code === 'call_offer_price_above_consent') return () => tr('caMinutesOfferPriceAboveConsent');
  if (error.code === 'call_offer_hold_above_consent') return () => tr('caMinutesOfferHoldAboveConsent');
  if (error.code === 'call_liquidity_insufficient') return () => tr('caMinutesLiquidityRefused');
  if (error.code === 'grant_recipient') return () => tr('caCallContactBudgetRefused');
  if (['grant_per_call', 'grant_exhausted'].includes(error.code)) return () => tr('caMinutesGrantRefused', '').trim();
  // The node's 10-minute spending window (`velocity_limit`): refused under the grant before anything was reserved or paid.
  if (error.code === 'grant_velocity') return () => tr('caCallVelocity');
  return error.code === 'call_closing_above_limit' ? () => tr('caCallClosingAboveLimit') : null;
}

/**
 * The node found no Lightning route to the callee (their box has no channel
 * yet). The host passes the node's own text on, so this reads it; only the
 * wording depends on it, never what is paid.
 */
export const noRoute = (error: ActionError): boolean => /\bno (?:route|path)\b|\broute not found\b/i.test(error.message);

export const IDLE: CallView = {
  silenced: false,
  phase: 'idle', state: 'idle', peer: null, callId: null, media: 'audio', outgoing: false,
  liveAt: null, muted: false, camera: false, paidMsat: 0, unknownCount: 0, unknownMsat: 0, pendingCount: 0, pendingMsat: 0, connection: null, audio: null, reason: null, error: null, interruptedUntil: null, errorKey: null, endWords: null, endRaw: null, timeUsedUp: null, calleeTimeUp: false, offline: false,
  close: null, stuck: null, dropAt: null, recoveryUsed: false, recoveryUsedBefore: false, recoveryError: null, minutes: null,
  stopped: null, micSilent: false, mediaDenied: false, micWait: false, freeDecline: null, budgetEnded: false, hangupUnsent: false, paidFloorMsat: 0, hangupMaxMsat: null,
};

type Outcome<T> = { ok: true; value: T } | { ok: false; error: ActionError };

export type CallDeps = {
  /** The contact's shown name, for a refusal that names them. */
  nameOf?: (peer: string) => string;
  /** Display a replacement-budget request after a total-budget refusal. */
  onBudgetNeeded?: (amountMsat: number | null) => void;
  /** The box's money is there and its channel is only waiting for its connection. */
  moneyConnecting?: () => boolean;
  /** M6: media goes through the node link (`nodeRoutedConnection.ts`), not a direct connection. Copy only. */
  routed?: boolean;
  /** Node-routed video is on (flag `VITE_CALL_VIDEO`): a routed call may carry the camera. */
  routedVideo?: boolean;
  /**
   * M6 A2: paid minutes. When set, a call is placed only with the callee's
   * per-minute price in its quote and a session whose node keeps a call
   * reservation; the offer carries the minutes the owner agreed to (the host
   * keeps them), the owner confirms the node's exact hold once it rings, the
   * caller pays one block per minute from their answer on, and either side
   * ends the call when its node ends it for payment.
   */
  minutes?: MinutesDeps;
  /** Report local teardown by exact admission. Host keeps cleanup pending. No send. */
  closeAdmission?: (operationId: string, peer: string, callId: string) => Promise<void>;
  /** Check current spend permission and show the shell’s approval path before capture. */
  /**
   * `cancelled`: true once the press this asks for was cancelled (Cancel, another contact, the window
   * closed, the box gone). Read after every wait of its own: a cancelled ask opens no approval sheet.
   */
  authorize?: (reservationPeer?: string, cancelled?: () => boolean) => Promise<boolean>;
  quote: (peer: string) => Promise<Outcome<CallQuote>>;
  /** Latest grant read by the shell; the host rechecks it before paying. */
  grant?: () => NodeGrantSummary | null;
  /** This box's call limit in minutes, once seen on one of its holds; null while unknown. */
  callLimitMinutes?: () => number | null;
  /** The most minutes this box lets one call last in all, renewals included; null when not known. */
  callMostMinutes?: () => number | null;
  /** Whether the callee is a direct channel peer (the node then pins no routing fee); null when the app cannot tell. */
  directChannel?: (peer: string, q: CallQuote) => boolean | null;
  /**
   * Our node keeps an admitted call after its grant ends (`call_continuity_v1`):
   * no call window before Ring or Accept. Absent or false: the window stays.
   */
  callContinuity?: () => boolean;
  /** Our node renews an outgoing call's hold near its end (`call_hold_renew_v1`). Absent or false: no renewal is agreed. */
  holdRenew?: () => boolean;
  /** Our node and this caller's node both take free call replies (`call_reply_free_v1`). Absent or false: never free. */
  freeReply?: (peer: string) => boolean;
  /** Send an answer or a declined hangup as a free reply (zero cap, no grant). Never followed by a paid retry. */
  sendFree?: (peer: string, kind: number, plaintext: string) => Promise<Outcome<CallReceipt>>;
  /** `minutes`: only on a node-routed offer, the minutes agreed before Ring (kept by the host). */
  /** `maxHangupMsat`, on an offer: the most its hangup was shown to cost. The host saves no higher ceiling for End. */
  signal: (peer: string, kind: number, plaintext: string, maxMsat: number, minutes?: MinutesConsent, maxHangupMsat?: number, told?: ToldMost) => Promise<Outcome<CallReceipt>>;
  getUserMedia: (c: MediaStreamConstraints) => Promise<MediaStream>;
  peerConnection: (config: RTCConfiguration) => RTCPeerConnection;
  now: () => number;
  onView: (v: CallView) => void;
  /** The one Ring set-up, each time it starts or ends (`RingSetup`). */
  onSetup?: (setup: RingSetup | null) => void;
  onWaiting?: (calls: CallView[]) => void;
  onMissed?: (call: { callId: string; peer: string; media: CallMedia; at: number }) => void;
  /** iOS only: local session policy, never a signal or payment. */
  audioSession?: (live: boolean) => Promise<void>;
  /**
   * Phones (iOS, Android): hang up a call that stays out of view or whose
   * microphone stays silenced for SILENCED_GRACE_MS (see `setBackgrounded`,
   * `micSilent`). Desktop builds leave it off.
   */
  stopWhenSilenced?: boolean;
  onStreams: (local: MediaStream | null, remote: MediaStream | null) => void;
  newCallId?: () => string;
  /** Read at each call: the owner's STUN setting, `[]` (host only) by default. */
  iceServers?: () => RTCIceServer[];
  /** Something else (a meeting) holds the mic: an incoming offer rings out. */
  busy?: () => boolean;
  /** H2 `op_end_call`: end one of our admissions (by its wire call id). Absent: hangups are paid here, as before H2. */
  endCall?: (callId: string) => Promise<Outcome<OpView>>;
  /** The call id of the host's open admission `opId` to `peer` (from `op_list`); null if not found. */
  stuckCall?: (peer: string, opId: string | null) => Promise<string | null>;
  /**
   * Optional display classification override. By default the tally shares
   * the host's proven-unpaid error classification with the shell.
   */
  provenUnpaid?: (code: string) => boolean;
};

/**
 * Calls `offline` / `online` on the browser's network events, and the matching
 * one on a connection type change (navigator.connection, where it exists).
 * Returns the remover.
 */
export function watchNetwork(offline: () => void, online: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const conn = (navigator as Navigator & { connection?: EventTarget }).connection;
  const changed = () => { if (navigator.onLine === false) offline(); else online(); };
  window.addEventListener('offline', offline);
  window.addEventListener('online', online);
  conn?.addEventListener?.('change', changed);
  return () => {
    window.removeEventListener('offline', offline);
    window.removeEventListener('online', online);
    conn?.removeEventListener?.('change', changed);
  };
}

/** Wait for ICE gathering to finish, or `ms`, whichever comes first. */
export function gathered(pc: RTCPeerConnection, ms: number): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => { if (pc.iceGatheringState === 'complete') done(); };
    const timer = setTimeout(done, ms);
    pc.addEventListener('icegatheringstatechange', check);
  });
}

type IncomingOffer = { callId: string; peer: string; media: CallMedia; at: number; sdp: string };

export type CallEngine = ReturnType<typeof createCallEngine>;

/**
 * The call limit assumed while this box's own (`[calls] max_call_minutes`) is
 * not known yet, in minutes: the most any node allows (docs/CALLS.md), so an
 * unknown limit never lets a call start that its approval could not cover.
 */
export const ASSUMED_CALL_LIMIT_MINUTES = 240;
/** Room beyond the call limit, so a box approval never ends during the call's last minute. */
export const CALL_WINDOW_MARGIN_MS = 60_000;

/**
 * A node-routed call lives only as long as the box approval: when it ends, the
 * box refuses the call's media and the call dies mid-way. The minutes left on
 * that approval when it would end before a call of `limitMinutes` could (never
 * more than `mostMinutes`, the most a call may last where that is known), or
 * null when it covers the call (or no approval is known).
 */
export function windowEndsBeforeCall(grant: NodeGrantSummary | null | undefined, now: number, limitMinutes?: number | null, mostMinutes?: number | null): number | null {
  if (!grant || !Number.isFinite(grant.expires_at_ms)) return null;
  const limit = Math.min(limitMinutes && limitMinutes > 0 ? limitMinutes : ASSUMED_CALL_LIMIT_MINUTES,
    mostMinutes && mostMinutes > 0 ? mostMinutes : ASSUMED_CALL_LIMIT_MINUTES);
  const left = grant.expires_at_ms - now;
  return left < limit * 60_000 + CALL_WINDOW_MARGIN_MS ? Math.max(0, Math.ceil(left / 60_000)) : null;
}

export function createCallEngine(deps: CallDeps) {
  let view: CallView = IDLE;
  let incomingAt = 0;
  /** When our own offer began to ring there. */
  let ringingAt = 0;
  const seenOffers = new Set<string>();
  // Each waiting card owns its own signalling tally and timeout, never the live media.
  const waiting = new Map<string, {
    view: () => CallView;
    receive: (m: Message, ownId: string) => Promise<void>;
    decline: (shown: CallQuote) => Promise<void>;
    ignore: () => void;
    miss: () => void;
    endStaleRings: () => void;
    note: (message: string) => void;
    dismiss: () => void;
    endLocal: () => void;
    boxStopped: () => void;
    takeIncoming: () => IncomingOffer | null;
  }>();
  const publishWaiting = () => {
    for (const [key, call] of waiting) if (call.view().phase === 'idle') waiting.delete(key);
    deps.onWaiting?.([...waiting.values()].map(c => c.view()));
  };
  let pc: RTCPeerConnection | null = null;
  /** When the box approval this call was placed or answered under ends (display only, for the end line). */
  let grantEnds: { callId: string; at: number } | null = null;
  const noteGrantEnd = (callId: string | null) => {
    const at = deps.grant?.()?.expires_at_ms;
    grantEnds = callId && typeof at === 'number' && Number.isFinite(at) ? { callId, at } : null;
  };
  /** On a node without continuity, the approval this call was admitted under has ended: its node cuts it. */
  const cutByExpiry = (callId: string | null) =>
    deps.callContinuity?.() !== true && callId !== null && grantEnds?.callId === callId && deps.now() >= grantEnds.at;
  /** The minutes left on the box approval when it would end before a call could; never on a node that keeps the call. */
  const windowShort = () => deps.callContinuity?.() === true ? null : windowEndsBeforeCall(deps.grant?.(), deps.now(), deps.callLimitMinutes?.(), deps.callMostMinutes?.());
  /** One free reply, bounded in time like a paid signal; a host call that never returns is unknown. */
  const sendFree = async (peer: string, kind: number, body: Omit<Signal, 'v' | 'call_id'>, targetId: string): Promise<Outcome<CallReceipt>> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<Outcome<CallReceipt>>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, error: { code: 'call_reply_unknown', message: tr('caFreeReplyUnknown') } as ActionError }), SIGNAL_TIMEOUT_MS);
    });
    const sent = Promise.resolve().then(() => deps.sendFree!(peer, kind, JSON.stringify({ v: 1, call_id: targetId, ...body })))
      .catch((error): Outcome<CallReceipt> => ({ ok: false, error: asActionError(error) }));
    try { return await Promise.race([sent, timeout]); } finally { clearTimeout(timer); }
  };
  /** M6 A2: this call's paid-minutes session (outgoing: pays; incoming: watches). */
  let minutes: CallMinutes | null = null;
  let local: MediaStream | null = null;
  let remote: MediaStream | null = null;
  let quote: CallQuote | null = null;
  let offerSdp: string | null = null;
  // Public callId stays stable; each admission has its own node registry id.
  let wireId: string | null = null;
  // Route early answers without treating an in-flight offer as a paid admission.
  let pendingRestartId: string | null = null;
  const admissions = new Set<string>();
  let negotiated = false;
  let answerInFlight = false;
  let restartAttempted = false;
  /** The call (public id) this device answered free: it read no price first, so its later signals read one when needed. */
  let freeAnswered: string | null = null;
  /** What the ringing card said this taken call can cost in all; goes with each of its paid signals. */
  let told: ToldMost | null = null;
  let restartRequested = false;
  /** The connection whose reconnect is waiting for its approval (one ask at a time).
   *  Tied to that connection, so an ask left open when a call ends neither blocks
   *  the next call nor clears its ask when it finally answers. */
  let restartAsking: RTCPeerConnection | null = null;
  /** Whether that ask is our own reconnect request (not an answer to the caller's restart). */
  let restartAskIsRequest = false;
  /** The caller's restart that landed while our own reconnect request was asking: that one approval answers it.
   *  One slot is enough because the caller sends one recovery offer per call (`restartAttempted`); a repeat
   *  replaces it, and the answer is checked again (`eligible`) before anything is paid. While answering the
   *  caller's restart is itself asking, a repeat is dropped: that ask already covers the one offer. */
  let restartOfferWaiting: Signal | null = null;
  let restartAnswerPending = false;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  let ringTimer: ReturnType<typeof setTimeout> | undefined;
  /** M6: reads the node while an outgoing call rings (`watchRinging`). */
  let ringWatch: ReturnType<typeof setTimeout> | undefined;
  let dropTimer: ReturnType<typeof setTimeout> | undefined;
  /** Display only: a refused recovery's text that a heal left showing, cleared when the next drop starts. */
  let healedRefusal: string | null = null;
  let diagnosticTimer: ReturnType<typeof setInterval> | undefined;
  let mediaGeneration = 0;
  const captures = new Set<() => void>();
  let cameraBusy = false;
  let actionGeneration = 0;
  let videoSender: RTCRtpSender | null = null;
  /** The call the owner cancelled while its offer was being prepared or paid. */
  let cancelled: string | null = null;
  /** Our admissions in this call (an offer once it went to the host, and each recovery offer). */
  let own: string[] = [];
  /** Ids `op_end_call` was asked for: each once, unless the owner asks again. */
  const closing = new Set<string>();
  /** Capture the actual host completion, independently of the renderer timeout. */
  const offersInFlight = new Map<string, Promise<Outcome<CallReceipt>>>();
  /** Per displayed call: ids whose end was refused, which the owner may ask again. Another call's answer never touches it. */
  const refusedClose = new Map<string, string[]>();
  /** Removes the network listeners of the current connection (display only). */
  let offNetwork: (() => void) | null = null;
  // Serialises user actions: a double click never pays twice.
  let busy = false;
  /**
   * The one answer or ring being set up: from the owner's press until its
   * signal is on its way. Whatever ends it (`cancelSetup`) marks it cancelled,
   * whether or not an action holds `busy`; after every wait the setup looks
   * here first, and a cancelled one asks for no microphone, sends nothing and
   * pays nothing.
   */
  type Setup = {
    id: number;
    cancelled: boolean;
    /** Who a ring goes to; null for an answer. */
    ringing: string | null;
    media: CallMedia;
    startedFrom: string | null;
    /** The most this Ring may take in all, as its card showed it (offer ceiling + agreed hold); null without minutes. */
    mostMsat: number | null;
    /** The ring's own call card is up: from here the card shows it, not the set-up. */
    carded: boolean;
    /** The signal was handed to the box: from here the call is ended, not only cancelled. */
    sent: boolean;
  };
  let setup: Setup | null = null;
  let setupIds = 0;
  let shownSetup: RingSetup | null = null;
  /** Tell the page when the one Ring set-up starts or ends; nothing else changes what it reads. */
  const publishSetup = () => {
    const s = setup && setup.ringing !== null && !setup.cancelled && !setup.carded ? setup : null;
    if ((s?.id ?? null) === (shownSetup?.id ?? null)) return;
    shownSetup = s ? { id: s.id, peer: s.ringing!, media: s.media, startedFrom: s.startedFrom, mostMsat: s.mostMsat } : null;
    deps.onSetup?.(shownSetup);
  };
  /** One set-up at a time: while one lives, another is refused here (null), whatever the page pressed. */
  const beginSetup = (ringing: string | null, media: CallMedia = 'audio', startedFrom: string | null = null, mostMsat: number | null = null): Setup | null => {
    if (setup && !setup.cancelled) return null;
    setup = { id: ++setupIds, cancelled: false, ringing, media, startedFrom, mostMsat, carded: false, sent: false };
    publishSetup();
    return setup;
  };
  /** Cancel the setup, if one is open, and free the next press from it. Every teardown does this too. */
  const cancelSetup = () => {
    if (!setup) return;
    setup.cancelled = true;
    setup = null;
    actionGeneration++;
    busy = false;
    publishSetup();
  };
  /** Answer was pressed and nothing has gone out yet (most often: the microphone is still being asked for). */
  const answerUnsent = () => view.phase === 'connecting' && !!setup && setup.ringing === null && !setup.sent;

  let audioLive = false;
  let audioQueue = Promise.resolve();
  let backgrounded = false;
  let videoGeneration = 0;

  // Phones (`stopWhenSilenced`): a call out of view, or with a silenced
  // microphone, is hung up after SILENCED_GRACE_MS unless that clears first.
  /** The OS muted our microphone track (the owner's own mute never does). */
  let micMuted = false;
  /** The capture path has heard only digital silence for a while (see callAudio `onSilence`). */
  let micQuiet = false;
  /** Our microphone track ended: it never comes back in this call. */
  let micEnded = false;
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  /** While the grace runs: when the call ends. A change of cause never moves it. */
  let stopEndsAt: number | null = null;
  let offMic: (() => void) | null = null;
  let checkingStop = false;
  /** The engine's own hangup, bound once the engine is built. */
  let stopHangup: () => void = () => {};
  // From the answer on: the phases in which the minutes are paid.
  const stopGuarded = () => view.phase === 'connecting' || view.phase === 'live' || view.phase === 'reconnecting';
  const stopCause = (): CallStopCause | null =>
    backgrounded ? 'background' : micEnded || micMuted || (micQuiet && !view.muted) ? 'microphone' : null;
  const clearStop = () => { clearTimeout(stopTimer); stopTimer = undefined; stopEndsAt = null; };
  const stopNow = (cause: CallStopCause) => {
    clearStop();
    const was = checkingStop;
    checkingStop = true;
    try { set({ stopped: { cause, endsAt: null } }); } finally { checkingStop = was; }
    // The normal hangup: it ends the minutes at once, then ends the call at the host.
    stopHangup();
  };
  const checkStop = () => {
    if (!deps.stopWhenSilenced || checkingStop) return;
    checkingStop = true;
    try {
      if (!stopGuarded()) {
        clearStop();
        // A countdown is never shown for a call that is no longer paid for.
        if (view.stopped && view.stopped.endsAt !== null) set({ stopped: null });
        return;
      }
      // The deadline passed (a phone may deliver the timer late, after it is
      // back in view): the call ends now, whatever changed meanwhile.
      if (stopEndsAt !== null && deps.now() >= stopEndsAt) { stopNow(view.stopped?.cause ?? stopCause() ?? 'background'); return; }
      const cause = stopCause();
      if (!cause) {
        if (stopTimer !== undefined || view.stopped) { clearStop(); set({ stopped: null }); }
        return;
      }
      if (micEnded) { stopNow(cause); return; }
      if (stopTimer === undefined) {
        const callId = view.callId;
        stopEndsAt = deps.now() + SILENCED_GRACE_MS;
        stopTimer = setTimeout(() => {
          stopTimer = undefined;
          stopEndsAt = null;
          // The deadline is reached: the call ends, never runs on past it.
          if (view.callId === callId && stopGuarded()) stopNow(stopCause() ?? view.stopped?.cause ?? cause);
        }, SILENCED_GRACE_MS);
        set({ stopped: { cause, endsAt: stopEndsAt } });
      } else if (view.stopped?.cause !== cause || view.stopped?.endsAt !== stopEndsAt) {
        // Another cause keeps the deadline already running; the countdown shows that one.
        set({ stopped: { cause, endsAt: stopEndsAt } });
      }
    } finally { checkingStop = false; }
  };
  /** Follow the OS's mute and end of our microphone track (phones only). */
  const watchMic = (stream: MediaStream) => {
    offMic?.();
    offMic = null;
    micMuted = false;
    micQuiet = false;
    micEnded = false;
    if (!deps.stopWhenSilenced) return;
    const tracks = stream.getAudioTracks();
    // A track the OS already muted fires no 'mute' event.
    micMuted = tracks.some((t) => t.muted === true && t.readyState !== 'ended');
    const mute = () => { if (local === stream) { micMuted = true; checkStop(); } };
    const unmute = () => { if (local === stream) { micMuted = tracks.some((t) => t.muted === true && t.readyState !== 'ended'); checkStop(); } };
    const ended = () => { if (local === stream) { micEnded = true; checkStop(); } };
    for (const t of tracks) {
      t.addEventListener?.('mute', mute);
      t.addEventListener?.('unmute', unmute);
      t.addEventListener?.('ended', ended);
    }
    offMic = () => {
      for (const t of tracks) {
        t.removeEventListener?.('mute', mute);
        t.removeEventListener?.('unmute', unmute);
        t.removeEventListener?.('ended', ended);
      }
    };
  };
  const updateAudio = (live: boolean) => {
    if (!deps.audioSession || live === audioLive) return;
    audioLive = live;
    const callId = view.callId;
    // Preserve stop/start ordering if a native activation is still in flight.
    audioQueue = audioQueue.then(async () => {
      if (live && (!audioLive || view.callId !== callId)) return;
      await deps.audioSession!(live);
    }).catch(() => {
      if (view.callId === callId && live === audioLive) {
        // A local policy failure must not trigger a paid hangup or ICE restart.
        view = { ...view, error: live
          ? tr('caCouldNotUpdateBackgroundAudioKeepTheAppOpen')
          : tr('caCouldNotReleaseCallAudioCloseTheAppIf') };
        deps.onView(view);
      }
    });
  };

  const set = (patch: Partial<CallView>) => {
    view = { ...view, ...patch, state: callState(patch.phase ?? view.phase) };
    // Repair keeps the same media running. Hold its session until teardown,
    // but never acquire one for a connection that has not reached Live.
    updateAudio(pc !== null && (view.phase === 'live' ||
      (view.phase === 'reconnecting' && view.liveAt !== null)));
    deps.onView(view);
    checkStop();
  };
  const active = () => view.phase !== 'idle' && view.phase !== 'ended';

  const teardown = () => {
    offNetwork?.();
    offNetwork = null;
    mediaGeneration++;
    cancelSetup();
    actionGeneration++;
    busy = false;
    cameraBusy = false;
    wireId = null;
    pendingRestartId = null;
    clearTimeout(priceRetryTimer);
    priceRetries = 0;
    restartQueued = [];
    admissions.clear();
    pendingPeerEnds.clear();
    negotiated = false;
    answerInFlight = false;
    told = null;
    restartAttempted = false;
    restartRequested = false;
    restartAnswerPending = false;
    restartAsking = null;
    restartAskIsRequest = false;
    restartOfferWaiting = null;
    clearTimeout(restartTimer);
    restartTimer = undefined;
    captures.forEach((cancel) => cancel());
    // A last look at the audio engine before it closes; the ended view that follows carries it.
    const lastAudio = pc ? audioSeen(pc) : null;
    if (lastAudio) view = { ...view, audio: lastAudio };
    clearInterval(diagnosticTimer);
    diagnosticTimer = undefined;
    clearTimeout(ringTimer);
    ringTimer = undefined;
    clearTimeout(ringWatch);
    ringWatch = undefined;
    clearTimeout(dropTimer);
    dropTimer = undefined;
    clearStop();
    offMic?.();
    offMic = null;
    micMuted = false;
    micQuiet = false;
    micEnded = false;
    videoSender = null;
    const oldPc = pc;
    pc = null;
    if (oldPc) {
      oldPc.ontrack = null;
      oldPc.onconnectionstatechange = null;
      oldPc.oniceconnectionstatechange = null;
    }
    // Release capture before any transport operation can fail.
    for (const track of new Set([...(local?.getTracks() ?? []), ...(remote?.getTracks() ?? [])])) {
      try { track.stop(); } catch { /* Continue releasing the other devices. */ }
    }
    try { oldPc?.close(); } catch { /* Already detached; capture is off. */ }
    local = null;
    remote = null;
    offerSdp = null;
    deps.onStreams(null, null);
    updateAudio(false);
  };
  /** Ask the host to end each admission once; the worst answer is what the card says. */
  const closeAdmissions = async (ids: string[], callId: string | null) => {
    const endCall = deps.endCall;
    const todo = ids.filter((id) => !closing.has(id));
    if (!endCall || todo.length === 0) return;
    todo.forEach((id) => closing.add(id));
    if (view.callId === callId) set({ close: { status: 'closing', message: null } });
    let worst: CallClose = { status: 'closed', message: null };
    const refused: string[] = [];
    for (const id of todo) {
      const cap = quote ? signalCost(quote) : 0;
      if (view.callId === callId) owe(cap);
      // Snapshot overlap before awaiting endCall: either reply can arrive first.
      const offer = offersInFlight.get(id);
      const ask = async (): Promise<Outcome<OpView>> => {
        try { return await endCall(id); } catch (error) { return { ok: false, error: asActionError(error) }; }
      };
      let r = await ask();
      if (!r.ok && r.error.code === 'call_not_found' && offer) {
        const result = await offer;
        // Only positive non-dispatch evidence can avoid the second host check.
        // Paid/unknown errors and thrown IPC failures all retain cleanup intent.
        if (result.ok || !provenUnpaid(result.error.code)) r = await ask();
      }
      const c = closeOutcome(r);
      if (c.status === 'refused') refused.push(id);
      if (CLOSE_RANK[c.status] > CLOSE_RANK[worst.status]) worst = c;
      if (view.callId === callId) {
        const unknown = c.status === 'unknown' || (!r.ok && r.error.code !== 'call_not_found' && !provenUnpaid(r.error.code));
        set({ pendingCount: view.pendingCount - 1, pendingMsat: view.pendingMsat - cap,
          paidMsat: view.paidMsat + (r.ok && r.value.kind === 'call_hangup' ? r.value.paid_msat ?? 0 : 0),
          unknownCount: view.unknownCount + Number(unknown), unknownMsat: view.unknownMsat + (unknown ? cap : 0) });
      }
    }
    if (callId) {
      // Only this call's own entry: a late answer for call A never clears call B's "Try ending it again".
      const left = (refusedClose.get(callId) ?? []).filter((id) => !todo.includes(id)).concat(refused);
      if (left.length) refusedClose.set(callId, left); else refusedClose.delete(callId);
    }
    if (view.callId === callId) set({ close: worst });
  };
  const admissionOps = new Map<string, Map<string, string>>();
  /** Their hangup for one of our offers, waiting for that offer's receipt to bring the host-bound op id. */
  const pendingPeerEnds = new Map<string, { callId: string; reason: HangupReason }>();
  /**
   * Their side ended our call while it still rang: nobody answered. A ringing
   * callee has no hang-up button (Decline sends nothing), so only an explicit
   * `declined` (or `busy`) is said as such; anything else is "No answer".
   */
  const peerEndReason = (reason: HangupReason): HangupReason =>
    view.outgoing && view.phase === 'ringing' && reason === 'hangup' ? 'timeout' : reason;
  const closeAdmission = (operationId: string, peer: string, callId: string): Promise<void> =>
    deps.closeAdmission?.(operationId, peer, callId).catch(() => { /* Host preserves the fence on storage failure. */ }) ?? Promise.resolve();
  /**
   * An end without a reason, its card line worded on each read (the language may change while the card is up).
   * `error` keeps what it always said, for everything else that reads it.
   */
  const endSaying = (words: () => string, raw?: string, error: string = words()) => end(null, error, raw === undefined ? { words } : { words, raw });
  /**
   * The host's or node's own words: a plain generic line on the card, and the words themselves only under Details.
   * The app's own wait running out (an unknown outcome) is worded by the app, so it stays the line.
   */
  const endRawly = (generic: CopyKey, raw: string) => raw === tr('caTheNodeDidNotAnswerInTimeThePayment')
    ? endSaying(() => tr('caTheNodeDidNotAnswerInTimeThePayment'))
    : endSaying(() => tr(generic), raw, raw);
  /** Local teardown validates identity only; op_end_call performs node-confirmed cleanup. */
  /** `end` is tearing the call down (its own media close reports back meanwhile). */
  let ending = false;
  /**
   * An incoming call is missed when it ends before its answer went out, whatever phase it ended
   * in (ringing, or answered and waiting for the microphone): the ring ran out or the caller gave
   * up. It is not missed when the owner declined it or hung up themself, nor when the app refused
   * the owner's own Answer press with its reason on the card in front of them. These mark which
   * call's answer was handed to the box, which call the owner ended, and which Answer was refused.
   */
  // Each names one person's call (`peer:call id`): another caller may use the same id. Reset when a call rings in.
  let answerOut: string | null = null;
  let ownerEnded: string | null = null;
  let answerRefused: string | null = null;
  const callKey = (callId: string | null | undefined = view.callId) => (callId && view.peer ? `${view.peer.toLowerCase()}:${callId}` : null);
  const resetMarks = () => { answerOut = null; ownerEnded = null; answerRefused = null; };
  const missedNow = (reason: HangupReason | null): boolean => {
    const key = callKey();
    return !!key && !view.outgoing && !view.silenced && view.phase !== 'idle' && view.phase !== 'ended' && reason !== 'declined'
      && answerOut !== key && ownerEnded !== key && answerRefused !== key;
  };
  const end = (reason: HangupReason | null, error: string | null = null, opts: { record?: boolean; missed?: boolean; endAtHost?: boolean; confirmed?: string; errorKey?: EndKey; words?: () => string; raw?: string } = {}) => {
    ending = true;
    try { endNow(reason, error, opts); } finally { ending = false; }
  };
  const endNow = (reason: HangupReason | null, error: string | null, opts: { record?: boolean; missed?: boolean; endAtHost?: boolean; confirmed?: string; errorKey?: EndKey; words?: () => string; raw?: string }) => {
    if (opts.missed !== false && missedNow(reason) && view.callId && view.peer) {
      deps.onMissed?.({ callId: view.callId, peer: view.peer, media: view.media, at: incomingAt });
    }
    const { record = true, endAtHost = true, confirmed } = opts;
    const peer = view.peer;
    const operations = [...(view.callId ? admissionOps.get(view.callId) ?? [] : [])];
    if (view.callId) admissionOps.delete(view.callId);
    // The admission the host confirmed closed (their bound hangup) is not ended again; the rest are.
    const ids = own.filter((id) => id !== confirmed);
    const callId = view.callId;
    own = [];
    // Stop paying minutes at once; keep reading the node until it releases the reservation.
    const session = minutes;
    minutes = null;
    teardown();
    healedRefusal = null;
    // Ending at the host starts now, though it waits for local teardown: a result
    // that arrives meanwhile is End's to answer, so the card says it is closing.
    const closingNow = endAtHost && !!deps.endCall && ids.some((id) => !closing.has(id));
    // A stop that already ended the call stays said; one still in its grace does not.
    set({ phase: 'ended', reason, error, errorKey: opts.errorKey ?? null, endWords: opts.words ?? null, endRaw: opts.raw ?? null, timeUsedUp: view.minutes ? paidTimeUsedUp(view.minutes, deps.now()) : null, interruptedUntil: null, camera: false, muted: false, micSilent: false, offline: false, dropAt: null, recoveryError: null,
      stopped: view.stopped?.endsAt === null ? view.stopped : null,
      ...(closingNow ? { close: { status: 'closing' as const, message: null } } : {}) });
    if (session) { if (view.outgoing) session.finish(); else session.dispose(); }
    const recorded = record && peer ? Promise.all(operations.map(([operationId, wireCallId]) => closeAdmission(operationId, peer, wireCallId))) : Promise.resolve();
    if (endAtHost && ids.length) void recorded.then(() => closeAdmissions(ids, callId));
  };

  const acquireMedia = (constraints: MediaStreamConstraints, timeoutMs = MEDIA_TIMEOUT_MS): Promise<MediaStream> => new Promise((resolve, reject) => {
    let settled = false;
    const finish = () => {
      settled = true;
      clearTimeout(timer);
      captures.delete(cancel);
    };
    const cancel = (timedOut = false) => { finish(); reject(Object.assign(new Error(MEDIA_ERROR()), timedOut ? { timedOut } : {})); };
    const timer = setTimeout(() => cancel(true), timeoutMs);
    captures.add(cancel);
    // getUserMedia cannot be aborted. Stop any stream delivered after timeout/cancel.
    Promise.resolve().then(() => settled ? null : deps.getUserMedia(constraints)).then((stream) => {
      if (!stream) return;
      if (settled) { stream.getTracks().forEach((t) => t.stop()); return; }
      finish();
      resolve(stream);
    }, (error) => { if (!settled) { finish(); reject(error); } });
  });

  /**
   * The node-routed engine's codecs so far, added to what this call already
   * used (a reconnect builds a fresh engine). Null when nothing changed.
   */
  const audioSeen = (conn: RTCPeerConnection): CallView['audio'] => {
    try {
      const read = (conn as RTCPeerConnection & { audioDiagnostics?: () => CallAudioDiagnostics | null }).audioDiagnostics;
      const now = typeof read === 'function' ? read.call(conn) : null;
      if (!now) return null;
      const before = view.audio ?? { sent: [], received: [], contextRate: null };
      const merged = {
        sent: [...new Set([...before.sent, ...now.sent])],
        received: [...new Set([...before.received, ...now.received])],
        contextRate: now.contextRate ?? before.contextRate,
      };
      const same = merged.sent.join() === before.sent.join() && merged.received.join() === before.received.join() && merged.contextRate === before.contextRate;
      return same && view.audio ? null : merged;
    } catch { return null; }
  };

  const readConnection = async (conn: RTCPeerConnection) => {
    const audio = pc === conn ? audioSeen(conn) : null;
    if (audio) set({ audio });
    try {
      const stats = await conn.getStats();
      if (pc !== conn) return;
      let pair: RTCIceCandidatePairStats | undefined;
      stats.forEach((stat) => {
        if (stat.type === 'transport' && stat.selectedCandidatePairId) pair = stats.get(stat.selectedCandidatePairId);
      });
      // Older WebKit reports the selected/nominated pair without a transport row.
      if (!pair) stats.forEach((stat) => {
        if (stat.type === 'candidate-pair' && (stat.selected || (stat.nominated && stat.state === 'succeeded'))) pair = stat;
      });
      if (!pair) return;
      const localType = stats.get(pair.localCandidateId)?.candidateType;
      const remoteType = stats.get(pair.remoteCandidateId)?.candidateType;
      const types = ['host', 'srflx', 'prflx', 'relay'];
      set({ connection: { local: types.includes(localType) ? localType : 'unknown', remote: types.includes(remoteType) ? remoteType : 'unknown' } });
    } catch { /* Diagnostics must never affect a call on webviews without stats. */ }
  };

  const connected = (conn: RTCPeerConnection) => {
    if (pc !== conn || !active()) return;
    void readConnection(conn);
    clearInterval(diagnosticTimer);
    diagnosticTimer = setInterval(() => { void readConnection(conn); }, 2_000);
    clearTimeout(dropTimer);
    dropTimer = undefined;
    clearTimeout(restartTimer);
    restartTimer = undefined;
    // A real heal (the media back after a drop) gives the next drop its own price
    // reads. A reconcile of a connection that never dropped, as after a refused
    // reconnect, is no heal: its bound and its pending retry stay.
    if (view.phase === 'reconnecting') {
      clearTimeout(priceRetryTimer);
      priceRetries = 0;
    }
    // Healed: the refusal stays said while live; it is remembered so the next drop starts without it.
    if (view.recoveryError !== null) { healedRefusal = view.recoveryError; set({ recoveryError: null }); }
    if (view.phase !== 'live') {
      clearTimeout(ringTimer);
      set({ phase: 'live', liveAt: view.liveAt ?? deps.now(), dropAt: null });
    }
  };

  const reconcileConnection = (conn: RTCPeerConnection) => {
    // ICE can fail before WebKit updates the aggregate connection state.
    if (pc !== conn || conn.connectionState !== 'connected' ||
        ['failed', 'disconnected', 'closed'].includes(conn.iceConnectionState)) return false;
    connected(conn);
    return true;
  };

  const recoveryRefused = (conn: RTCPeerConnection, error: string) => {
    if (pc !== conn) return;
    set({ error });
    set({ recoveryError: error });
    // A peer can request recovery after our transport has already healed;
    // refusing it will not trigger another connection-state event.
    reconcileConnection(conn);
  };

  const pauseVideo = () => {
    const stream = local;
    if (!stream || view.media !== 'video') return;
    stream.getVideoTracks().forEach((track) => { track.stop(); stream.removeTrack(track); });
    set({ camera: false });
    void videoSender?.replaceTrack(null).catch(() => { /* Capture is already off. */ });
    deps.onStreams(local, remote);
  };

  const open = async (media: CallMedia, mediaTimeoutMs?: number) => {
    const generation = mediaGeneration;
    const videoRequest = videoGeneration;
    const stream = await acquireMedia({ audio: true, video: media === 'video' }, mediaTimeoutMs);
    if (generation !== mediaGeneration) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error(MEDIA_ERROR());
    }
    local = stream;
    watchMic(stream);
    const conn = deps.peerConnection({ iceServers: deps.iceServers?.() ?? [] });
    pc = conn;
    stream.getTracks().forEach((t) => {
      const sender = conn.addTrack(t, stream);
      if (t.kind === 'video') videoSender = sender ?? null;
    });
    if (backgrounded || videoRequest !== videoGeneration) pauseVideo();
    conn.ontrack = (e) => {
      if (pc !== conn) return;
      remote = e.streams[0] ?? new MediaStream([e.track]);
      deps.onStreams(local, remote);
    };
    const connectionChanged = (state: string) => {
      if (pc !== conn) return;
      if (state === 'connected') {
        connected(conn);
      } else if (state === 'disconnected' || state === 'failed') {
        reconnect(conn);
        if (state === 'failed') void restart(conn);
        else if (restartTimer === undefined && !restartAttempted && !restartRequested) {
          restartTimer = setTimeout(() => { restartTimer = undefined; void restart(conn); }, RESTART_DELAY_MS);
        }
      } else if (state === 'closed') {
        // M6: the node admits call audio only once the first minute is paid.
        if (deps.routed && (conn as { endDetail?: string | null }).endDetail === NOT_PAID) end('unpaid', tr('caMinutesNotPaidInTime'));
        else if (deps.routed && (conn as { endDetail?: string | null }).endDetail === SEAL_ENDED) end('failed', tr('caCallSealEnded'), { errorKey: 'caCallSealEnded' });
        // Half a minute without anything from them: said, where a call was running.
        else if (deps.routed && (conn as { endDetail?: string | null }).endDetail === NO_SOUND && view.liveAt !== null) end('failed', tr('caTheNodeMediaLinkClosed'), { errorKey: 'callEndNoSound' });
        else end('failed', deps.routed ? tr('caTheNodeMediaLinkClosed') : tr('caTheDirectConnectionClosed'));
      }
    };
    conn.onconnectionstatechange = () => connectionChanged(conn.connectionState);
    // WKWebView versions may report ICE failure before aggregate connectionState.
    conn.oniceconnectionstatechange = () => {
      const state = conn.iceConnectionState;
      if (state === 'failed' || state === 'disconnected' || state === 'closed') connectionChanged(state);
      else if ((state === 'connected' || state === 'completed') && conn.connectionState === 'connected') connectionChanged('connected');
    };
    // Node-routed media: frozen or lost media past a few seconds is said as Reconnecting, until it is back or
    // the link's own grace ends the call. A display field only: the phase stays as it is, so no recovery path
    // (restart, signal, payment) can see it; the adapter's grace timer still owns the end.
    (conn as { oninterruption?: ((endsAt: number | null) => void) | null }).oninterruption = (endsAt) => {
      if (pc !== conn || !active() || ending) return;
      if ((view.interruptedUntil ?? null) !== endsAt) set({ interruptedUntil: endsAt });
    };
    // Network events are display only: they set view.offline for the call panel's note, and never
    // call reconnect()/restart() or touch anything those or the answer path read.
    offNetwork?.();
    offNetwork = watchNetwork(
      () => { if (pc === conn && active()) set({ offline: true }); },
      () => { if (pc === conn && view.offline) set({ offline: false }); },
    );
    deps.onStreams(local, null);
    return conn;
  };

  /**
   * The tally only: an owed signal (a hangup the engine has decided to send)
   * is pending from that moment, before the call ends, so the ended card
   * never says "paid nothing" while it is owed. Not published here: the
   * end() that follows publishes it. Its pay() is then passed `owed`.
   */
  const owe = (maxMsat: number) => {
    view = { ...view, pendingCount: view.pendingCount + 1, pendingMsat: view.pendingMsat + maxMsat };
  };

  const pay = async (kind: number, body: Omit<Signal, 'v' | 'call_id'>, maxMsat: number, targetId = wireId ?? view.callId, owner: { peer: string | null; callId: string | null; told?: ToldMost | null } = { peer: view.peer, callId: view.callId, told }, owed = false, minutes?: MinutesConsent, maxHangupMsat?: number) => {
    const { peer, callId } = owner;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<Outcome<CallReceipt>>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, error: {
        code: 'spend_unknown',
        message: tr('caTheNodeDidNotAnswerInTimeThePayment'),
      } }), SIGNAL_TIMEOUT_MS);
    });
    // The tally only: what reached this call's paid / unknown totals. A signal
    // is pending from before the race until it settles; then it moves (one
    // update) into paid, unknown, or nothing. Paid for certain without a
    // receipt counts at its cap ("up to"); anything else not proven unpaid is
    // unknown (count + cap). Never cleared by ending the call.
    const counted = view.callId === callId;
    if (counted && !owed) set({ pendingCount: view.pendingCount + 1, pendingMsat: view.pendingMsat + maxMsat });
    /** Where one settled signal goes: paid (how much, and the receipt's price as a floor), unknown, or nothing (proven unpaid). */
    const place = (outcome: Outcome<CallReceipt> | null, code: string): { paid: number; floor: number; unknown: boolean } =>
      outcome?.ok ? { paid: outcome.value.total_msat, floor: outcome.value.amount_msat, unknown: false }
        : code === 'payment_settled_undelivered' || code === 'failed_paid' ? { paid: maxMsat, floor: 0, unknown: false }
        : { paid: 0, floor: 0, unknown: !(deps.provenUnpaid ?? provenUnpaid)(code) };
    /** True when this signal was counted as unknown on this call's own totals. */
    const tally = (outcome: Outcome<CallReceipt> | null, code: string): boolean => {
      if (!counted || view.callId !== callId) return false;
      const to = place(outcome, code);
      const next: Partial<CallView> = { pendingCount: view.pendingCount - 1, pendingMsat: view.pendingMsat - maxMsat };
      if (to.paid) next.paidMsat = view.paidMsat + to.paid;
      if (to.floor) next.paidFloorMsat = (view.paidFloorMsat ?? 0) + to.floor;
      if (to.unknown) {
        next.unknownCount = view.unknownCount + 1;
        next.unknownMsat = view.unknownMsat + maxMsat;
      }
      set(next);
      return to.unknown;
    };
    /**
     * The host's own answer to a signal the wait gave up on. It was counted
     * unknown then, which was true; this moves that one count, once, to where
     * the answer puts it. Only on the call it belongs to (by call id): a card
     * that was closed or replaced by another call gets nothing.
     */
    const settleLate = (outcome: Outcome<CallReceipt>) => {
      if (view.callId !== callId) return;
      const to = place(outcome, outcome.ok ? '' : outcome.error.code);
      if (to.unknown) return;
      set({ unknownCount: view.unknownCount - 1, unknownMsat: view.unknownMsat - maxMsat, paidMsat: view.paidMsat + to.paid,
        ...(to.floor ? { paidFloorMsat: (view.paidFloorMsat ?? 0) + to.floor } : {}) });
    };
    let r: Outcome<CallReceipt>;
    let signal: Promise<Outcome<CallReceipt>> | undefined;
    try {
      signal = Promise.resolve().then(() => deps.signal(peer!, kind,
        JSON.stringify({ v: 1, call_id: targetId!, ...body }), maxMsat, minutes, maxHangupMsat, ...(owner.told ? [owner.told] as const : [])))
        .catch((error): Outcome<CallReceipt> => ({ ok: false, error: asActionError(error) })).then(result => {
        const operationId = result.ok ? result.value.operation_id
          : result.error.operation_id;
        if (kind === CALL_OFFER && operationId && (result.ok || !provenUnpaid(result.error.code))) {
          if (view.callId !== callId || !active()) closeAdmission(operationId, peer!, targetId!);
          else {
            const operations = admissionOps.get(callId!) ?? new Map<string, string>();
            operations.set(operationId, targetId!);
            admissionOps.set(callId!, operations);
            const pendingEnd = pendingPeerEnds.get(operationId);
            if (pendingEnd?.callId === targetId) end(peerEndReason(pendingEnd.reason), null, peerEnd(targetId!));
          }
        }
        return result;
      });
      if (kind === CALL_OFFER) {
        offersInFlight.set(targetId!, signal);
        void signal.then(() => offersInFlight.delete(targetId!));
      }
      r = await Promise.race([signal, timeout]);
    } catch (error) {
      // A rejection after dispatch may still have paid: counted, then rethrown unchanged.
      tally(null, asActionError(error).code);
      throw error;
    } finally { clearTimeout(timer); }
    const unknown = tally(r, r.ok ? '' : r.error.code);
    // Counted unknown: the host may still answer (the wait above can end first).
    // Its own answer, when it is the same unknown, changes nothing.
    if (unknown) void signal.then(settleLate, () => {});
    return r;
  };

  /**
   * This call's live signal price: the one read for it, or, on a call answered
   * free (which read none before answering), one read now, bounded in time.
   * Null when none can be read: then nothing is sent, and the caller says so.
   */
  const livePrice = async (callId: string | null, peer: string | null): Promise<CallQuote | null> => {
    if (quote) return quote;
    if (callId === null || peer === null || freeAnswered !== callId) return null;
    const q = await readPrice(peer);
    if (view.callId !== callId) return null;
    if (q) quote ??= q;
    return quote;
  };
  /** One usable live signal price from this contact, bounded in time; null otherwise. Bound to no view. */
  const readPrice = async (peer: string): Promise<CallQuote | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), SIGNAL_TIMEOUT_MS); });
    const read = Promise.resolve().then(() => deps.quote(peer)).catch(() => null);
    const q = await Promise.race([read, late]).finally(() => clearTimeout(timer));
    return q?.ok && answerCost(q.value) !== null ? q.value : null;
  };
  /** A free-answered call whose hangup is being priced: its card is neither dismissed nor replaced meanwhile. */
  let hangupPricing: string | null = null;
  /** A reconnect waiting for its price: nothing of the recovery is spent until there is one. */
  let restartPricing = false;
  /** Reconnects asked for while a price was being read: run once it is read, or retried with it. */
  let restartQueued: (() => void)[] = [];
  /** How many times this drop's reconnect price was read again after a failed read. Reset when the call heals. */
  let priceRetries = 0;
  let priceRetryTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * The price a reconnect of a call answered free needs. True: there is one, go
   * ahead. False: not now. A reconnect asked for meanwhile is kept and runs
   * after this read; a failed read is said, and retried (`again` and the kept
   * ones) after a bounded backoff while the call is live and still on this
   * connection. Nothing of the recovery is spent before a price exists.
   */
  const restartPrice = async (conn: RTCPeerConnection, again: () => void): Promise<boolean> => {
    if (quote) return true;
    if (restartPricing) { restartQueued.push(again); return false; }
    restartPricing = true;
    const priced = await livePrice(view.callId, view.peer).finally(() => { restartPricing = false; });
    const queued = restartQueued;
    restartQueued = [];
    if (pc !== conn || !active()) return false;
    if (priced) { queued.forEach((run) => run()); return true; }
    recoveryRefused(conn, tr('caCallPriceUnreadNothingPaid'));
    if (priceRetries < PRICE_RETRY_MS.length) {
      const delay = PRICE_RETRY_MS[priceRetries++];
      clearTimeout(priceRetryTimer);
      priceRetryTimer = setTimeout(() => { if (pc === conn && active()) [again, ...queued].forEach((run) => run()); }, delay);
    }
    return false;
  };
  /** A recovery step went out: a refusal said earlier for this drop is no longer true. */
  const recoveryWent = () => {
    if (view.recoveryError === null) return;
    set({ recoveryError: null, ...(view.error === view.recoveryError ? { error: null } : {}) });
  };

  const reconnect = (conn: RTCPeerConnection) => {
    if (pc !== conn || !active()) return;
    clearTimeout(ringTimer);
    set({ phase: 'reconnecting' });
    // Display only: when this drop ends the call, and whether its one recovery was already spent.
    // A new drop: an earlier drop's refused-recovery words (still the error) are not this drop's (display only).
    if (dropTimer === undefined) {
      set({ dropAt: deps.now() + RECONNECT_GRACE_MS, recoveryUsedBefore: view.recoveryUsed, ...(healedRefusal !== null && view.error === healedRefusal ? { error: null } : {}) });
      healedRefusal = null;
    }
    if (dropTimer === undefined) dropTimer = setTimeout(() => {
      if (pc === conn && !reconcileConnection(conn)) end('failed', view.error ?? tr('caTheConnectionWasLostCheckThatBothAppsHave'));
    }, RECONNECT_GRACE_MS);
  };

  const restart = async (conn: RTCPeerConnection) => {
    if (pc !== conn || !negotiated || restartAttempted || restartRequested) return;
    if (!quote && freeAnswered !== view.callId) return;
    // A drop that heals before this reconnect asks or sends spends nothing: the
    // price read and the approval below can both outlast it.
    const dropped = view.phase === 'reconnecting';
    // A call answered free reads its price first. Without one nothing is sent and
    // nothing of the recovery is spent; it is tried again while the drop lasts.
    if (!quote) {
      const again = () => { if (pc === conn && view.phase === 'reconnecting') void restart(conn); };
      if (!await restartPrice(conn, again)) return;
      if (pc !== conn || restartAttempted || restartRequested) return;
      if (dropped && view.phase !== 'reconnecting') return;
    }
    const q = quote!;
    // Whenever this reconnect needs an approval, it asks first, before the
    // recovery counts as used: a refused or lapsed approval keeps it for the
    // next try. A call answered free was never approved, so it always asks. On a
    // node that keeps the call, a paid callee's reconnect request goes on the
    // call's own authority (the host decides) and asks nothing.
    const continuity = !view.outgoing && deps.callContinuity?.() === true;
    const askedFirst = !!deps.authorize && ((!view.outgoing && freeAnswered === view.callId) || !continuity);
    if (askedFirst) {
      if (restartAsking === conn) return;
      restartAsking = conn;
      restartAskIsRequest = true;
      let approved = false;
      let failure: string | null = null;
      try {
        approved = await deps.authorize!();
      } catch (error) {
        failure = recoveryFailed(error);
      } finally {
        if (restartAsking === conn) { restartAsking = null; restartAskIsRequest = false; }
      }
      if (pc !== conn) return;
      const waiting = restartOfferWaiting;
      restartOfferWaiting = null;
      if (restartAttempted || restartRequested) return;
      if (failure !== null || !approved) {
        recoveryRefused(conn, failure ?? tr('caCallRecoveryNeedsSpendingApproval'));
        return;
      }
      // The caller's restart landed while we asked: this approval answers it,
      // and no paid reconnect request is sent.
      if (waiting && !view.outgoing) { await answerRestart(waiting, true); return; }
      if (dropped && view.phase !== 'reconnecting') return;
    }
    // Only the original caller creates offers, so simultaneous failure cannot
    // produce glare or two fresh admission charges. The callee can request it.
    // The caller's recovery counts as used only once its own checks pass.
    if (!view.outgoing) {
      restartRequested = true;
      set({ recoveryUsed: true });
    }
    try {
      if (pc !== conn) return;
      if (!view.outgoing) {
        const r = await pay(CALL_ICE, { candidate: '', sdp_mid: RESTART_REQUEST_MID }, signalCost(q));
        if (!r.ok) recoveryRefused(conn, r.error.message);
        else if (pc === conn) recoveryWent();
        return;
      }
      if (q.offer_msat === null) { reconcileConnection(conn); return; }
      // The node caps each call payment by the call's pinned per-block ceiling,
      // and by the grant's per-call maximum only when the owner chose it.
      const grant = deps.grant?.();
      if (grant && q.call_total_msat !== null && q.call_total_msat > grant.remaining_msat) {
        recoveryRefused(conn, tr('caTheRemainingNodeGrantCannotCoverCallRecoveryAsk'));
        return;
      }
      const recoveryLimit = grant ? callPerPaymentMax(grant) : null;
      if (recoveryLimit !== null && callPerPaymentNeed(q, false) > recoveryLimit) {
        recoveryRefused(conn, tr('caThisCallNeedsUpToPerPaymentYourNodeGrantAllows', amount(callPerPaymentNeed(q, false), 'up'), amount(recoveryLimit, 'down')));
        return;
      }
      const recoveryHangupCap = hangupOverMessageCap(q, grant);
      if (recoveryHangupCap !== null) {
        recoveryRefused(conn, hangupOverMessageCapCopy(q, recoveryHangupCap));
        return;
      }
      restartAttempted = true;
      set({ recoveryUsed: true });
      const id = (deps.newCallId ?? newCallId)();
      if (admissions.has(id)) throw new Error(tr('caCouldNotAllocateAFreshCallIdForRecovery'));
      conn.restartIce?.();
      const offer = await conn.createOffer({ iceRestart: true });
      if (pc !== conn) return;
      await conn.setLocalDescription(offer);
      if (pc !== conn) return;
      await gathered(conn, GATHER_MS);
      if (pc !== conn) return;
      pendingRestartId = id;
      restartAnswerPending = true;
      own.push(id);
      const sdp = `${conn.localDescription!.sdp.trimEnd()}\r\n${RESTART_ATTRIBUTE}${view.callId}\r\n`;
      const r = await pay(CALL_OFFER, { media: view.media, sdp }, q.offer_msat + q.offer_max_routing_fee_msat, id, undefined, false, undefined, signalCost(q));
      if (pc !== conn) return;
      if (r.ok) {
        wireId = id;
        admissions.add(id);
        recoveryWent();
      } else {
        restartAnswerPending = false;
        if (provenUnpaid(r.error.code)) own = own.filter((call) => call !== id);
        recoveryRefused(conn, r.error.code === 'call_admission_open' ? RECOVERY_CLOSING : r.error.message);
      }
    } catch (error) {
      if (pc === conn) restartAnswerPending = false;
      recoveryRefused(conn, recoveryFailed(error));
    } finally {
      if (pc === conn) pendingRestartId = null;
    }
  };

  /** `approvedAlready`: our own reconnect request's approval, given while this restart waited, answers it. */
  const answerRestart = async (signal: Signal, approvedAlready = false) => {
    const conn = pc;
    const eligible = () => !!conn && pc === conn && negotiated && !view.outgoing && !restartAttempted && active() &&
        restartParent(signal.sdp!) === view.callId && !admissions.has(signal.call_id) && signal.media === view.media;
    if (!eligible() || (!quote && freeAnswered !== view.callId)) return;
    // A call answered free reads its price before it takes the restart: without
    // one the restart is not applied and the recovery is not spent.
    if (!quote) {
      if (!await restartPrice(conn!, () => void answerRestart(signal))) return;
      if (!eligible()) return;
    }
    const q = quote!;
    if (!conn) return;
    // Answering the caller's restart is a new paid answer, so it asks first, as
    // the outbound reconnect request does: a refused or lapsed approval keeps
    // the one recovery for the next try. One ask at a time; the call is checked
    // again once the answer is in.
    const askedFirst = !!deps.authorize && !approvedAlready;
    if (askedFirst) {
      if (restartAsking === conn) {
        // Our own reconnect request is asking: its one approval answers this restart.
        if (restartAskIsRequest) restartOfferWaiting = signal;
        return;
      }
      restartAsking = conn;
      restartAskIsRequest = false;
      let approved = false;
      try {
        approved = await deps.authorize!();
      } catch (error) {
        if (restartAsking === conn) restartAsking = null;
        if (eligible()) recoveryRefused(conn, recoveryFailed(error));
        return;
      }
      if (restartAsking === conn) restartAsking = null;
      if (!eligible()) return;
      if (!approved) {
        recoveryRefused(conn, tr('caCallRecoveryNeedsSpendingApproval'));
        return;
      }
    }
    restartAttempted = true;
    reconnect(conn);
    set({ recoveryUsed: true });
    try {
      if (pc !== conn) return;
      wireId = signal.call_id;
      admissions.add(signal.call_id);
      await conn.setRemoteDescription({ type: 'offer', sdp: withoutRestart(signal.sdp!) });
      if (pc !== conn) return;
      const answer = await conn.createAnswer();
      if (pc !== conn) return;
      await conn.setLocalDescription(answer);
      if (pc !== conn) return;
      await gathered(conn, GATHER_MS);
      if (pc !== conn) return;
      const r = await pay(CALL_ANSWER, { sdp: conn.localDescription!.sdp }, signalCost(q));
      if (!r.ok) recoveryRefused(conn, r.error.message);
      else if (pc === conn) recoveryWent();
    } catch (error) {
      recoveryRefused(conn, recoveryFailed(error));
    }
  };

  /**
   * M6: while an outgoing call rings, read the node's view of it. The node may
   * end it first (no answer in time, the callee unreachable): two reads in a
   * row that show it ended or no longer listed end the card (the first may be
   * their hangup on its way). A failed read is no evidence. Read-only: nothing
   * is paid here.
   */
  const watchRinging = (peer: string, callId: string) => {
    clearTimeout(ringWatch);
    let gone = 0;
    const still = () => view.callId === callId && view.outgoing && view.phase === 'ringing';
    const poll = async () => {
      ringWatch = undefined;
      if (!still() || !deps.minutes) return;
      let r: Outcome<CallStatus | null>;
      try { r = await deps.minutes.status(peer, callId); } catch (error) { r = { ok: false, error: asActionError(error) }; }
      if (!still()) return;
      if (r.ok) gone = r.value === null || r.value.state === 'ended' ? gone + 1 : 0;
      // Nobody answered, and the box says no more than that: most often no device of theirs was there to ring.
      if (gone >= 2) { endSaying(() => tr('callEndedUnanswered', peerPlainName(peer))); return; }
      ringWatch = setTimeout(() => void poll(), RING_WATCH_MS);
    };
    ringWatch = setTimeout(() => void poll(), RING_WATCH_MS);
  };
  /** M6 A2: one paid-minutes session per call; its view and its stop belong to that call only. */
  const startMinutes = (peer: string, callId: string, agreedBlockMsat: number, reservationMaxMsat: number | null, pays: boolean, renewMinutes: number | null = null, byRing = false) => {
    minutes?.dispose();
    const session: CallMinutes = createCallMinutes({
      peer, callId, agreedBlockMsat, reservationMaxMsat, pays, renewMinutes, deps: deps.minutes!, now: deps.now,
      // The box's own call limit: the most one press to go on may add.
      boxMinutes: () => deps.callLimitMinutes?.() ?? null,
      boxMostMinutes: () => deps.callMostMinutes?.() ?? null,
      // Only the owner's own tap on a priced Ring button arms this, for the call that tap placed.
      confirmWithinAgreed: pays && byRing,
      onChange: (m) => { if (view.callId === callId) set({ minutes: m }); },
      // The node ended it, or paying stopped: the call ends now, never left 'connected'.
      onStop: (stop) => {
        if (view.callId !== callId || !active()) return;
        // A minute refused after the approval ended on a node that does not keep the call: the budget ran out.
        if ((stop.code === 'payment_failed' || stop.code === 'budget_limit' || stop.code === 'unpaid') && cutByExpiry(callId)) set({ budgetEnded: true });
        end(stop.code === 'unpaid' ? 'unpaid' : stop.code === 'node_ended' ? 'hangup' : 'failed', stop.message);
      },
      // A call that ended (or was replaced) is never paid for, whatever its session still believes.
      canPay: () => minutes === session && view.callId === callId && active(),
    });
    minutes = session;
    set({ minutes: session.view() });
    return session;
  };

  /** Media is set up but not flowing yet: give up after a while (nothing paid). */
  const awaitConnect = (callId: string) => {
    clearTimeout(ringTimer);
    ringTimer = setTimeout(() => {
      if (view.callId === callId && view.phase === 'connecting') end('failed', tr('caTheCallCouldNotConnect'));
    }, CONNECT_TIMEOUT_MS);
  };

  const guarded = async (run: (claim: (id: string | null) => void) => Promise<void>) => {
    if (busy) return;
    busy = true;
    const action = actionGeneration;
    let callId = view.callId;
    try {
      await run((id) => { callId = id; });
    } catch (error) {
      // An action that was cancelled meanwhile no longer speaks for the call.
      if (action === actionGeneration && view.callId === callId && active()) endRawly('caCallEndStopped', asActionError(error).message);
    } finally {
      if (action === actionGeneration) { busy = false; setup = null; publishSetup(); }
    }
  };

  /**
   * Accept the ringing call: one paid answer, at most the price `shown` on the
   * button. When our node and theirs both take free replies, the answer goes
   * out free (zero cap, never retried paid), so no price is read or needed.
   */
  const accept = (shown: CallQuote | null) => guarded(async () => {
    if (view.phase !== 'incoming' || !offerSdp) return;
    // Rung out while the computer slept: there is nobody to answer. Nothing is asked for, sent or paid.
    if (deps.now() - incomingAt >= RING_MS) { end('timeout'); return; }
    const callId = view.callId;
    // Decided once, before anything is read: a free answer never becomes a paid one.
    const free = !!deps.sendFree && deps.freeReply?.(view.peer!) === true;
    if (!free && !shown) return;
    const most = calleeMost(shown, free);
    told = most === null || callId === null ? null : { call_id: callId, max_msat: most };
    // Never answer a node-routed call the box approval would cut off: nothing is sent or paid, and it keeps ringing.
    // A node that keeps an admitted call past its approval's end has no such window.
    if (deps.minutes) {
      const left = windowShort();
      if (left !== null) { set({ error: tr('caCallWindowShortAnswer', left) }); return; }
    }
    const pending = beginSetup(null);
    if (!pending) return;
    if (deps.authorize && !await deps.authorize()) return;
    if (pending.cancelled || view.callId !== callId || view.phase !== 'incoming') return;
    clearTimeout(ringTimer);
    // An earlier refused Accept may have left its reason on the card: this one goes ahead.
    set({ phase: 'connecting', error: null, mediaDenied: false, micWait: false });
    awaitConnect(callId!);
    if (free) {
      // Read only for this call's later signals (its hangup, a reconnect); the free answer does not wait for it.
      const peer = view.peer!;
      void Promise.resolve().then(() => deps.quote(peer)).then((q) => {
        if (view.callId === callId && active() && quote === null && q.ok && answerCost(q.value) !== null) quote = q.value;
      }, () => {});
    } else {
      const q = await deps.quote(view.peer!);
      if (view.callId !== callId || !active()) return;
      const refused = answerRefusal(shown!, q);
      if (refused !== null || !q.ok) { answerRefused = callKey(callId); endSaying(() => answerRefusal(shown!, q) ?? tr('caCallEndAnswerFailed')); return; }
      quote = q.value;
    }
    let conn: RTCPeerConnection;
    // The microphone is asked for here, the first time often by a system dialog that waits for
    // the owner. It may take the rest of the ring, not the connect timeout: nothing is sent or
    // paid until it is given, and the card says what it waits for.
    clearTimeout(ringTimer);
    const ringLeft = () => RING_MS - (deps.now() - incomingAt);
    const micShown = setTimeout(() => { if (view.callId === callId && view.phase === 'connecting') set({ micWait: true }); }, MIC_WAIT_SHOWN_MS);
    try {
      conn = await open(view.media, Math.max(MEDIA_TIMEOUT_MS, ringLeft()));
    } catch (error) {
      clearTimeout(micShown);
      if (pending.cancelled || view.callId !== callId || !active()) return;
      const media = view.media;
      const left = ringLeft();
      // Still ringing at their end: the card rings again with the reason, so the owner can allow
      // the microphone and press Answer again, or Decline. Nothing was sent or paid.
      // A dialog left unanswered for the whole ring ends with the ring.
      const waitedOut = (error as { timedOut?: boolean } | null)?.timedOut === true;
      if (left > 0 && !waitedOut && !!offerSdp && !!view.peer) {
        set({ phase: 'incoming', micWait: false, error: tr('caNothingWasPaid', mediaError(error, media)), mediaDenied: mediaDenied(error) });
        ringTimer = setTimeout(() => { if (view.callId === callId && view.phase === 'incoming') end('timeout'); }, left);
        return;
      }
      // Refused as the ring ended is said on the card; a dialog nobody answered is a missed call.
      if (!waitedOut) answerRefused = callKey(callId);
      endSaying(() => tr('caNothingWasPaid', mediaError(error, media)));
      set({ mediaDenied: mediaDenied(error), micWait: false });
      return;
    }
    clearTimeout(micShown);
    if (pending.cancelled || view.callId !== callId || !active()) return;
    if (view.micWait) set({ micWait: false });
    awaitConnect(callId!);
    try {
      await conn.setRemoteDescription({ type: 'offer', sdp: offerSdp });
      await conn.setLocalDescription(await conn.createAnswer());
      await gathered(conn, GATHER_MS);
    } catch (error) {
      if (view.callId !== callId || !active()) return;
      const media = view.media;
      answerRefused = callKey(callId);
      endSaying(() => tr('caNothingWasPaid', mediaError(error, media)));
      set({ mediaDenied: mediaDenied(error) });
      return;
    }
    if (view.callId !== callId || !active()) return;
    // Checked again at the paid step: preparing media takes time, and the approval may have changed meanwhile.
    if (deps.minutes) {
      const late = windowShort();
      if (late !== null) { answerRefused = callKey(callId); endSaying(() => tr('caCallWindowShortAnswer', late)); return; }
    }
    if (pending.cancelled) return;
    // The microphone was given after their ring ran out: too late to answer. Nothing is sent or paid; it was a missed call.
    if (ringLeft() <= 0) { end('timeout'); return; }
    pending.sent = true;
    noteGrantEnd(callId);
    negotiated = true; // The peer may see the answer before our host receipt.
    answerOut = callKey(callId); // Handed to the box: from here the call was answered, not missed.
    if (free) freeAnswered = callId;
    // Both nodes take free replies: the answer goes out free, and a refusal is never retried paid.
    const r = free
      ? await sendFree(view.peer!, CALL_ANSWER, { sdp: conn.localDescription!.sdp }, wireId ?? callId!)
      : await pay(CALL_ANSWER, { sdp: conn.localDescription!.sdp }, signalCost(quote!));
    if (view.callId !== callId || !active()) return;
    if (!r.ok) endRawly('caCallEndAnswerFailed', r.error.message);
    else {
      // M6: the caller pays the minutes; this side only watches its node end the call.
      if (deps.minutes) startMinutes(view.peer!, wireId ?? callId!, 0, null, false).start();
      negotiated = true;
      if ((view.phase as Phase) === 'connecting') awaitConnect(callId!);
      else if ((view.phase as Phase) === 'reconnecting') void restart(conn);
    }
  });

  /** Turn the incoming call down without paying: one free declined hangup where both nodes take it, else nothing is sent. */
  const refuseFree = async () => {
    if (!view.peer || !view.callId) return;
    const peer = view.peer;
    const callId = view.callId;
    if (!deps.sendFree || deps.freeReply?.(peer) !== true) { teardown(); set(IDLE); return; }
    const id = wireId ?? callId;
    set({ silenced: true, freeDecline: 'sending' });
    end('declined');
    const r = await sendFree(peer, CALL_HANGUP, { reason: 'declined' }, id);
    if (view.callId !== callId) return;
    // Told only on their node's acceptance (it stored the reply), not on a transport write alone.
    const outcome = r.ok ? (r.value.delivered && r.value.accepted ? 'delivered' : 'unknown')
      : r.error.code === 'call_reply_not_free' || r.error.code === 'call_reply_not_sent' || r.error.code === 'invalid' ? 'not_sent' : 'unknown';
    set({ freeDecline: outcome });
  };

  /**
   * Answer was pressed and nothing went out yet: the owner ends it after all (Decline or End while
   * the microphone is asked for). Nothing was answered, so nothing is paid: the setup is cancelled
   * (no answer follows, whatever the microphone says later) and the call is turned down free where
   * both nodes take that, else ended here only. Not a missed call: the owner ended it.
   */
  const giveUpAnswer = async () => {
    ownerEnded = callKey();
    cancelSetup();
    if (view.peer && deps.sendFree && deps.freeReply?.(view.peer) === true) { await refuseFree(); return; }
    // No free reply: nothing is sent; the card says the call ended, and their ring runs out.
    end('hangup');
  };

  const api = {
    view: () => view,
    /** Move an untouched waiting offer to the normal answer path after media is free. */
    acceptWaiting: async (id: string, shown: CallQuote | null) => {
      if (active() || (busy && !setup) || deps.busy?.() || view.pendingCount || view.unknownCount || (view.close && view.close.status !== 'closed')) {
        waiting.get(id)?.note(tr('incomingWaiting'));
        return;
      }
      const offer = waiting.get(id)?.takeIncoming();
      if (!offer) return;
      cancelSetup(); // A ring still waiting for its approval gives way to the call being answered.
      quote = null;
      wireId = offer.callId;
      admissions.add(offer.callId);
      offerSdp = offer.sdp;
      incomingAt = offer.at;
      resetMarks();
      const media: CallMedia = deps.routed && !deps.routedVideo ? 'audio' : offer.media;
      set({ ...IDLE, phase: 'incoming', peer: offer.peer, callId: offer.callId, media, camera: media === 'video' });
      ringTimer = setTimeout(() => { if (view.callId === offer.callId && view.phase === 'incoming') end('timeout'); }, Math.max(0, RING_MS - (deps.now() - incomingAt)));
      await accept(shown);
    },
    /** Transfer without a hangup or missed record; only a pending offer is movable. */
    takeIncoming: (): IncomingOffer | null => {
      if (view.phase !== 'incoming' || view.silenced || busy || !view.callId || !view.peer || !offerSdp) return null;
      const offer = { callId: view.callId, peer: view.peer, media: view.media, at: incomingAt, sdp: offerSdp };
      teardown();
      set(IDLE);
      return offer;
    },
    declineWaiting: (id: string, shown: CallQuote) => waiting.get(id)?.decline(shown),
    /** Why a press on this waiting card did nothing yet. */
    note: (message: string) => { if (view.phase === 'incoming') set({ error: message }); },
    dismissWaiting: (id: string) => { waiting.get(id)?.dismiss(); },
    ignoreWaiting: (id: string) => { waiting.get(id)?.ignore(); },

    /** Place a call. The price was shown before this is called. */
    /**
     * `byRing`: this call was placed by the owner's own tap on a Ring button that showed its
     * ceiling. Only then may the app confirm the node's hold within that ceiling by itself.
     * It is never set by an assistant, a link, a notification, a restored call or an answer.
     */
    place: (peer: string, requested: CallMedia, q: CallQuote, byRing = false, startedFrom: string | null = null) => {
      // One set-up at a time: a Ring while another is set up (to anyone) starts nothing; its Cancel is the way out.
      if (setup && !setup.cancelled) return Promise.resolve();
      return guarded(async (claim) => {
      const generation = mediaGeneration;
      // M6: a node-routed call carries audio only (no camera is captured or offered), unless node-routed video is on.
      const media: CallMedia = deps.routed && !deps.routedVideo ? 'audio' : requested;
      if (active() || deps.busy?.()) return;
      // The last call's hangup is still being priced: its card stays until that hangup is sent or said unsent.
      if (hangupPricing !== null) { if (view.callId === hangupPricing) set({ error: tr('caLastCallStillEnding') }); return; }
      deps.onBudgetNeeded?.(null);
      if (q.offer_msat === null || q.call_total_msat === null) {
        set({ ...IDLE, phase: 'ended', peer, error: tr('caTheirNodeDoesNotTakeCallsYetNothingWas'), endWords: () => tr('caTheirNodeDoesNotTakeCallsYetNothingWas') });
        return;
      }
      // Bounded by the grant's remaining budget; the node enforces the call's
      // own per-block ceiling, and the grant's per-call maximum only when the
      // owner chose it (never the node's messaging clamp).
      // M6: the node reserves the call's minutes with the offer, under its own call limit. With that
      // limit known, a grant that cannot hold it is said before Ring and nothing is sent. The hold
      // checked is the routed one (every routing allowance), unless the app can tell the callee is a
      // direct channel peer: then the node pins every fee to zero and the least hold is checked.
      // The amount asked for is always the routed upper bound, so an approval funds the call on any
      // route. An unknown limit leaves the node the authority for the minutes, and the offer and
      // hangup are checked, as before.
      const limit = deps.minutes ? deps.callLimitMinutes?.() ?? null : null;
      // Read once, at the press: the route the Ring card priced (`callFit`). Every figure below is on it.
      const direct = deps.minutes ? deps.directChannel?.(peer, q) ?? null : null;
      const bounds = callHoldBounds(q, limit, direct);
      const hold = deps.minutes ? bounds.hold : null;
      const least = deps.minutes && bounds.checked !== bounds.hold ? bounds.checked : null;
      const needed = Math.max(q.call_total_msat, hold ?? 0);
      const grant = deps.grant?.();
      if (grant && Math.max(q.call_total_msat, least ?? hold ?? 0) > grant.remaining_msat) {
        const left = grant.remaining_msat;
        set({ ...IDLE, phase: 'ended', peer, error: tr('caThisCallNeedsUpToYourNodeGrantAllows', amount(needed, 'up'), amount(left, 'down')), endWords: () => tr('caThisCallNeedsUpToYourNodeGrantAllows', amount(needed, 'up'), amount(left, 'down')) });
        deps.onBudgetNeeded?.(needed);
        return;
      }
      // The node's 10-minute spending window takes the call's whole hold at once (the least one on a
      // direct channel; the offer alone while the limit is unknown), not one message's sat: a window
      // without room for it is refused by the node for spending speed, so it is said here, nothing sent.
      if (grant && velocityShort(grant.breakers, least ?? hold ?? q.offer_msat)) {
        set({ ...IDLE, phase: 'ended', peer, error: tr('caCallVelocity'), endWords: () => tr('caCallVelocity') });
        return;
      }
      const perPayment = grant ? callPerPaymentMax(grant) : null;
      const need = callPerPaymentNeed(q, Boolean(deps.minutes));
      if (perPayment !== null && need > perPayment) {
        set({ ...IDLE, phase: 'ended', peer, error: tr('caThisCallNeedsUpToPerPaymentYourNodeGrantAllows', amount(need, 'up'), amount(perPayment, 'down')), endWords: () => tr('caThisCallNeedsUpToPerPaymentYourNodeGrantAllows', amount(need, 'up'), amount(perPayment, 'down')) });
        return;
      }
      const hangupCap = hangupOverMessageCap(q, grant);
      if (hangupCap !== null) {
        set({ ...IDLE, phase: 'ended', peer, error: hangupOverMessageCapCopy(q, hangupCap), endWords: () => hangupOverMessageCapCopy(q, hangupCap) });
        return;
      }
      // M6: no node-routed call without the per-minute price and the most held the owner agreed to.
      const block = q.block_msat ?? null;
      const most = q.reservation_max_msat ?? null;
      if (deps.minutes && (block === null || most === null)) {
        set({ ...IDLE, phase: 'ended', peer, error: tr('caMinutesNoPrice'), endWords: () => tr('caMinutesNoPrice') });
        return;
      }
      // Nor from a session whose node keeps no reservation: its minutes would never be paid.
      if (deps.minutes && q.minutes_payable !== true) {
        set({ ...IDLE, phase: 'ended', peer, error: tr('caMinutesOwnerSession'), endWords: () => tr('caMinutesOwnerSession') });
        return;
      }
      // Nor inside a box approval that would end before the call could: the call would die there.
      // A node that keeps an admitted call past its approval's end has no such window.
      if (deps.minutes) {
        const left = windowShort();
        if (left !== null) {
          set({ ...IDLE, phase: 'ended', peer, error: tr('caCallWindowShortRing', left), endWords: () => tr('caCallWindowShortRing', left) });
          return;
        }
      }
      // With the node's call limit known and a node that renews holds, the call goes on past its
      // first hold in renewals of that size, never past the most held shown before Ring. Only a
      // limit the node can hold (whole minutes, 1-240) is agreed; any other agrees no renewal.
      const renews = limit !== null && Number.isSafeInteger(limit) && limit >= 1 && limit <= ASSUMED_CALL_LIMIT_MINUTES
        && deps.holdRenew?.() === true;
      // No renewal agreed (the beta): the most is the first stretch, not the 4-hour ceiling. Going on past
      // it is a press of its own, with its own figure. The consent names exactly what the box holds (the
      // minutes and the closing hangup); the offer is paid before the hold and is never in it.
      // One figure: on a known direct channel the card shows the minutes with no routing allowance
      // (`callHoldParts`), so that is all the consent agrees to; the offer and the hangup keep their
      // ceilings, as the card counts them. If the route changes after Ring and the minutes need more,
      // the box's hold is above the consent and refused, never confirmed by itself.
      const priced: CallQuote = deps.minutes && direct === true ? { ...q, block_max_routing_fee_msat: 0 } : q;
      const first = !renews ? callReservationMsat(priced, limit) : null;
      const agreedMost = first !== null && most !== null ? Math.min(first, most) : most;
      const consent: MinutesConsent | undefined = deps.minutes && block !== null && agreedMost !== null
        ? { block_msat: block, block_max_routing_fee_msat: priced.block_max_routing_fee_msat ?? 0, max_hold_msat: agreedMost, ...(renews ? { renew_minutes: limit } : {}) } : undefined;
      // The most this Ring may take in all, as its card said it: the offer at its ceiling and the hold agreed.
      const mostMsat = consent ? priced.offer_msat! + priced.offer_max_routing_fee_msat + consent.max_hold_msat : null;
      const pending = beginSetup(peer, media, startedFrom, mostMsat);
      if (!pending) return;
      if (deps.authorize && !await deps.authorize(peer, () => pending.cancelled)) return;
      if (pending.cancelled || generation !== mediaGeneration || active() || deps.busy?.()) return;
      quote = priced;
      const callId = (deps.newCallId ?? newCallId)();
      cancelled = null;
      wireId = callId;
      admissions.add(callId);
      claim(callId);
      own = [];
      set({ ...IDLE, phase: 'calling', peer, callId, media, outgoing: true, camera: media === 'video' });
      // Its own card is up: the set-up is no longer what the page shows.
      pending.carded = true;
      publishSetup();
      // The microphone (and camera) is asked for first: a refusal leaves no minutes session, so nothing is read, held or paid.
      let session: CallMinutes | null = null;
      let conn: RTCPeerConnection;
      try {
        conn = await open(media);
        if (cancelled === callId || view.callId !== callId || !active()) return;
        session = consent ? startMinutes(peer, callId, consent.block_msat, consent.max_hold_msat, true, consent.renew_minutes ?? null, byRing) : null;
        await conn.setLocalDescription(await conn.createOffer());
        await gathered(conn, GATHER_MS);
      } catch (error) {
        if (cancelled === callId || view.callId !== callId || !active()) return;
        endSaying(() => tr('caNothingWasPaid', mediaError(error, media)));
        set({ mediaDenied: mediaDenied(error) });
        return;
      }
      // Cancelled before the offer went out: nothing is paid.
      if (cancelled === callId || view.callId !== callId || !active()) return;
      // Checked again at the paid step: preparing media takes time, and the approval may have changed meanwhile.
      if (deps.minutes) {
        const late = windowShort();
        if (late !== null) { endSaying(() => tr('caCallWindowShortRing', late)); return; }
      }
      if (pending.cancelled) return;
      pending.sent = true;
      noteGrantEnd(callId);
      // From here the host may hold this admission: every end asks it to close it.
      own.push(callId);
      const r = await pay(CALL_OFFER, { media, sdp: conn.localDescription!.sdp }, priced.offer_msat! + priced.offer_max_routing_fee_msat, undefined, undefined, false, consent, signalCost(priced));
      // Cancelled while the offer was in flight: the mic is already off; the host ends it if it was paid.
      if (cancelled === callId || view.callId !== callId || !active()) return;
      if (!r.ok && r.error.code === 'call_needs_node_upgrade') {
        // Refused before dispatch (proven unpaid): no admission exists, nothing to end at the host.
        own = own.filter((id) => id !== callId);
        endSaying(() => tr('caYourNodeNeedsAnUpdateBeforePaidCallsWork'));
        return;
      }
      if (!r.ok && r.error.code === 'call_admission_open') {
        // Refused before paying: an earlier call to them is still open at the host. Say so; never a silent block.
        own = own.filter((id) => id !== callId);
        endSaying(() => tr('caAnEarlierCallToThemIsStillBeingEnded'));
        set({ stuck: { opId: r.error.operation_id ?? null } });
        return;
      }
      if (!r.ok) {
        if (r.error.code === 'grant_exhausted') deps.onBudgetNeeded?.(needed);
        // A refusal the app words itself stays the line; the node's own text goes under Details.
        const plain = session ? refusalWords(r.error) : null;
        // Its own channel is away: that is why nothing could be held, not that there is too little in it.
        if (r.error.code === 'call_liquidity_insufficient' && deps.moneyConnecting?.()) endSaying(() => tr('callMoneyConnecting'), r.error.message);
        else if (plain) endSaying(plain, r.error.message, callRefusal(r.error));
        // No minutes session, but the code is proven unpaid: the app's words, the host's text under Details.
        else if (r.error.code === 'call_liquidity_insufficient') endSaying(() => tr('caCallLiquidityRefused'), r.error.message);
        // Refused under the grant before anything was reserved or paid: the same words with or without minutes.
        else if (r.error.code === 'grant_velocity') endSaying(() => tr('caCallVelocity'), r.error.message);
        // No route to them: their name and the next step. "Nothing was paid" only when the host proved it.
        else if (noRoute(r.error)) {
          // A money line: the owner's own name for them, never their self-chosen name or an id.
          const name = peerPlainName(peer);
          const unpaid = (deps.provenUnpaid ?? provenUnpaid)(r.error.code);
          endSaying(() => tr(unpaid ? 'caCallNoRouteNothingPaid' : 'caCallNoRoute', name), r.error.message);
        }
        else if (r.error.code === 'call_closing_above_limit') endSaying(() => tr('caCallClosingAboveLimit'), r.error.message);
        // "Nothing was paid" only when the host proved it; the host's or node's own text under Details.
        else endRawly((deps.provenUnpaid ?? provenUnpaid)(r.error.code) ? 'caCallEndPlaceFailedNothingPaid' : 'caCallEndPlaceFailed', r.error.message);
        return;
      }
      // The node reserved this call's minutes when the offer went out: the host checks that hold
      // against the consent (hanging up if it is above it) and the card shows it to confirm.
      if (session) void session.refresh();
      if (view.phase === 'calling' && !negotiated && !answerInFlight) {
        set({ phase: 'ringing', hangupMaxMsat: signalCost(priced) });
        // An answer can arrive before our offer's receipt; never regress it.
        ringingAt = deps.now();
        ringTimer = setTimeout(() => { if (view.callId === callId && view.phase === 'ringing') end('timeout'); }, RING_MS);
        if (session) watchRinging(peer, callId);
      }
    }); },

    accept,

    /**
     * M6: the node media session of this call closed for good (fatal audio,
     * the node ended the link). The call ends now, so its minutes stop being
     * paid, even if the connection's own `closed` state never reached here.
     */
    mediaClosed: (callId: string, opts: { refused?: boolean } = {}) => {
      if (ending || !active() || view.callId !== callId) return;
      // Refused after the approval ended, on a node that does not keep the call: the budget ran out.
      if (opts.refused && cutByExpiry(callId)) { set({ budgetEnded: true }); end('failed', tr('caCallEndedBudgetRanOut')); return; }
      end('failed', tr('caTheNodeMediaLinkClosed'));
    },

    /** M6 A2: the owner confirms the node's hold for this outgoing call (as the card shows it). */
    confirmMinutes: async () => { if (view.outgoing && active()) await minutes?.confirm(); },
    /**
     * Ring was pressed but the call is not up yet: the attempt ends wholly, the same way every other
     * way out of a setup does (`cancelSetup`): the next press is free at once, no sheet, no microphone,
     * nothing sent or paid later.
     */
    cancelPlacing: (id?: number) => { if (id === undefined || setup?.id === id) api.cancelSetup(); },
    /** The one Ring being set up, as the page shows it ("Calling…" and its Cancel). */
    ringSetup: (): RingSetup | null => shownSetup,
    /** The owner's press to go on for the agreed time again, near its end (beta: no renewal is agreed before Ring). */
    goOnMinutes: async () => { if (view.outgoing && active()) await minutes?.goOn(); },

    /**
     * Decline the ringing call. When our node and theirs both take free
     * replies: one free declined hangup (zero cap, no grant, no spend
     * request), so their phone stops ringing; the card says only what is
     * known of its delivery, and a refusal is never retried paid. Otherwise
     * the local Ignore: nothing is sent or paid, and their ring times out.
     */
    refuse: () => {
      // While Answer waits (the microphone): the free way out, never behind the Answer's own guard.
      if (answerUnsent()) return giveUpAnswer();
      if (view.phase === 'incoming') cancelSetup(); // An Accept still waiting for its approval gives way.
      return guarded(async () => {
        if (view.phase === 'incoming' && !view.silenced) await refuseFree();
      });
    },

    /** Stop ringing on this device: nothing is sent or paid, and their ring times out by itself. */
    ignore: () => {
      if (view.phase !== 'incoming' || view.silenced) return;
      teardown();
      set(IDLE);
    },

    /**
     * A ring lasts a minute by the clock. Its timer does not run while the computer sleeps, so after a
     * wake a call nobody is making any more would ring on: whatever is over by the clock ends now, as
     * its timer would have ended it. An incoming one is missed, at the time it came.
     */
    endStaleRings: () => {
      for (const call of [...waiting.values()]) call.endStaleRings();
      const since = view.phase === 'incoming' || answerUnsent() ? incomingAt : view.phase === 'ringing' ? ringingAt : null;
      if (since !== null && deps.now() - since >= RING_MS) end('timeout');
    },

    /** The ring stops here and nobody turned the call down: `ignore`, and it counts as missed. */
    miss: () => {
      if (view.phase !== 'incoming' || view.silenced) return;
      if (view.callId && view.peer) deps.onMissed?.({ callId: view.callId, peer: view.peer, media: view.media, at: incomingAt });
      api.ignore();
    },

    /** Decline a ringing call: one paid hangup, at most the price `shown` on the button, so the caller stops ringing. */
    decline: (shown: CallQuote) => { if (answerUnsent()) return giveUpAnswer(); if (view.phase === 'incoming') cancelSetup(); return guarded(async () => {
      if (view.phase !== 'incoming') return;
      set({ silenced: true });
      const owner = { peer: view.peer, callId: view.callId };
      const id = wireId;
      const generation = mediaGeneration;
      const q = await deps.quote(owner.peer!);
      if (mediaGeneration !== generation || view.callId !== owner.callId || view.phase !== 'incoming') return;
      const refused = answerRefusal(shown, q);
      if (refused !== null || !q.ok) { end('declined', refused); return; }
      owe(signalCost(q.value));
      end('declined');
      try {
        const r = await pay(CALL_HANGUP, { reason: 'declined' }, signalCost(q.value), id, owner, true);
        if (!r.ok && view.callId === owner.callId) set({ error: r.error.message });
      } catch (error) {
        if (view.callId === owner.callId) set({ error: asActionError(error).message });
      }
    }); },

    /**
     * Hang up: one paid hangup once the offer went out. While calling it
     * cancels at once (not serialised behind the offer): the mic stops now;
     * an offer not yet sent is never paid, one in flight is not followed by
     * anything else.
     */
    hangup: async () => {
      if (!active()) return;
      // Answer pressed, nothing sent: no paid hangup for a call that was never answered.
      if (answerUnsent()) { await giveUpAnswer(); return; }
      const callId = view.callId;
      const notify = view.phase !== 'calling' && view.phase !== 'incoming' && quote;
      // A call answered free read no price first: its hangup is still owed, priced now.
      const unpriced = !notify && view.phase !== 'calling' && view.phase !== 'incoming' && freeAnswered !== null && freeAnswered === callId;
      const ids = [...admissions].reverse();
      const mine = new Set(deps.endCall ? own : []);
      const owner = { peer: view.peer, callId, told }; // Keep late cleanup bound to this peer.
      const unsent = (error: ActionError) => ({ error: error.message, ...(error.code === TOLD_MOST ? { hangupUnsent: true, hangupOverTold: true } : {}) });
      cancelled = callId;
      ownerEnded = callKey(callId);
      // Every hangup owed is pending before the call ends, not one by one as each is sent.
      if (notify) ids.filter(id => !mine.has(id)).forEach(() => owe(signalCost(notify)));
      const unpricedIds = unpriced ? ids.filter(id => !mine.has(id)) : [];
      // Owed before the call ends, its price not yet known: the card is neither
      // dismissed nor replaced until it is sent or said unsent.
      if (unpricedIds.length) { owe(0); hangupPricing = callId; }
      const operationIds = [...(admissionOps.get(callId!) ?? [])];
      end('hangup', null, { record: !notify && !unpriced });
      if (unpricedIds.length) {
        const q = await readPrice(owner.peer!).finally(() => { if (hangupPricing === callId) hangupPricing = null; });
        const here = view.callId === callId;
        if (!q) {
          // No live price, so the host could send no hangup either: said, never left silent.
          if (here) set({ pendingCount: view.pendingCount - 1, hangupUnsent: true });
          publishWaiting();
          return;
        }
        // The owed hangup now has its price: one owed per admission, each sent for this call, whatever the card shows.
        if (here) set({ pendingCount: view.pendingCount + unpricedIds.length - 1, pendingMsat: view.pendingMsat + unpricedIds.length * signalCost(q) });
        for (const id of unpricedIds) {
          try {
            const r = await pay(CALL_HANGUP, { reason: 'hangup' }, signalCost(q), id, owner, true);
            if (!r.ok && view.callId === callId) set(unsent(r.error));
          } catch (error) {
            if (view.callId === callId) set({ error: asActionError(error).message });
          }
        }
      }
      if (notify) {
        for (const id of ids) {
          if (mine.has(id)) continue;
          try {
            const r = await pay(CALL_HANGUP, { reason: 'hangup' }, signalCost(notify), id, owner, true);
            if (!r.ok && view.callId === callId) set(unsent(r.error));
          } catch (error) {
            if (view.callId === callId) set({ error: asActionError(error).message });
          }
        }
        // Without op_end_call (pre-H2 deps), record the closure after the paid hangup, as H2 does.
        if (!deps.endCall) for (const [operationId, wireCallId] of operationIds) void closeAdmission(operationId, owner.peer!, wireCallId);
      }
    },

    /**
     * Our own box ended: no call goes on without it, and no signal can be paid. Never tried again
     * by itself. The cards say so, waiting ones too: nobody here missed a call, and nothing is
     * written at a host whose box is gone.
     */
    boxStopped: () => {
      for (const call of waiting.values()) call.boxStopped();
      // Also a call still waiting for its approval: a late yes opens nothing.
      if (!active()) { teardown(); return; }
      if (view.phase === 'calling') cancelled = view.callId;
      end(null, tr('caCallEndBoxStopped'), { errorKey: 'caCallEndBoxStopped', endAtHost: false, record: false, missed: false });
    },

    /** End without paying anything (the window is closing). The peer's side times out. */
    endLocal: () => {
      for (const call of waiting.values()) call.endLocal();
      // Also invalidate a preflight that has not entered Calling yet.
      if (!active()) { teardown(); return; }
      if (view.phase === 'calling') cancelled = view.callId;
      end('hangup', null, { endAtHost: false });
    },

    /**
     * Another box was chosen (one that ended: `boxStopped`): whatever is still being set up
     * ends here, from the press until the call really runs. An open microphone
     * is closed, one that opens late is stopped at once, and nothing more is
     * sent or paid, whatever an approval or the system's dialog says later. A
     * call that rings keeps ringing; one that runs is ended by its own End.
     */
    cancelSetup: () => {
      if (!active() || view.phase === 'incoming') { cancelSetup(); return; }
      if (view.liveAt !== null) return;
      const words: CopyKey = setup && !setup.sent ? 'caSetupStoppedNothingPaid' : 'caSetupStopped';
      cancelled = view.callId;
      cancelSetup();
      end(null, tr(words), { endAtHost: false, words: () => tr(words) });
    },

    /**
     * The owner closed the window (the Mac hides it while the box runs on,
     * `quitGuard.ts`): nothing may ring, open the microphone or pay behind it.
     * Waiting calls stop ringing: the one the question names is ignored, the
     * others are missed calls. An answer or ring still being set up is
     * cancelled first, whatever it waits for. A live or outgoing call goes
     * through Hang up, exactly as the End button (the peer is told, minutes stop
     * there, the mic and media close). A ringing call, or one whose answer has
     * not gone out, gets the free refusal where the contact's node takes one,
     * else Ignore: never a paid decline whose price the owner has not seen.
     * `meeting`: the question named a meeting, so every ringing call here is missed.
     */
    endForClose: async (meeting = false) => {
      const missed = new Set(missedOnHide(view, [...waiting.values()].map((c) => c.view()), meeting));
      for (const call of [...waiting.values()]) if (missed.has(call.view())) call.miss(); else call.ignore();
      const unanswered = answerUnsent();
      cancelSetup();
      if (view.phase === 'incoming') { await api.refuse(); return; }
      if (unanswered) { await refuseFree(); return; }
      if (active()) await api.hangup();
    },

    /** The owner asks again to end an admission the host refused to end. */
    closeAgain: async () => {
      const callId = view.callId;
      const ids = callId ? refusedClose.get(callId) : undefined;
      if (!callId || !ids?.length) return;
      refusedClose.delete(callId);
      ids.forEach((id) => closing.delete(id));
      await closeAdmissions(ids, callId);
    },

    /** `call_admission_open`: the owner ends the earlier call the host still holds. */
    endStuck: async () => {
      const stuck = view.stuck;
      const peer = view.peer;
      const callId = view.callId;
      if (!stuck || !peer || !deps.endCall || !deps.stuckCall || view.phase !== 'ended') return;
      set({ stuck: null, close: { status: 'closing', message: null } });
      let earlier: string | null = null;
      try { earlier = await deps.stuckCall(peer, stuck.opId); } catch { earlier = null; }
      if (view.callId !== callId) return;
      if (!earlier) {
        set({ close: { status: 'refused', message: tr('caCouldnTFindTheEarlierCallToEndCheck') } });
        return;
      }
      closing.delete(earlier);
      await closeAdmissions([earlier], callId);
      if (view.callId === callId && view.close?.status === 'closed') set({ close: { status: 'closed', message: tr('caTheEarlierCallIsEndedYouCanCallThem') } });
    },

    /** Phone visibility: stop video capture, retain audio and transport.
     * Foregrounding never captures again without the owner's camera action.
     * With `stopWhenSilenced`, a call that stays hidden is hung up after
     * SILENCED_GRACE_MS. */
    setBackgrounded: (hidden: boolean) => {
      if (hidden && !backgrounded) videoGeneration++;
      backgrounded = hidden;
      if (hidden) pauseVideo();
      checkStop();
    },

    /** The capture path heard only digital silence for a while (true), or sound again (false). */
    micSilent: (silent: boolean) => {
      if (micQuiet === silent) return;
      micQuiet = silent;
      if (!deps.stopWhenSilenced) { if (active() && !view.muted && view.micSilent !== silent) set({ micSilent: silent }); return; }
      checkStop();
    },

    toggleMute: () => {
      if (!local) return;
      const muted = !view.muted;
      local.getAudioTracks().forEach((t) => { t.enabled = !muted; });
      // The owner's own mute is silent on purpose; unmuting needs fresh evidence of a silenced microphone.
      if (!muted) micQuiet = false;
      // Node-routed audio: the capture path must know, so unmuting starts a fresh silence observation.
      (pc as { setMuted?: (muted: boolean) => void } | null)?.setMuted?.(muted);
      if (!muted) set({ muted }); else set({ muted, micSilent: false });
    },

    /**
     * Camera off stops the video track (the camera light goes off); camera on
     * captures a fresh one and puts it back on the same sender.
     */
    toggleCamera: async () => {
      const stream = local;
      const sender = videoSender;
      if (!stream || !sender || view.media !== 'video' || cameraBusy || backgrounded) return;
      cameraBusy = true;
      const videoRequest = videoGeneration;
      let track: MediaStreamTrack | undefined;
      try {
        if (view.camera) {
          stream.getVideoTracks().forEach((t) => { t.stop(); stream.removeTrack(t); });
          set({ camera: false });
          await sender.replaceTrack(null);
        } else {
          const fresh = await acquireMedia({ video: true });
          track = fresh.getVideoTracks()[0];
          fresh.getTracks().forEach((t) => { if (t !== track) t.stop(); });
          if (local !== stream || backgrounded || videoRequest !== videoGeneration) { track?.stop(); return; }
          if (!track) throw new DOMException(tr('caNoCamera'), 'NotFoundError');
          // Own the track before replaceTrack awaits, so hangup can stop it.
          stream.addTrack(track);
          await sender.replaceTrack(track);
          if (local !== stream) return;
          if (backgrounded || videoRequest !== videoGeneration) {
            // A hide/show interval invalidates this action even after return.
            // pauseVideo already stopped/removed its track; detach a late sender.
            await sender.replaceTrack(null);
            return;
          }
          set({ camera: true, error: null });
        }
        if (local === stream) deps.onStreams(local, remote);
      } catch (error) {
        if (track) { track.stop(); stream.removeTrack(track); }
        if (local === stream) set({ camera: false, error: mediaError(error, 'video') });
      } finally {
        if (local === stream) cameraBusy = false;
      }
    },

    /** Close the ended card. */
    /** Closing the ended card waits until nothing is still settling: the tally is never dropped unseen. */
    dismiss: () => { if (view.phase === 'ended' && view.pendingCount === 0) set(IDLE); },

    /** A 400-403 the node forwarded (already paid, and admitted by its call registry). */
    receive: async (m: Message, ownId: string): Promise<void> => {
      if (m.sender.toLowerCase() === ownId.toLowerCase()) return;
      const s = parseSignal(m.kind, m.plaintext);
      if (!s) return;
      const peer = m.sender.toLowerCase();
      const offerKey = `${peer}:${s.call_id}`;
      const queued = waiting.get(offerKey);
      if (queued) { await queued.receive(m, ownId); return; }
      const ours = (pendingRestartId ?? wireId) === s.call_id && view.peer === peer;
      switch (m.kind) {
        case CALL_OFFER:
          if (!s.meeting && view.peer === peer && restartParent(s.sdp!) === view.callId) {
            await answerRestart(s);
            return;
          }
          // A meeting leg belongs to the meeting engine. Ordinary offers always
          // get a visible card, including while another call holds the microphone.
          if (s.meeting || restartParent(s.sdp!) || seenOffers.has(offerKey)) return;
          seenOffers.add(offerKey);
          if (active() || deps.busy?.() || hangupPricing !== null) {
            const child = createCallEngine({ ...deps, busy: () => false, onWaiting: undefined,
              onView: publishWaiting, onStreams: () => {}, audioSession: undefined });
            waiting.set(offerKey, child);
            await child.receive(m, ownId);
            return;
          }
          cancelSetup(); // A ring still waiting for its approval gives way: this call can be answered at once.
          incomingAt = deps.now();
          resetMarks();
          quote = null;
          wireId = s.call_id;
          admissions.add(s.call_id);
          offerSdp = s.sdp!;
          {
            // M6: a node-routed call is audio only. A video offer is answered with audio:
            // the camera is never captured or sent, whatever the caller asked for.
            // Only a build with node-routed video on takes the offer as it came.
            const media: CallMedia = deps.routed && !deps.routedVideo ? 'audio' : s.media!;
            set({ ...IDLE, phase: 'incoming', peer, callId: s.call_id, media, camera: media === 'video' });
          }
          ringTimer = setTimeout(() => { if (view.callId === s.call_id && view.phase === 'incoming') end('timeout'); }, RING_MS);
          return;
        case CALL_ANSWER: {
          if (!ours || !pc || !active() || answerInFlight || (!restartAnswerPending && (negotiated || !view.outgoing))) return;
          const conn = pc;
          const restarting = restartAnswerPending;
          // Claim the answer before awaiting, including duplicate live events.
          restartAnswerPending = false;
          answerInFlight = true;
          if (!restarting && view.phase !== 'reconnecting') {
            set({ phase: 'connecting' });
            awaitConnect(view.callId!);
          }
          // M6: block 0 is due at their answer; the node admits audio once it is paid.
          if (!restarting) minutes?.start();
          try {
            await conn.setRemoteDescription({ type: 'answer', sdp: s.sdp! });
            if (pc === conn) {
              negotiated = true;
              answerInFlight = false;
              if (view.phase === 'reconnecting') void restart(conn);
            }
          } catch (error) {
            // Not a connectivity failure (no relay would help): no 'failed' reason, only the words.
            // A sealing call whose answer could not be sealed says so, and names no side as the cause.
            const name = error && typeof error === 'object' && 'name' in error ? error.name : '';
            const sealNo = name === SEAL_NOT_AGREED || name === SEAL_REFUSED;
            if (pc === conn) {
              if (sealNo) end(null, tr('caCallSealNotAgreed'), { errorKey: 'caCallSealNotAgreed' });
              else endSaying(() => tr('caTheirAnswerCouldNotBeUsed'));
            }
          }
          return;
        }
        case CALL_ICE:
          if (ours && pc && s.candidate === '' && s.sdp_mid === RESTART_REQUEST_MID) {
            if (view.outgoing && !restartAttempted) { reconnect(pc); await restart(pc); }
            return;
          }
          if (ours && pc) await pc.addIceCandidate({ candidate: s.candidate!, sdpMid: s.sdp_mid ?? null, sdpMLineIndex: s.sdp_mline_index ?? null }).catch(() => undefined);
          return;
        default:
          if (view.peer === peer && (admissions.has(s.call_id) || pendingRestartId === s.call_id) && active()) {
            // Incoming calls have no outgoing admission. For our offers, only
            // the host's exact binding can end this generation of the card.
            if (view.outgoing) {
              if (!m.admission_operation_id) return;
              if (admissionOps.get(view.callId!)?.get(m.admission_operation_id) !== s.call_id) {
                // The host can finish dispatch before the renderer gets its
                // receipt. Apply this event only when that exact id arrives.
                pendingPeerEnds.set(m.admission_operation_id, { callId: s.call_id, reason: s.reason ?? 'hangup' });
                return;
              }
            }
            if (s.timeUp && !view.outgoing) set({ calleeTimeUp: true });
            end(peerEndReason(s.reason ?? 'hangup'), null, peerEnd(s.call_id));
          }
      }
    },
  };
  stopHangup = () => { void api.hangup(); };
  return api;
}
