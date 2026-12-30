import { t } from '../i18n';
import { BETA_DAY_MSAT, BETA_PER_PAYMENT_MSAT, BETA_WEEK_MSAT, betaSpendLimitsEnabled, type BetaSpendLimitsEnv } from './betaSpendLimits';
/**
 * Owner approval from an enrolled owner device (node owner-approval-v1,
 * capability `owner_device_approval_v1`, node #303). Renderer contract only:
 * the host (src-tauri) implements the four commands below against the node's
 * /api/v1 routes; the renderer never signs, never builds a request body for
 * the node itself, and never sees a token.
 *
 * Host commands (Source methods → Tauri invoke names):
 *   approvalRequest(request)        → owner_approval_request   POST /pair/approval-request (local or remote router; any pairing;
 *                                     breaker_reset only with OWNER_DEVICE_BREAKER_RESET, terms {}: resets the requester's own grant)
 *   approvalStatus(opId)            → owner_approval_status    GET  /pair/approval/{op_id} (only the requester, same epoch)
 *   approvalsPending()              → owner_approvals_pending  GET  /pair/approvals/pending?approver_key_id=<this device's key> (remote/Noise only)
 *   approvalApprove(opId, message)  → owner_approval_approve   POST /pair/approval/{op_id}/approve (remote/Noise only)
 *   deviceKeys()                    → owner_device_keys        GET  /pair/device-keys
 *   weeklySelfApprove(opId, message) → weekly_budget_self_approve  this pairing's own weekly_budget, on a box whose only
 *                                     owner device it is (node #696, OWNER_DEVICE_WEEKLY_BUDGET_SELF): the host reads the
 *                                     op twice, checks every field against the node's bytes, signs, posts
 *   weeklyOpen()                    → weekly_budget_open       withdraws the console request and asks again inside the budget
 *   pairedDevices()                 → paired_devices           GET  /pair, read only: name, day added, this device (no id, scope or spend)
 *   weeklyFigure()                  → weekly_budget_figure     GET  /pair/grant, read only: this pairing's live weekly total, or null
 *   firstContactSelfApprove(opId, message, recipient, maxMsat, budgetMsat)
 *                                   → first_contact_self_approve  this pairing's own first_contact, on Send, on a box whose only
 *                                     owner device it is (node #818, OWNER_DEVICE_FIRST_CONTACT_SELF): the same checks and key as
 *                                     the weekly one, for exactly the pressed contact and cap; then arms the node's one-use grant
 *
 * approvalApprove: the host MUST
 *   1. read the op again over this device's session and refuse (code
 *      `approval_changed`) unless its approval_message is byte-identical to
 *      `message` (the terms the owner was shown are the terms signed);
 *   2. refuse (`approval_self`) if the op's client_id is this pairing's own;
 *   3. show the Touch ID prompt with `approvalReason(view)` as its reason;
 *   4. ECDSA P-256/SHA-256 sign the exact UTF-8 bytes of approval_message (no
 *      trailing newline), DER hex, with this pairing's owner-approved device
 *      key, and POST {approver_key_id, signature}.
 *
 * Host error mapping (ActionError.code; message is the node's error text, sanitized):
 *   403 + reason seed_not_encrypted | seed_password_not_typed | owner_key_unavailable → approval_off (reason kept)
 *   403 otherwise (not owner / AI / read-only / revoked / no Noise / self / consumed / bad signature / binding mismatch / no live grant) → approval_forbidden
 *   409 {code: budget_exceeded, reason, remaining_msat}                     → approval_budget_exceeded (remaining_msat kept)
 *   409 {reason: approval_key_cooldown} (an owner device changed in the last 3 days) → approval_key_cooldown
 *   409 otherwise                                                           → approval_expired
 *   404                                                                     → approval_unknown
 *   429                                                                     → approval_rate_limited
 *   400                                                                     → approval_invalid
 *   500 (persistence; the request is still pending)                         → approval_unsaved
 *   Touch ID / key: the existing device_* codes. Transport: `node`.
 */

import { appPlatform, type AppPlatform } from '../platform';

