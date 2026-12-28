//! Control center actions (slice B): the owner's spend window, request bodies
//! for every send, and the receipts the renderer is shown.
//!
//! # Spend authority, stated plainly
//!
//! The node decides what a token may do; this app can only narrow it.
//!
//! - **rc7 (`958e399`, retained compatibility):** tokens carry no scopes. The
//!   `/auth/local` token the app holds can already spend. Nothing on the node
//!   stops a send, so the only lock is this app's own [`SpendGate`].
//! - **#77 nodes (pairing):** a paired token is `read + receive`. `spend` arrives
//!   only after the app *asks* (`POST /pair/elevation-request`) and the owner
//!   confirms at their own terminal (`konsensus grant --op …` over
//!   `<data_dir>/control.sock`). No HTTP route writes a grant, and this app never
//!   touches the control socket: that separation is the node's whole mechanism.
//!   A packaged sidecar never gets `spend` at all.
//!
//! In both cases the owner's one tap in the app opens a [`SPEND_WINDOW_MS`]
//! window held in host memory. It is never written to disk, never outlives the
//! process, and never widens what the node allows. Outside the window every
//! spending or node-changing command is refused before any request is made.
//!
//! # What the renderer sees
//!
//! Receipts carry amounts, status and ids the user already knows. Preimages,
//! payment hashes and tokens are dropped here, as in `control`.

use lightning_invoice::{Bolt11Invoice, Bolt11InvoiceDescriptionRef, Currency, TaggedField};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::control::{self, KIND_CHAT};

/// `KIND_FILE_REF` (konsensus-core `kind.rs`): a file sent as a message.
pub const KIND_FILE_REF: u16 = 200;
/// 1:1 call signalling (genome kinds 400-403): offer, answer, ICE, hangup.
/// The offer is the per-call admission, paid at the callee's `call_msat`.
pub const KIND_CALL_OFFER: u16 = 400;
/// The callee's answer: one paid signal.
pub const KIND_CALL_ANSWER: u16 = 401;
/// A transport candidate, or the callee's request that the caller reconnect.
pub const KIND_CALL_ICE: u16 = 402;
pub const KIND_CALL_HANGUP: u16 = 403;
/// M6 (genome kind 404 `CALL_BLOCK`): one paid 60-second interval of a
/// node-routed call, priced by the callee and drawn from the call's
/// reservation at the caller's node. Never sent through `call_signal`.
pub const KIND_CALL_BLOCK: u16 = 404;
/// A call signal carries SDP (genome caps it at 16 KiB) plus a small envelope.
pub const CALL_SIGNAL_MAX_BYTES: usize = 17 * 1024;

/// How long one owner approval lets this app spend.
pub const SPEND_WINDOW_MS: u64 = 10 * 60 * 1000;

/// The node floors every message payment at one sat (`compose.rs`).
pub const MIN_PAYMENT_MSAT: u64 = 1_000;

/// `/payments/invoice` and `/payments/keysend` upper bound (1 BTC).
pub const MAX_PAYMENT_MSAT: u64 = 100_000_000_000;

/// The node accepts 4 MiB per file, but axum's default 2 MB request limit caps
/// the base64 JSON body first. Stay under it rather than meet a bare 413.
pub const FILE_MAX_BYTES: usize = 1_400_000;
/// Most of a stored-file response read into memory: the largest allowed file in
/// base64, plus room for its JSON fields.
pub const FILE_BODY_MAX: usize = FILE_MAX_BYTES / 3 * 4 + 4 + 64 * 1024;

/// `compose` refuses plaintext over 1 MiB.
pub const PLAINTEXT_MAX_BYTES: usize = 1 << 20;

/// `description` limit on `/payments/invoice`.
pub const INVOICE_NOTE_MAX_BYTES: usize = 639;

/// `/invites` refuses an expiry more than 30 days out.
pub const INVITE_MAX_HOURS: u64 = 30 * 24;

/// Rooms are scoped to already-connected peers, and the node refuses more.
pub const ROOM_MAX_MEMBERS: usize = 256;

/// The app's ordinary per-payment routing ceiling. Sent explicitly to the node,
/// which may tighten it further; it never grants more routing authority.
pub fn routing_fee(principal: u64) -> u64 {
    if principal == 0 { 0 } else { (principal / 100).clamp(5_000, 10_000) }
}

/// The supervised node's ordinary routing policy (genome dac01c8).
/// This computes a display allowance; compose still enforces policy and caps.
#[derive(Deserialize, Clone, Copy, Debug)]
#[serde(default, deny_unknown_fields)]
pub struct RoutingFeePolicy {
    pub minimum_msat: u64,
    pub proportional_millionths: u64,
    pub maximum_msat: u64,
}

impl Default for RoutingFeePolicy {
    fn default() -> Self {
        Self { minimum_msat: 5000, proportional_millionths: 10_000, maximum_msat: 10_000 }
    }
}

impl RoutingFeePolicy {
    pub fn ceiling(self, principal: u64) -> u64 {
        if principal == 0 { return 0; }
        let proportional = (u128::from(principal) * u128::from(self.proportional_millionths) / 1_000_000)
            .min(u128::from(u64::MAX)) as u64;
        proportional.max(self.minimum_msat).min(self.maximum_msat)
    }
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct PaymentQuote {
    pub principal_msat: u64,
    pub max_routing_fee_msat: u64,
    pub total_msat: u64,
}

pub fn payment_quote(principal_msat: u64) -> Result<PaymentQuote, ActionError> {
    let max_routing_fee_msat = routing_fee(principal_msat);
    let total_msat = principal_msat.checked_add(max_routing_fee_msat)
        .ok_or_else(|| ActionError::invalid("The all-in amount overflows."))?;
    Ok(PaymentQuote { principal_msat, max_routing_fee_msat, total_msat })
}

// ---- errors -------------------------------------------------------------------

/// A refused or failed action. `code` lets the renderer react (re-prompt for
/// approval, name the unreachable members); `message` is shown as written.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct ActionError {
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    pub connection_error: Option<crate::remote_access::ConnectionError>,
    pub code: &'static str,
    pub message: String,
    /// `payment_settled_undelivered` only: what was paid, and whether a retry is offered.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub undelivered: Option<UndeliveredView>,
    /// `retry_needs_admission` / `readmission_quoted`: the price the owner
    /// approves before a send or retry that may pay admission again.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub admission: Option<AdmissionView>,
    /// `payment_settled_undelivered` / `undelivered_pending`: the durable
    /// record's id. Stop retrying names it, so it never releases another one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending_id: Option<String>,
    /// Owner approval refusal metadata, preserved for the renderer.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remaining_msat: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub required_msat: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operation_id: Option<String>,
    /// `week_exhausted` only: when the rolling week first has room for this send, if known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opens_at_ms: Option<u64>,
}

/// Paid, not delivered, as the conversation shows it.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct UndeliveredView {
    /// Everything the node reported settled for this message, retries included.
    pub paid_msat: u64,
    /// The node said a retry re-sends its paid proof rather than paying again.
    pub retry: bool,
    /// The recipient's message price still due on a retry (principal only), when reported.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message_due_msat: Option<u64>,
}

/// Admission may be due again (the node reconnected): its price and the
/// message's, for the owner's approval. Nothing has been paid for it.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct AdmissionView {
    pub admission_msat: u64,
    pub message_msat: u64,
    pub max_routing_fee_msat: u64,
    /// The cap the owner approves: admission, message and maximum routing fees.
    pub total_msat: u64,
    /// The contact's own signed quote; false: an estimate from what was paid before.
    pub quoted: bool,
    /// The node gave only the all-in total; the parts are unknown.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub total_only: bool,
}

pub const MONEY_NOT_READY: &str = "Money is not ready yet. Your box will retry automatically.";
pub const CHAIN_UNAVAILABLE: &str = "Your box can't see the Bitcoin chain right now; nothing was paid; try again later.";

pub fn chain_unavailable_refusal(status: u16, body: &str) -> bool {
    status == 503 && serde_json::from_str::<serde_json::Value>(body).ok()
        .is_some_and(|v| v["code"] == "not_ready" && v["reason"] == "chain_unavailable")
}

pub fn readiness_error(status: u16, body: &str) -> ActionError {
    if chain_unavailable_refusal(status, body) {
        ActionError { reason: Some("chain_unavailable".into()), ..ActionError::new("not_ready", CHAIN_UNAVAILABLE) }
    } else {
        ActionError::new("not_ready", MONEY_NOT_READY)
    }
}

/// Only this explicit pre-dispatch refusal may release a pending spend.
/// A generic 503 (or a broken response) still has an unknown outcome.
pub fn readiness_refusal(status: u16, body: &str) -> bool {
    chain_unavailable_refusal(status, body) || (status == 503 && serde_json::from_str::<serde_json::Value>(body).ok()
        .is_some_and(|v| v["code"] == "not_ready" && v["money_ready"] == false))
}

/// The node's #115 refusal and the local proxy's pre-forward failures prove
/// non-dispatch. Generic 503s, transport failures and malformed replies stay unknown.
///
/// Every code but `not_dispatched` is written only by this app's loopback proxy
/// (`remote_access::write_proxy_error`), and only before its tunnel to the node
/// carries a byte of the request: the accept limits, a failed or refused
/// connection, and a node that came back with another transport key. The node
/// sends none of them.
pub fn not_dispatched_refusal(status: u16, body: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(body).ok().is_some_and(|v| {
        matches!((status, v["code"].as_str()),
            (400, Some("not_dispatched"))
            | (503, Some("remote_retry_wait" | "remote_handshake_unavailable" | "remote_proxy_busy"
                | "remote_proxy_auth_busy" | "node_locked"))
            | (502, Some("remote_transport_refused")))
    })
}

/// Genome `readmit_then_pay` (compose.rs): after a reconnect or restart the
/// recipient asks for admission again, and the node refuses to pay it under
/// any confirmed cap (quoted capped re-admission, genome #111, was closed
/// fail-closed). That `409 price_cap_exceeded` is not a changed price: a fresh
/// quote under the same cap is refused the same way.
///
/// Genome names it with `reason: "readmission_required"`; when a node sends a
/// `reason`, it decides. Older nodes send none, so their English wording is the
/// fallback.
pub fn readmission_capped_refusal(status: u16, body: &str) -> bool {
    status == 409
        && serde_json::from_str::<serde_json::Value>(body).ok().is_some_and(|v| {
            v["code"] == "price_cap_exceeded"
                && match v.get("reason") {
                    Some(reason) => reason == READMISSION_REQUIRED,
                    None => v["error"].as_str().is_some_and(|e| e.contains("requires admission again on a new connection")),
                }
        })
}

/// Genome's stable `reason` for the capped re-admission refusal.
pub const READMISSION_REQUIRED: &str = "readmission_required";

/// Stable `reason` on 409 `price_cap_exceeded` when admission already covers
/// the live connection and only the message is still due.
pub const MESSAGE_PRICE_DUE: &str = "message_price_due";

/// 409 `price_cap_exceeded` with `reason: "message_price_due"` and the exact
/// all-in `required_msat` cap computed by the node.
pub fn message_price_due_refusal(status: u16, body: &str) -> Option<u64> {
    if status != 409 { return None; }
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    if v["code"] == "price_cap_exceeded" && v["reason"] == MESSAGE_PRICE_DUE {
        v.get("required_msat").and_then(serde_json::Value::as_u64)
    } else {
        None
    }
}

pub const READMISSION_CAPPED: &str = "Not sent - nothing was paid. This contact asks your box to pay their admission again (every reconnect or box restart starts unpaid), and your box cannot pay that under the app's all-in cap yet. The app will not retry; sending the same message again reuses its operation, so it can never be paid twice.";

/// Genome `quoted_readmission_v1` (#111 revived): under a cap that fits the
/// contact's fresh signed quote the node pays admission again once for this
/// connection, then the message. Nodes without it refuse any capped re-admission.
pub const QUOTED_READMISSION_CAPABILITY: &str = "quoted_readmission_v1";

/// Genome `RoomChat::parse`: a chat whose plaintext is a JSON object (after
/// leading whitespace) with a top-level `room` key is room-bound, valid or not.
pub fn is_room_chat(plaintext: &str) -> bool {
    plaintext.trim_start().starts_with('{')
        && serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(plaintext).is_ok_and(|o| o.contains_key("room"))
}

/// A room leg is capped at what the owner confirmed for that member: a
/// re-admission that would cost more is refused, never paid under a new cap.
pub const ROOM_LEG_READMISSION: &str = "Not sent - nothing was paid. They reconnected and ask to be admitted again, which costs more than you confirmed for this room message. Message them once in their own chat, then send to the room again.";

pub const READMISSION_CAPPED_RETRY: &str = "Not delivered - nothing new was paid. This contact asks your box to pay their admission again (every reconnect or box restart starts unpaid), and your box cannot pay that under an app cap yet. The paid message stays here; retry later, or stop retrying.";

/// Neutral proven-non-dispatch copy. Fee-limit wording is added only when the
/// node's reason identifies a route/fee ceiling (see [`not_dispatched_message`]).
pub const NOT_DISPATCHED_MESSAGE: &str = "Not sent - nothing was paid.";
/// The box pays for no message while it cannot read what it paid before; it reads again at the next one.
const MESSAGE_RECORDS_UNREADABLE: &str = "Not sent. Your box can't read its record of earlier payments, so it pays for no message now. Nothing was paid this time. Try again later. If it stays like this, get help with your box.";

const NOT_DISPATCHED_FEE_LIMIT: &str = "Network fee would exceed your limit.";

/// Build user-facing copy from a `not_dispatched` body. Always starts from
/// [`NOT_DISPATCHED_MESSAGE`]; appends the node `error` when present; mentions
/// the network fee limit only when that reason points at a fee/route ceiling.
pub fn not_dispatched_message(body: &str) -> String {
    let parsed = serde_json::from_str::<serde_json::Value>(body).ok();
    if let Some(words) = parsed.as_ref().and_then(|v| v.get("reason")?.as_str()).and_then(room_refusal_words) {
        return format!("{NOT_DISPATCHED_MESSAGE} {words}");
    }
    if parsed.as_ref().is_some_and(|v| v["reason"] == "payment_records_unreadable") {
        return MESSAGE_RECORDS_UNREADABLE.to_string();
    }
    let reason = parsed
        .and_then(|v| {
            v.get("error")
                .and_then(|e| e.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });
    match reason.as_deref() {
        Some(r) if not_dispatched_fee_limit_reason(r) => {
            format!("{NOT_DISPATCHED_MESSAGE} {NOT_DISPATCHED_FEE_LIMIT} ({r})")
        }
        Some(r) => format!("{NOT_DISPATCHED_MESSAGE} {r}"),
        None => NOT_DISPATCHED_MESSAGE.to_string(),
    }
}

/// Genome M6 N3: a call's spend reservation refused before anything was
/// dispatched (`not_dispatched` with a call `reason`), in plain words. The
/// consent refusals come from the ceilings an offer carries (`max_block_msat`,
/// `max_hold_msat`): the node checked them before it held, paid or sent
/// anything, so the offer was not sent and nothing is held for it.
pub fn call_not_dispatched(body: &str) -> Option<ActionError> {
    let v = serde_json::from_str::<serde_json::Value>(body).ok()?;
    match v["reason"].as_str()? {
        "call_liquidity_unavailable" => Some(ActionError::new("call_liquidity_unavailable",
            "Your node could not check whether its channel can hold this call's reservation. Nothing was paid. Try again shortly.")),
        "call_price_above_consent" => Some(ActionError::new("call_offer_price_above_consent",
            "Their node now asks more per minute than you agreed to, so your node did not place the call. Nothing was sent, held or paid. Check the price and call again.")),
        "call_hold_above_consent" => Some(ActionError::new("call_offer_hold_above_consent",
            "Your node would hold more for this call's minutes than you agreed to, so it did not place the call. Nothing was sent, held or paid.")),
        _ => None,
    }
}

/// The refusal of a call signal says the node runs no such call: the evidence
/// that closes an admission (`spend_journal::hangup_closes`). Node rc21 sends
/// only `call_not_live`; `call_not_found` reads the same.
pub fn call_gone_reason(reply: &serde_json::Value) -> Option<&'static str> {
    match reply["reason"].as_str()? {
        "call_not_live" => Some("call_not_live"),
        "call_not_found" => Some("call_not_found"),
        _ => None,
    }
}

/// The reply puts no payment on record: it names no operation state (refused
/// before the operation existed), or one that holds none. Any other state, a
/// null one included, is not proof of unpaid.
pub fn reports_no_payment(reply: &serde_json::Value) -> bool {
    matches!(reply.get("state").map(serde_json::Value::as_str), None | Some(Some("prepared" | "released")))
}

/// The reply leaves room for a payment under this operation: it names a state that
/// may hold one, a settled amount, or anything but "not paid". Genome wraps every
/// refusal of a message in the operation's own record, also one about admission
/// again after the message itself was paid (`rejected_retryable`): there "not
/// dispatched" is about the admission, and proves nothing about the message.
pub fn may_hold_payment(body: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(body).ok().is_some_and(|v| {
        !reports_no_payment(&v)
            || v.get("settled_msat").is_some_and(|settled| settled != 0)
            || v.get("paid").is_some_and(|paid| paid != false)
    })
}

/// Genome `ApiError::NotDispatched("disk_low")`: `503` with `code: "disk_low"` and
/// `retry_allowed: true`. For a direct payment (`/payments/pay`, `/payments/keysend`)
/// it is proof: the disk is checked before the wallet is asked
/// (`guarded_lightning.rs`), and the route answers it only for the attempt that
/// recorded this request id, whose reservation and id it then frees (`direct.rs`).
/// A reply that names an operation is not this one: a message is judged by
/// [`released_without_payment`].
pub fn disk_low_refusal(status: u16, body: &str) -> bool {
    status == 503 && serde_json::from_str::<serde_json::Value>(body).ok().is_some_and(|v| {
        v["code"] == "disk_low" && v["retry_allowed"] == true
            && ["state", "payment_hash", "operation_id"].iter().all(|field| v.get(field).is_none())
    })
}

/// The box refuses to pay a request (`/payments/pay`) that it paid, tried or cannot
/// look up (its `payments/once.rs`): its reason, or `None`. It answers so only for a
/// request id it has no row for, before it writes one or asks the wallet, so this try
/// is unpaid. An earlier one may well be paid. A reply that names a payment is not this one.
pub fn paid_once_refusal(status: u16, body: &str) -> Option<&'static str> {
    let v = serde_json::from_str::<serde_json::Value>(body).ok()?;
    if status != 409 || ["state", "payment_hash", "operation_id", "settled_msat"].iter().any(|field| v.get(field).is_some()) { return None; }
    ["payment_already_made", "payment_invoice_used", "payment_unresolved", "payment_records_unreadable"]
        .into_iter().find(|reason| v["reason"] == *reason)
}

/// The box's own final word that this very request failed (`failure_text` in its
/// `payments/direct.rs`): it reads it from the row of this request id, or has just seen it.
pub fn invoice_failed_reply(status: u16, body: &str) -> bool {
    status == 502 && !may_hold_payment(body) && serde_json::from_str::<serde_json::Value>(body).ok()
        .is_some_and(|v| v["error"] == "invoice payment failed before settlement")
}

/// `payment_unresolved` there is about this very request, so other payments do not wait for it.
pub const BEING_PAID: &str = "This request is being paid already. Wait for the result. Nothing was paid again.";

/// The owner's words for that refusal: a direct payment is refused for this box's own disk.
pub const DISK_LOW: &str = "Not sent - nothing was paid. Your box is low on disk space. Free up space, then try again.";
/// A message is refused the same way for the recipient's disk, and the reply does not say whose.
pub const DISK_LOW_EITHER: &str = "Not sent - nothing was paid. Your box or theirs is low on disk space. Check yours, then try again.";
const PEER_CATCHING_UP: &str = "Not sent - nothing was paid. Their box is still catching up. Try again shortly.";
const PEER_CHAIN_UNAVAILABLE: &str = "Not sent - nothing was paid. Their box cannot reach Bitcoin right now. Try again later.";

/// Genome's call time limit (`400`, `code: 400`, `reason: "call_duration_cap"`) on a
/// minute. The caller checks that the attempt is a fresh minute. It is refused before
/// the operation exists (`compose_call`), before it may pay, or with the operation
/// `released` (`revalidate_outgoing_block`); any other record is not proof.
pub fn call_duration_cap_refusal(status: u16, body: &str) -> bool {
    status == 400 && serde_json::from_str::<serde_json::Value>(body).ok().is_some_and(|v| {
        v["code"] == 400 && v["reason"] == "call_duration_cap" && !may_hold_payment(body)
            && v.get("state").is_none_or(|state| state == "released")
            && v.get("payment_hash").is_none_or(serde_json::Value::is_null)
    })
}

pub const CALL_DURATION_CAP: &str = "This call has reached its longest time. The next minute was not paid. Call again to keep talking.";

/// The callee's node refused the minute's invoice because it is catching up, and
/// the caller's node records this attempt as holding no payment: `released`, no
/// hash, nothing settled, retry allowed, for this operation. Node compose writes
/// `released` with no hash only after `proven_unpaid`. Any other state keeps its
/// doubt: `prepared` can hold a paid admission and the reply would not show it.
pub fn peer_not_ready_unpaid(status: u16, body: &str, operation_id: &str) -> bool {
    if status != 503 { return false; }
    let Ok(v) = serde_json::from_str::<serde_json::Value>(body) else { return false };
    let zero_or_absent = |field: &str| v.get(field).is_none_or(|value| value.is_null() || value == 0);
    v["code"] == "peer_not_ready" && v["operation_id"] == operation_id && v["state"] == "released"
        && v.get("payment_hash").is_some_and(serde_json::Value::is_null)
        && v["retry_allowed"] == true && v["accepted"] == false
        && zero_or_absent("amount_msat") && zero_or_absent("readmission_msat") && zero_or_absent("fee_paid_msat")
}

/// The node's own record that this attempt paid nothing: its reply to the POST
/// names this operation as `released` with no payment hash and nothing settled.
/// Node compose writes that only when the attempt failed and `proven_unpaid`
/// holds: no wallet dispatch began (`dispatched` is set before the first wallet
/// poll and cleared only for a proven non-dispatch), no admission is pending or
/// recorded, the wallet knows none of its admission hashes. Its other writer, a
/// payment the wallet failed for good, always keeps the hash. A released row is
/// never paid on its own: recovery selects only paying, payment_unknown, paid,
/// sent and rejected_retryable. Only a POST of the same id could pay it, and the
/// app mints a new id for every later attempt.
pub fn released_without_payment(body: &str, operation_id: &str) -> bool {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(body) else { return false };
    let zero_or_absent = |field: &str| v.get(field).is_none_or(|value| value.is_null() || value == 0);
    v["operation_id"] == operation_id && v["state"] == "released"
        && v.get("payment_hash").is_some_and(serde_json::Value::is_null)
        && v["retry_allowed"] == true && v["accepted"] == false
        && zero_or_absent("amount_msat") && zero_or_absent("readmission_msat") && zero_or_absent("fee_paid_msat")
}

/// The same refusal in plain words. It passes by itself, and the scheduler retries it.
pub const PEER_NOT_READY_MINUTE: &str = "Their node is catching up and could not take this minute yet. Nothing was paid for it.";

/// The owner's words for a recipient the node could not reach. The node's own
/// wording promises a queue, but a released operation is not sent later.
pub const RECIPIENT_OFFLINE: &str = "They’re offline. Nothing was sent or paid.";

/// The owner's words for that refusal. Only the wording reads the node's code and text.
pub fn released_refusal_message(body: &str) -> String {
    let v = serde_json::from_str::<serde_json::Value>(body).unwrap_or_default();
    if v["error"].as_str().is_some_and(|e| e.starts_with("Recipient is offline")) { return RECIPIENT_OFFLINE.to_string(); }
    match (v["code"].as_str(), v["reason"].as_str()) {
        (Some("disk_low"), _) => DISK_LOW_EITHER.to_string(),
        (Some("peer_not_ready"), Some("not_synced")) => PEER_CATCHING_UP.to_string(),
        (Some("peer_not_ready"), Some("chain_unavailable")) => PEER_CHAIN_UNAVAILABLE.to_string(),
        _ => not_dispatched_message(body),
    }
}

/// Genome `room_binding_v1` compose refusals (`reason` on a `not_dispatched`),
/// in plain words. The node's own `error` is for developers and is not shown.
fn room_refusal_words(reason: &str) -> Option<&'static str> {
    Some(match reason {
        "room_member_no_session" => "There is no secure session with them yet. Message them once in their own chat first; a room never pays a first contact.",
        "room_binding_unsupported" => "Their node cannot take room messages right now: it is not connected, or it needs an update.",
        "room_binding_invalid" => "This room's details did not check out at your node. Start a new room with the same people.",
        "room_sender_not_member" => "Your node is not in this room's member list.",
        "room_recipient_not_member" => "They are not in this room's member list.",
        _ => return None,
    })
}

fn not_dispatched_fee_limit_reason(reason: &str) -> bool {
    let lower = reason.to_ascii_lowercase();
    lower.contains("fee ceiling")
        || lower.contains("routing fee")
        || lower.contains("route fee")
        || (lower.contains("fee") && lower.contains("exceed"))
}

/// An active attempt owns failures even while restoring an older snapshot.
/// Preflight snapshots are only fallbacks: a nested attempt may mint a new ID.
pub enum OperationContext<'a> {
    Active(Option<&'a str>),
    Fallback(Option<&'a str>),
}

/// The single error boundary for an operation scope, including every `?`,
/// early return and nested storage/transport failure within that scope.
pub fn with_op<T>(context: OperationContext<'_>, result: Result<T, ActionError>) -> Result<T, ActionError> {
    result.map_err(|mut error| {
        let id = match context {
            OperationContext::Active(id) => id.or(error.operation_id.as_deref()),
            OperationContext::Fallback(id) => error.operation_id.as_deref().or(id),
        };
        error.operation_id = id.map(str::to_string);
        error
    })
}

impl ActionError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            connection_error: None,
            code,
            message: message.into(),
            undelivered: None,
            admission: None,
            pending_id: None,
            reason: None,
            remaining_msat: None,
            required_msat: None,
            operation_id: None,
            opens_at_ms: None,
        }
    }
    /// Name the durable record this error is about.
    pub fn for_pending(self, id: &str) -> Self {
        Self { pending_id: Some(id.to_string()), ..self }
    }
    pub fn for_operation(self, id: Option<&str>) -> Self {
        Self { operation_id: id.map(str::to_string), ..self }
    }
    /// The node settled payment but the message did not go. Never "not sent".
    pub fn undelivered(paid_msat: u64, retry: bool) -> Self {
        let next = if retry {
            "Do not send it again. Deliver again pays nothing new: your node re-sends the proof it already paid for. If anything is still due (this message's price, or admission again after a reconnect), it stops before paying and asks you first, with the price."
        } else {
            "Do not send it again: that could pay twice. Check the pending result first."
        };
        Self {
            undelivered: Some(UndeliveredView { paid_msat, retry, message_due_msat: None }),
            ..Self::new("payment_settled_undelivered", format!("Payment settled ({paid_msat} msat paid), message not yet delivered. {next}"))
        }
    }
    /// Attach the recipient's message price still due on a retry, when reported.
    pub fn with_message_due(mut self, message_due_msat: Option<u64>) -> Self {
        if let Some(u) = self.undelivered.as_mut() {
            u.message_due_msat = message_due_msat;
        }
        self
    }
    /// Deliver again paid nothing new; a payment is still due (the message,
    /// and admission again if the contact reconnected). The owner approves it.
    pub fn needs_admission(view: Option<AdmissionView>) -> Self {
        let price = match view {
            Some(v) if v.total_only => format!(" It costs at most {} msat in all: the message price plus network fees.", v.total_msat),
            Some(v) if v.quoted => format!(" Their price: {} msat to be admitted again, then {} msat for this message, plus up to {} msat in network fees ({} msat in all). If your node is still admitted, it pays only the message and its network fee.", v.admission_msat, v.message_msat, v.max_routing_fee_msat, v.total_msat),
            Some(v) => format!(" About {} msat to be admitted again (what it cost before), then {} msat for this message: up to {} msat.", v.admission_msat, v.message_msat, v.total_msat),
            None => " Your node could not tell the price.".into(),
        };
        Self {
            admission: view,
            ..Self::new("retry_needs_admission", format!("Deliver again paid nothing new. Delivering the message needs a new payment: its price, and admission again if the contact reconnected. Nothing was paid.{price} Approve it to continue, or stop retrying."))
        }
    }
    /// The contact asks for admission again after a reconnect or restart and
    /// its signed quote does not fit this send's cap or the contact's budget.
    /// Nothing was paid; the owner approves the all-in price once.
    pub fn readmission_quoted(view: AdmissionView) -> Self {
        Self {
            admission: Some(view),
            ..Self::new("readmission_quoted", format!(
                "Not sent - nothing was paid. This contact asks for admission again (every reconnect or node restart starts unpaid): {} msat to be admitted again, then {} msat for this message, plus up to {} msat in network fees ({} msat in all). Send again to pay it; the same message keeps its operation, so it is never paid twice.",
                view.admission_msat, view.message_msat, view.max_routing_fee_msat, view.total_msat,
            ))
        }
    }
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("invalid", message)
    }
    pub fn node(message: impl Into<String>) -> Self {
        let message = message.into();
        if message == "not_ready:chain_unavailable" { Self { reason: Some("chain_unavailable".into()), ..Self::new("not_ready", CHAIN_UNAVAILABLE) } }
        else if message == MONEY_NOT_READY { Self::new("not_ready", message) }
        else { Self::new("node", message) }
    }
}

impl From<String> for ActionError {
    fn from(message: String) -> Self {
        Self::node(message)
    }
}

impl std::fmt::Display for ActionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

// ---- spend window -------------------------------------------------------------

/// Where the authority behind an open window comes from.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SpendBasis {
    /// rc7: the node does not scope tokens; the window is this app's own lock.
    AppLock,
    /// A paired token carrying an owner-written `spend` grant.
    NodeGrant,
}

/// A pending `POST /pair/elevation-request`. Deserialize: restored from the
/// app's private approvals file after a restart.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Elevation {
    pub op_id: String,
    /// Unix ms after which the owner can no longer confirm it.
    pub expires_at_ms: u64,
    /// The node's own words for what the owner must do. Shown verbatim.
    pub owner_action: String,
    /// False when the node says no owner control socket exists (a sidecar):
    /// the request can never be granted there.
    pub owner_can_grant: bool,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SpendState {
    /// Never approved in this run, or locked by the owner.
    Locked,
    /// Asked the node; waiting for the owner's typed confirmation.
    Pending,
    /// Asked, but this deployment has no owner channel: it cannot be granted.
    Unavailable,
    Open,
    /// A window or a request ran out. The owner must approve again.
    Expired,
}

/// Why a pending request ended without a grant.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Lapse {
    /// Its window closed before the owner approved it.
    Expired,
    /// The node can no longer approve it: it restarted after the request was
    /// made (the owner code lived only in its memory), wrong codes cancelled
    /// it, or it no longer knows the request at all.
    Lost,
}

impl Lapse {
    /// `GET /pair/elevation/:op_id` → `status`, when the request is over.
    pub fn from_status(status: &str) -> Option<Self> {
        match status {
            "expired" => Some(Self::Expired),
            "lost" | "absent" => Some(Self::Lost),
            _ => None,
        }
    }
}

/// What the renderer is told about spending. No token, no scope list.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct SpendView {
    /// The verified node request this action acts on; null without a node request.
    pub request_id: Option<String>,
    /// The node op that granted this open window; null when unknown or closed.
    pub granted_op: Option<String>,
    /// The pending elevation completed to arm this window; null without one or when closed.
    pub armed_by_request: Option<String>,
    /// `relation_approve`: the accepted node envelope ID, otherwise null.
    pub envelope_id: Option<String>,
    pub state: SpendState,
    /// Set when the last request ended without a grant: the owner can ask again.
    pub lapse: Option<Lapse>,
    pub basis: Option<SpendBasis>,
    pub open_until_ms: Option<u64>,
    pub pending: Option<Elevation>,
    pub window_ms: u64,
}

/// The owner's short-lived spend window. Host memory only.
#[derive(Default, Debug)]
pub struct SpendGate {
    granted_op: Option<String>,
    armed_by_request: Option<String>,
    generation: u64,
    open: Option<(u64, SpendBasis)>,
    pending: Option<Elevation>,
    expired: bool,
    lapse: Option<Lapse>,
}

impl SpendGate {
    /// Open the window for [`SPEND_WINDOW_MS`] from `now_ms`.
    pub fn arm(&mut self, now_ms: u64, basis: SpendBasis) {
        self.arm_until(now_ms, u64::MAX, basis);
    }

    /// Open the window, but never past `until_ms` (a G1 node grant's expiry).
    pub fn arm_until(&mut self, now_ms: u64, until_ms: u64, basis: SpendBasis) {
        self.generation = self.generation.wrapping_add(1);
        self.open = Some(((now_ms + SPEND_WINDOW_MS).min(until_ms), basis));
        self.granted_op = None;
        self.armed_by_request = None;
        self.pending = None;
        self.expired = false;
        self.lapse = None;
    }

    /// Open over the node's reported grant, retaining its identity with the window.
    pub fn arm_granted_until(&mut self, now_ms: u64, until_ms: u64, basis: SpendBasis, op_id: Option<&str>) {
        self.arm_until(now_ms, until_ms, basis);
        self.granted_op = op_id.filter(|id| !id.is_empty()).map(str::to_owned);
    }

    /// Complete the pending elevation after the caller has checked its poll fence.
    /// Only that pending record can name the request that armed this window.
    pub fn arm_pending_granted_until(&mut self, now_ms: u64, until_ms: u64, basis: SpendBasis, op_id: Option<&str>) {
        let request_id = self.pending.as_ref().map(|pending| pending.op_id.clone());
        self.arm_granted_until(now_ms, until_ms, basis, op_id);
        self.armed_by_request = request_id;
    }

    /// The owner locked spending, or the app lost its authority.
    pub fn lock(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        self.open = None;
        self.granted_op = None;
        self.armed_by_request = None;
        self.pending = None;
        self.expired = false;
        self.lapse = None;
    }

    pub fn set_pending(&mut self, elevation: Elevation) {
        self.generation = self.generation.wrapping_add(1);
        self.open = None;
        self.granted_op = None;
        self.armed_by_request = None;
        self.expired = false;
        self.lapse = None;
        self.pending = Some(elevation);
    }

    /// A replacement proposal does not change an existing window's authority
    /// or invalidate actions already preparing under its generation.
    pub fn set_replacement_pending(&mut self, elevation: Elevation, now_ms: u64) {
        self.settle(now_ms);
        if self.open.is_some() {
            self.pending = Some(elevation);
        } else {
            self.set_pending(elevation);
        }
    }

    pub fn pending(&self) -> Option<&Elevation> {
        self.pending.as_ref()
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    /// A reply may change authority only while its exact request is still live.
    pub fn matches_poll(&mut self, generation: u64, pending: &Elevation, now_ms: u64) -> bool {
        self.settle(now_ms);
        self.generation == generation
            && self.pending.as_ref() == Some(pending)
            && pending.expires_at_ms > now_ms
    }

    pub fn check_generation(&mut self, generation: u64, now_ms: u64) -> Result<(), ActionError> {
        self.check(now_ms)?;
        if self.generation != generation {
            return Err(ActionError::new("spend_locked", "Approval changed while preparing this action. Confirm it again."));
        }
        Ok(())
    }

    /// Forget an answered or withdrawn request without changing an existing
    /// window. A request on its own grants no window authority.
    pub fn clear_pending(&mut self) {
        self.pending = None;
        if self.open.is_some() { return; }
        self.generation = self.generation.wrapping_add(1);
        self.armed_by_request = None;
        self.expired = false;
        self.lapse = None;
    }

    /// The owner's request lapsed on the node; the owner may ask again.
    pub fn pending_expired(&mut self, lapse: Lapse) {
        self.pending = None;
        if self.open.is_some() { return; }
        self.generation = self.generation.wrapping_add(1);
        self.armed_by_request = None;
        self.expired = true;
        self.lapse = Some(lapse);
    }

    fn settle(&mut self, now_ms: u64) {
        if let Some((until, _)) = self.open {
            if until <= now_ms {
                self.generation = self.generation.wrapping_add(1);
                self.open = None;
                self.granted_op = None;
                self.armed_by_request = None;
                self.expired = true;
                self.lapse = None;
            }
        }
        if let Some(p) = &self.pending {
            if p.expires_at_ms <= now_ms {
                // A request this node could never grant (a sidecar) offers no Ask again.
                let lapse = p.owner_can_grant.then_some(Lapse::Expired);
                self.pending = None;
                if self.open.is_none() {
                    self.generation = self.generation.wrapping_add(1);
                    self.expired = true;
                    self.lapse = lapse;
                }
            }
        }
    }

    /// Ok while the window is open. Checked before any spending request.
    pub fn check(&mut self, now_ms: u64) -> Result<SpendBasis, ActionError> {
        self.settle(now_ms);
        match (self.open, self.expired) {
            (Some((_, basis)), _) => Ok(basis),
            (None, true) => Err(ActionError::new(
                "spend_expired",
                "Your spending approval has expired. Approve again to send.",
            )),
            (None, false) => Err(ActionError::new(
                "spend_locked",
                "Sending spends from your node. Approve spending first.",
            )),
        }
    }

    /// The node answered 403 for a spending call: whatever the app believed,
    /// the token cannot spend. Lock, and say so.
    pub fn refused(&mut self) -> ActionError {
        self.lock();
        ActionError::new(
            "spend_refused",
            "Your node refused: this app's token cannot spend. Spending needs an owner grant on a node you run yourself.",
        )
    }

    pub fn view(&mut self, now_ms: u64) -> SpendView {
        self.settle(now_ms);
        let state = match (&self.open, &self.pending) {
            (Some(_), _) => SpendState::Open,
            (None, Some(p)) if p.owner_can_grant => SpendState::Pending,
            (None, Some(_)) => SpendState::Unavailable,
            (None, None) if self.expired => SpendState::Expired,
            (None, None) => SpendState::Locked,
        };
        SpendView {
            request_id: None,
            granted_op: self.open.and(self.granted_op.clone()),
            armed_by_request: self.open.and(self.armed_by_request.clone()),
            envelope_id: None,
            state,
            lapse: if state == SpendState::Expired { self.lapse } else { None },
            basis: self.open.map(|(_, b)| b),
            open_until_ms: self.open.map(|(u, _)| u),
            pending: self.pending.clone(),
            window_ms: SPEND_WINDOW_MS,
        }
    }
}

/// `POST /pair/elevation-request` response.
#[derive(Deserialize, Debug)]
pub struct ElevationReply {
    pub op_id: String,
    /// Unix seconds.
    pub expires_at: i64,
    pub owner_action: String,
}

impl ElevationReply {
    /// The node's own command is kept only for the box's operator, shown
    /// behind Details. A `--config <path>` names a file on the box; it is cut
    /// here, so no screen, tooltip or clipboard carries the box's config path.
    pub fn into_elevation(self) -> Result<Elevation, ActionError> {
        if self.op_id.is_empty() || self.op_id.len() > 64 || !self.op_id.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(ActionError::node("the node returned an unexpected operation id"));
        }
        let owner_can_grant = self.owner_action.trim_start().starts_with("konsensus grant");
        let owner_action = without_config_path(&self.owner_action);
        Ok(Elevation {
            op_id: self.op_id,
            expires_at_ms: (self.expires_at.max(0) as u64).saturating_mul(1000),
            owner_action: owner_action.chars().take(600).collect(),
            owner_can_grant,
        })
    }
}