export const OWNER_DEVICE_APPROVAL = 'owner_device_approval_v1';
/** Sub-flag (node #304): device-approved resets of this pairing's tripped spend breaker. Offer resets only with it. */
export const OWNER_DEVICE_BREAKER_RESET = 'owner_device_approval_breaker_reset_v1';
/** Sub-flags (node #696): a weekly messaging budget an owner device approves once, and its self approval on a box with one owner device. */
export const OWNER_DEVICE_WEEKLY_BUDGET = 'owner_device_approval_weekly_budget_v1';
export const OWNER_DEVICE_WEEKLY_BUDGET_SELF = 'owner_device_approval_weekly_budget_self_v1';
/** Sub-flag (node #818): the box's only owner device approves its own first contact, the way it approves its weekly budget. */
export const OWNER_DEVICE_FIRST_CONTACT_SELF = 'owner_device_approval_first_contact_self_v1';
/** Node #820: the app paired with its own box on the same machine approves its own (self-marked) requests on the box's local API. */
export const OWNER_DEVICE_LOCAL_SELF = 'owner_device_approval_local_self_v1';
/** Node #821: the app on its own box creates, accepts and cancels invites with one signed approval each. */
export const OWNER_DEVICE_LOCAL_INVITES = 'owner_device_approval_local_invites_v1';
/** Node names each contact's relation envelope id on relation-intent approval and grant reads. */
export const RELATION_ENVELOPE_ID_CAPABILITY = 'relation_envelope_id_v1';
/** Node requests expire 300 s after creation; there is no decline or cancel endpoint. */
export const APPROVAL_LIFETIME_SECS = 300;
/** The node's cap on each non-call payment under a grant (6 sats), whatever per-payment limit is signed. */
export const MESSAGE_PAYMENT_CAP_MSAT = 6_000;

export type SpendGrantTerms = {
  budget_msat: number;
  per_call_max_msat: number;
  /** 60..86400 */
  window_secs: number;
  /** 64-hex node id; absent means any recipient within the budget. */
  recipient?: string;
};
export type FirstContactTerms = {
  /** 64-hex node id */
  recipient: string;
  /** 1..100000 */
  max_total_msat: number;
  budget_msat?: number;
};
/** A weekly budget as asked. The node writes every default before showing it, so a view carries all four. */
export type WeeklyBudgetTerms = {
  weekly_msat: number;
  /** At most the box's `daily_max_msat` (2,500 sats unless its `[spend]` raises it). */
  daily_msat?: number;
  per_call_max_msat?: number;
  /** 1..7 */
  days?: number;
};
/**
 * What this app asks for: the owner's daily ceiling (2,500 sats) for a week,
 * 1,000 sats per payment (an hour's call is held as one: 906 and the offer),
 * so a 70-year-old makes one choice: yes. Every number is stated in the request, so the signed numbers
 * are the ones shown.
 */
export const WEEKLY_BUDGET_TERMS_STANDARD = { weekly_msat: 17_500_000, daily_msat: 2_500_000, per_call_max_msat: 1_000_000, days: 7 } as const;
/**
 * With VITE_BETA_SPEND_LIMITS, on a box that reports no bounds: the beta
 * figures (6,000 sats a payment, 12,500 a day, 25,000 a week) as far as such
 * a box signs a weekly budget. It takes a daily cap of at most 2,500 sats, a
 * per-payment cap of at most the daily cap and a week of at most seven days
 * of it, so this asks for exactly that. Mirrored in weekly_budget.rs `BETA`.
 */