/// A node command without its `--config` argument and anything after it (the
/// node prints the path last). Text that is not a command is left as it is.
pub fn without_config_path(action: &str) -> String {
    if !action.trim_start().starts_with("konsensus ") {
        return action.to_owned();
    }
    match action.find(" --config") {
        Some(at) => action[..at].trim_end().to_owned(),
        None => action.trim_end().to_owned(),
    }
}

/// `GET /pair/elevation/:op_id` → `status`.
#[derive(Deserialize, Debug)]
pub struct ElevationStatusReply {
    #[serde(default)]
    pub delegation_message: Option<String>,
    pub status: String,
}

pub fn elevation_status_path(op_id: &str) -> Result<String, ActionError> {
    if op_id.is_empty() || op_id.len() > 64 || !op_id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(ActionError::invalid("unexpected operation id"));
    }
    Ok(format!("/pair/elevation/{op_id}"))
}

// ---- messages ---------------------------------------------------------------

/// `POST /messages/compose` body. The node does E2EE, pricing, payment and,
/// for an unknown peer, the paid first contact. The app never builds or
/// delivers an envelope itself (authority invariant A.1).
pub fn compose_body(recipient: &str, is_room: bool, plaintext: &str) -> Result<serde_json::Value, ActionError> {
    let recipient = if is_room {
        control::room_id(recipient).map_err(ActionError::invalid)?
    } else {
        control::node_id(recipient).map_err(ActionError::invalid)?
    };
    if plaintext.trim().is_empty() {
        return Err(ActionError::invalid("the message is empty"));
    }
    if plaintext.len() > PLAINTEXT_MAX_BYTES {
        return Err(ActionError::invalid("the message is larger than 1 MiB"));
    }
    Ok(json!({
        "recipient": recipient,
        "is_room": is_room,
        "kind": KIND_CHAT,
        "plaintext": plaintext,
    }))
}

/// `/messages/compose` body for one call signal to one contact. The node
/// checks the payload and the call state again before paying.
pub fn call_body(recipient: &str, kind: u16, plaintext: &str) -> Result<serde_json::Value, ActionError> {
    let recipient = control::node_id(recipient).map_err(ActionError::invalid)?;
    if !(KIND_CALL_OFFER..=KIND_CALL_HANGUP).contains(&kind) {
        return Err(ActionError::invalid("not a call signal"));
    }
    let v: serde_json::Value = serde_json::from_str(plaintext).map_err(|_| ActionError::invalid("the call signal is not JSON"))?;
    if !v.is_object() || plaintext.len() > CALL_SIGNAL_MAX_BYTES {
        return Err(ActionError::invalid("the call signal is too large"));
    }
    Ok(json!({ "recipient": recipient, "is_room": false, "kind": kind, "plaintext": plaintext }))
}

/// `/messages/compose` body for one call block: exactly the genome's minimal
/// payload (`call_id`, `seq`), built here, never from renderer text.
pub fn call_block_body(recipient: &str, call_id: &str, seq: u32) -> Result<serde_json::Value, ActionError> {
    let recipient = control::node_id(recipient).map_err(ActionError::invalid)?;
    if !is_call_id(call_id) {
        return Err(ActionError::invalid("invalid call id"));
    }
    let plaintext = json!({ "call_id": call_id, "seq": seq }).to_string();
    Ok(json!({ "recipient": recipient, "is_room": false, "kind": KIND_CALL_BLOCK, "plaintext": plaintext }))
}

/// A wire call id: 32 lower-case hex characters.
pub fn is_call_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

/// What one paid call signal cost.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct CallReceipt {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operation_id: Option<String>,
    pub message_id: String,
    pub kind: u16,
    pub amount_msat: u64,
    pub total_msat: u64,
    pub max_routing_fee_msat: u64,
    pub delivered: bool,
    pub accepted: bool,
    pub sent_at_ms: u64,
}

/// `compose` and `files/:id/send` response, and `GET /messages/operations/{id}`.
#[derive(Deserialize, Debug)]
pub struct SendReply {
    /// Proven routing fee for a settled payment; absent when the node cannot report it.
    #[serde(default)]
    pub fee_paid_msat: Option<u64>,
    #[serde(default)]
    pub max_routing_fee_msat: u64,
    #[serde(default)]
    pub message_id: String,
    pub delivered: bool,
    pub amount_msat: u64,
    /// Admission paid again during this send after a reconnect (genome #85).
    #[serde(default)]
    pub readmission_msat: Option<u64>,
    /// `message_operations_v1`: the node's idempotency key, echoed.
    #[serde(default)]
    pub operation_id: Option<String>,
    /// The operation's state (`acked`, `sent`, `paid`, ...). Older nodes omit it.
    #[serde(default)]
    pub state: Option<String>,
    /// The recipient's node stored it (`acked`).
    #[serde(default)]
    pub accepted: bool,
    #[serde(default)]
    pub payment_hash: Option<String>,
    #[serde(default)]
    pub retry_allowed: bool,
}

/// The operation fields genome adds to an error body (`ApiError::Operation`)
/// or a 409 `OperationConflict`: `{code, state, operation_id, retry_allowed}`.
#[derive(Deserialize, Debug, Default, Clone, PartialEq, Eq)]
pub struct OperationError {
    #[serde(default)]
    pub code: serde_json::Value,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default)]
    pub operation_id: Option<String>,
    #[serde(default)]
    pub payment_hash: Option<String>,
    #[serde(default)]
    pub retry_allowed: bool,
}

/// The error body's operation fields, only when they name `operation_id`.
pub fn operation_error(body: &str, operation_id: &str) -> Option<OperationError> {
    let e: OperationError = serde_json::from_str(body).ok()?;
    (e.operation_id.as_deref() == Some(operation_id)).then_some(e)
}

/// 409 codes the node answers for an operation before it pays anything in this call.
pub fn operation_conflict(status: u16, body: &str) -> Option<&'static str> {
    if status != 409 { return None; }
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    ["operation_mismatch", "payment_unresolved", "failed_paid"].into_iter().find(|c| v["code"] == *c)
}

pub const OPERATION_MISMATCH: &str = "Your box refused this retry: its text differs from the message it retries. Nothing was paid. Retry with the original text, or send it as a new message once the earlier one is resolved.";
pub const PAYMENT_UNKNOWN: &str = "Payment unknown: your box has not resolved whether this message's payment went through. It will not pay for it again, and the app will not resend it. Check the pending result later.";
pub const FAILED_PAID: &str = "Paid, and the recipient's box refused this message for good. The payment is not refundable. Do not send it again.";

/// Compose reports a payment whose message is not delivered. The amount is
/// this attempt's new payment; a retained-payment handover adds nothing.
/// Prior/current admission amounts are read from the node's reason when given.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SettledIncomplete {
    pub amount_msat: u64,
    pub prior_admission_msat: Option<u64>,
    pub current_call_msat: Option<u64>,
    /// The node itself says a retry re-sends the held proof and pays no second
    /// admission (genome #100: same connection only; a new one pays again).
    pub retry_safe: bool,
    /// Structured 502 field: admission settled across calls, when reported.
    pub admission_msat: Option<u64>,
    /// Structured 502 field: whether the message itself was paid, when reported.
    pub message_paid: Option<bool>,
    /// Structured 502 field: the recipient's message price still due on a retry (principal only).
    pub message_due_msat: Option<u64>,
}

/// The node's own statements that a retry pays no second admission. Anything
/// else (a message paid, then not stored) must not be sent again.
const RETRY_SAFE: [&str; 2] = ["will not pay admission again", "re-send the paid proof, not pay again"];

pub fn settled_incomplete(status: u16, body: &str) -> Option<SettledIncomplete> {
    if !matches!(status, 409 | 502) { return None; }
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    if status == 409 {
        let handover = v["code"] == "session_handover" || (v["code"] == 409 && v["reason"] == "session_handover");
        if !handover || !v["error"].as_str()?.contains("existing payment is retained") { return None; }
        return Some(SettledIncomplete {
            amount_msat: 0,
            prior_admission_msat: None,
            current_call_msat: None,
            retry_safe: v["retry_allowed"] == true,
            admission_msat: None,
            message_paid: None,
            message_due_msat: None,
        });
    }
    if v["code"] != "payment_settled_send_incomplete" { return None; }
    let amount_msat = v["amount_msat"].as_u64()?;
    let admission_msat = v.get("admission_msat").and_then(serde_json::Value::as_u64);
    let message_paid = v.get("message_paid").and_then(serde_json::Value::as_bool);
    let message_due_msat = v.get("message_due_msat").and_then(serde_json::Value::as_u64);
    let structured_safe = v.get("admission_paid").and_then(serde_json::Value::as_bool) == Some(true)
        && v.get("retry_pays_admission_on_this_connection").and_then(serde_json::Value::as_bool) == Some(false)
        && message_paid == Some(false);
    let reason = v["error"].as_str().unwrap_or_default();
    let prior_admission_msat = msat_after(reason, "prior admission: ");
    let current_call_msat = msat_after(reason, "current call: ");
    let retry_safe = structured_safe || {
        let lower = reason.to_ascii_lowercase();
        prior_admission_msat.is_some() && current_call_msat == Some(amount_msat)
            && RETRY_SAFE.iter().any(|s| lower.contains(s))
    };
    Some(SettledIncomplete {
        amount_msat,
        prior_admission_msat,
        current_call_msat,
        retry_safe,
        admission_msat,
        message_paid,
        message_due_msat,
    })
}

fn msat_after(reason: &str, key: &str) -> Option<u64> {
    let rest = &reason[reason.find(key)? + key.len()..];
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    rest[digits..].starts_with(" msat").then(|| rest[..digits].parse().ok()).flatten()
}

impl SendReply {
    pub fn total_msat(&self) -> Result<u64, ActionError> {
        self.amount_msat.checked_add(self.readmission_msat.unwrap_or(0))
            .and_then(|v| v.checked_add(self.max_routing_fee_msat))
            .ok_or_else(|| ActionError::new("spend_unknown", "The reported all-in total overflows."))
    }
}

/// What a send shows in the stream, straight after it returns.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct SendReceipt {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fee_paid_msat: Option<u64>,
    pub total_msat: u64,
    pub max_routing_fee_msat: u64,
    pub message_id: String,
    pub recipient: String,
    pub is_room: bool,
    /// Handed to the recipient's node now; `false` means queued.
    pub delivered: bool,
    /// What this send actually paid, summed over room members.
    pub amount_msat: u64,
    pub sent_at_ms: u64,
    /// The node's idempotency key for this send, when it has one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operation_id: Option<String>,
    /// The operation's state from the node (`acked`, `sent`, `paid`, ...).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
    /// The recipient's node stored it. `delivered` alone is only a transport write.
    pub accepted: bool,
    /// Admission paid again in this send after a reconnect, msat. Part of
    /// `total_msat`; `amount_msat` stays the message alone.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub readmission_msat: Option<u64>,
}

/// Validate complete, unique per-member evidence against the confirmed room.
/// Returns (all terminal, any incomplete message); malformed evidence remains ambiguous.
pub fn room_result(reply: &serde_json::Value, request: &serde_json::Value, max: u64) -> Result<(bool, bool), ActionError> {
    let unknown = || ActionError::new("spend_unknown", "Room outcome missing or inconsistent; do not retry.");
    let caps = request["max_recipient_msat"].as_object().ok_or_else(unknown)?;
    let rows = reply["member_outcomes"].as_array().ok_or_else(unknown)?;
    if rows.len() != caps.len() || caps.is_empty() { return Err(unknown()); }
    let mut seen = std::collections::HashSet::new();
    let (mut total, mut terminal, mut refused) = (0u64, true, false);
    for row in rows {
        let peer = row["recipient"].as_str().ok_or_else(unknown)?;
        let cap = caps.get(peer).and_then(|v| v.as_u64()).ok_or_else(unknown)?;
        let amount = row["amount_msat"].as_u64().ok_or_else(unknown)?;
        if !seen.insert(peer) || amount > cap { return Err(unknown()); }
        total = total.checked_add(amount).ok_or_else(unknown)?;
        match row["status"].as_str() {
            Some("settled") => {
                // A terminal payment is not proof that its message was stored.
                if row["message_id"].as_str().is_none_or(str::is_empty) { refused = true; }
            },
            Some("refused") if amount == 0 => refused = true,
            Some("unknown" | "pending") => terminal = false,
            _ => return Err(unknown()),
        }
    }
    if total > max || reply["amount_msat"].as_u64() != Some(total) { return Err(unknown()); }
    Ok((terminal, refused))
}

/// The card for a room send no member took: proven unpaid, so it may be sent again.
pub const ROOM_NONE_REACHED: &str = "Not sent: no member could be reached. Nothing was paid.";

/// A room send that reached nobody and paid nothing: the evidence passes
/// `room_result`, every member's outcome is a refusal (which `room_result`
/// accepts only at zero, so the total is zero too), and the node reports no
/// admission paid again and no routing fee paid. Anything else, or evidence
/// that does not check out, is not this: it keeps `room_result`'s answer.
pub fn room_none_reached(reply: &serde_json::Value, request: &serde_json::Value, max: u64) -> bool {
    let zero_or_absent = |v: &serde_json::Value| v.is_null() || v.as_u64() == Some(0);
    room_result(reply, request, max).is_ok()
        && reply["member_outcomes"].as_array()
            .is_some_and(|rows| rows.iter().all(|row| row["status"].as_str() == Some("refused")))
        && reply["amount_msat"].as_u64() == Some(0)
        && zero_or_absent(&reply["readmission_msat"])
        && zero_or_absent(&reply["fee_paid_msat"])
}

// ---- rooms --------------------------------------------------------------------

/// One room member's share of a room message.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct MemberCost {
    pub max_routing_fee_msat: u64,
    pub node_id: String,
    pub msat: u64,
    /// The member's own advertised price (fresh table), not this node's estimate.
    pub advertised: bool,
    pub connected: bool,
}

/// `room_quote`: a room message costs each member's own price, paid separately.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct RoomQuote {
    pub max_routing_fee_msat: u64,
    pub room_id: String,
    pub members: Vec<MemberCost>,
    pub total_msat: u64,
    /// Members who are not connected peers. The app will not send to a room
    /// while any exist: the node would skip them silently.
    pub unreachable: Vec<String>,
    /// True when any share is this node's own price standing in for theirs.
    pub estimate: bool,
}

/// Mirror the node's compose pricing per member: the member's fresh advertised
/// `communication` price, else this node's own, floored at one sat.
pub fn room_quote(
    room_id: &str,
    own_id: &str,
    own_msat: u64,
    members: &[String],
    peers: &[control::Peer],
    tables: &[control::PeerPrice],
    policy: RoutingFeePolicy,
) -> Result<RoomQuote, ActionError> {
    let mut out = Vec::new();
    let mut total_msat = 0u64;
    let mut max_routing_fee_msat = 0u64;
    for member in members {
        let id = member.to_ascii_lowercase();
        if id == own_id.to_ascii_lowercase() || out.iter().any(|m: &MemberCost| m.node_id == id) {
            continue;
        }
        let connected = peers
            .iter()
            .any(|p| p.connected && p.node_id.eq_ignore_ascii_case(&id));
        let advertised = tables
            .iter()
            .find(|t| t.peer_id.eq_ignore_ascii_case(&id) && !t.stale)
            .and_then(|t| t.prices.get(control::CATEGORY_COMMUNICATION).copied());
        let principal = advertised.unwrap_or(own_msat).max(MIN_PAYMENT_MSAT);
        let fee = policy.ceiling(principal);
        let msat = principal.checked_add(fee)
            .ok_or_else(|| ActionError::invalid("The room all-in quote overflows."))?;
        total_msat = total_msat.checked_add(msat)
            .ok_or_else(|| ActionError::invalid("The room all-in quote overflows."))?;
        max_routing_fee_msat = max_routing_fee_msat.checked_add(fee)
            .ok_or_else(|| ActionError::invalid("The room routing fee quote overflows."))?;
        out.push(MemberCost {
            node_id: id,
            msat,
            max_routing_fee_msat: fee,
            advertised: advertised.is_some(),
            connected,
        });
    }
    Ok(RoomQuote {
        room_id: room_id.to_string(),
        max_routing_fee_msat,
        total_msat,
        unreachable: out.iter().filter(|m| !m.connected).map(|m| m.node_id.clone()).collect(),
        estimate: out.iter().any(|m| !m.advertised),
        members: out,
    })
}

/// Refuse a room send unless every other member is a connected peer.
pub fn room_sendable(quote: &RoomQuote) -> Result<(), ActionError> {
    if quote.members.is_empty() {
        return Err(ActionError::new("room_unreachable", "This room has no other members yet."));
    }
    if quote.members.len() > ROOM_MAX_MEMBERS {
        return Err(ActionError::new("room_unreachable", "This room has more than 256 members."));
    }
    match quote.unreachable.len() {
        0 => Ok(()),
        n => Err(ActionError::new(
            "room_unreachable",
            format!(
                "{n} {} not a connected peer, so the node would skip them without telling you. Rooms send only when every member is connected.",
                if n == 1 { "member is" } else { "members are" },
            ),
        )),
    }
}

// ---- payments -----------------------------------------------------------------

/// The one reading of a BOLT 11 invoice the app shows or pays. It is decoded
/// with `lightning-invoice` at the same version the node's payment path parses
/// it with (genome `dac01c8`, via ldk-node 0.7.0), so the payee, amount and
/// expiry shown are the ones the node acts on.
///
/// An invoice is refused unless it is exactly its canonical encoding. The
/// parser hashes its own re-serialization of the fields; a string with padding
/// bits, leading zero words or other non-canonical field encodings still parses,
/// but anything that read its raw words would name a different signer.
/// Refusing them keeps every reader of the string in agreement.
fn decode_bolt11(invoice: &str) -> Result<Bolt11Invoice, ActionError> {
    let text = invoice.trim();
    if text.len() > 2048 {
        return Err(ActionError::invalid("that invoice is too long"));
    }
    let lower = text.to_ascii_lowercase();
    let lower = lower.strip_prefix("lightning:").unwrap_or(&lower);
    let bad = || ActionError::invalid("That is not a valid Lightning invoice.");
    let parsed: Bolt11Invoice = lower.parse().map_err(|_| bad())?;
    if parsed.to_string() != lower {
        return Err(ActionError::invalid(
            "This invoice is not in its standard encoding, so the app cannot be sure who it pays. Ask for a fresh invoice.",
        ));
    }
    // The parser uses the first `n`; more than one is refused, not guessed at.
    let named = parsed.tagged_fields().filter(|f| matches!(f, TaggedField::PayeePubKey(_))).count();
    if named > 1 {
        return Err(bad());
    }
    Ok(parsed)
}