export const WEEKLY_BUDGET_TERMS_BETA = { weekly_msat: 17_500_000, daily_msat: 2_500_000, per_call_max_msat: 2_500_000, days: 7 } as const;
type WeeklyAsked = { readonly weekly_msat: number; readonly daily_msat: number; readonly per_call_max_msat: number; readonly days: number };
/** The box's spend bounds when it does not report them (`spend_bounds_v1`): this version's fixed numbers. Mirrored in grant.rs. */
export const DEFAULT_SPEND_BOUNDS = { per_payment_max_msat: 2_500_000, daily_max_msat: 2_500_000, weekly_max_msat: 17_500_000, max_msat_per_10_minutes: 1_000_000 } as const;
/** The most a box ever reports (its `[spend]` hard maximums). */
export const HARD_MAX_SPEND_BOUNDS = { per_payment_max_msat: 6_010_000, daily_max_msat: 25_000_000, weekly_max_msat: 25_000_000, max_msat_per_10_minutes: 12_100_000 } as const;
type Bounds = { per_payment_max_msat: number; daily_max_msat: number; weekly_max_msat: number };
/** A signet box with the beta `[spend]` section (local_owner.rs `spend_section`). Mirrored in grant.rs. */
export const BETA_SPEND_BOUNDS = { per_payment_max_msat: 6_010_000, daily_max_msat: 12_500_000, weekly_max_msat: 25_000_000, max_msat_per_10_minutes: 12_100_000 } as const;
/** With the flag, the owner's beta figures: 6,000 sats a payment, 12,500 a day, 25,000 in a week. */
const BETA_FIGURES = { weekly_msat: BETA_WEEK_MSAT, daily_msat: BETA_DAY_MSAT, per_call_max_msat: BETA_PER_PAYMENT_MSAT, days: 7 } as const;
/**
 * The weekly card's terms for this build on a box with these bounds (or the
 * defaults when it reports none): this build's figures, each at most what the
 * box allows. A card already approved keeps its own numbers. Mirrored in
 * weekly_budget.rs `asked`.
 */
export function weeklyBudgetTerms(env?: BetaSpendLimitsEnv, bounds?: Bounds | null): WeeklyAsked {
  const beta = betaSpendLimitsEnabled(env);
  const b = bounds ?? DEFAULT_SPEND_BOUNDS;
  const want = beta ? BETA_FIGURES : WEEKLY_BUDGET_TERMS_STANDARD;
  const daily = Math.min(want.daily_msat, b.daily_max_msat);
  return {
    weekly_msat: Math.min(want.weekly_msat, b.weekly_max_msat, daily * want.days),
    daily_msat: daily,
    per_call_max_msat: Math.min(want.per_call_max_msat, b.per_payment_max_msat, daily),
    days: want.days,
  };
}
export const WEEKLY_BUDGET_TERMS: WeeklyAsked = weeklyBudgetTerms();
/** What a box allows when it reported less than the beta's 6,000 a payment, 12,500 a day or 25,000 a week. */
export type BoxBelowBeta = { perPaymentMsat: number; dayMsat: number; weekMsat: number };
/**
 * With the flag, the box's reported bounds when one of them is below the
 * beta's (a box whose settings a person edited, or one that never got the beta
 * section): the cards ask for these, and one line says so. The week is as the
 * box counts it, at most seven of its days. Defaults it did not report: null.
 */
export function boxBelowBeta(bounds: (Bounds & { reported?: boolean }) | null | undefined, env?: BetaSpendLimitsEnv): BoxBelowBeta | null {
  if (!betaSpendLimitsEnabled(env) || !bounds?.reported) return null;
  const dayMsat = Math.min(BETA_DAY_MSAT, bounds.daily_max_msat);
  const perPaymentMsat = Math.min(BETA_PER_PAYMENT_MSAT, bounds.per_payment_max_msat, dayMsat);
  const weekMsat = Math.min(BETA_WEEK_MSAT, bounds.weekly_max_msat, dayMsat * 7);
  return perPaymentMsat < BETA_PER_PAYMENT_MSAT || dayMsat < BETA_DAY_MSAT || weekMsat < BETA_WEEK_MSAT ? { perPaymentMsat, dayMsat, weekMsat } : null;
}
/** What tripped this pairing's spend grant. Only grant_paused needs a reset; the others recover with time. */
export type BreakerTrip = 'grant_paused' | 'rate_limit_minute' | 'rate_limit_hour' | 'velocity_limit';
/** The node's breaker state for a grant (all counts u64; `paused` is the failure pause). */
export type BreakerStatus = {
  limits: { max_payments_per_minute: number; max_payments_per_hour: number; max_consecutive_failures: number; max_msat_per_10_minutes: number };
  payments_last_minute: number;
  payments_last_hour: number;
  reserved_msat_last_10_minutes: number;
  consecutive_failures: number;
  unresolved_payments: number;
  paused: boolean;
};
/** The node's snapshot of the requesting pairing's grant: ApprovalView.breaker_reset (read-only). */
export type BreakerSnapshot = {
  /** BreakerTrip values; unknown strings are sanitized for display only. */
  tripped: string[];
  breakers: BreakerStatus;
  budget_msat: number;
  remaining_msat: number;
  per_call_max_msat: number;
  /** unix seconds */
  grant_expires_at: number;
  /** device resets of this grant in the last 24 h (the node allows 3) */
  resets_last_day: number;
  state_digest: string;
};
/** What the app sends, and what the node shows back in ApprovalView.request (unchanged). breaker_reset takes no numbers. */
export type ApprovalRequest =
  | { kind: 'spend_grant'; terms: SpendGrantTerms }
  | { kind: 'first_contact'; terms: FirstContactTerms }
  | { kind: 'breaker_reset'; terms: Record<string, never> }
  | { kind: 'weekly_budget'; terms: WeeklyBudgetTerms };