/// Which chain an invoice is for. Shown next to the amount.
pub fn bolt11_network(currency: Currency) -> &'static str {
    match currency {
        Currency::Bitcoin => "mainnet",
        Currency::BitcoinTestnet => "testnet",
        Currency::Signet => "signet",
        Currency::Regtest => "regtest",
        Currency::Simnet => "simnet",
    }
}

/// `invoice_amount`: what paying this invoice would cost and whom it pays,
/// before paying. The only source of an invoice's payee the renderer shows.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct InvoiceAmount {
    pub amount_msat: u64,
    pub network: &'static str,
    /// The node the payment goes to: the `n` field, else the signer.
    pub payee: String,
    /// Unix ms.
    pub expires_at_ms: u64,
    /// The canonical invoice, lower case, without `lightning:`. Pay sends this.
    pub bolt11: String,
    /// The `p` field, hex.
    pub payment_hash: String,
    /// The `d` field as the payee wrote it; null for a description hash.
    pub description: Option<String>,
}

pub fn invoice_amount(invoice: &str) -> Result<InvoiceAmount, ActionError> {
    let parsed = decode_bolt11(invoice)?;
    let amount_msat = parsed.amount_milli_satoshis().filter(|m| *m > 0).ok_or_else(|| {
        ActionError::invalid("This invoice names no amount. The app pays only invoices whose cost it can show first.")
    })?;
    let expires_at_ms = parsed
        .expires_at()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .ok_or_else(|| ActionError::invalid("That is not a valid Lightning invoice."))?;
    Ok(InvoiceAmount {
        amount_msat,
        network: bolt11_network(parsed.currency()),
        payee: parsed.get_payee_pub_key().to_string(),
        expires_at_ms,
        bolt11: parsed.to_string(),
        payment_hash: parsed.payment_hash().to_string(),
        description: match parsed.description() {
            Bolt11InvoiceDescriptionRef::Direct(d) => Some(d.as_inner().0.clone()),
            Bolt11InvoiceDescriptionRef::Hash(_) => None,
        },
    })
}

/// A valid 1,000-msat testnet invoice (payee `0324653e…ab1c`) for host tests.
#[doc(hidden)]
pub const TEST_INVOICE_1000: &str = "lntb10n1pj48ugqdq8w3jhxaqpp5qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurssp5pyysjzgfpyysjzgfpyysjzgfpyysjzgfpyysjzgfpyysjzgfpyys9qrsgqcqpjwcyh3lmtqk07y4678usw99mc95k5xkn5nl3g3rv0kucq4m8603d4pv4vzzaj3pqffa6zge5xgz2lzn238xt7z5w3q8v8z8wkj9ylxcqpl5fqza";

/// `POST /payments/pay` body, refused unless the invoice asks for exactly the
/// amount the owner was shown. The body carries the canonical invoice.
pub fn pay_body(invoice: &str, confirmed_msat: u64) -> Result<serde_json::Value, ActionError> {
    let shown = invoice_amount(invoice)?;
    if shown.amount_msat != confirmed_msat {
        return Err(ActionError::invalid(
            "The invoice amount does not match the cost you confirmed. Nothing was paid.",
        ));
    }
    Ok(json!({ "bolt11": shown.bolt11 }))
}

/// `POST /payments/keysend` body.
pub fn keysend_body(dest_pubkey: &str, amount_msat: u64, memo: Option<&str>) -> Result<serde_json::Value, ActionError> {
    let dest = dest_pubkey.trim().to_ascii_lowercase();
    if dest.len() != 66 || !(dest.starts_with("02") || dest.starts_with("03")) || !dest.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(ActionError::invalid("expected a 66-character Lightning node pubkey"));
    }
    if !(MIN_PAYMENT_MSAT..=MAX_PAYMENT_MSAT).contains(&amount_msat) {
        return Err(ActionError::invalid("the amount must be between 1 sat and 1 BTC"));
    }
    let memo = memo.map(str::trim).filter(|m| !m.is_empty());
    if memo.is_some_and(|m| m.len() > 280 || m.chars().any(char::is_control)) {
        return Err(ActionError::invalid("the note is too long or has control characters"));
    }
    Ok(json!({ "dest_pubkey": dest, "amount_msat": amount_msat, "memo": memo }))
}

/// `/payments/pay` response. The preimage is read so it can be dropped.
#[derive(Deserialize, Debug)]
pub struct PayReply {
    #[serde(default)]
    pub fee_paid_msat: Option<u64>,
    #[serde(default)]
    pub max_routing_fee_msat: u64,
    pub amount_msat: u64,
    #[serde(default)]
    pub preimage: String,
}

/// `/payments/keysend` response. `status` is Debug-cased by the node.
#[derive(Deserialize, Debug)]
pub struct KeysendReply {
    #[serde(default)]
    pub fee_paid_msat: Option<u64>,
    #[serde(default)]
    pub max_routing_fee_msat: u64,
    pub amount_msat: u64,
    pub status: String,
}

/// A payment as the stream shows it. No hash, no preimage.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct PaymentReceipt {
    /// Proven routing fee, independent of the allowance. Missing stays missing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fee_paid_msat: Option<u64>,
    pub max_routing_fee_msat: u64,
    /// `invoice` or `keysend`.
    pub method: &'static str,
    pub amount_msat: u64,
    /// `settled`, `pending`, `inflight` or `failed`.
    pub status: String,
    pub paid_at_ms: u64,
    /// While the result is not final: this payment's budget ledger id, for the
    /// read-only `payment_outcome`. Only when the send carried its own unique
    /// request id, so two identical payments never share one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending_id: Option<String>,
    /// Not final yet: the earliest the box can end it as unknown, its own
    /// clock, Unix ms (`unknown_from` in the box's result).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unknown_from_ms: Option<u64>,
}

impl PaymentReceipt {
    /// Settled or failed: nothing about it can change.
    pub fn is_final(&self) -> bool {
        self.status == "settled" || self.status == "failed"
    }
}

/// What this app's budget book says about one payment: display only, never
/// used for limits or spending (`budget::payment_outcome`).
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct PaymentOutcome {
    /// `settled`, `open` or `unknown`. Never `failed`: the book cannot tell a
    /// failure from a duplicate of a payment already made.
    pub status: &'static str,
}

impl PayReply {
    pub fn receipt(self, now_ms: u64) -> PaymentReceipt {
        PaymentReceipt {
            method: "invoice",
            fee_paid_msat: self.fee_paid_msat,
            max_routing_fee_msat: self.max_routing_fee_msat,
            amount_msat: self.amount_msat,
            // The node returns once the payment resolves; an empty preimage
            // means it has not settled yet.
            status: if self.preimage.is_empty() { "pending" } else { "settled" }.into(),
            paid_at_ms: now_ms,
            pending_id: None,
            unknown_from_ms: None,
        }
    }
}

impl KeysendReply {
    pub fn receipt(self, now_ms: u64) -> PaymentReceipt {
        let status = self.status.to_ascii_lowercase();
        PaymentReceipt {
            method: "keysend",
            fee_paid_msat: self.fee_paid_msat,
            max_routing_fee_msat: self.max_routing_fee_msat,
            amount_msat: self.amount_msat,
            status: match status.as_str() {
                "settled" | "pending" | "inflight" | "failed" => status,
                _ => "pending".into(),
            },
            paid_at_ms: now_ms,
            pending_id: None,
            unknown_from_ms: None,
        }
    }
}

/// `POST /payments/invoice` body. Receiving needs no spend approval.
pub fn invoice_body(amount_msat: u64, note: &str, expiry_secs: u32) -> Result<serde_json::Value, ActionError> {
    if !(MIN_PAYMENT_MSAT..=MAX_PAYMENT_MSAT).contains(&amount_msat) {
        return Err(ActionError::invalid("the amount must be between 1 sat and 1 BTC"));
    }
    let note = note.trim();
    if note.len() > INVOICE_NOTE_MAX_BYTES || note.chars().any(|c| c.is_control() && c != '\n') {
        return Err(ActionError::invalid("the note is too long or has control characters"));
    }
    let expiry_secs = expiry_secs.clamp(60, 604_800);
    let mut body = json!({ "amount_msat": amount_msat, "expiry_secs": expiry_secs });
    if !note.is_empty() {
        body["description"] = json!(note);
    }
    Ok(body)
}

#[derive(Deserialize, Debug)]
pub struct InvoiceReply {
    pub bolt11: String,
}

/// An invoice to show as an inline artifact (QR + text).
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct InvoiceView {
    pub bolt11: String,
    pub amount_msat: u64,
    pub note: Option<String>,
    pub expires_at_ms: u64,
}

/// Whether an invoice was paid to this node, as `GET /payments/{hash}` reports
/// it. Read only. `state`: `paid`, `waiting`, `failed`, or `unknown` (the node
/// has no inbound payment for it, or answered something else).
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct InvoiceStatus {
    pub state: &'static str,
    pub amount_msat: Option<u64>,
}

#[derive(Deserialize)]
struct PaymentStatusReply {
    status: String,
    #[serde(default)]
    amount_msat: Option<u64>,
    direction: String,
}

/// The node's reply for one payment hash, read as an invoice we issued. The
/// node writes konsensus-core's `PaymentStatus` and `PaymentDirection` by name:
/// only an `Incoming` payment counts, and only `Settled` is paid.
pub fn invoice_status(status: u16, body: &str) -> InvoiceStatus {
    let unknown = InvoiceStatus { state: "unknown", amount_msat: None };
    if !(200..300).contains(&status) {
        return unknown;
    }
    let Ok(reply) = serde_json::from_str::<PaymentStatusReply>(body) else { return unknown };
    if !reply.direction.eq_ignore_ascii_case("Incoming") {
        return unknown;
    }
    let state = match reply.status.as_str() {
        "Settled" => "paid",
        "Pending" | "InFlight" => "waiting",
        "Failed" | "Expired" => "failed",
        _ => return unknown,
    };
    InvoiceStatus { state, amount_msat: reply.amount_msat }
}

/// What this box's own payment record says about the invoices of request cards.
/// Only the box's record: nothing a contact wrote is read here. It is the wallet's
/// own store, written just after a payment leaves (ldk-node `bolt11.rs`): a box
/// stopped in between never records it, so `none` is not proof of "not paid".
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct PaymentRecord {
    pub payment_hash: String,
    /// `sent` or `received`; null when the box has no payment under this hash.
    pub direction: Option<&'static str>,
    /// `settled`, `open` (created or in flight), `failed`, `none` (the box has no
    /// such payment), `unread` (it did not say), or `hidden` (this session may not
    /// read payments, or the node has no such route).
    pub state: &'static str,
    pub amount_msat: Option<u64>,
    /// `settled` and `failed`: the box's own time for it, Unix ms. Null when only
    /// the single-payment route answered, which names no time.
    pub at_ms: Option<u64>,
    /// The box's clock when it answered this read (its server's `Date`), Unix
    /// ms: a request expires by it, not by this computer's. Absent when not given.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub box_now_ms: Option<u64>,
    /// `sent` and `settled`: the routing fee really paid, as the box's wallet
    /// recorded it. Absent when the box gives none; never the allowance.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fee_paid_msat: Option<u64>,
}

/// `GET /payments?limit=100`, newest first: the node's maximum. A record missing
/// from a full page may still exist, so it is asked for by its hash.
pub const PAYMENT_PAGE: usize = 100;
/// Most invoices asked about in one read.
pub const PAYMENT_RECORDS_MAX: usize = 50;

impl PaymentRecord {
    pub fn without(payment_hash: &str, state: &'static str) -> Self {
        Self { payment_hash: payment_hash.to_string(), direction: None, state, amount_msat: None, at_ms: None, box_now_ms: None, fee_paid_msat: None }
    }
}

/// One payment as either node route writes it. The preimage and memo are not read.
#[derive(Deserialize, Debug)]
pub struct PaymentRow {
    #[serde(default)]
    pub payment_hash: String,
    status: String,
    direction: String,
    #[serde(default)]
    amount_msat: Option<u64>,
    /// Unix seconds, on the list only.
    #[serde(default)]
    timestamp: Option<u64>,
    /// The routing fee: `fee_msat` on the list, `fee_paid_msat` for one payment.
    #[serde(default)]
    fee_msat: Option<u64>,
    #[serde(default)]
    fee_paid_msat: Option<u64>,
}

impl PaymentRow {
    /// The two routes case the same words differently.
    pub fn record(&self, payment_hash: &str) -> PaymentRecord {
        let direction = match self.direction.to_ascii_lowercase().as_str() {
            "outgoing" => "sent",
            "incoming" => "received",
            _ => return PaymentRecord::without(payment_hash, "unread"),
        };
        let state = match self.status.to_ascii_lowercase().as_str() {
            "settled" => "settled",
            "pending" | "inflight" => "open",
            "failed" | "expired" => "failed",
            _ => return PaymentRecord::without(payment_hash, "unread"),
        };
        PaymentRecord {
            payment_hash: payment_hash.to_string(),
            direction: Some(direction),
            state,
            amount_msat: self.amount_msat,
            at_ms: matches!(state, "settled" | "failed").then(|| self.timestamp.filter(|t| *t > 0).and_then(|t| t.checked_mul(1000))).flatten(),
            box_now_ms: None,
            fee_paid_msat: self.fee_paid_msat.or(self.fee_msat).filter(|_| direction == "sent" && state == "settled"),
        }
    }
}

/// This session may never read payments here: asking again would not change it.
pub fn payments_hidden(status: u16) -> bool {
    matches!(status, 401 | 403 | 404)
}

/// `GET /payments/{hash}`. "No such payment" only in the node's own words for
/// exactly this hash (konsensus-core `PaymentNotFound`); any other failure is
/// not an answer, and never reads as "not paid".
pub fn payment_record_by_hash(payment_hash: &str, status: u16, body: &str) -> PaymentRecord {
    if payments_hidden(status) {
        return PaymentRecord::without(payment_hash, "hidden");
    }
    if (200..300).contains(&status) {
        return serde_json::from_str::<PaymentRow>(body).ok()
            .filter(|row| row.payment_hash.eq_ignore_ascii_case(payment_hash))
            .map_or_else(|| PaymentRecord::without(payment_hash, "unread"), |row| row.record(payment_hash));
    }
    let absent = status == 502 && serde_json::from_str::<serde_json::Value>(body).ok()
        .is_some_and(|v| v["error"].as_str().is_some_and(|e| e.ends_with(&format!("payment not found: {payment_hash}"))));
    PaymentRecord::without(payment_hash, if absent { "none" } else { "unread" })
}

// ---- invites ------------------------------------------------------------------

/// `POST /invites` body: an invite bound to one invitee's key.
pub fn invite_body(invitee: &str, addr: &str, hours: u64, now_unix: u64) -> Result<serde_json::Value, ActionError> {
    let invitee = control::node_id(invitee).map_err(ActionError::invalid)?;
    let addr = addr.trim();
    if !crate::invite_address::dialable(addr) {
        return Err(ActionError::invalid("This address cannot be used in an invite. Write numbers and a port, like 203.0.113.7:9736."));
    }
    if !(1..=INVITE_MAX_HOURS).contains(&hours) {
        return Err(ActionError::invalid("an invite can last from 1 hour to 30 days"));
    }
    Ok(json!({
        "invitee_pubkey": invitee,
        "expiry_unix": now_unix + hours * 3600,
        "addr": addr,
    }))
}

#[derive(Deserialize, Debug)]
pub struct InviteReply {
    pub invite_id: String,
    pub invite_link: String,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct InviteView {
    pub invite_id: String,
    pub invite_link: String,
    pub invitee: String,
    pub expires_at_ms: u64,
}

/// The token from a `bitsov://invite/<token>` link or a bare token.
pub fn invite_token(input: &str) -> Result<String, ActionError> {
    let raw = input.trim();
    // The scheme in any case ("Bitsov://", a keyboard's capital); the token stays exactly as it came.
    const LINK: &str = "bitsov://invite/";
    let token = match raw.get(..LINK.len()) {
        Some(head) if head.eq_ignore_ascii_case(LINK) => &raw[LINK.len()..],
        _ => raw,
    };
    if token.is_empty()
        || token.len() > 4096
        || !token.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(ActionError::invalid("that does not look like a BitSov invite"));
    }
    Ok(token.to_string())
}

/// `POST /invites/accept` (202) response, the fields worth showing.
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq, Eq)]
pub struct RedeemView {
    pub inviter_pubkey: String,
    pub addr: String,
}

// ---- files --------------------------------------------------------------------

/// Decoded length of standard base64, validating the alphabet.
pub fn base64_decoded_len(data: &str) -> Option<usize> {
    let bytes = data.as_bytes();
    if bytes.is_empty() || !bytes.len().is_multiple_of(4) {
        return None;
    }
    let pad = bytes.iter().rev().take_while(|&&b| b == b'=').count();
    if pad > 2 {
        return None;
    }
    let body_ok = bytes[..bytes.len() - pad]
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'+' || *b == b'/');
    body_ok.then(|| bytes.len() / 4 * 3 - pad)
}

/// `POST /files` body.
pub fn file_upload_body(filename: &str, mime_type: &str, data_b64: &str) -> Result<serde_json::Value, ActionError> {
    let name = filename.trim();
    if name.is_empty()
        || name.len() > 255
        || name.contains(['/', '\\', '\0'])
        || name.contains("..")
    {
        return Err(ActionError::invalid("that file name cannot be sent"));
    }
    let mime = mime_type.trim();
    let mime = if mime.is_empty() { "application/octet-stream" } else { mime };
    if mime.len() > 255 || mime.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(ActionError::invalid("that file type cannot be sent"));
    }
    match base64_decoded_len(data_b64) {
        None => Err(ActionError::invalid("the file could not be read")),
        Some(0) => Err(ActionError::invalid("the file is empty")),
        Some(n) if n > FILE_MAX_BYTES => Err(ActionError::invalid(
            "Files up to 1.4 MB can be sent from the app for now.",
        )),
        Some(_) => Ok(json!({ "filename": name, "mime_type": mime, "data_b64": data_b64 })),
    }
}

/// One row of `GET /files` (metadata only; the node never lists file bytes).
#[derive(Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct FileRow {
    pub id: String,
    pub mime_type: String,
    #[serde(default)]
    pub message_id: Option<String>,
}

/// `GET /files/:id`: one stored file with its bytes.
#[derive(Deserialize, Serialize, Debug, Clone, PartialEq)]
pub struct FileBlob {
    pub filename: String,
    pub mime_type: String,
    pub size_bytes: u64,
    pub data_b64: String,
}

/// A voice note is an ordinary kind-200 file whose type is audio. Only these
/// are handed to the webview for inline playback.
pub fn is_voice_mime(mime: &str) -> bool {
    mime.trim().to_ascii_lowercase().starts_with("audio/")
}

fn is_webm_container(mime: &str) -> bool {
    mime.trim().to_ascii_lowercase().starts_with("video/webm")
}

/// A recorded voice note is WebM, and the stored type can come back as
/// `video/webm` for the same audio-only file. That one shape still plays as
/// sound; any other non-audio type, whatever its name, is not a voice note.
pub fn is_voice_file(name: &str, mime: &str) -> bool {
    if is_voice_mime(mime) {
        return true;
    }
    let stem = name.strip_prefix("voice-note-").and_then(|n| n.strip_suffix(".webm"));
    is_webm_container(mime)
        && stem.is_some_and(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'))
}

/// `GET /files` windows, newest first. Genome's list takes only `limit`, so a
/// lookup widens the window until it finds the message or the list ends.
pub const FILE_LIST_WINDOWS: [usize; 3] = [50, 200, 1000];
/// Error text the renderer tells apart: the file exists but is not audio
/// (a name that only looks like a voice note).
pub const NOT_A_VOICE_NOTE: &str = "not a voice note";
pub const VOICE_NOT_STORED: &str = "voice note not stored on this box";
pub const FILE_NOT_STORED: &str = "file not stored on this box";
/// Received file over the app's 1.4 MB send/receive cap.
pub const FILE_TOO_LARGE: &str = "file over 1.4 MB";
/// The whole response passed [`FILE_BODY_MAX`], so the file inside was never
/// parsed: its own size is unknown, and may be within the cap.
pub const FILE_RESPONSE_TOO_LARGE: &str = "response too large to load safely";

/// What a message's stored file is, by its type (never its name).
#[derive(Debug, PartialEq, Eq)]
pub enum VoiceLookup<'a> {
    Voice(&'a FileRow),
    NotVoice,
    Missing,
}

/// Any stored file for a message id (voice or not).
#[derive(Debug, PartialEq, Eq)]
pub enum StoredLookup<'a> {
    Found(&'a FileRow),
    Missing,
}

/// The stored file a received message carried. The node records the
/// envelope id as `message_id` when it stores the file.
pub fn stored_file_for<'a>(rows: &'a [FileRow], message_id: &str) -> StoredLookup<'a> {
    match rows.iter().find(|r| r.message_id.as_deref().is_some_and(|m| m.eq_ignore_ascii_case(message_id))) {
        Some(r) => StoredLookup::Found(r),
        None => StoredLookup::Missing,
    }
}

/// Voice notes only: same lookup, then require an audio mime.
pub fn voice_file_for<'a>(rows: &'a [FileRow], message_id: &str) -> VoiceLookup<'a> {
    match stored_file_for(rows, message_id) {
        // The list has no name: `video/webm` goes on to the fetch, where `is_voice_file` reads it.
        StoredLookup::Found(r) if is_voice_mime(&r.mime_type) || is_webm_container(&r.mime_type) => VoiceLookup::Voice(r),
        StoredLookup::Found(_) => VoiceLookup::NotVoice,
        StoredLookup::Missing => VoiceLookup::Missing,
    }
}

/// Refuse a blob whose declared size or decoded bytes exceed [`FILE_MAX_BYTES`].
pub fn blob_within_cap(blob: &FileBlob) -> Result<(), String> {
    let decoded = base64_decoded_len(&blob.data_b64).unwrap_or(usize::MAX);
    let declared = usize::try_from(blob.size_bytes).unwrap_or(usize::MAX);
    if declared > FILE_MAX_BYTES || decoded > FILE_MAX_BYTES {
        Err(FILE_TOO_LARGE.into())
    } else {
        Ok(())
    }
}

/// Cap on the save-dialog name suggestion (peer input can be arbitrarily long).
pub const SAVE_NAME_MAX: usize = 180;

/// Unicode format characters (general category Cf): invisible, and the bidi
/// ones reorder how a name reads. "report<U+202E>fdp.exe" shows as
/// "reportexe.pdf". A peer's file name must never carry one into a save dialog
/// or a saved file.
fn is_format_char(c: char) -> bool {
    matches!(c as u32,
        0x00AD | 0x0600..=0x0605 | 0x061C | 0x06DD | 0x070F | 0x0890..=0x0891 | 0x08E2 | 0x180E
        | 0x200B..=0x200F | 0x202A..=0x202E | 0x2060..=0x2064 | 0x2066..=0x206F
        | 0xFEFF | 0xFFF9..=0xFFFB | 0x110BD | 0x110CD | 0x13430..=0x1343F
        | 0x1BCA0..=0x1BCA3 | 0x1D173..=0x1D17A | 0xE0001 | 0xE0020..=0xE007F)
}

/// Windows device names: as a file name (any extension, any case) they open
/// the device, not a file. CON, PRN, AUX, NUL, CONIN$, CONOUT$, and COM or LPT
/// followed by 1-9 or a superscript ¹ ² ³.
fn is_reserved_stem(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").trim_end_matches([' ', '.']).to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") { return true; }
    let Some(port) = stem.strip_prefix("COM").or_else(|| stem.strip_prefix("LPT")) else { return false };
    let mut rest = port.chars();
    matches!((rest.next(), rest.next()), (Some('1'..='9' | '\u{B9}' | '\u{B2}' | '\u{B3}'), None))
}

/// Not format characters, but just as able to hide or split a name: the line
/// and paragraph separators, and the fillers that render as nothing.
fn is_hidden_char(c: char) -> bool {
    is_format_char(c)
        || matches!(c as u32, 0x2028 | 0x2029 | 0x034F | 0x115F | 0x1160 | 0x3164 | 0xFFA0 | 0x2800)
}

/// Characters Windows refuses in a file name.
fn is_windows_forbidden(c: char) -> bool {
    matches!(c, '<' | '>' | '"' | '|' | '?' | '*')
}

/// Keep at most `SAVE_NAME_MAX` characters and `SAVE_NAME_MAX_BYTES` bytes, then drop
/// trailing spaces and dots (Windows reserved tails). A name that must be cut keeps
/// a plain extension (1-16 ASCII letters or digits), as the node does: cutting from
/// the end would offer "….pdf" for a file that was really "….pdf.exe".
fn cap_save_name(name: &str) -> String {
    let cut = |text: &str, chars: usize, bytes: usize| -> String {
        let truncated: String = text.chars().take(chars).collect();
        byte_prefix(&truncated, bytes).trim_end_matches([' ', '.']).to_string()
    };
    if name.chars().count() <= SAVE_NAME_MAX && name.len() <= SAVE_NAME_MAX_BYTES {
        return cut(name, SAVE_NAME_MAX, SAVE_NAME_MAX_BYTES);
    }
    let ext = name.rfind('.').filter(|&dot| dot > 0).map(|dot| &name[dot + 1..])
        .filter(|ext| (1..=SAVE_EXT_MAX_BYTES).contains(&ext.len()) && ext.chars().all(|c| c.is_ascii_alphanumeric()));
    let Some(ext) = ext else { return cut(name, SAVE_NAME_MAX, SAVE_NAME_MAX_BYTES) };
    let stem = cut(&name[..name.len() - ext.len() - 1], SAVE_NAME_MAX - ext.len() - 1, SAVE_NAME_MAX_BYTES - ext.len() - 1);
    format!("{}.{ext}", if stem.is_empty() { "file" } else { stem.as_str() })
}

/// A single path segment for the save dialog: no directories, no empty name,
/// no control, format or hidden characters, no character Windows refuses, no run
/// of spaces that pushes the real extension out of view, never a Windows device
/// name, capped after all of that.
pub fn safe_save_name(filename: &str) -> String {
    let mut name = clean_save_part(filename);
    if is_reserved_stem(&name) {
        name = cap_save_name(&format!("_{name}"));
    }
    if name.is_empty() { "file".into() } else { name }
}

/// The type of a saved file, with its dot, cleaned as a name is; empty when nothing
/// usable is left. No device-name check: Windows reserves the part before the first
/// dot, so "report.prn" is an ordinary file and keeps its type.
pub fn safe_save_ext(raw_ext: &str) -> String {
    let clean = clean_save_part(raw_ext);
    if clean.is_empty() { clean } else { format!(".{clean}") }
}

/// What a whole name and a type share: one path segment, nothing hidden, capped.
fn clean_save_part(filename: &str) -> String {
    let base = filename
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim()
        // Leading dots and spaces together: ". .exe" is never saved as " .exe"
        // (a leading space) nor ".exe" (a hidden dotfile).
        .trim_start_matches(|c: char| c == '.' || c.is_whitespace());
    let mut cleaned = String::with_capacity(base.len());
    for c in base.chars() {
        let c = if c.is_control() || is_hidden_char(c) || is_windows_forbidden(c) || c == ':' { '_' } else { c };
        // "invoice.pdf" + many spaces + ".exe" would show only ".pdf" in a narrow
        // field: any run of Unicode spaces becomes one plain space.
        if c.is_whitespace() {
            if !cleaned.ends_with(' ') { cleaned.push(' '); }
        } else {
            cleaned.push(c);
        }
    }
    cap_save_name(&cleaned)
}

/// Decode base64 and write exactly to `path` (caller chose it via the save dialog).
pub fn write_file_bytes(path: &std::path::Path, data_b64: &str) -> Result<(), String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_b64)
        .map_err(|_| "corrupt file data".to_string())?;
    if bytes.len() > FILE_MAX_BYTES {
        return Err(FILE_TOO_LARGE.into());
    }
    std::fs::write(path, bytes).map_err(|e| format!("could not save: {e}"))
}

/// Longest file name, in bytes, most file systems accept (APFS, ext4, NTFS in UTF-16 units).
const SAVE_NAME_MAX_BYTES: usize = 255;
/// Longest extension kept apart from the stem when a name is shortened.
const SAVE_EXT_MAX_BYTES: usize = 16;

/// The longest prefix of `text` within `max` bytes, ending on a character boundary.
fn byte_prefix(text: &str, max: usize) -> &str {
    if text.len() <= max { return text; }
    let mut end = max;
    while !text.is_char_boundary(end) { end -= 1; }
    &text[..end]
}

/// Save into a folder the app owns (a phone's Files folder), with no dialog:
/// decode, then create `name` or the first free `name (2)`, `name (3)`, …
/// there. An existing file is never opened or replaced. Returns the path.
pub fn save_new_file(dir: &std::path::Path, name: &str, data_b64: &str) -> Result<std::path::PathBuf, String> {
    use base64::Engine;
    use std::io::Write;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_b64)
        .map_err(|_| "corrupt file data".to_string())?;
    if bytes.len() > FILE_MAX_BYTES {
        return Err(FILE_TOO_LARGE.into());
    }
    // Split the extension off the last path segment before any shortening, so a
    // long name keeps its type. A long "extension" is not one: it stays in the stem.
    let last = name.rsplit(['/', '\\']).next().unwrap_or("");
    let (raw_stem, raw_ext) = match last.rfind('.') {
        Some(dot) if dot > 0 && last.len() - dot <= SAVE_EXT_MAX_BYTES => (&last[..dot], &last[dot + 1..]),
        _ => (last, ""),
    };
    let ext = safe_save_ext(raw_ext);
    // File systems cap a name in bytes (255 on APFS and ext4), not characters:
    // leave room for the widest suffix, " (99)", and cut only on a character boundary.
    let stem_full = safe_save_name(raw_stem);
    let stem = byte_prefix(&stem_full, SAVE_NAME_MAX_BYTES - ext.len() - " (99)".len());
    let name = format!("{stem}{ext}");
    for n in 1..=99u32 {
        let candidate = if n == 1 { name.clone() } else { format!("{stem} ({n}){ext}") };
        let path = dir.join(candidate);
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                if let Err(error) = file.write_all(&bytes).and_then(|()| file.sync_all()) {
                    drop(file);
                    let _ = std::fs::remove_file(&path);
                    return Err(format!("could not save: {error}"));
                }
                return Ok(path);
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(format!("could not save: {error}")),
        }
    }
    Err("could not save: too many files with this name".into())
}

/// Result of a user-chosen save (or cancel).
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct FileSaveResult {
    pub saved: bool,
    pub filename: String,
    pub mime_type: String,
    pub size_bytes: u64,
}

#[derive(Deserialize, Debug)]
pub struct UploadReply {
    pub file_id: String,
    pub size_bytes: u64,
}

/// The send route for a file id the node returned: a stored file's UUID, or a
/// volatile staged upload, `stage-<uuid>` (genome F1 file staging, #83).
/// Anything else is refused before any request, so it can never reach a path.
pub fn file_send_path(file_id: &str) -> Result<String, ActionError> {
    let unexpected = || ActionError::node("the node returned an unexpected file id");
    let id = match file_id.trim().strip_prefix("stage-") {
        Some(uuid) => format!("stage-{}", control::room_id(uuid).map_err(|_| unexpected())?),
        None => control::room_id(file_id).map_err(|_| unexpected())?,
    };
    Ok(format!("/files/{id}/send"))
}

/// A sent file, as the stream shows it.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct FileReceipt {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub readmission_msat: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fee_paid_msat: Option<u64>,
    pub total_msat: u64,
    pub max_routing_fee_msat: u64,
    pub message_id: String,
    pub recipient: String,
    pub filename: String,
    pub size_bytes: u64,
    pub delivered: bool,
    pub amount_msat: u64,
    pub sent_at_ms: u64,
    /// Present when the node echoes operation fields (compose-shaped replies).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
    pub accepted: bool,
}

// ---- node refusals --------------------------------------------------------------

/// A 403 on a spending route: post-rc7 `token lacks required scope: …` (plain
/// text), or a pairing refusal. Either way the token cannot do this.
pub fn is_scope_refusal(status: u16) -> bool {
    status == 403
}

#[cfg(test)]
mod save_new_file_tests {
    use super::*;
    use base64::Engine;

    fn b64(bytes: &[u8]) -> String { base64::engine::general_purpose::STANDARD.encode(bytes) }

    #[test]
    fn a_new_name_is_used_as_is_and_later_ones_are_numbered_before_the_extension() {
        let dir = tempfile::tempdir().unwrap();
        let first = save_new_file(dir.path(), "report.pdf", &b64(b"one")).unwrap();
        let second = save_new_file(dir.path(), "report.pdf", &b64(b"two")).unwrap();
        let third = save_new_file(dir.path(), "notes", &b64(b"x")).unwrap();
        let fourth = save_new_file(dir.path(), "notes", &b64(b"y")).unwrap();
        assert_eq!(first.file_name().unwrap(), "report.pdf");
        assert_eq!(second.file_name().unwrap(), "report (2).pdf");
        assert_eq!(third.file_name().unwrap(), "notes");
        assert_eq!(fourth.file_name().unwrap(), "notes (2)");
        // An existing file is never replaced.
        assert_eq!(std::fs::read(&first).unwrap(), b"one");
        assert_eq!(std::fs::read(&second).unwrap(), b"two");
    }