/** consumed = approved and used; there is no declined state. */
export type ApprovalStatus = 'pending' | 'consumed' | 'expired';

/** The node's ApprovalView, as the host passes it through (no field added or reshaped). */
export type ApprovalView = {
  op_id: string;
  node: string;
  client_id: string;
  client_pubkey: string;
  epoch: number;
  grant_op: string | null;
  request: ApprovalRequest;
  nonce: string;
  /** unix seconds */
  expires_at: number;
  /** The exact text the owner device signs; shown verbatim under the terms. */
  approval_message: string;
  status: ApprovalStatus;
  owner_action: string | null;
  /** breaker_reset only: the node's snapshot of the grant to reset (top level; absent otherwise). */
  breaker_reset?: BreakerSnapshot;
  /** weekly_budget and (node #818) first_contact: the requesting device is the box's only owner device and approves it itself (signed as a last line). */
  self_approval?: boolean;
};

/** GET /pair/device-keys: whether this pairing can approve, and its owner devices. */
/** One row of the Devices list, as the host passes it from `GET /pair`: no id, key, scope or spend. */
export type PairedDevice = { name: string; added_at: number; this_device: boolean };

export type DeviceKeysView = {
  /** "enabled", or the reason approvals are off */
  device_approvals: string;
  owner_device_count: number;
  device_keys: { key_id: string; fingerprint: string; name: string | null; registered_at: number }[];
  /** Node #696: the owner devices are the approval root (a box that restarts by itself). */
  owner_device_root?: boolean;
  /** Node #696: device approvals pause until then (unix seconds) after an owner device was added or removed; null without a pause. */
  owner_key_cooldown_until?: number | null;
  /** When this Mac, the box's only owner device, may approve its own payments again after a key change (unix seconds); null without a pause. */
  self_approval_cooldown_until?: number | null;
  /** Node #820: this start of the box takes owner approvals from the app paired on it. The capability alone says only that the version can. */
  local_owner_device?: boolean;
};

/**
 * Where a request from this device can be approved, said before it waits:
 * on named owner devices (this one left out), nowhere until a key-change
 * pause ends, or by no device at all. Null when the keys were not read.
 */
export type ApproveWhere =
  | { kind: 'devices'; names: string[] }
  /** `untilMs` on the box's clock; `boxNowMs`: the box's now it was read against (`boxNowMs` in paymentRecords). */
  | { kind: 'paused'; untilMs: number; boxNowMs?: number }
  | { kind: 'none' };

export function approveWhere(keys: DeviceKeysView | null, ownFingerprint: string | null, nowMs: number): ApproveWhere | null {
  if (!keys) return null;
  if (keys.device_approvals !== 'enabled') return { kind: 'none' };
  const until = keys.owner_key_cooldown_until;
  if (typeof until === 'number' && until * 1000 > nowMs) return { kind: 'paused', untilMs: until * 1000, boxNowMs: nowMs };
  if (!keys.device_keys.length || !(keys.owner_device_count >= 1)) return { kind: 'none' };
  const own = ownFingerprint?.toLowerCase() || null;
  // Without this device's own fingerprint, any listed device could be this one: name none (the general line).
  if (!own) return { kind: 'devices', names: [] };
  const others = keys.device_keys.filter((k) => k.fingerprint.toLowerCase() !== own);
  if (!others.length) return { kind: 'none' };
  // A device with no name is still a place to approve; it is called "your other device".
  return { kind: 'devices', names: others.map((k) => k.name?.trim() ?? '').filter(Boolean) };
}