    #[test]
    fn a_peer_name_cannot_leave_the_folder_or_hide_itself() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["../../escape.txt", "/etc/passwd", ".hidden", "a\\b.txt"] {
            let path = save_new_file(dir.path(), name, &b64(b"z")).unwrap();
            assert_eq!(path.parent().unwrap(), dir.path(), "{name}");
            assert!(!path.file_name().unwrap().to_string_lossy().starts_with('.'), "{name}");
        }
    }

    #[test]
    fn long_multibyte_names_fit_the_byte_limit_even_when_numbered() {
        let dir = tempfile::tempdir().unwrap();
        // 180 four-byte characters: 720 bytes, well over a 255-byte name.
        let wide = format!("{}.pdf", "\u{1F600}".repeat(180));
        let first = save_new_file(dir.path(), &wide, &b64(b"1")).unwrap();
        let second = save_new_file(dir.path(), &wide, &b64(b"2")).unwrap();
        for path in [&first, &second] {
            let name = path.file_name().unwrap().to_str().unwrap();
            assert!(name.len() <= SAVE_NAME_MAX_BYTES, "{} bytes", name.len());
            assert!(name.ends_with(".pdf"), "{name}");
        }
        assert!(second.file_name().unwrap().to_str().unwrap().ends_with(" (2).pdf"));
        // Three-byte characters cut on a boundary, and an over-long "extension"
        // is cut as part of the name rather than kept whole.
        let cjk = format!("{}.{}", "\u{6587}".repeat(120), "x".repeat(200));
        let path = save_new_file(dir.path(), &cjk, &b64(b"3")).unwrap();
        assert!(path.file_name().unwrap().to_str().unwrap().len() <= SAVE_NAME_MAX_BYTES);
        assert_eq!(byte_prefix("a\u{6587}b", 2), "a");
        // A genuine ".file" extension is kept; one that cleans to nothing is dropped.
        assert_eq!(save_new_file(dir.path(), "data.file", &b64(b"4")).unwrap().file_name().unwrap(), "data.file");
        assert_eq!(save_new_file(dir.path(), "notes.\u{1}", &b64(b"5")).unwrap().file_name().unwrap(), "notes._");
        assert_eq!(byte_prefix("abc", 10), "abc");
    }

    /// Windows reserves the name before the first dot, not the type after it.
    #[test]
    fn a_type_spelled_like_a_device_name_is_kept_and_a_device_name_is_not() {
        let dir = tempfile::tempdir().unwrap();
        for (raw, want) in [("report.prn", "report.prn"), ("document.aux", "document.aux"), ("a.CON", "a.CON"),
                            ("con.txt", "_con.txt"), ("aux.prn", "_aux.prn"), ("x.p\u{202E}n", "x.p_n")] {
            let path = save_new_file(dir.path(), raw, &b64(b"z")).unwrap();
            assert_eq!(path.file_name().unwrap(), want, "{raw}");
        }
    }

    #[test]
    fn corrupt_or_oversized_data_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        assert!(save_new_file(dir.path(), "a.bin", "%%%").is_err());
        let big = b64(&vec![0u8; FILE_MAX_BYTES + 1]);
        assert_eq!(save_new_file(dir.path(), "a.bin", &big).unwrap_err(), FILE_TOO_LARGE);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn a_message_refused_for_unreadable_records_says_so_in_plain_words() {
        let said = not_dispatched_message(r#"{"code":"not_dispatched","reason":"payment_records_unreadable","error":"raw box text"}"#);
        assert_eq!(said, MESSAGE_RECORDS_UNREADABLE);
        // A send that is tried again may be paid from before: only this try is unpaid.
        assert!(!said.contains(NOT_DISPATCHED_MESSAGE) && said.contains("Nothing was paid this time."));
        assert!(!said.contains("raw box text"));
    }

    #[test]
    fn an_invoice_is_paid_only_when_the_node_reports_an_incoming_settlement() {
        // The node's own replies (konsensus-core PaymentStatus / PaymentDirection by
        // name), shared with the renderer's sample so neither can drift from them.
        #[derive(Deserialize)]
        struct Case {
            http: u16,
            body: serde_json::Value,
            want: serde_json::Value,
        }
        let cases: Vec<Case> = serde_json::from_str(include_str!("../../tests/fixtures/node-payment-status.json")).unwrap();
        assert!(cases.len() >= 9);
        for case in cases {
            let got = serde_json::to_value(invoice_status(case.http, &case.body.to_string())).unwrap();
            assert_eq!(got, case.want, "{}", case.body);
        }
        assert_eq!(invoice_status(200, "not json").state, "unknown");
    }

    #[test]
    fn readmission_capped_refusal_matches_the_reason_code_first() {
        // Current genome: the stable reason decides, whatever the wording.
        let coded = r#"{"code":"price_cap_exceeded","reason":"readmission_required","error":"reworded by a later genome"}"#;
        assert!(readmission_capped_refusal(409, coded));
        assert!(!readmission_capped_refusal(400, coded));
        assert!(!readmission_capped_refusal(409, r#"{"code":"operation_mismatch","reason":"readmission_required"}"#));
        // A different reason is not this refusal, even with the old wording.
        assert!(!readmission_capped_refusal(409, r#"{"code":"price_cap_exceeded","reason":"total_exceeds_cap","error":"ab requires admission again on a new connection"}"#));
    }

    #[test]
    fn readmission_capped_refusal_falls_back_to_the_wording_of_older_nodes() {
        let genome = r#"{"code":"price_cap_exceeded","error":"ab requires admission again on a new connection, and the confirmed cap covers the message only; no invoice was paid."}"#;
        assert!(readmission_capped_refusal(409, genome));
        assert!(!readmission_capped_refusal(400, genome));
        assert!(!readmission_capped_refusal(409, r#"{"code":"price_cap_exceeded","error":"total exceeds cap"}"#));
        assert!(!readmission_capped_refusal(409, r#"{"code":"operation_mismatch","error":"requires admission again on a new connection"}"#));
        assert!(!readmission_capped_refusal(409, "not json"));
    }

    const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const C: &str = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
    #[test]
    fn room_evidence_requires_exact_unique_members_and_bounded_amounts() {
        let request=json!({"max_recipient_msat":{"a":1000,"b":2000}});
        let good=json!({"amount_msat":1000,"member_outcomes":[{"recipient":"a","status":"settled","amount_msat":1000,"message_id":"m1"},{"recipient":"b","status":"refused","amount_msat":0}]});
        assert_eq!(room_result(&good,&request,3000).unwrap(),(true,true));
        let mut unknown=good.clone();
        unknown["member_outcomes"][1]["status"]=json!("unknown");
        assert_eq!(room_result(&unknown,&request,3000).unwrap(),(false,false));
        for bad in [
            json!({"amount_msat":0}),
            json!({"amount_msat":1000,"member_outcomes":[good["member_outcomes"][0].clone()]}),
            json!({"amount_msat":2000,"member_outcomes":[good["member_outcomes"][0].clone(),good["member_outcomes"][0].clone()]}),
        ] { assert_eq!(room_result(&bad,&request,3000).unwrap_err().code,"spend_unknown"); }
        let mut excess=good.clone();
        excess["member_outcomes"][0]["amount_msat"]=json!(1001);
        excess["amount_msat"]=json!(1001);
        assert!(room_result(&excess,&request,3000).is_err());
    }

    #[test]
    fn pending_room_principal_is_bounded_but_not_terminal() {
        let request = json!({"max_recipient_msat":{"a":1000}});
        let reply = json!({"amount_msat":1000,"member_outcomes":[{"recipient":"a","status":"pending","amount_msat":1000,"message_id":null}]});
        assert_eq!(room_result(&reply,&request,1000).unwrap(),(false,false));
        assert!(room_result(&reply,&request,999).is_err());
    }

    #[test]
    fn room_settled_without_stored_message_is_incomplete_not_success() {
        let request=json!({"max_recipient_msat":{"peer":1000}});
        let reply=json!({"amount_msat":1000,"member_outcomes":[{"recipient":"peer","status":"settled","amount_msat":1000,"message_id":null,"reason":"storage failed"}]});
        assert_eq!(room_result(&reply,&request,1000).unwrap(),(true,true));
    }

    const OWN: &str = "1111111111111111111111111111111111111111111111111111111111111111";
    const ROOM: &str = "0f8e2b7a-1c3d-4e5f-8a9b-0c1d2e3f4a5b";

    #[test]
    fn poll_ticket_requires_same_operation_generation_and_unexpired_deadline() {
        let mut gate = SpendGate::default();
        let pending = Elevation { op_id:"ab12".into(), expires_at_ms:100, owner_action:"konsensus grant".into(), owner_can_grant:true };
        gate.set_pending(pending.clone());
        let generation = gate.generation();
        assert!(gate.matches_poll(generation, &pending, 99));
        assert!(!gate.matches_poll(generation, &pending, 100));
        gate.set_pending(pending.clone());
        assert!(!gate.matches_poll(generation, &pending, 1));
        let generation = gate.generation();
        let mut other = pending.clone();
        other.op_id = "cd34".into();
        assert!(!gate.matches_poll(generation, &other, 1));
        gate.lock();
        assert!(!gate.matches_poll(generation, &pending, 1));
    }

    #[test]
    fn replacement_request_lapse_keeps_the_original_window_and_fence() {
        for ending in ["clear", "expired", "lost", "deadline"] {
            let mut gate = SpendGate::default();
            gate.set_pending(Elevation { op_id: "ab12".into(), expires_at_ms: 1_900,
                owner_action: "konsensus grant".into(), owner_can_grant: true });
            gate.arm_pending_granted_until(1_000, 2_000, SpendBasis::NodeGrant, Some("cd34"));
            let before = serde_json::to_value(gate.view(1_100)).unwrap();
            let generation = gate.generation();
            let pending = Elevation { op_id: "ef56".into(), expires_at_ms: 1_500,
                owner_action: "konsensus grant".into(), owner_can_grant: true };
            gate.set_replacement_pending(pending.clone(), 1_100);
            match ending {
                "clear" => gate.clear_pending(),
                "expired" => gate.pending_expired(Lapse::Expired),
                "lost" => gate.pending_expired(Lapse::Lost),
                _ => { gate.view(1_500); }
            }
            assert_eq!(serde_json::to_value(gate.view(1_500)).unwrap(), before, "{ending}");
            gate.check_generation(generation, 1_500).unwrap();
            assert!(!gate.matches_poll(generation, &pending, 1_500));
            assert_eq!(gate.check(2_000).unwrap_err().code, "spend_expired");
        }
    }

    #[test]
    fn the_window_opens_on_approval_and_closes_after_ten_minutes() {
        let mut gate = SpendGate::default();
        assert_eq!(gate.check(0).unwrap_err().code, "spend_locked");
        assert_eq!(gate.view(0).state, SpendState::Locked);
        gate.arm(1_000, SpendBasis::AppLock);
        assert_eq!(gate.check(1_000 + SPEND_WINDOW_MS - 1).unwrap(), SpendBasis::AppLock);
        let view = gate.view(2_000);
        assert_eq!((view.state, view.open_until_ms), (SpendState::Open, Some(1_000 + SPEND_WINDOW_MS)));
        assert_eq!(gate.check(1_000 + SPEND_WINDOW_MS).unwrap_err().code, "spend_expired");
        assert_eq!(gate.view(1_000 + SPEND_WINDOW_MS).state, SpendState::Expired);
        gate.lock();
        assert_eq!(gate.check(0).unwrap_err().code, "spend_locked");
    }

    #[test]
    fn a_node_refusal_locks_the_window() {
        let mut gate = SpendGate::default();
        gate.arm(0, SpendBasis::NodeGrant);
        assert_eq!(gate.refused().code, "spend_refused");
        assert_eq!(gate.check(1).unwrap_err().code, "spend_locked");
    }

    #[test]
    fn a_pending_request_expires_into_expired_and_a_sidecar_is_unavailable() {
        let reply = ElevationReply {
            op_id: "ab12".into(),
            expires_at: 100,
            owner_action: "konsensus grant --op ab12".into(),
        };
        let mut gate = SpendGate::default();
        gate.set_pending(reply.into_elevation().unwrap());
        assert_eq!(gate.view(99_999).state, SpendState::Pending);
        assert_eq!(gate.check(99_999).unwrap_err().code, "spend_locked");
        assert_eq!(gate.view(100_000).state, SpendState::Expired);

        let sidecar = ElevationReply {
            op_id: "cd34".into(),
            expires_at: 100,
            owner_action: "unavailable in this deployment: …".into(),
        };
        gate.set_pending(sidecar.into_elevation().unwrap());
        let view = gate.view(0);
        assert_eq!(view.state, SpendState::Unavailable);
        assert!(!view.pending.unwrap().owner_can_grant);

        let hostile = ElevationReply { op_id: "../x".into(), expires_at: 1, owner_action: String::new() };
        assert!(hostile.into_elevation().is_err());
        assert!(elevation_status_path("../../payments").is_err());
    }

    #[test]
    fn clearing_pending_drops_the_stored_arming_request() {
        // Seed stale provenance behind the closed-window view mask.
        let mut gate = SpendGate {
            armed_by_request: Some("old-request".into()),
            ..SpendGate::default()
        };
        let generation = gate.generation();
        gate.clear_pending();
        assert_eq!(gate.armed_by_request, None);
        assert_eq!(gate.generation(), generation + 1);
        let view = gate.view(0);
        assert_eq!((view.state, view.lapse, view.pending), (SpendState::Locked, None, None));
    }

    #[test]
    fn expiring_pending_drops_the_stored_arming_request() {
        for lapse in [Lapse::Expired, Lapse::Lost] {
            let mut gate = SpendGate {
                armed_by_request: Some("old-request".into()),
                ..SpendGate::default()
            };
            let generation = gate.generation();
            gate.pending_expired(lapse);
            assert_eq!(gate.armed_by_request, None);
            assert_eq!(gate.generation(), generation + 1);
            let view = gate.view(0);
            assert_eq!((view.state, view.lapse, view.pending), (SpendState::Expired, Some(lapse), None));
        }
    }

    #[test]
    fn a_lapsed_request_says_why_until_the_next_ask() {
        let pending = |op: &str| ElevationReply { op_id: op.into(), expires_at: 100, owner_action: format!("konsensus grant --op {op}") }
            .into_elevation()
            .unwrap();
        let mut gate = SpendGate::default();
        gate.set_pending(pending("ab12"));
        gate.pending_expired(Lapse::Lost);
        let view = gate.view(0);
        assert_eq!((view.state, view.lapse), (SpendState::Expired, Some(Lapse::Lost)));
        gate.set_pending(pending("ab13"));
        assert_eq!(gate.view(0).lapse, None);
        // Running out on the app's clock is an expiry too.
        assert_eq!(gate.view(100_000).lapse, Some(Lapse::Expired));
        gate.lock();
        assert_eq!(gate.view(100_000).lapse, None);

        // A sidecar request running out offers no Ask again: it can never be granted.
        let sidecar = ElevationReply { op_id: "cd34".into(), expires_at: 100, owner_action: "unavailable in this deployment".into() }
            .into_elevation()
            .unwrap();
        gate.set_pending(sidecar);
        let view = gate.view(100_000);
        assert_eq!((view.state, view.lapse), (SpendState::Expired, None));

        assert_eq!(Lapse::from_status("lost"), Some(Lapse::Lost));
        assert_eq!(Lapse::from_status("absent"), Some(Lapse::Lost));
        assert_eq!(Lapse::from_status("expired"), Some(Lapse::Expired));
        assert_eq!(Lapse::from_status("pending"), None);
        assert_eq!(Lapse::from_status("granted"), None);
    }

    #[test]
    fn the_owner_command_never_carries_the_boxs_config_path() {
        let reply = |action: &str| ElevationReply { op_id: "ab12".into(), expires_at: 1, owner_action: action.into() };
        let shown = |action: &str| reply(action).into_elevation().unwrap();
        assert_eq!(shown("konsensus grant --op ab12").owner_action, "konsensus grant --op ab12");
        // The node names its own config: the path never reaches the app's view.
        for action in [
            "konsensus grant --op ab12 --config '/data/umbrel/app-data/bitsov/konsensus.toml'",
            "konsensus grant --op ab12 --config /srv/n/konsensus.toml",
            "konsensus grant --op ab12  --config '/Volumes/My Node/konsensus.toml'  ",
        ] {
            let pending = shown(action);
            assert_eq!(pending.owner_action, "konsensus grant --op ab12");
            assert!(pending.owner_can_grant);
            let json = serde_json::to_string(&pending).unwrap();
            assert!(!json.contains("--config") && !json.contains("konsensus.toml"), "{json}");
        }
        // Not a command: kept as the node said it (the sidecar's refusal).
        assert_eq!(shown("unavailable in this deployment").owner_action, "unavailable in this deployment");
        assert!(!shown("unavailable in this deployment").owner_can_grant);
    }

    #[test]
    fn the_view_carries_no_token_or_scope() {
        let mut gate = SpendGate::default();
        gate.arm(0, SpendBasis::NodeGrant);
        let json = serde_json::to_string(&gate.view(1)).unwrap();
        assert!(json.contains("\"basis\":\"node_grant\""));
        assert!(!json.contains("token") && !json.contains("scope"));
    }

    #[test]
    fn compose_bodies_are_exact_and_validated() {
        assert_eq!(
            compose_body(&A.to_uppercase(), false, "gm").unwrap(),
            json!({"recipient": A, "is_room": false, "kind": 0, "plaintext": "gm"})
        );
        assert_eq!(compose_body(ROOM, true, "hi").unwrap()["recipient"], ROOM);
        assert!(compose_body(ROOM, false, "hi").is_err(), "a room id is not a node id");
        assert!(compose_body(A, true, "hi").is_err());
        assert!(compose_body(A, false, "  \n").is_err());
        assert!(compose_body(A, false, &"x".repeat(PLAINTEXT_MAX_BYTES + 1)).is_err());
    }

    fn peer(id: &str, connected: bool) -> control::Peer {
        control::Peer { ln_pubkey: None, proven_ln_pubkey: None, node_id: id.into(), addr: None, label: None, connected, fingerprint: None, capabilities: None, meetings: false, rooms: false, session: false, porch: false, free_replies: false }
    }

    #[test]
    fn room_cost_is_the_sum_of_each_members_own_price() {
        let tables = vec![
            control::PeerPrice { peer_id: A.into(), prices: HashMap::from([("communication".into(), 2_000)]), age_secs: 10, stale: false },
            control::PeerPrice { peer_id: B.into(), prices: HashMap::from([("communication".into(), 9_000)]), age_secs: 9_000, stale: true },
        ];
        let members = vec![OWN.into(), A.to_uppercase(), B.into(), A.into()];
        let q = room_quote(ROOM, OWN, 500, &members, &[peer(A, true), peer(B, true)], &tables, RoutingFeePolicy::default()).unwrap();
        // A: advertised 2000. B: stale table, so own price 500, floored at 1 sat. Self and duplicates skipped.
        assert_eq!(q.members.len(), 2);
        assert_eq!((q.members[0].msat, q.members[0].advertised), (7_000, true));
        assert_eq!((q.members[1].msat, q.members[1].advertised), (6_000, false));
        assert_eq!(q.total_msat, 13_000);
        assert_eq!(q.max_routing_fee_msat, 10_000);
        assert!(q.estimate);
        assert!(q.unreachable.is_empty());
        assert!(room_sendable(&q).is_ok());
    }

    #[test]
    fn room_policy_proportional_and_maximum_allowances_and_overflow() {
        let policy = RoutingFeePolicy { minimum_msat: 7500, proportional_millionths: 20_000, maximum_msat: 20_000 };
        for (principal, total, fee) in [(2000, 9500, 7500), (750_000, 765_000, 15_000), (2_000_000, 2_020_000, 20_000)] {
            let quote = room_quote(ROOM, OWN, principal, &[A.into()], &[peer(A, true)], &[], policy).unwrap();
            assert_eq!((quote.total_msat, quote.max_routing_fee_msat), (total, fee));
        }
        assert!(room_quote(ROOM, OWN, u64::MAX, &[A.into()], &[], &[], policy).is_err());
        assert!(room_quote(ROOM, OWN, u64::MAX / 2, &[A.into(), B.into()], &[], &[], policy).is_err());
    }

    #[test]
    fn a_room_with_an_unconnected_member_is_not_sendable() {
        let members = vec![OWN.into(), A.into(), C.into()];
        let q = room_quote(ROOM, OWN, 1_000, &members, &[peer(A, true), peer(C, false)], &[], RoutingFeePolicy::default()).unwrap();
        assert_eq!(q.unreachable, vec![C.to_string()]);
        let err = room_sendable(&q).unwrap_err();
        assert_eq!(err.code, "room_unreachable");
        assert!(err.message.contains("1 member is not a connected peer"));
        let alone = room_quote(ROOM, OWN, 1_000, &[OWN.into()], &[], &[], RoutingFeePolicy::default()).unwrap();
        assert_eq!(room_sendable(&alone).unwrap_err().code, "room_unreachable");
    }

    /// A 21,000-msat regtest invoice signed by
    /// `CANONICAL_PAYEE`, and three re-encodings the node's parser accepts as
    /// that same invoice (a set padding bit in `p`, a leading zero word in `c`,
    /// a leading zero word in the features). Read from their raw words, each
    /// names a different node.
    const CANONICAL: &str = "lnbcrt210n1p45n5sqdq2v35kumn9wgpp5vj92t3telvc08zhhgnvh6mkggrr6jynh5jv6p4uq70nnznk2py9ssp5qszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszq9qrsgqcqpjgpd0vndshg0682c4gpxyde0sr785uz9eqc36yjugphpzpkn55zmy6v4nszm0ym8vqwvgrp4jh9us9d593yftaz5sgxwyxyf9z0hmsnsqcufc8l";
    const CANONICAL_PAYEE: &str = "031b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f";
    const NONCANONICAL: [&str; 3] = [
        "lnbcrt210n1p45n5sqdq2v35kumn9wgpp5vj92t3telvc08zhhgnvh6mkggrr6jynh5jv6p4uq70nnznk2py93sp5qszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszq9qrsgqcqpjgpd0vndshg0682c4gpxyde0sr785uz9eqc36yjugphpzpkn55zmy6v4nszm0ym8vqwvgrp4jh9us9d593yftaz5sgxwyxyf9z0hmsnsq3ul59u",
        "lnbcrt210n1p45n5sqdq2v35kumn9wgpp5vj92t3telvc08zhhgnvh6mkggrr6jynh5jv6p4uq70nnznk2py9ssp5qszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszq9qrsgqcqzqjgpd0vndshg0682c4gpxyde0sr785uz9eqc36yjugphpzpkn55zmy6v4nszm0ym8vqwvgrp4jh9us9d593yftaz5sgxwyxyf9z0hmsnsq53y0av",
        "lnbcrt210n1p45n5sqdq2v35kumn9wgpp5vj92t3telvc08zhhgnvh6mkggrr6jynh5jv6p4uq70nnznk2py9ssp5qszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszq9qyqsgqcqpjgpd0vndshg0682c4gpxyde0sr785uz9eqc36yjugphpzpkn55zmy6v4nszm0ym8vqwvgrp4jh9us9d593yftaz5sgxwyxyf9z0hmsnsqfvef43",
    ];
    /// Two `n` fields (A then B), both parsable; which one pays is refused, not guessed.
    const DUPLICATE_N: &str = "lnbcrt210n1p4tex6ldpvv3jkxmmyv4ezqcm0denx7undv9hxxefqve5hsar4wfjspp5vj92t3telvc08zhhgnvh6mkggrr6jynh5jv6p4uq70nnznk2py9ssp5qszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszq9qrsgqcqpjnp4qvdcf32k0vfxgsyet5ldt246q4jaw8scx3sysx0lnstlt6w4m5rc7np4qfx5kmx3xcgr9j5m62htnkgq4fx5tk02mq9vjs3nwnz9rfe9f5rkvku2gq78kmvpjp67txksuenlzjsfndm0jy4k4m8hz2sv56kc0h8fsuj4a95rfnvqd2j8kj376s5zjyn276428cvn7x3glf405m28246cqu503zx";

    #[test]
    fn an_invoice_is_read_as_the_node_parses_it() {
        let read = invoice_amount(CANONICAL).unwrap();
        assert_eq!(read.amount_msat, 21_000);
        assert_eq!(read.network, "regtest");
        assert_eq!(read.payee, CANONICAL_PAYEE);
        assert_eq!(read.bolt11, CANONICAL);
        assert_eq!(read.payment_hash, "648aa5c579fb30f38af744d97d6ec840c7a91277a499a0d780f3e7314eca090b");
        assert_eq!(read.description.as_deref(), Some("dinner"));
        let parsed: Bolt11Invoice = CANONICAL.parse().unwrap();
        assert_eq!(read.expires_at_ms, (parsed.duration_since_epoch().as_secs() + 3600) * 1000);
        // Case and a `lightning:` prefix are not re-encodings: the same invoice.
        let upper = invoice_amount(&format!("  LIGHTNING:{}\n", CANONICAL.to_ascii_uppercase())).unwrap();
        assert_eq!(upper, read);
        let t = invoice_amount(TEST_INVOICE_1000).unwrap();
        assert_eq!((t.amount_msat, t.network), (1_000, "testnet"));
        assert_eq!(t.payee, "0324653eac434488002cc06bbfb7f10fe18991e35f9fe4302dbea6d2353dc0ab1c");
    }

    #[test]
    fn a_non_canonical_encoding_is_refused_whatever_its_signer() {
        // The node's parser accepts each as the canonical invoice; the app does not.
        for bolt11 in NONCANONICAL {
            assert_eq!(bolt11.parse::<Bolt11Invoice>().unwrap().get_payee_pub_key().to_string(), CANONICAL_PAYEE);
            let err = invoice_amount(bolt11).unwrap_err();
            assert_eq!(err.code, "invalid");
            assert!(err.message.contains("standard encoding"), "{}", err.message);
            assert!(pay_body(bolt11, 21_000).unwrap_err().message.contains("standard encoding"));
        }
        assert_eq!(invoice_amount(DUPLICATE_N).unwrap_err().code, "invalid");
        // One `n`: the signer's is read as the payee; anyone else's fails the signature.
        let pre = &CANONICAL[..CANONICAL.len() - 110];
        let single_match = format!("{pre}np4qvdcf32k0vfxgsyet5ldt246q4jaw8scx3sysx0lnstlt6w4m5rc7utvphkf0r6r8hqss2xsg5pa3k5094vr0szxcaq96z28ytekr7at380elc26wu0j6u7fzhxwwux67vsqs7jpyfk0dqar3y86qj3urrvqpvaf6md");
        let single_other = format!("{pre}np4qfx5kmx3xcgr9j5m62htnkgq4fx5tk02mq9vjs3nwnz9rfe9f5rkv8wux8u2ga730fxufdqte2kkh7vk2yu57uemxxguwr26kpwhh528qq36j5yrvjd0mgtvazaghc2svyvauk5u4sacaarg20n4upjk3jjsqa2gc5d");
        assert_eq!(invoice_amount(&single_match).unwrap().payee, CANONICAL_PAYEE);
        assert_eq!(invoice_amount(&single_other).unwrap_err().code, "invalid");
        assert!(pay_body(DUPLICATE_N, 21_000).is_err());
    }

    #[test]
    fn malformed_and_amountless_invoices_are_refused() {
        for bad in ["hello", "lnbc10n1abc", "lntb10n1x", "lnbc1pvjluez", "", &format!("{}q", CANONICAL)] {
            assert_eq!(invoice_amount(bad).unwrap_err().code, "invalid", "{bad}");
        }
        // One changed character fails the checksum.
        let mut flipped = CANONICAL.to_string();
        flipped.replace_range(30..31, "q");
        assert!(invoice_amount(&flipped).is_err());
        assert_eq!(bolt11_network(Currency::Signet), "signet");
        assert_eq!(bolt11_network(Currency::Bitcoin), "mainnet");
    }

    #[test]
    fn pay_refuses_amountless_and_mismatched_invoices() {
        assert_eq!(pay_body(TEST_INVOICE_1000, 1_000).unwrap(), json!({"bolt11": TEST_INVOICE_1000}));
        let prefixed = format!("lightning:{}", TEST_INVOICE_1000.to_ascii_uppercase());
        assert_eq!(pay_body(&prefixed, 1_000).unwrap(), json!({"bolt11": TEST_INVOICE_1000}));
        assert!(pay_body(TEST_INVOICE_1000, 999).unwrap_err().message.contains("does not match"));
        assert!(pay_body("lnbc1abc", 0).is_err());
    }

    #[test]
    fn keysend_and_invoice_bodies_are_bounded() {
        let pk = format!("02{}", "ab".repeat(32));
        assert_eq!(keysend_body(&pk, 5_000, Some(" thanks ")).unwrap(), json!({"dest_pubkey": pk, "amount_msat": 5_000, "memo": "thanks"}));
        assert_eq!(keysend_body(&pk, 5_000, Some("")).unwrap()["memo"], serde_json::Value::Null);
        assert!(keysend_body(&pk, 999, None).is_err());
        assert!(keysend_body(A, 5_000, None).is_err());
        assert!(keysend_body(&pk, 5_000, Some("a\u{7}b")).is_err());

        assert_eq!(invoice_body(21_000, "coffee", 3600).unwrap(), json!({"amount_msat": 21_000, "expiry_secs": 3600, "description": "coffee"}));
        assert!(invoice_body(21_000, "", 3600).unwrap().get("description").is_none());
        assert!(invoice_body(0, "", 3600).is_err());
        assert!(invoice_body(1_000, &"x".repeat(640), 3600).is_err());
        assert_eq!(invoice_body(1_000, "", 1).unwrap()["expiry_secs"], 60);
    }

    #[test]
    fn receipts_drop_preimages_and_normalise_status() {
        let pay: PayReply = serde_json::from_value(json!({"payment_hash": "HASH", "amount_msat": 1000, "preimage": "PRE"})).unwrap();
        let out = serde_json::to_string(&pay.receipt(5)).unwrap();
        assert!(out.contains("\"status\":\"settled\"") && !out.contains("PRE") && !out.contains("HASH"));
        let pending: PayReply = serde_json::from_value(json!({"payment_hash": "h", "amount_msat": 1000, "preimage": ""})).unwrap();
        assert_eq!(pending.receipt(5).status, "pending");
        let ks: KeysendReply = serde_json::from_value(json!({"payment_hash": "h", "amount_msat": 1000, "preimage": "p", "status": "InFlight"})).unwrap();
        assert_eq!(ks.receipt(5).status, "inflight");
    }

    #[test]
    fn invites_are_bound_to_one_key_and_bounded_in_time() {
        let body = invite_body(A, "203.0.113.5:9735", 24, 1_000).unwrap();
        assert_eq!(body, json!({"invitee_pubkey": A, "expiry_unix": 1_000 + 86_400, "addr": "203.0.113.5:9735"}));
        for refused in ["nohost", "host:0", "a b:1", "box.example.org:9736", "127.0.0.1:9736", "0.0.0.0:9736", "203.0.113.5:0"] {
            assert!(invite_body(A, refused, 24, 0).is_err(), "{refused}");
        }
        assert!(invite_body(A, "203.0.113.5:1", 1, 0).is_ok());
        assert!(invite_body(A, "203.0.113.5:1", 0, 0).is_err());
        assert!(invite_body(A, "203.0.113.5:1", INVITE_MAX_HOURS + 1, 0).is_err());
        assert!(invite_body("x", "203.0.113.5:1", 1, 0).is_err());
        assert_eq!(invite_token("bitsov://invite/eyJ2Ijoy_-x").unwrap(), "eyJ2Ijoy_-x");
        assert!(invite_token("bitsov://invite/a b").is_err());
        assert!(invite_token("").is_err());
    }

    #[test]
    fn an_invite_link_with_a_capital_scheme_is_whole() {
        // A keyboard's capital, or all caps: the scheme in any case; the token exactly as it came.
        for link in ["Bitsov://invite/eyJ2Ijoy_-X", "BITSOV://INVITE/eyJ2Ijoy_-X", "bitSov://Invite/eyJ2Ijoy_-X", "  Bitsov://invite/eyJ2Ijoy_-X\n"] {
            assert_eq!(invite_token(link).unwrap(), "eyJ2Ijoy_-X", "{link}");
        }
        // Anything else is still refused: another scheme, a broken one, or none with the separators.
        for bad in ["bitsov:/invite/eyJ2", "https://invite/eyJ2", "Bitsov://invite/", "Bitsov://invite/a b", "bitsøv://invite/eyJ2"] {
            assert!(invite_token(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn files_are_checked_before_upload() {
        assert_eq!(base64_decoded_len("aGk="), Some(2));
        assert_eq!(base64_decoded_len("aGVsbG8="), Some(5));
        assert_eq!(base64_decoded_len("aGk"), None);
        assert_eq!(base64_decoded_len("a-k="), None);
        assert!(file_upload_body("note.txt", "text/plain", "aGk=").is_ok());
        assert_eq!(file_upload_body("n.bin", "", "aGk=").unwrap()["mime_type"], "application/octet-stream");
        assert!(file_upload_body("../etc", "", "aGk=").is_err());
        assert!(file_upload_body("a/b", "", "aGk=").is_err());
        assert!(file_upload_body("a", "", "").is_err());
        let big = "A".repeat((FILE_MAX_BYTES / 3 + 1) * 4);
        assert!(file_upload_body("big.bin", "", &big).unwrap_err().message.contains("1.4 MB"));
        assert!(file_send_path("../x").is_err());
        assert_eq!(file_send_path(ROOM).unwrap(), format!("/files/{ROOM}/send"));
        // F1 (#83) stages paired uploads in memory as `stage-<uuid>`.
        assert_eq!(file_send_path(&format!("stage-{ROOM}")).unwrap(), format!("/files/stage-{ROOM}/send"));
        assert!(file_send_path("stage-../x").is_err());
        assert!(file_send_path("stage-").is_err());
        assert!(file_send_path(&format!("stage-{ROOM}/../x")).is_err());
    }

    #[test]
    fn call_bodies_are_one_contact_one_signal() {
        let peer = "ab".repeat(32);
        let body = call_body(&peer.to_uppercase(), 400, r#"{"v":1}"#).unwrap();
        assert_eq!(body, json!({"recipient": peer, "is_room": false, "kind": 400, "plaintext": r#"{"v":1}"#}));
        assert!(call_body(&peer, 0, "{}").is_err());
        assert!(call_body(&peer, 404, "{}").is_err());
        assert!(call_body(&peer, 401, "hi").is_err());
        assert!(call_body(&peer, 401, "[]").is_err());
        assert!(call_body(ROOM, 401, "{}").is_err());
        let big = format!(r#"{{"sdp":"{}"}}"#, "a".repeat(CALL_SIGNAL_MAX_BYTES));
        assert!(call_body(&peer, 401, &big).is_err());
    }

    #[test]
    fn a_reservation_the_node_could_not_check_is_named_not_generic() {
        let e = call_not_dispatched(r#"{"error":"call outbound liquidity unavailable","code":"not_dispatched","reason":"call_liquidity_unavailable"}"#).unwrap();
        assert_eq!(e.code, "call_liquidity_unavailable");
        assert!(e.message.contains("Nothing was paid"));
        assert!(call_not_dispatched(r#"{"error":"x","code":"not_dispatched","reason":"room_unknown"}"#).is_none());
        // Genome N3 consent ceilings on the offer: named, and nothing was sent, held or paid.
        for (reason, code) in [("call_price_above_consent", "call_offer_price_above_consent"), ("call_hold_above_consent", "call_offer_hold_above_consent")] {
            let e = call_not_dispatched(&json!({"error": "developer detail", "code": "not_dispatched", "reason": reason}).to_string()).unwrap();
            assert_eq!(e.code, code);
            assert!(e.message.contains("you agreed to") && e.message.contains("Nothing was sent, held or paid"), "{}", e.message);
            assert!(!e.message.contains("developer detail"), "the node's developer text is not shown");
        }
        assert!(call_not_dispatched("broken").is_none());
    }

    #[test]
    fn a_call_is_gone_only_on_its_two_reasons_and_only_with_no_payment_on_record() {
        for (reply, reason, unpaid) in [
            // Node rc21: refused before the operation exists, so no state.
            (json!({"code": "not_dispatched", "error": "no live call with that id", "reason": "call_not_live"}), Some("call_not_live"), true),
            (json!({"code": "not_dispatched", "reason": "call_not_found"}), Some("call_not_found"), true),
            (json!({"code": "not_dispatched", "reason": "call_not_live", "state": "prepared"}), Some("call_not_live"), true),
            (json!({"code": "not_dispatched", "reason": "call_not_live", "state": "released"}), Some("call_not_live"), true),
            (json!({"code": "not_dispatched", "reason": "call_not_live", "state": "paying"}), Some("call_not_live"), false),
            (json!({"code": "not_dispatched", "reason": "call_not_live", "state": "payment_unknown"}), Some("call_not_live"), false),
            (json!({"code": "not_dispatched", "reason": "call_not_live", "state": "paid"}), Some("call_not_live"), false),
            (json!({"code": "not_dispatched", "reason": "call_not_live", "state": null}), Some("call_not_live"), false),
            (json!({"code": "not_dispatched", "reason": "call_not_live", "state": 7}), Some("call_not_live"), false),
            (json!({"code": "not_dispatched", "reason": "call_signal_in_flight"}), None, true),
            (json!({"code": "not_dispatched", "reason": "call_id_used"}), None, true),
            (json!({"code": "not_dispatched", "reason": 7}), None, true),
            (json!({"code": "not_dispatched"}), None, true),
        ] {
            assert_eq!(call_gone_reason(&reply), reason, "{reply}");
            assert_eq!(reports_no_payment(&reply), unpaid, "{reply}");
        }
    }

    #[test]
    fn a_call_block_body_is_the_minimal_genome_payload() {
        let peer = "ab".repeat(32);
        let call = "0123456789abcdef0123456789abcdef";
        let body = call_block_body(&peer, call, 3).unwrap();
        assert_eq!(body, json!({"recipient": peer, "is_room": false, "kind": 404, "plaintext": r#"{"call_id":"0123456789abcdef0123456789abcdef","seq":3}"#}));
        assert!(call_block_body(&peer, &call.to_uppercase(), 0).is_err());
        assert!(call_block_body(&peer, "0123", 0).is_err());
        assert!(call_block_body(ROOM, call, 0).is_err());
    }

    #[test]
    fn only_audio_files_resolve_as_voice_notes() {
        let row = |id: &str, mime: &str, m: Option<&str>| FileRow { id: id.into(), mime_type: mime.into(), message_id: m.map(Into::into) };
        let rows = [
            row("a", "application/pdf", Some("AB")),
            row("b", "audio/webm", Some("ab")),
            row("c", "audio/webm", None),
        ];
        let rows = [rows[1].clone(), rows[0].clone(), rows[2].clone()];
        assert_eq!(voice_file_for(&rows, "ab"), VoiceLookup::Voice(&rows[0]));
        assert_eq!(voice_file_for(&rows, "AB"), VoiceLookup::Voice(&rows[0]));
        // A name that looks like a voice note does not make a PDF one.
        assert_eq!(voice_file_for(&rows[1..], "ab"), VoiceLookup::NotVoice);
        assert_eq!(voice_file_for(&rows, "cd"), VoiceLookup::Missing);
        assert!(is_voice_mime(" Audio/MP4"));
        assert!(!is_voice_mime("text/html"));
        assert!(is_voice_file("voice-note-20261104-155255.webm", "video/webm"));
        assert!(is_voice_file("anything.ogg", "audio/ogg"));
        assert!(!is_voice_file("holiday.webm", "video/webm"));
        assert!(!is_voice_file("voice-note-x.webm", "text/html"));
        assert_eq!(stored_file_for(&rows, "ab"), StoredLookup::Found(&rows[0]));
        assert_eq!(stored_file_for(&rows[1..], "ab"), StoredLookup::Found(&rows[1]));
        assert_eq!(stored_file_for(&rows, "zz"), StoredLookup::Missing);
    }

    #[test]
    fn received_files_refuse_the_size_cap_and_sanitize_save_names() {
        let ok = FileBlob {
            filename: "note.txt".into(),
            mime_type: "text/plain".into(),
            size_bytes: 2,
            data_b64: "aGk=".into(),
        };
        blob_within_cap(&ok).unwrap();
        let big = FileBlob {
            filename: "big.bin".into(),
            mime_type: "application/octet-stream".into(),
            size_bytes: (FILE_MAX_BYTES as u64) + 1,
            data_b64: "aGk=".into(),
        };
        assert_eq!(blob_within_cap(&big).unwrap_err(), FILE_TOO_LARGE);
        assert_eq!(safe_save_name("../etc/passwd"), "passwd");
        assert_eq!(safe_save_name("a\\b:c.png"), "b_c.png");
        assert_eq!(safe_save_name("..."), "file");
        // Leading dots and spaces go together: no leading space, never a bare dotfile.
        assert_eq!(safe_save_name(". .exe"), "exe");
        assert_eq!(safe_save_name(" . . report.pdf"), "report.pdf");
        assert_eq!(safe_save_name(&format!(". {}.exe", ".".repeat(300))), "exe");
        // A cut that leaves no stem keeps its type under "file", never ".exe".
        assert_eq!(cap_save_name(&format!(".{}.exe", ".".repeat(300))), "file.exe");
        assert_eq!(cap_save_name(&format!("{}.exe", " ".repeat(300))), "file.exe");
        assert_eq!(safe_save_name("note.txt   "), "note.txt");
        // A peer's name never reorders or hides itself: bidi and other format characters become '_'.
        assert_eq!(safe_save_name("report\u{202E}fdp.exe"), "report_fdp.exe");
        for c in ['\u{202A}', '\u{202B}', '\u{202C}', '\u{202D}', '\u{202E}', '\u{2066}', '\u{2067}', '\u{2068}', '\u{2069}',
                  '\u{200E}', '\u{200F}', '\u{061C}', '\u{200B}', '\u{FEFF}', '\u{00AD}', '\u{E0041}'] {
            let saved = safe_save_name(&format!("a{c}b.txt"));
            assert_eq!(saved, "a_b.txt", "U+{:04X}", c as u32);
            assert!(!saved.chars().any(is_format_char), "U+{:04X}", c as u32);
        }
        // Windows device names, in any case and with any extension, are renamed; a longer word is not one.
        for (raw, want) in [("CON", "_CON"), ("nul.txt", "_nul.txt"), ("Com1.log", "_Com1.log"), ("LPT9", "_LPT9"),
                            ("aux.tar.gz", "_aux.tar.gz"), ("CON .txt", "_CON .txt"), ("PRN.", "_PRN"),
                            ("com\u{B2}.txt", "_com\u{B2}.txt"), ("LPT\u{B9}", "_LPT\u{B9}"), ("COM\u{B3}.log", "_COM\u{B3}.log"),
                            ("conin$.txt", "_conin$.txt"), ("CONOUT$", "_CONOUT$")] {
            assert_eq!(safe_save_name(raw), want, "{raw}");
        }
        for name in ["CONSOLE.txt", "COM0", "COM10", "LPTX", "COM\u{B2}\u{B3}", "LPT\u{2074}", "CONIN", "nullable.md", "icon.png"] {
            assert_eq!(safe_save_name(name), name, "{name}");
        }
        // Separators and invisible fillers are not format characters, but hide just as well.
        for c in ['\u{2028}', '\u{2029}', '\u{034F}', '\u{115F}', '\u{1160}', '\u{3164}', '\u{FFA0}', '\u{2800}'] {
            assert_eq!(safe_save_name(&format!("a{c}b.txt")), "a_b.txt", "U+{:04X}", c as u32);
        }
        // A run of any Unicode spaces becomes one space, so the real extension stays in view.
        assert_eq!(safe_save_name(&format!("invoice.pdf{}.exe", " ".repeat(200))), "invoice.pdf .exe");
        assert_eq!(safe_save_name("invoice.pdf\u{00A0}\u{2003}\u{3000}\u{202F}\u{205F}  .exe"), "invoice.pdf .exe");
        assert_eq!(safe_save_name("two  words.txt"), "two words.txt");
        // Characters Windows refuses become '_'.
        assert_eq!(safe_save_name("a<b>c\"d|e?f*g.txt"), "a_b_c_d_e_f_g.txt");
        // The cap is in bytes too: 180 three-byte characters fit 255 bytes, on a character boundary.
        let wide = safe_save_name(&"\u{65E5}".repeat(SAVE_NAME_MAX));
        assert!(wide.len() <= SAVE_NAME_MAX_BYTES && wide.chars().all(|c| c == '\u{65E5}'), "{}", wide.len());
        assert_eq!(wide.chars().count(), SAVE_NAME_MAX_BYTES / 3);
        // A name that must be cut keeps its real extension, in characters and in bytes.
        let hidden_exe = safe_save_name(&format!("{}.pdf.exe", "A".repeat(SAVE_NAME_MAX)));
        assert!(hidden_exe.ends_with(".exe") && hidden_exe.chars().count() <= SAVE_NAME_MAX, "{hidden_exe}");
        let wide_exe = safe_save_name(&format!("{}.exe", "\u{65E5}".repeat(100)));
        assert!(wide_exe.ends_with("\u{65E5}.exe") && wide_exe.len() <= SAVE_NAME_MAX_BYTES, "{}", wide_exe.len());
        // Ordinary names are unchanged, Danish letters and spaces included.
        for name in ["Kvittering for maj.pdf", "photo 2.jpg", "æøå.txt", "日本語.txt"] {
            assert_eq!(safe_save_name(name), name);
        }
        // The cap holds after every rule, a device rename included.
        let long_reserved = format!("CON.{}", "x".repeat(400));
        let saved = safe_save_name(&long_reserved);
        assert!(saved.starts_with("_CON.") && saved.chars().count() <= SAVE_NAME_MAX, "{saved}");
        let long = format!("{}.png", "a".repeat(SAVE_NAME_MAX + 40));
        let capped = safe_save_name(&long);
        assert!(capped.len() <= SAVE_NAME_MAX);
        assert!(!capped.ends_with('.'));
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(safe_save_name("hi.txt"));
        write_file_bytes(&path, "aGk=").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"hi");
    }

    /// The node's BUG-PSI reply, as genome #100's compose writes it.
    fn psi(amount: u64, prior: u64, current: u64, tail: &str) -> String {
        serde_json::json!({
            "error": format!("payment settled but send did not complete (prior admission: {prior} msat; current call: {current} msat): {tail}"),
            "code": "payment_settled_send_incomplete",
            "amount_msat": amount,
        }).to_string()
    }
    const SESSION_TIMEOUT: &str = "internal error: first-contact admission payment for 02ab settled and a signed proof is held, but the E2EE session did not establish within 25s (the proof envelope may still need re-delivery) — retry the message shortly; the retry is guarded by admission idempotence and will NOT pay admission again";

    #[test]
    fn settled_incomplete_reads_amount_and_admission_fields() {
        let got = settled_incomplete(502, &psi(2000, 0, 2000, SESSION_TIMEOUT)).unwrap();
        assert_eq!(got, SettledIncomplete {
            amount_msat: 2000, prior_admission_msat: Some(0), current_call_msat: Some(2000), retry_safe: true,
            admission_msat: None, message_paid: None, message_due_msat: None,
        });
        // A retry on the same connection: the prior admission is not a new debit.
        let again = settled_incomplete(502, &psi(0, 2000, 0, SESSION_TIMEOUT)).unwrap();
        assert_eq!((again.amount_msat, again.prior_admission_msat, again.retry_safe), (0, Some(2000), true));
        let envelope = "internal error: admission payment settled but delivering the admission envelope failed (a retry will re-send the paid proof, not pay again): closed";
        assert!(settled_incomplete(502, &psi(2000, 0, 2000, envelope)).unwrap().retry_safe);
    }

    #[test]
    fn settled_incomplete_offers_no_retry_unless_the_node_says_so() {
        // A message paid, then not stored: sending again would pay again.
        let stored = serde_json::json!({"error":"file payment settled but storing message failed: disk","code":"payment_settled_send_incomplete","amount_msat":3000}).to_string();
        assert_eq!(settled_incomplete(502, &stored).unwrap(), SettledIncomplete {
            amount_msat: 3000, prior_admission_msat: None, current_call_msat: None, retry_safe: false,
            admission_msat: None, message_paid: None, message_due_msat: None,
        });
        assert!(!settled_incomplete(502, &psi(4000, 0, 4000, "bad request: no route")).unwrap().retry_safe);
        // The reported total must be the current call the reason names.
        assert!(!settled_incomplete(502, &psi(4000, 0, 2000, SESSION_TIMEOUT)).unwrap().retry_safe);
        // Not this error: the caller keeps its generic outcome-unknown path.
        assert!(settled_incomplete(500, &psi(2000, 0, 2000, SESSION_TIMEOUT)).is_none());
        assert!(settled_incomplete(502, r#"{"error":"no route","code":502}"#).is_none());
        assert!(settled_incomplete(502, r#"{"code":"payment_settled_send_incomplete"}"#).is_none(), "no amount, no mapping");
        assert!(settled_incomplete(502, "bad gateway").is_none());
    }

    #[test]
    fn settled_incomplete_uses_structured_fields_without_parsing_error_text() {
        let body = json!({
            "code": "payment_settled_send_incomplete",
            "amount_msat": 2000,
            "error": "completely reworded node failure",
            "admission_paid": true,
            "admission_msat": 2000,
            "retry_pays_admission_on_this_connection": false,
            "message_paid": false,
            "message_due_msat": 2000,
        }).to_string();
        assert_eq!(settled_incomplete(502, &body).unwrap(), SettledIncomplete {
            amount_msat: 2000,
            prior_admission_msat: None,
            current_call_msat: None,
            retry_safe: true,
            admission_msat: Some(2000),
            message_paid: Some(false),
            message_due_msat: Some(2000),
        });
        // Omitted error text and null message_due_msat still map cleanly when the message is unpaid.
        let unpaid_no_due = json!({
            "code": "payment_settled_send_incomplete",
            "amount_msat": 0,
            "admission_paid": true,
            "admission_msat": 2000,
            "retry_pays_admission_on_this_connection": false,
            "message_paid": false,
            "message_due_msat": null,
        }).to_string();
        let got = settled_incomplete(502, &unpaid_no_due).unwrap();
        assert!(got.retry_safe);
        assert_eq!((got.admission_msat, got.message_paid, got.message_due_msat), (Some(2000), Some(false), None));
    }

    #[test]
    fn settled_incomplete_structured_requires_message_unpaid() {
        // Message already paid and then not stored: sending again could pay the message twice.
        let paid_msg = json!({
            "code": "payment_settled_send_incomplete",
            "amount_msat": 3000,
            "error": "completely reworded node failure",
            "admission_paid": true,
            "admission_msat": 2000,
            "retry_pays_admission_on_this_connection": false,
            "message_paid": true,
            "message_due_msat": null,
        }).to_string();
        let got = settled_incomplete(502, &paid_msg).unwrap();
        assert!(!got.retry_safe);
        assert_eq!((got.admission_msat, got.message_paid, got.message_due_msat), (Some(2000), Some(true), None));

        // Missing message_paid is not safe via the structured path; falls back to text rules.
        let missing_paid = json!({
            "code": "payment_settled_send_incomplete",
            "amount_msat": 2000,
            "error": "completely reworded node failure",
            "admission_paid": true,
            "admission_msat": 2000,
            "retry_pays_admission_on_this_connection": false,
            "message_due_msat": 2000,
        }).to_string();
        let got = settled_incomplete(502, &missing_paid).unwrap();
        assert!(!got.retry_safe);
        assert_eq!((got.admission_msat, got.message_paid, got.message_due_msat), (Some(2000), None, Some(2000)));

        let legacy_text = json!({
            "code": "payment_settled_send_incomplete",
            "amount_msat": 2000,
            "error": format!("payment settled but send did not complete (prior admission: 0 msat; current call: 2000 msat): {SESSION_TIMEOUT}"),
            "admission_paid": true,
            "retry_pays_admission_on_this_connection": false,
        }).to_string();
        assert!(settled_incomplete(502, &legacy_text).unwrap().retry_safe);
    }

    #[test]
    fn settled_incomplete_structured_retry_pays_admission_falls_back_to_text_rules() {
        // Structured flag says retry would pay admission: not safe via structured path.
        let reworded = json!({
            "code": "payment_settled_send_incomplete",
            "amount_msat": 2000,
            "error": "completely reworded node failure",
            "admission_paid": true,
            "admission_msat": 2000,
            "retry_pays_admission_on_this_connection": true,
            "message_paid": false,
            "message_due_msat": 2000,
        }).to_string();
        let got = settled_incomplete(502, &reworded).unwrap();
        assert!(!got.retry_safe);
        assert_eq!((got.message_paid, got.message_due_msat), (Some(false), Some(2000)));
        // Falls back to the English-text rules when the structured path does not mark it safe.
        let legacy_text = json!({
            "code": "payment_settled_send_incomplete",
            "amount_msat": 2000,
            "error": format!("payment settled but send did not complete (prior admission: 0 msat; current call: 2000 msat): {SESSION_TIMEOUT}"),
            "admission_paid": true,
            "retry_pays_admission_on_this_connection": true,
        }).to_string();
        assert!(settled_incomplete(502, &legacy_text).unwrap().retry_safe);
    }

    #[test]
    fn settled_incomplete_absent_structured_fields_keeps_text_fallback() {
        let safe = settled_incomplete(502, &psi(2000, 0, 2000, SESSION_TIMEOUT)).unwrap();
        assert!(safe.retry_safe);
        assert_eq!((safe.admission_msat, safe.message_paid, safe.message_due_msat), (None, None, None));
        let unsafe_body = json!({
            "code": "payment_settled_send_incomplete",
            "amount_msat": 2000,
            "error": "completely reworded node failure",
        }).to_string();
        let got = settled_incomplete(502, &unsafe_body).unwrap();
        assert!(!got.retry_safe);
        assert_eq!((got.admission_msat, got.message_paid, got.message_due_msat), (None, None, None));
    }

    #[test]
    fn message_price_due_refusal_matches_reason_and_required_msat() {
        let coded = r#"{"code":"price_cap_exceeded","reason":"message_price_due","required_msat":7000,"error":"cap too low"}"#;
        assert_eq!(message_price_due_refusal(409, coded), Some(7000));
        assert!(!readmission_capped_refusal(409, coded));
        assert_eq!(message_price_due_refusal(400, coded), None);
        assert_eq!(message_price_due_refusal(409, r#"{"code":"price_cap_exceeded","reason":"message_price_due"}"#), None);
        assert_eq!(message_price_due_refusal(409, r#"{"code":"price_cap_exceeded","reason":"readmission_required","required_msat":7000}"#), None);
        assert_eq!(message_price_due_refusal(409, r#"{"code":"price_cap_exceeded","required_msat":7000}"#), None);
        assert_eq!(message_price_due_refusal(409, r#"{"code":"operation_mismatch","reason":"message_price_due","required_msat":7000}"#), None);
        assert_eq!(message_price_due_refusal(409, "not json"), None);
    }

    #[test]
    fn a_recipient_offline_refusal_promises_no_queue() {
        let reply = serde_json::json!({"accepted": false, "code": 400, "error": "Recipient is offline. Message will be queued and sent when they reconnect.",
            "max_routing_fee_msat": 5000, "operation_id": "x", "payment_hash": null, "retry_allowed": true, "state": "released"}).to_string();
        let words = released_refusal_message(&reply);
        assert_eq!(words, "They\u{2019}re offline. Nothing was sent or paid.");
        assert!(!words.contains("queue"), "{words}");
        // Any other refusal keeps the node's own reason.
        let other = serde_json::json!({"accepted": false, "code": 400, "error": "their node did not answer with a call price (not connected, or this connection is not admitted yet: send them a message first); nothing was paid",
            "operation_id": "x", "payment_hash": null, "reason": "call_price_unknown", "retry_allowed": true, "state": "released"}).to_string();
        assert!(released_refusal_message(&other).contains("did not answer with a call price"));
    }

    #[test]
    fn settled_incomplete_maps_session_handover_with_a_retained_payment() {
        for (code, reason) in [(json!("session_handover"), json!(null)), (json!(409), json!("session_handover"))] {
            let body = json!({
                "code": code, "reason": reason,
                "error": "the existing payment is retained while the E2EE session recovers; retry this operation",
                "state": "rejected_retryable", "retry_allowed": true,
            }).to_string();
            assert_eq!(settled_incomplete(409, &body), Some(SettledIncomplete {
                amount_msat: 0, prior_admission_msat: None, current_call_msat: None, retry_safe: true,
                admission_msat: None, message_paid: None, message_due_msat: None,
            }));
            for status in [400, 500, 502, 503] {
                assert!(settled_incomplete(status, &body).is_none());
            }
        }
    }

    #[test]
    fn settled_incomplete_keeps_other_conflicts_unknown() {
        for body in [
            json!({"code": "session_handover", "retry_allowed": true}),
            json!({"code": "session_handover", "error": "session recovery pending", "retry_allowed": true}),
            json!({"code": "operation_mismatch", "error": "the existing payment is retained", "retry_allowed": true}),
            json!({"code": 409, "reason": "something_else", "error": "the existing payment is retained", "retry_allowed": true}),
            json!({"code": "not_dispatched", "reason": "session_handover", "error": "session recovery pending"}),
        ] {
            assert!(settled_incomplete(409, &body.to_string()).is_none(), "{body}");
        }
        assert!(settled_incomplete(409, &psi(2000, 0, 2000, SESSION_TIMEOUT)).is_none());
        assert!(settled_incomplete(409, "not json").is_none());
        let no_retry = json!({"code": "session_handover", "error": "the existing payment is retained", "retry_allowed": false});
        assert!(!settled_incomplete(409, &no_retry.to_string()).unwrap().retry_safe);
    }

    #[test]
    fn undelivered_copy_never_says_not_sent() {
        let retry = ActionError::undelivered(2000, true);
        assert_eq!(retry.code, "payment_settled_undelivered");
        assert_eq!(retry.undelivered, Some(UndeliveredView { paid_msat: 2000, retry: true, message_due_msat: None }));
        assert!(retry.message.starts_with("Payment settled (2000 msat paid), message not yet delivered. Do not send it again."), "{}", retry.message);
        assert!(retry.message.contains("Deliver again pays nothing new") && retry.message.contains("asks you first"), "{}", retry.message);
        assert!(!retry.message.contains("no second admission"), "never promise what the node does not enforce");
        let stop = ActionError::undelivered(3000, false);
        assert!(stop.message.contains("Do not send it again") && !stop.message.contains("Retry"), "{}", stop.message);
        let wire = serde_json::to_value(&stop).unwrap();
        assert_eq!(wire["undelivered"], serde_json::json!({"paid_msat": 3000, "retry": false}));
        let with_due = serde_json::to_value(ActionError::undelivered(2000, true).with_message_due(Some(2000))).unwrap();
        assert_eq!(with_due["undelivered"], serde_json::json!({"paid_msat": 2000, "retry": true, "message_due_msat": 2000}));
        assert!(serde_json::to_value(ActionError::node("x")).unwrap().get("undelivered").is_none());
        assert!(serde_json::to_value(ActionError::node("x")).unwrap().get("admission").is_none());
        assert!(serde_json::to_value(ActionError::node("x")).unwrap().get("pending_id").is_none());
        assert!(serde_json::to_value(ActionError::node("x")).unwrap().get("required_msat").is_none());
        assert_eq!(serde_json::to_value(retry.for_pending("r1")).unwrap()["pending_id"], "r1");
    }

    #[test]
    fn needs_admission_shows_the_price_or_says_it_is_unknown() {
        let v = AdmissionView { admission_msat: 2000, message_msat: 1000, max_routing_fee_msat: 0, total_msat: 3000, quoted: true, total_only: false };
        let e = ActionError::needs_admission(Some(v));
        assert_eq!((e.code, e.admission), ("retry_needs_admission", Some(v)));
        assert!(e.message.contains("Nothing was paid") && e.message.contains("3000 msat in all"), "{}", e.message);
        let estimate = ActionError::needs_admission(Some(AdmissionView { quoted: false, ..v }));
        assert!(estimate.message.contains("up to 3000 msat"), "{}", estimate.message);
        let unknown = ActionError::needs_admission(None);
        assert!(unknown.admission.is_none() && unknown.message.contains("could not tell the price"));
        assert_eq!(serde_json::to_value(&e).unwrap()["admission"], serde_json::json!({"admission_msat": 2000, "message_msat": 1000, "max_routing_fee_msat": 0, "total_msat": 3000, "quoted": true}));
        let total = AdmissionView { admission_msat: 0, message_msat: 8000, max_routing_fee_msat: 0, total_msat: 8000, quoted: true, total_only: true };
        assert_eq!(serde_json::to_value(ActionError::needs_admission(Some(total))).unwrap()["admission"], serde_json::json!({"admission_msat": 0, "message_msat": 8000, "max_routing_fee_msat": 0, "total_msat": 8000, "quoted": true, "total_only": true}));
    }

    #[test]
    fn needs_admission_total_only_states_all_in_total_without_parts() {
        let total = AdmissionView { admission_msat: 0, message_msat: 8000, max_routing_fee_msat: 0, total_msat: 8000, quoted: true, total_only: true };
        let e = ActionError::needs_admission(Some(total));
        assert_eq!((e.code, e.admission), ("retry_needs_admission", Some(total)));
        assert_eq!(
            e.message,
            "Deliver again paid nothing new. Delivering the message needs a new payment: its price, and admission again if the contact reconnected. Nothing was paid. It costs at most 8000 msat in all: the message price plus network fees. Approve it to continue, or stop retrying."
        );
        assert!(!e.message.contains("to be admitted again"), "{}", e.message);
        assert!(!e.message.contains("0 msat in network fees"), "{}", e.message);
        assert!(!e.message.contains("for this message, plus"), "{}", e.message);
        let unquoted = ActionError::needs_admission(Some(AdmissionView { quoted: false, ..total }));
        assert_eq!(unquoted.message, e.message);
    }
}