/** The weekly budget card's route for this pairing: null keeps today's card. */
export type WeeklyOffer = {
  /** This Mac is the box's only owner device and approves its own request. */
  self: boolean;
  /** A running key-change pause, unix ms; nothing can be approved until then. */
  pausedUntilMs: number | null;
  /** The box runs on this Mac: the pause also needs the Mac on and awake. */
  onThisMac?: boolean;
  /** The box's now the pause was read against; the hours count from it, never the page's clock. */
  boxNowMs?: number;
  /** What the card asks for on this box (`weeklyBudgetTerms`); absent: WEEKLY_BUDGET_TERMS. */
  asked?: WeeklyAsked;
  /** The box reported less than the beta's figures (`boxBelowBeta`); absent or null: nothing to say. */
  below?: BoxBelowBeta | null;
  /** The box did not answer its terms just now: no figures are asked and nothing is approved until it does. */
  quiet?: true;
};

/**
 * The one place the renderer decides whether to offer the weekly budget (node
 * #696). Offered only where the node takes it and device approvals are on, and
 * where some owner device could approve: this one alone (self), or another.
 * The node has the last word on self approval (`ApprovalView.self_approval`).
 */
export function weeklyOffer(
  caps: readonly string[] | undefined, keys: DeviceKeysView | null, thisDeviceEnrolled: boolean, nowMs: number,
  bounds?: (Bounds & { reported?: boolean; old?: boolean }) | null, env?: BetaSpendLimitsEnv,
): WeeklyOffer | null {
  if (!caps?.includes(OWNER_DEVICE_APPROVAL) || !caps.includes(OWNER_DEVICE_WEEKLY_BUDGET)) return null;
  if (!keys || keys.device_approvals !== 'enabled' || !(keys.owner_device_count >= 1)) return null;
  // This device is the box's only owner device: no other device exists to
  // approve, so only a node that takes its own approval gets the card.
  const onlyThis = keys.owner_device_count === 1 && thisDeviceEnrolled;
  if (onlyThis && !caps.includes(OWNER_DEVICE_WEEKLY_BUDGET_SELF)) return null;
  const self = onlyThis;
  // Otherwise another owner device (two or more, or one that is not this) approves.
  const until = keys.owner_key_cooldown_until;
  const pausedUntilMs = typeof until === 'number' && until * 1000 > nowMs ? until * 1000 : null;
  // An old report (the box did not answer just now) is never the ground for an approval.
  if (bounds?.old === true) return { self, pausedUntilMs, quiet: true };
  const below = boxBelowBeta(bounds, env);
  return { self, pausedUntilMs, asked: weeklyBudgetTerms(env, bounds), ...(below ? { below } : {}), ...(pausedUntilMs ? { boxNowMs: nowMs } : {}) };
}

export const APPROVAL_ERROR_CODES = [
  'approval_off', 'approval_forbidden', 'approval_budget_exceeded', 'approval_expired', 'approval_unknown',
  'approval_rate_limited', 'approval_invalid', 'approval_unsaved', 'approval_changed', 'approval_self',
  'approval_key_cooldown',
] as const;
export type ApprovalErrorCode = (typeof APPROVAL_ERROR_CODES)[number];

// ---- pure helpers the screens share (and the host uses for the Touch ID reason) ----

// Display only: never build or rewrite the node's signed approval_message.
// Match owner_approval.rs exactly in every app language: U+202F grouping,
// whole sats or integer msat, never ambiguous decimal sats.
export const approvalSats = (msat: number) => sats(msat);
function sats(msat: number) {
  // Tauri passes JSON numbers, not decimal strings. Beyond 2^53 - 1 the
  // original u64 is already lost: never display a rounded amount or unit.
  // The host prompt still formats the exact u64; signed bytes are untouched.
  if (!Number.isSafeInteger(msat ?? 0)) return 'amount too large';
  const fractional = msat % 1000 !== 0;
  const value = (fractional ? msat : msat / 1000).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f');
  return `${value} ${fractional ? 'msat' : msat === 1000 ? 'sat' : 'sats'}`;
}
const span = (secs: number) =>
  secs % 3600 === 0 ? `${secs / 3600} h` : secs % 60 === 0 ? `${secs / 60} min` : `${secs} s`;

// Match the host's Touch ID prompt regardless of locale or timezone.
// Chrono uses a sign and at least four year digits; JS pads signed years to six.
const approvalDate = (seconds: number) => {
  const date = new Date(seconds * 1000);
  return Number.isFinite(date.getTime())
    ? date.toISOString().replace(/^([+-])0+(\d{4,})-/, '$1$2-').replace('T', ' ').replace('.000Z', ' UTC')
    : 'unavailable';
};

/** A short, readable fingerprint of a hex key or id (never a name the node did not give). */
export const shortKey = (hex: string) => {
  const h = hex.replace(/[^0-9a-f]/gi, '').toLowerCase();
  return h.length <= 12 ? h : `${h.slice(0, 6)}…${h.slice(-6)}`;
};

/** The terms as lines, from the node's structured request only (nothing inferred). */
export function termLines(view: ApprovalView, nameOf?: (id: string) => string | null): string[] {
  const who = (id: string) => {
    const n = nameOf?.(id);
    return n ? `${n} (${shortKey(id)})` : shortKey(id);
  };
  if (view.request.kind === 'spend_grant') {
    const t = view.request.terms;
    return [
      'Let this app spend',
      `Budget: up to ${sats(t.budget_msat)}`,
      `Each payment: up to ${sats(t.per_call_max_msat)}`,
      // The node caps every non-call payment at 6 sats, whatever is signed.
      `Messages: up to ${sats(Math.min(t.per_call_max_msat, MESSAGE_PAYMENT_CAP_MSAT))} each`,
      `For: ${span(t.window_secs)}`,
      t.recipient ? `Only to: ${who(t.recipient)}` : 'To: any contact, within the budget',
    ];
  }
  if (view.request.kind === 'weekly_budget') {
    // Mirrors weekly_budget.rs `lines`; the host checks the node's bytes for these fields.
    const t = view.request.terms;
    const perCall = t.per_call_max_msat ?? 0;
    const days = t.days ?? 0;
    return [
      'Let this app spend from a weekly budget',
      `Each day: up to ${sats(t.daily_msat ?? 0)}`,
      `In all: up to ${sats(t.weekly_msat)}`,
      `Each payment: up to ${sats(perCall)}`,
      `Messages: up to ${sats(Math.min(perCall, MESSAGE_PAYMENT_CAP_MSAT))} each`,
      `For: ${days} ${days === 1 ? 'day' : 'days'}`,
    ];
  }
  if (view.request.kind === 'breaker_reset') {
    const snap = breakerSnapshot(view);
    if (!snap) return ['Reset this app’s paused spending', 'Your node did not include the grant’s state'];
    return [
      'Reset this app’s paused spending',
      `Tripped: ${snap.tripped.length ? snap.tripped.map(tripText).join(', ') : 'nothing'}`,
      `Budget: up to ${sats(snap.budget_msat)}, ${sats(snap.remaining_msat)} left`,
      `Each payment: up to ${sats(snap.per_call_max_msat)}`,
      `Grant ends: ${approvalDate(snap.grant_expires_at)}`,
      `Device resets in the last day: ${snap.resets_last_day} of 3`,
    ];
  }
  const t = view.request.terms;
  return [
    'Let this app message someone new',
    `To: ${who(t.recipient)}`,
    `First message: up to ${sats(t.max_total_msat)}`,
    ...(t.budget_msat !== undefined ? [`Contact budget: up to ${sats(t.budget_msat)}`] : []),
  ];
}

/** The biometric reason: terms plus attribution (who asked), within Android's 300 UTF-16 units. */
export function approvalReason(view: ApprovalView): string {
  // A self-approved weekly budget is this device's own request (weekly_budget.rs `self_prompt`).
  const attribution = view.self_approval === true && view.request.kind === 'weekly_budget'
    ? ' · On this Mac, the box’s only owner device'
    : ` · Requested by app ${shortKey(view.client_pubkey)}`;
  const lines = termLines(view);
  const available = 300 - attribution.length;
  const snap = breakerSnapshot(view);
  if (snap && lines.join(' · ').length > available) {
    // Reserve every amount, expiry and attribution. Keep only complete trip
    // descriptions, so even unknown Unicode codes are never cut mid-codepoint.
    lines[1] = `Tripped: ${snap.tripped.length ? `+${snap.tripped.length} more` : 'nothing'}`;
    // At u64 extremes even the minimal trip summary may not fit alongside the
    // reset count. That informational line remains in the full terms view.
    if (lines.join(' · ').length > available) lines.pop();
    let prefix = '';
    for (let i = 0; i < snap.tripped.length; i++) {
      prefix += `${i ? ', ' : ''}${tripText(snap.tripped[i])}`;
      const remaining = snap.tripped.length - i - 1;
      const candidate = `Tripped: ${prefix}${remaining ? `, +${remaining} more` : ''}`;
      if (lines.join(' · ').length - lines[1].length + candidate.length > available) break;
      lines[1] = candidate;
    }
  }
  return `${lines.join(' · ')}${attribution}`;
}

/** A breaker_reset view's snapshot (ApprovalView.breaker_reset); null when absent or malformed. */
export function breakerSnapshot(view: ApprovalView): BreakerSnapshot | null {
  if (view.request.kind !== 'breaker_reset') return null;
  const s = view.breaker_reset;
  return s && Array.isArray(s.tripped) && typeof s.remaining_msat === 'number' ? s : null;
}

const TRIP_TEXT: Record<BreakerTrip, string> = {
  grant_paused: 'paused after failed payments',
  rate_limit_minute: 'too many payments this minute',
  rate_limit_hour: 'too many payments this hour',
  velocity_limit: 'spending too fast',
};
// Display-only, mirrored in owner_approval.rs. Strip controls, bidi/formatting
// and line separators before replacing punctuation, so removal cannot create
// a new term delimiter or a Label: impersonation. Keep the existing prompt cap.
export const safeApprovalText = (code: string) => code
  .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '')
  .replace(/·/g, '/')
  .replace(/[:：﹕꞉∶]/g, '=');
export const tripText = (t: string) => Object.prototype.hasOwnProperty.call(TRIP_TEXT, t) ? TRIP_TEXT[t as BreakerTrip] : safeApprovalText(t);
/** Only a failure pause needs a reset; rate and velocity limits recover with time on their own. */
export const needsReset = (tripped: string[]) => tripped.includes('grant_paused');

export const secondsLeft = (view: ApprovalView, nowMs: number) => Math.max(0, Math.floor(view.expires_at - nowMs / 1000));

/** Owner-facing words for each refusal; `node` is the node's own (sanitized) text, kept for detail. */
export function refusalText(code: string, extra: { reason?: string; remaining_msat?: number } = {}, platform: AppPlatform = appPlatform()): string {
  switch (code) {
    case 'approval_off':
      return extra.reason === 'seed_password_not_typed'
        ? t('approvalRefusalPassword')
        : extra.reason === 'seed_not_encrypted'
          ? t('approvalRefusalUnencrypted')
          : t('approvalRefusalOff');
    case 'approval_forbidden': return t('approvalRefusalForbidden');
    case 'approval_self': return t('approvalRefusalSelf');
    case 'approval_key_cooldown': return t('approvalRefusalKeyCooldown');
    case 'approval_changed': return t('approvalRefusalChanged');
    case 'approval_budget_exceeded':
      return t('approvalRefusalBudget', extra.remaining_msat !== undefined ? t('approvalRemaining', sats(extra.remaining_msat)) : '');
    case 'approval_expired': return t('approvalRefusalExpired');
    case 'approval_unknown': return t('approvalRefusalUnknown');
    case 'approval_rate_limited': return t('approvalRefusalRate');
    case 'approval_invalid': return t('approvalRefusalInvalid');
    case 'approval_unsaved': return t('approvalRefusalUnsaved');
    case 'device_cancelled': return t('approvalRefusalCancelled', platform === 'desktop' ? 'Touch ID' : t('approvalBiometric'));
    default: return t('approvalRefusalIncomplete');
  }
}
