// One payment, one approval: an invoice paid from the box's own Mac with one
// Touch ID, for exactly that invoice (box capability
// `owner_device_approval_pay_invoice_v1`).
//
// Every grant an owner device approves is a messaging grant on the box, which
// refuses an explicit payment under it, and the bundled box has no console to
// grant one. So the box takes one more approval kind, `pay_invoice`: one
// invoice, its amount and the most its routing may cost, approved by this
// Mac's owner device key. The signed approval IS the payment: the box pays it
// when the approval arrives and answers with the payment's result. There is
// no spend window, no token refresh and no `/payments/pay` here.
//
// The host owns every number. It decodes the invoice itself, asks the box,
// reads the box's statement of the request twice, rebuilds the bytes the box
// signs from those fields and compares them byte for byte, holds every field
// to its own decode, and only then asks Touch ID, with a text built from its
// own decode: the payee, the amount and the most it can cost. Never the
// invoice's description (the payee wrote it) and never anything the page sent.
//
// The box refuses a request it could not pay (its bounds, its breakers, one
// unresolved payment at a time) when it is asked, before anything is signed:
// that refusal is said in plain words and no Touch ID is asked.
//
// Every payment asks for Touch ID: the device signer here always prompts. This
// kind is never one a prompt-free signature may release.
//
// Because the approval pays, a lost answer to it is an unknown payment, never
// "not approved": the attempt (its payment hash) is saved in the spend journal
// before the approval is sent, and stays there, fencing every other payment,
// until the box's result or its payment record settles it.

use super::*;
use serde::Deserialize;
use serde_json::Value;

/// The box pays an invoice on a `pay_invoice` approval from an owner device.
pub(crate) const CAPABILITY: &str = "owner_device_approval_pay_invoice_v1";
/// The approval kind, as the box names it.
pub(crate) const KIND: &str = "pay_invoice";

/// What this host decoded, and so what the person was shown and signs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Payment {
    pub bolt11: String,
    pub payment_hash: String,
    pub payee: String,
    pub amount_msat: u64,
    /// The most routing may cost, as the review showed it. The box may lower it.
    pub max_fee_msat: u64,
    /// When the invoice stops being payable, Unix seconds.
    pub expires_at: i64,
}

impl Payment {
    /// From the invoice alone, held to what the review showed: its amount and
    /// its all-in cost. Anything else is refused before the box is asked.
    pub(crate) fn decode(bolt11: &str, amount_msat: u64, max_msat: u64) -> Result<Self, ActionError> {
        Self::decode_at(bolt11, amount_msat, max_msat, now_ms())
    }

    pub(crate) fn decode_at(bolt11: &str, amount_msat: u64, max_msat: u64, now_ms: u64) -> Result<Self, ActionError> {
        let inv = act::invoice_amount(bolt11)?;
        let quote = act::payment_quote(inv.amount_msat)?;
        if inv.amount_msat != amount_msat || quote.total_msat != max_msat {
            return Err(ActionError::invalid(
                "The invoice amount does not match the cost you confirmed. Nothing was paid.",
            ));
        }
        if inv.expires_at_ms <= now_ms {
            return Err(ActionError::new("pay_refused", EXPIRED));
        }
        Ok(Self {
            bolt11: inv.bolt11,
            payment_hash: inv.payment_hash.to_ascii_lowercase(),
            payee: inv.payee.to_ascii_lowercase(),
            amount_msat: inv.amount_msat,
            max_fee_msat: quote.max_routing_fee_msat,
            expires_at: i64::try_from(inv.expires_at_ms / 1000).unwrap_or(i64::MAX),
        })
    }

    /// `POST /pair/approval-request`. The box decodes the invoice again; its
    /// statement is what is checked. The fee may only lower its ceiling.
    pub(crate) fn request(&self) -> Value {
        serde_json::json!({"kind": KIND, "terms": {"invoice": self.bolt11, "max_fee_msat": self.max_fee_msat}})
    }
}

/// The box's own reading of the invoice (`payment` in its answer and view).
#[derive(Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Stated {
    pub payment_hash: String,
    pub payee: String,
    pub amount_msat: u64,
    pub max_fee_msat: u64,
    pub max_total_msat: u64,
    pub invoice_expires_at: i64,
}

/// A `pay_invoice` approval view, as far as the host relies on it.
#[derive(Deserialize, Debug, Clone)]
pub(crate) struct View {
    pub op_id: String,
    pub node: String,
    pub client_id: String,
    pub client_pubkey: String,
    pub epoch: u64,
    pub grant_op: Option<String>,
    pub request: Value,
    pub nonce: String,
    pub expires_at: i64,
    #[serde(default)]
    pub self_approval: bool,
    pub approval_message: String,
    pub status: String,
    pub payment: Stated,
}

impl View {
    /// The bytes the box signs for exactly these fields (owner approval v1,
    /// `pay_invoice`), then `self_approval:true` on a self approval.
    pub(crate) fn expected_message(&self) -> String {
        let p = &self.payment;
        format!(
            "bitsov-owner-approval-v1\nnode:{}\nkind:{KIND}\nclient:{}\nclient_pubkey:{}\nepoch:{}\ngrant_op:-\nrecipient:{}\nmax_total_msat:{}\nbudget_msat:-\nper_call_max_msat:-\nwindow_secs:-\nop_id:{}\nnonce:{}\nexpires_at:{}\npayment_amount_msat:{}\npayment_max_fee_msat:{}\npayment_hash:{}\npayment_expires_at:{}{}",
            self.node, self.client_id, self.client_pubkey, self.epoch, p.payee, p.max_total_msat,
            self.op_id, self.nonce, self.expires_at,
            p.amount_msat, p.max_fee_msat, p.payment_hash, p.invoice_expires_at,
            if self.self_approval { "\nself_approval:true" } else { "" },
        )
    }
}

/// The language of the Touch ID text: the app's, as one of two fixed tags.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub(crate) enum Lang {
    #[default]
    En,
    Da,
}

impl Lang {
    /// `da` or `da-…`; anything else, or nothing, is English.
    pub(crate) fn from_tag(tag: Option<&str>) -> Self {
        match tag.and_then(|t| t.split(['-', '_']).next()) {
            Some(t) if t.eq_ignore_ascii_case("da") => Lang::Da,
            _ => Lang::En,
        }
    }
}

/// Who the person meant to pay, as the app knows them: the contact's node id
/// and the owner's own name for it. Only said when the box proved that the
/// invoice pays that contact (`named_payee`).
#[derive(Clone, Debug, Default)]
pub(crate) struct Who {
    pub contact: Option<String>,
    pub name: Option<String>,
    pub lang: Lang,
}

/// A name the Touch ID text may say: letters, with single spaces, hyphens,
/// apostrophes and dots between them, at most 32 characters. No digits, no
/// commas or colons, nothing invisible: it can never read as an amount or
/// another sentence.
pub(crate) fn plain_name(name: &str) -> Option<String> {
    let name = name.trim();
    let count = name.chars().count();
    let marks = |c: char| matches!(c, ' ' | '-' | '\'' | '.');
    let ok = (1..=32).contains(&count)
        && name.chars().all(|c| (c.is_alphabetic() && !c.is_numeric()) || marks(c))
        && name.chars().any(char::is_alphabetic)
        && !name.contains("  ");
    ok.then(|| name.to_owned())
}

/// The contact's name, when the box proved that this payee is that contact's
/// Lightning node: its `proven_ln_pubkey` (the contact's identity signed the
/// key and the key signed the identity). A key merely claimed is not enough.
async fn named_payee(state: &NodeState, who: &Who, payee: &str) -> Option<String> {
    let name = plain_name(who.name.as_deref()?)?;
    let contact = who.contact.as_deref()?;
    if contact.len() != 64 || !contact.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let (status, text) = exchange(state, reqwest::Method::GET, "/peers", None).await?;
    if status != 200 {
        return None;
    }
    let peers: Vec<bitsov_app::control::Peer> = serde_json::from_str(&text).ok()?;
    let peer = peers.iter().find(|p| p.node_id.eq_ignore_ascii_case(contact))?;
    peer.proven_ln_pubkey.as_deref().filter(|k| k.eq_ignore_ascii_case(payee)).map(|_| name)
}

/// The Touch ID text: this host's decode, with the cost the box signs (never
/// above the reviewed one). The amount first, then who, then the most it can
/// cost. Who is the contact's name only when the box proved the payee is
/// theirs (`named_payee`), said beside the payee key short, which is always
/// said: the key is the box's, the name only the page's. No description: the payee wrote that.
pub(crate) fn prompt(payment: &Payment, stated: &Stated, name: Option<&str>, lang: Lang) -> String {
    let sats = bitsov_app::format::grouped_amount;
    let payee = &payment.payee;
    // The key is the box's own statement of the payee, so it is always said;
    // a name, which only the page gives, goes beside it and never replaces it.
    let key = format!("{}…{}", &payee[..8.min(payee.len())], &payee[payee.len().saturating_sub(4)..]);
    let who = match name {
        Some(name) => format!("{name} ({key})"),
        None => key,
    };
    let (amount, most) = (sats(payment.amount_msat), sats(stated.max_total_msat));
    match lang {
        Lang::En => format!("Pay {amount} to {who}, at most {most} with the fee. This payment only."),
        Lang::Da => format!("Betal {amount} til {who}, højst {most} med gebyr. Kun denne betaling."),
    }
}

fn changed() -> ActionError {
    ActionError::new(
        "approval_changed",
        "Your box described this payment differently. Nothing was signed or paid.",
    )
}

/// The box's statement, held field by field to this host's decode. Returns
/// the bytes to sign and the box's terms.
pub(crate) fn checked(view: &Value, client: &str, op_id: &str, payment: &Payment) -> Result<(String, Stated), ActionError> {
    let v: View = serde_json::from_value(view.clone()).map_err(|_| changed())?;
    let p = &v.payment;
    let lower = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    let same = v.op_id == op_id
        && v.status == "pending"
        && v.self_approval
        && v.client_id == client
        && v.grant_op.is_none()
        && v.request["kind"] == KIND
        && lower(&p.payment_hash)
        && lower(&p.payee)
        && p.payment_hash == payment.payment_hash
        && p.payee == payment.payee
        && p.amount_msat == payment.amount_msat
        && p.invoice_expires_at == payment.expires_at
        // The box may lower the fee ceiling, never raise it past the review.
        && p.max_fee_msat <= payment.max_fee_msat
        && p.amount_msat.checked_add(p.max_fee_msat) == Some(p.max_total_msat);
    if !same || v.approval_message.as_bytes() != v.expected_message().as_bytes() {
        return Err(changed());
    }
    Ok((v.approval_message, v.payment))
}

const EXPIRED: &str = "This request has expired. Ask for a new one. Nothing was paid.";

/// The box cannot read whether this request was paid before. It proves that this
/// try sent nothing, never that the request is unpaid.
pub(crate) const RECORDS_UNREADABLE: &str = "payment_records_unreadable";
pub(crate) const RECORDS_UNREADABLE_WORDS: &str = "Your box can't read its record of earlier payments, so this request may already be paid. Don't pay it anywhere else. Ask the recipient if it arrived, and get help with your box. Nothing was sent now.";

/// Plain words for each refusal the box gives when it is asked (and again at
/// the signature, before it pays). Every one of them proves
/// that this try paid nothing; an earlier one may have.
pub(crate) fn refusal_words(reason: &str) -> Option<&'static str> {
    Some(match reason {
        "payment_invoice_invalid" => "This is not a payment request your box can read. Nothing was paid.",
        "payment_no_amount" => "This request names no amount. Ask for one with an amount. Nothing was paid.",
        "payment_invoice_expired" => EXPIRED,
        "payment_own_invoice" => "This request is from your own box. Nothing was paid.",
        "payment_wrong_network" => "This request is for another Bitcoin network than your box's. Nothing was paid.",
        "local_app_required" => "Only the app on your box's own Mac can pay this way. Nothing was paid.",
        "payment_unresolved" => "An earlier payment has no final result yet. Wait for it, then pay. Nothing was paid.",
        "payment_already_made" => "This request was paid already. Nothing was paid again.",
        "payment_invoice_used" => "This request was tried before and may already be paid. Ask the recipient if the money arrived. If not, ask for a new one. Nothing was sent now.",
        RECORDS_UNREADABLE => RECORDS_UNREADABLE_WORDS,
        "payment_limit_per_payment" => "This is more than one payment may cost on your box. Nothing was paid.",
        "payment_limit_10_minutes" => "This is more than may leave your box within ten minutes. Try again later. Nothing was paid.",
        "payment_limit_daily" => "This is more than may leave your box in the last 24 hours. Messages and payments count together. Nothing was paid.",
        "payment_limit_weekly" => "This is more than may leave your box in the last seven days. Messages and payments count together. Nothing was paid.",
        _ => return None,
    })
}

const CANT_NOW: &str = "Your box can't make this payment now. Nothing was paid.";
/// The box's approval key was replaced recently. The renderer adds when the
/// pause ends (`self_approval_cooldown_until` in the device list).
pub(crate) const KEY_CHANGED: &str = "Your box's key was changed recently. For safety you can pay requests again later. You can still write and call if your budget is open. Nothing was paid.";

/// A key-change pause, in this app's words; never the box's.
fn key_changed() -> ActionError {
    let mut error = ActionError::new(owner_approval::KEY_COOLDOWN, KEY_CHANGED);
    error.reason = Some(owner_approval::KEY_COOLDOWN.into());
    error
}

/// An owner-approval refusal that keeps its own meaning wherever the box
/// gives it: a key-change pause (in this app's words), or approvals off.
fn kept_refusal(general: &ActionError) -> Option<ActionError> {
    match general.code {
        owner_approval::KEY_COOLDOWN => Some(key_changed()),
        "approval_off" => Some(general.clone()),
        _ => None,
    }
}

/// A box refusal before the payment: the reason's own words, else a plain
/// line (an owner-approval refusal such as "device approvals are off" keeps its own).
fn refusal(status: u16, body: &str) -> ActionError {
    let value: Value = serde_json::from_str(body).unwrap_or_default();
    let reason = value["reason"].as_str().unwrap_or_default();
    let mut error = match refusal_words(reason) {
        Some(words) => ActionError::new("pay_refused", words),
        None => {
            if let Some(kept) = kept_refusal(&owner_approval::refusal(status, body)) {
                return kept;
            }
            ActionError::new("pay_refused", CANT_NOW)
        }
    };
    let plain = |s: &str| s.len() <= 64 && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_');
    if !reason.is_empty() && plain(reason) {
        error.reason = Some(reason.to_owned());
    }
    if reason == "payment_unresolved" {
        // From when the open payment can end as unknown (the box's clock), and
        // its operation when it is this app's own.
        error.opens_at_ms = unknown_from_ms(&value["unknown_from"]);
        error.operation_id = value["open_op_id"].as_str().filter(|id| owner_approval::operation_path(id).is_ok()).map(str::to_owned);
    }
    error
}

/// Another owner device is enrolled: the box will not take this Mac's own approval of a payment.
pub(crate) const NOT_ONLY_OWNER: &str = "This Mac is not your box’s only owner device, so it can’t pay a request on its own. Nothing was paid.";

fn not_only_owner() -> ActionError {
    ActionError::new("approval_forbidden", NOT_ONLY_OWNER)
}

pub(crate) fn unavailable() -> ActionError {
    ActionError::new("pay_once_unavailable", "Your box can't pay requests yet. Nothing was paid.")
}

const UNKNOWN: &str = "The payment went to your box, but its result did not come back. Do not pay again: the app checks it with your box.";
const USED: &str = "The payment did not go through, and this approval is used up. The app checks with your box before you pay again.";

/// The one line between "nothing was sent" and "it may have paid": the
/// signed approval leaving for the box. Every step before it returns
/// `NotSent`, and this type's only way out (`From<NotSent> for ActionError`)
/// is a code the page reads as proof that this attempt was not sent. A lost
/// connection on the way (the ask, or the re-read after it) is on this side:
/// nothing was signed or sent, and nothing is journaled. From the send onwards
/// an error stays what it is, uncertain unless the box proves otherwise.
#[derive(Debug)]
pub(crate) struct NotSent(ActionError);

impl From<ActionError> for NotSent {
    fn from(error: ActionError) -> Self {
        NotSent(error)
    }
}

impl From<NotSent> for ActionError {
    fn from(NotSent(mut error): NotSent) -> Self {
        if !NOT_SENT_KEPT.contains(&error.code) {
            error.code = "not_dispatched";
        }
        error
    }
}

/// Codes from before the send that keep their own name, because the page
/// already reads each as "not sent" on this route and acts on it (a refusal's
/// reason, the key-change pause, Touch ID cancelled). Everything else becomes
/// `not_dispatched`, with its words kept.
pub(crate) const NOT_SENT_KEPT: &[&str] = &[
    "pay_refused", "pay_once_unavailable", "approval_changed", "approval_key_cooldown", "approval_off",
    "approval_forbidden", "invalid", "budget_paused",
    "device_cancelled", "device_unavailable", "device_biometry", "device_invalid", "device_key",
];

/// A request with the status kept: `None` when no answer came back at all.
async fn exchange(state: &NodeState, method: reqwest::Method, path: &str, body: Option<Value>) -> Option<(u16, String)> {
    call_api(state, method, path, body).await.ok().map(|(s, t)| (s.as_u16(), t))
}

/// Ask the box for this one payment and check its statement twice. Returns
/// the operation, the bytes to sign and the box's terms. Nothing is signed.
pub(crate) async fn prepare(state: &NodeState, client: &str, key_id: &str, payment: &Payment) -> Result<(String, String, Stated), ActionError> {
    if !node_offers(state, CAPABILITY).await {
        return Err(unavailable());
    }
    // The box lets this Mac approve its own payment only while it holds the
    // box's one owner device key (node: `self_approval` needs
    // `holds_single_owner_key`); with another owner device the box would make
    // an operation only that other device may approve. Said before it is asked.
    weekly_budget::check_single_owner_or(state, key_id, (now_ms() / 1000) as i64, not_only_owner)
        .await
        .map_err(|e| if e.code == owner_approval::KEY_COOLDOWN { key_changed() } else { e })?;
    let asked = match exchange(state, reqwest::Method::POST, "/pair/approval-request", Some(payment.request())).await {
        Some((s, text)) if (200..300).contains(&s) => serde_json::from_str::<Value>(&text).map_err(|_| changed())?,
        Some((s, text)) => return Err(refusal(s, &text)),
        None => return Err(ActionError::node("Could not reach your box. Nothing was paid.")),
    };
    let op_id = asked["op_id"].as_str().ok_or_else(changed)?.to_owned();
    owner_approval::operation_path(&op_id)?;
    let (first, stated) = checked(&asked, client, &op_id, payment)?;
    let again = owner_approval::status(state, &op_id).await?;
    let (fresh, _) = checked(&again, client, &op_id, payment)?;
    if fresh.as_bytes() != first.as_bytes() {
        return Err(changed());
    }
    Ok((op_id, first, stated))
}

/// The box's `unknown_from` (Unix seconds, its own clock) as ms; nothing else.
fn unknown_from_ms(v: &Value) -> Option<u64> {
    v.as_u64().filter(|s| *s > 0 && *s < 1 << 40).map(|s| s * 1000)
}

/// Signs (Touch ID, through `sign`) and sends the approval, which pays. The
/// attempt is in the spend journal before the approval leaves; it is cleared
/// only on a settled result or a refusal that proves nothing was paid.
#[cfg(test)]
pub(crate) async fn approve_and_pay<F, Fut>(
    state: &NodeState,
    client: &str,
    key_id: &str,
    payment: &Payment,
    sign: F,
) -> Result<act::PaymentReceipt, ActionError>
where
    F: FnOnce(String, String) -> Fut,
    Fut: std::future::Future<Output = Result<String, ActionError>>,
{
    approve_and_pay_as(state, client, key_id, payment, &Who::default(), sign).await
}

/// [`approve_and_pay`], with whom the person meant to pay and in which language
/// the Touch ID text is said.
pub(crate) async fn approve_and_pay_as<F, Fut>(
    state: &NodeState,
    client: &str,
    key_id: &str,
    payment: &Payment,
    who: &Who,
    sign: F,
) -> Result<act::PaymentReceipt, ActionError>
where
    F: FnOnce(String, String) -> Fut,
    Fut: std::future::Future<Output = Result<String, ActionError>>,
{
    let ready = ready_to_send(state, client, key_id, payment, who, sign).await?;
    send(state, key_id, ready).await
}

/// Everything up to the send, and nothing after it: asked, checked, signed,
/// the attempt journaled and held in the book. Fails only as [`NotSent`].
async fn ready_to_send<'a, F, Fut>(
    state: &'a NodeState,
    client: &str,
    key_id: &str,
    payment: &Payment,
    who: &Who,
    sign: F,
) -> Result<Ready<'a>, NotSent>
where
    F: FnOnce(String, String) -> Fut,
    Fut: std::future::Future<Output = Result<String, ActionError>>,
{
    // The press: the box, its connection and every stop of spending as they
    // are now. The send goes out only while all three still hold.
    let stops = spend_stops(state);
    let bound = {
        let node = state.node_id.lock().unwrap().clone();
        node.and_then(|node| NodeBound::now(state, &node, None))
    };
    // The mainnet beta's own limits, before the box is asked for anything.
    if state.mainnet_only {
        with_book(state, false, |book| crate::mainnet_limits::check_alone(book, payment.amount_msat.saturating_add(payment.max_fee_msat), now_ms()))?;
    }
    let (op_id, message, stated) = prepare(state, client, key_id, payment).await?;
    let path = owner_approval::operation_path(&op_id)?;
    // Named only from what this host checked: the box's statement of the payee
    // and the box's proven key for the contact. Never part of what is signed.
    let name = if who.name.is_some() { named_payee(state, who, &stated.payee).await } else { None };
    let signature = sign(message, prompt(payment, &stated, name.as_deref(), who.lang)).await?;
    // The pairing may have been refreshed during the prompt: never send under another.
    if self::client(state).ok().as_deref() != Some(client) {
        return Err(changed().into());
    }
    let _money = state.money.lock().await;
    refuse_if_paused(state)?;
    let journal = locked_spend_journal(state)?;
    let node_id = state.node_id.lock().unwrap().clone().ok_or_else(|| ActionError::new("app_not_ready", "No node identity."))?;
    let bound = bound.filter(|bound| bound.holds(state)).ok_or_else(stopped_before_send)?;
    // Again under the money lock: another payment may have been booked while this one waited at Touch ID.
    if state.mainnet_only {
        with_book(state, false, |book| crate::mainnet_limits::check_alone(book, stated.max_total_msat, now_ms()))?;
    }
    let body = serde_json::json!({"bolt11": payment.bolt11, "approval_op": op_id});
    // The whole record, built before anything is written: never a half-made row.
    let mut pending = journal.unsaved(&node_id, "/payments/pay", &body, stated.max_total_msat)?;
    pending.target = Some(spend_journal::Target::Payment { hash: stated.payment_hash.clone() });
    pending.approval_op = Some(op_id.clone());
    pending.all_in = true;
    pending.budgeted = true;
    if let Err(e) = hold(state, &journal, &mut pending) {
        // Nothing was sent: take back exactly this attempt's row and book entry.
        // If that fails too, the row stays without `dispatched_at` and the next
        // check clears it (`clear_never_sent`).
        if !stopped() {
            let _ = undo(state, &journal, &pending);
        }
        return Err(e.into());
    }
    Ok(Ready { _money, journal, pending, path, op_id, signature, stated, stops, bound })
}

/// The writes before the send, in this order, under the money lock:
///
/// 1. the complete record, with no `dispatched_at`;
/// 2. its entry in this app's book, held at its most (settled at what the
///    box reports, released only when proven unpaid);
/// 3. the record again, now with `dispatched_at`.
///
/// Only [`send`] sends, and only after step 3 succeeded, so a pay-once record
/// without `dispatched_at` provably never reached the box. Every earlier
/// pay-once record carried it from its first save. A record with it may have
/// been sent and is settled only by the box's record of the approval.
fn hold(state: &NodeState, journal: &Journal, pending: &mut spend_journal::Pending) -> Result<(), ActionError> {
    fault(1)?;
    journal.save(pending)?;
    fault(2)?;
    with_book(state, true, |book| {
        book.reserve(pending.charge_id(), budget::INVOICE_PAYMENTS, false, pending.max_msat, now_ms());
        Ok(())
    })?;
    fault(3)?;
    pending.dispatched_at = Some(now_ms());
    journal.save(pending)?;
    fault(4)
}

/// Takes back an attempt that never reached the box: its own book entry, and
/// the pending record only while it is still this attempt's. Safe to repeat.
fn undo(state: &NodeState, journal: &Journal, pending: &spend_journal::Pending) -> Result<(), ActionError> {
    undo_fault()?;
    release_own_reservation(state, pending.charge_id())?;
    if journal.pending()?.is_some_and(|p| p.id == pending.id) {
        journal.clear()?;
    }
    Ok(())
}

/// A pay-once record that provably never reached the box (no `dispatched_at`,
/// see [`hold`]): left by a failed undo or a stop between the writes. Cleared,
/// with its book entry. Run only under the money lock and the journal lock, so
/// no attempt of this app is between its writes. Any other record is left alone.
pub(crate) fn clear_never_sent(state: &NodeState, journal: &Journal, pending: &spend_journal::Pending) -> Result<bool, ActionError> {
    if pending.approval_op.is_none() || pending.dispatched_at.is_some() || pending.accounting_msat.is_some() || pending.paid.is_some() {
        return Ok(false);
    }
    undo(state, journal, pending)?;
    Ok(true)
}

#[cfg(not(test))]
fn fault(_: u8) -> Result<(), ActionError> {
    Ok(())
}

#[cfg(not(test))]
fn stopped() -> bool {
    false
}

#[cfg(not(test))]
fn undo_fault() -> Result<(), ActionError> {
    Ok(())
}

/// Tests: make one write before the send fail, its undo fail too, or the app
/// stop right before it (no undo runs; the next start finds what is on disk).
#[cfg(test)]
pub(crate) mod faults {
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub(crate) enum Fault {
        Fail(u8),
        UndoFails(u8),
        Stop(u8),
    }
    thread_local! {
        pub(crate) static AT: std::cell::Cell<Option<Fault>> = const { std::cell::Cell::new(None) };
    }
}

#[cfg(test)]
fn fault(step: u8) -> Result<(), ActionError> {
    use faults::Fault::*;
    match faults::AT.with(|f| f.get()) {
        Some(Fail(at) | UndoFails(at) | Stop(at)) if at == step => Err(ActionError::node("test fault")),
        _ => Ok(()),
    }
}

#[cfg(test)]
fn undo_fault() -> Result<(), ActionError> {
    match faults::AT.with(|f| f.get()) {
        Some(faults::Fault::UndoFails(_)) => Err(ActionError::node("test fault")),
        _ => Ok(()),
    }
}

#[cfg(test)]
fn stopped() -> bool {
    matches!(faults::AT.with(|f| f.get()), Some(faults::Fault::Stop(_)))
}

/// An attempt ready to send: the money lock held, the attempt journaled.
pub(crate) struct Ready<'a> {
    _money: tokio::sync::MutexGuard<'a, ()>,
    journal: Journal,
    pending: spend_journal::Pending,
    path: String,
    op_id: String,
    signature: String,
    stated: Stated,
    /// `NodeState::spend_stops` at the press.
    stops: u64,
    /// The box and its connection at the press.
    bound: NodeBound,
}

/// Payments were stopped (Pause all, or the box refused this app's token), or
/// the box or its connection changed, after the press and before the send.
pub(crate) const STOPPED_BEFORE_SEND: &str = "Payments were stopped, or your box or its connection changed, before this payment left. Nothing was paid.";

fn stopped_before_send() -> ActionError {
    ActionError::new("not_dispatched", STOPPED_BEFORE_SEND)
}

/// Sends the signed approval, which pays, and reads what came of it. The only
/// place the approval leaves: from here on nothing is proven by a lost answer.
async fn send(state: &NodeState, key_id: &str, ready: Ready<'_>) -> Result<act::PaymentReceipt, ActionError> {
    let Ready { _money, journal, mut pending, path, op_id, signature, stated, stops, bound } = ready;
    // Asked right before the bytes leave, and again before a retry after a
    // new token: payments not paused, not stopped since the press, and the
    // same box over the same connection. Pause all does not wait for the
    // money lock, so only this check, at the send itself, binds it.
    let held_back = std::sync::atomic::AtomicBool::new(false);
    let open = || {
        let open = spend_stops(state) == stops && bound.holds(state) && budget_paused(state).is_ok_and(|paused| !paused);
        if !open { held_back.store(true, Ordering::SeqCst); }
        open
    };
    let sent = call_api_gated(
        state,
        None,
        reqwest::Method::POST,
        &format!("{path}/approve"),
        Some(serde_json::json!({"approver_key_id": key_id, "signature": signature})),
        Some(&open),
    )
    .await;
    // The sender itself found no box of ours to send to (`box_http`): nothing left this app.
    let no_box = sent.as_ref().is_err_and(|e| e.ends_with(NOT_PROVEN));
    if no_box || held_back.load(Ordering::SeqCst) {
        // Never sent: at most an earlier try the box refused for its token,
        // which it did not act on. Saved as never sent first, so the next
        // check on this box clears it if the undo below fails or cannot run.
        // The book entry is the press-time box's: taken back here only while
        // that box is still the one in use, else when it is again.
        pending.dispatched_at = None;
        let saved = journal.save(&pending).is_ok();
        let same_box = state.node_id.lock().unwrap().as_deref() == Some(pending.node_id.as_str());
        if saved && same_box {
            let _ = undo(state, &journal, &pending);
        }
        let why = refuse_if_paused(state).err().filter(|e| e.code == "budget_paused")
            .unwrap_or_else(|| if no_box { ActionError::new("not_dispatched", NOT_PROVEN) } else { stopped_before_send() });
        return Err(NotSent::from(why).into());
    }
    let sent = sent.ok().map(|(s, t)| (s.as_u16(), t));
    let mut used = false;
    // The box answered this approval with a refusal: its handler is done.
    let mut refused: Option<(u16, String)> = None;
    let answer = match sent {
        Some((s, text)) if (200..300).contains(&s) => serde_json::from_str::<Value>(&text).ok(),
        Some((s, text)) => {
            let value: Value = serde_json::from_str(&text).unwrap_or_default();
            let reason = value["reason"].as_str().unwrap_or_default();
            // Unreadable records are no proof by themselves: the box's record of the
            // approval is asked first (below).
            if (400..500).contains(&s) && reason != RECORDS_UNREADABLE && refusal_words(reason).is_some() {
                // Checked again at the signature, before it paid: nothing left.
                finish(state, &journal, &mut pending, Proven::Unpaid)?;
                return Err(refusal(s, &text));
            }
            // `approval_used`: it failed after the approval. Only the box's
            // record of it (below) proves nothing left; until then it is unknown.
            used = reason == "approval_used";
            // Only the box's own refusal: never a gateway's, and never one
            // that may have saved the approval as used (`maybe_saved`).
            let from_box = (400..500).contains(&s)
                || (s == 500 && reason == "not_saved")
                || (s == 503 && value["error"].is_string());
            if !used && from_box {
                refused = Some((s, text));
            }
            None
        }
        None => None,
    };
    // No readable answer: the box's own record of the approval.
    let (answer, read_status) = match answer {
        Some(a) => (Some(a), None),
        None => match read_record(state, &op_id).await {
            Some((s, view)) => (view, Some(s)),
            None => (None, None),
        },
    };
    // One reader for this answer and for every later check (`settle`), so
    // both always come to the same.
    let hash = stated.payment_hash.as_str();
    match answer.as_ref().map(|a| proven(a, &op_id, hash, stated.max_total_msat)) {
        // Final for the person, with no proof either way: counted at its most,
        // other payments free again, never offered as unpaid.
        Some(Proven::Unknown) => {
            finish(state, &journal, &mut pending, Proven::Unknown)?;
            return Err(unknown_final());
        }
        Some(Proven::Settled { msat, fee_known }) => {
            finish(state, &journal, &mut pending, Proven::Settled { msat, fee_known })?;
            return Ok(settled_receipt(&stated, msat, fee_known));
        }
        Some(Proven::Unpaid) => {
            finish(state, &journal, &mut pending, Proven::Unpaid)?;
            // A payment that failed; else an approval that ran out unused.
            if answer.as_ref().is_some_and(|a| a["result"].is_object()) {
                return Ok(failed_receipt(&stated));
            }
            return Err(not_taken(refused.as_ref(), answer.as_ref(), read_status, &op_id, hash)
                .unwrap_or_else(|| ActionError::new("pay_refused", RAN_OUT)));
        }
        Some(Proven::Open) | None => {}
    }
    // In flight: the journal keeps it until the box's record settles it.
    if let Some(from) = answer.as_ref().and_then(|a| in_flight(a, &op_id, hash)) {
        let mut r = failed_receipt(&stated);
        r.status = "inflight".into();
        r.unknown_from_ms = from;
        return Ok(r);
    }
    // Refused, and its record proves the approval was never used.
    if let Some(words) = not_taken(refused.as_ref(), answer.as_ref(), read_status, &op_id, hash) {
        finish(state, &journal, &mut pending, Proven::Unpaid)?;
        return Err(words);
    }
    // The approval's record cannot say (used, without its result; or not
    // found for this pairing): the wallet's own record of this hash. Only its
    // `settled` proves anything: that route names no time, so its `failed`
    // may be an earlier attempt's.
    if record_silent(answer.as_ref(), read_status) {
        if let Proven::Settled { msat, fee_known } = by_hash(state, hash, stated.max_total_msat).await {
            finish(state, &journal, &mut pending, Proven::Settled { msat, fee_known })?;
            return Ok(settled_receipt(&stated, msat, fee_known));
        }
    }
    Err(spend_journal::unknown(if used { USED } else { UNKNOWN }))
}

/// What the box's record of an approval proves about its one payment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Proven {
    /// Settled: what left the wallet, fee included (the most it could cost
    /// when the box does not say its fee).
    Settled { msat: u64, fee_known: bool },
    /// Proven that nothing left: failed, or an approval that ran out unused.
    Unpaid,
    /// Not known yet.
    Open,
    /// The box's final word is "unknown" (it stopped looking): no proof that
    /// nothing left. Counted at its most; frees other payments; never unpaid.
    Unknown,
}

pub(crate) const UNKNOWN_FINAL: &str = "Your box can't tell whether the payment went through. Ask the recipient before you pay again.";

/// The box's final "unknown": not proven unpaid, nothing held any more.
pub(crate) fn unknown_final() -> ActionError {
    ActionError::new("payment_unknown_final", UNKNOWN_FINAL)
}

/// The approval's record says nothing about the payment: used without a
/// result (this pairing may not read the wallet), or not found for this pairing
/// (paired again under a new id, or the box forgot an unused one).
pub(crate) fn record_silent(view: Option<&Value>, read_status: Option<u16>) -> bool {
    match view {
        Some(view) => view["result"].is_null() && view["status"] == "consumed",
        None => read_status == Some(404),
    }
}

/// `GET /payments/{hash}`: the wallet's own record of this payment. It proves
/// only a settled payment: an attempt is unpaid by its own answer, or by a
/// failure the box wrote since it began, and this route names no time.
async fn by_hash(state: &NodeState, hash: &str, max_msat: u64) -> Proven {
    match exchange(state, reqwest::Method::GET, &format!("/payments/{hash}"), None).await {
        Some((s, text)) if (200..300).contains(&s) => wallet_row(&serde_json::from_str(&text).unwrap_or_default(), hash, max_msat),
        _ => Proven::Open,
    }
}

/// One wallet row, for exactly this hash, sent, at most this cost.
pub(crate) fn wallet_row(row: &Value, hash: &str, max_msat: u64) -> Proven {
    let lower = |k: &str| row[k].as_str().map(str::to_ascii_lowercase);
    if !row["payment_hash"].as_str().is_some_and(|h| h.eq_ignore_ascii_case(hash)) || lower("direction").as_deref() != Some("outgoing") {
        return Proven::Open;
    }
    match lower("status").as_deref() {
        Some("settled") => match row["amount_msat"].as_u64() {
            Some(amount) => settled_cost(amount, row["fee_paid_msat"].as_u64(), max_msat),
            None => Proven::Open,
        },
        // `failed` or `expired` may be an earlier attempt's: never this one's proof.
        _ => Proven::Open,
    }
}

fn failed_receipt(stated: &Stated) -> act::PaymentReceipt {
    act::PaymentReceipt {
        fee_paid_msat: None,
        max_routing_fee_msat: stated.max_fee_msat,
        method: "invoice",
        amount_msat: stated.amount_msat,
        status: "failed".into(),
        paid_at_ms: now_ms(),
        pending_id: None,
        unknown_from_ms: None,
    }
}

fn settled_receipt(stated: &Stated, msat: u64, fee_known: bool) -> act::PaymentReceipt {
    let mut r = failed_receipt(stated);
    r.status = "settled".into();
    r.fee_paid_msat = fee_known.then(|| msat.saturating_sub(stated.amount_msat));
    r
}

/// `GET /pair/approval/{op}` with its status kept: `None` when no answer came.
async fn read_record(state: &NodeState, op_id: &str) -> Option<(u16, Option<Value>)> {
    let path = owner_approval::operation_path(op_id).ok()?;
    let (s, text) = exchange(state, reqwest::Method::GET, &path, None).await?;
    Some((s, if (200..300).contains(&s) { serde_json::from_str::<Value>(&text).ok() } else { None }))
}

const RAN_OUT: &str = "The approval ran out before your box took it. Nothing was paid. You can pay again.";
const TOO_MANY: &str = "Your box has taken too many approvals this hour. Nothing was paid. Try again later.";
const NOT_THIS_DEVICE: &str = "Your box no longer takes approvals from this device. Nothing was paid.";

/// The box refused the approval itself, and its record proves the approval
/// was never used: nothing could have left, and nobody else can use it.
/// `None` whenever that is not proven: no refusal came back (the approval
/// may still be on its way), it was used (`consumed`), or a result exists.
pub(crate) fn not_taken(
    refused: Option<&(u16, String)>,
    view: Option<&Value>,
    read_status: Option<u16>,
    op_id: &str,
    hash: &str,
) -> Option<ActionError> {
    let (status, body) = refused?;
    let gone = |s: u16| matches!(s, 401 | 403 | 404);
    let ran_out = match view {
        Some(view) => {
            if !view["result"].is_null() || !is_this(view, op_id, hash) {
                return None;
            }
            match view["status"].as_str() {
                Some("expired") => true,
                // Refused and still unused: it pays nothing unless signed and sent again.
                Some("pending") => false,
                _ => return None,
            }
        }
        // No record for this pairing, and the box refused the approval
        // before it looked any further (unknown, or this pairing removed).
        None if gone(*status) && read_status.is_some_and(gone) => *status == 404,
        None => return None,
    };
    let general = owner_approval::refusal(*status, body);
    if let Some(kept) = kept_refusal(&general) {
        return Some(kept);
    }
    let mut error = match *status {
        409 if serde_json::from_str::<Value>(body).is_ok_and(|v| v["reason"] == RECORDS_UNREADABLE) => ActionError::new("pay_refused", RECORDS_UNREADABLE_WORDS),
        _ if ran_out => ActionError::new("pay_refused", RAN_OUT),
        409 if general.code == "approval_expired" => ActionError::new("pay_refused", RAN_OUT),
        404 => ActionError::new("pay_refused", RAN_OUT),
        429 => ActionError::new("pay_refused", TOO_MANY),
        401 | 403 => ActionError::new("pay_refused", NOT_THIS_DEVICE),
        _ => ActionError::new("pay_refused", CANT_NOW),
    };
    error.reason = if error.message == RECORDS_UNREADABLE_WORDS {
        Some(RECORDS_UNREADABLE.to_owned())
    } else {
        general.reason.or_else(|| Some(general.code.to_owned()))
    };
    Some(error)
}

/// The box's record of this approval (`op_id`), read for exactly this hash
/// and at most this cost: the one reader, for the answer to the send and for
/// every later check. A missing record (a restart, or one pruned later)
/// proves nothing; neither does anything unclear.
///
/// - `failed` for this approval and hash: unpaid, whatever else it says.
/// - `settled`: only with its amount, the one the box stated for this
///   approval, and amount and fee together at most `max_msat`.
/// - `unknown`: the box's final word, never unpaid.
/// - No result, and the approval ran out: unpaid.
pub(crate) fn proven(view: &Value, op_id: &str, hash: &str, max_msat: u64) -> Proven {
    if !is_this(view, op_id, hash) {
        return Proven::Open;
    }
    let result = &view["result"];
    if result.is_object() {
        if result["payment_hash"].as_str() != Some(hash) {
            return Proven::Open;
        }
        return match result["status"].as_str() {
            Some("failed") => Proven::Unpaid,
            Some("unknown") => Proven::Unknown,
            Some("settled") => match (result["amount_msat"].as_u64(), view["payment"]["amount_msat"].as_u64()) {
                (Some(amount), Some(asked)) if amount == asked => settled_cost(amount, result["fee_paid_msat"].as_u64(), max_msat),
                _ => Proven::Open,
            },
            _ => Proven::Open,
        };
    }
    // Never approved, and now it never can be: its approval ran out unused.
    if view["status"] == "expired" {
        return Proven::Unpaid;
    }
    Proven::Open
}

/// The box's view of this very approval, for this very payment.
fn is_this(view: &Value, op_id: &str, hash: &str) -> bool {
    view["op_id"].as_str() == Some(op_id) && view["payment"]["payment_hash"].as_str() == Some(hash)
}

/// A settled payment's cost from what a record reports, at most `max_msat`:
/// amount and fee, or its most when the fee is not said. Above it, or a sum
/// that does not fit, proves nothing. The one rule for both records.
fn settled_cost(amount: u64, fee: Option<u64>, max_msat: u64) -> Proven {
    match fee.map(|f| amount.checked_add(f)) {
        Some(Some(paid)) if paid <= max_msat => Proven::Settled { msat: paid, fee_known: true },
        Some(_) => Proven::Open,
        None if amount <= max_msat => Proven::Settled { msat: max_msat, fee_known: false },
        None => Proven::Open,
    }
}

/// Still under way, for this approval and hash, at the amount the box stated:
/// from when it can end as unknown, if the box says. Proves nothing.
fn in_flight(view: &Value, op_id: &str, hash: &str) -> Option<Option<u64>> {
    let result = &view["result"];
    let same = is_this(view, op_id, hash)
        && result["status"] == "in_flight"
        && result["payment_hash"].as_str() == Some(hash)
        && result["amount_msat"].as_u64().is_some_and(|a| Some(a) == view["payment"]["amount_msat"].as_u64());
    same.then(|| unknown_from_ms(&result["unknown_from"]))
}

/// Book and journal follow what is proven: settled at its cost, released
/// when unpaid, kept (and fencing every other payment) while open.
pub(crate) fn finish(state: &NodeState, journal: &Journal, pending: &mut spend_journal::Pending, proven: Proven) -> Result<(), ActionError> {
    match proven {
        Proven::Open => Ok(()),
        Proven::Unpaid => {
            release_own_reservation(state, pending.charge_id())?;
            journal.clear()
        }
        // Counted as if it left at its most; the record is released for other payments.
        Proven::Unknown => finish(state, journal, pending, Proven::Settled { msat: pending.max_msat, fee_known: false }),
        Proven::Settled { msat, fee_known } => {
            pending.paid = Some(budget::Paid { msat, fee_unknown: !fee_known });
            pending.accounting_msat = Some(msat);
            journal.save(pending)?;
            close_charge(state, pending.charge_id(), Some(msat), pending.target.as_ref())?;
            journal.clear()
        }
    }
}

/// After a restart, or when the owner asks: settle an open attempt from the
/// box's record of its approval. It may never have reached the wallet, so the
/// payment list alone cannot prove it. `None`: not known yet; the caller
/// keeps the attempt open and never asks the payment list instead.
pub(crate) async fn settle(state: &NodeState, journal: &Journal, pending: &mut spend_journal::Pending) -> Result<Option<String>, ActionError> {
    let (Some(op_id), Some(spend_journal::Target::Payment { hash })) = (pending.approval_op.clone(), pending.target.clone()) else {
        return Ok(None);
    };
    let Some((status, view)) = read_record(state, &op_id).await else { return Ok(None) };
    let mut proven = view.as_ref().map_or(Proven::Open, |view| proven(view, &op_id, &hash, pending.max_msat));
    // The approval's record cannot say: the wallet's own record of this hash.
    // Only its `settled` counts: a `failed` there names no time.
    if proven == Proven::Open && record_silent(view.as_ref(), Some(status)) {
        proven = by_hash(state, &hash, pending.max_msat).await;
    }
    finish(state, journal, pending, proven)?;
    Ok(match proven {
        Proven::Settled { .. } => Some("Previous payment settled. Nothing was dispatched again.".into()),
        Proven::Unpaid => Some("Not paid: your box proves the previous payment did not go through. Nothing was dispatched again.".into()),
        Proven::Open => None,
        Proven::Unknown => return Err(unknown_final()),
    })
}

/// The paired client this request is made under. The box decides whether
/// this pairing may approve its own request (an app on its own machine); the
/// host only never mixes two pairings.
fn client(state: &NodeState) -> Result<String, ActionError> {
    match &*state.auth.lock().unwrap() {
        AuthMode::Paired(session) => Ok(session.client_id.clone()),
        _ => Err(ActionError::new("approval_forbidden", "This app is not paired with your box. Nothing was paid.")),
    }
}

/// The whole press: one review, one Touch ID, the box pays.
pub(crate) async fn pay(state: &NodeState, bolt11: &str, amount_msat: u64, max_msat: u64, who: &Who) -> Result<act::PaymentReceipt, ActionError> {
    let payment = Payment::decode(bolt11, amount_msat, max_msat).map_err(NotSent::from)?;
    let (client, (blob, key_id)) = before_asking(state)?;
    approve_and_pay_as(state, &client, &key_id, &payment, who, |message, reason| device_sign(blob, message, reason)).await
}

/// The host's own checks before the box is asked: before the send, so [`NotSent`].
pub(crate) fn before_asking(state: &NodeState) -> Result<(String, (DeviceSigningKey, String)), NotSent> {
    refuse_if_paused(state)?;
    // Any open record holds this payment back, and it never leaves: said as such.
    // Read from the snapshot, so a check holding the journal (by hand, or the
    // host's own) is never mistaken for one; `unsaved` decides again under the lock.
    let dir = app_files_dir(state).ok_or_else(|| spend_journal::unknown("The app data directory is not ready."))?;
    if spend_journal::read_pending(&dir.join("app-spend"))?.is_some_and(|p| !p.resumable) {
        return Err(ActionError::new("not_dispatched", spend_journal::HELD_BY_PAYMENT).into());
    }
    // A parked paid message holds payments too (`unsaved` decides again under the lock).
    let node_id = state.node_id.lock().unwrap().clone().unwrap_or_default();
    spend_journal::fence_for(&dir.join("app-spend"), &node_id, "/payments/pay", &serde_json::Value::Null)?;
    let client = client(state)?;
    Ok((client, owner_approval::registered_key(state)?))
}

// ---- the host asks by itself ------------------------------------------------
//
// While this Mac has an open spend record, nothing paid leaves it
// (`spend_journal::fenced`). So the host does not wait for a press on Check:
// for every record the box can safely be asked about ([`watched`]) it runs the
// same check (`do_spend_reconcile`, under the money lock, which reads the
// box's record and decides only on it) by itself. Soon after the send, then
// every half minute for ten minutes, then every five minutes; a message the
// box itself keeps resending every five minutes. At once at the start, when
// the box is ready again, when its identity comes back and after a wake. One
// ask at a time, never beside a send, never about a call's minute while a call
// may still be running, only for this box's own record. It reads; it never
// delivers again, stops retrying, sends, pays or approves.

/// Nudges for [`watch`].
#[derive(Default)]
pub(crate) struct Watch {
    nudge: tokio::sync::Notify,
    sent: std::sync::atomic::AtomicBool,
    /// The parked records asked about in this round, one per check.
    pub(crate) asked: std::sync::Mutex<Vec<String>>,
}

impl Watch {
    /// A send or payment just returned: ask soon, from the start of the pace.
    pub(crate) fn sent(&self) {
        self.sent.store(true, Ordering::SeqCst);
        self.nudge.notify_one();
    }
}

/// Nudges the watch when it goes out of scope: every way out of a money POST.
pub(crate) struct SentOnDrop<'a>(pub &'a Watch);

impl Drop for SentOnDrop<'_> {
    fn drop(&mut self) { self.0.sent(); }
}

/// How often [`watch`] asks and looks.
#[derive(Clone, Copy)]
pub(crate) struct Pace {
    /// The wait before ask number `step` (from 0) after a send.
    pub next: fn(usize) -> std::time::Duration,
    /// The wait between asks about a paid message the box keeps resending itself.
    pub slow: std::time::Duration,
    /// While a record is open: how often to look for the box being ready again, a wake or a send.
    pub look: std::time::Duration,
    /// With nothing open: how often to look anyway.
    pub idle: std::time::Duration,
    /// A send holds the money lock: how long to wait before trying again.
    pub busy: std::time::Duration,
    /// The wall clock ran ahead of this process by more than this: the Mac slept.
    pub wake: std::time::Duration,
}

impl Pace {
    pub(crate) const LIVE: Pace = Pace {
        next: next_ask,
        slow: std::time::Duration::from_secs(300),
        look: std::time::Duration::from_secs(2),
        idle: std::time::Duration::from_secs(60),
        busy: std::time::Duration::from_secs(1),
        wake: std::time::Duration::from_secs(30),
    };
}

/// 3, 5, 10 and 20 seconds after the send; then every 30 seconds for ten
/// minutes; then every five minutes.
pub(crate) fn next_ask(step: usize) -> std::time::Duration {
    const SOON: [u64; 4] = [3, 2, 5, 10];
    std::time::Duration::from_secs(match step {
        s if s < SOON.len() => SOON[s],
        s if s < SOON.len() + 20 => 30,
        _ => 300,
    })
}

/// What kind of open record the host asks about by itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Watched {
    /// A payment by one approval: its box record settles it.
    Payment,
    /// A message, call minute or delivery retry whose answer was lost: the box's operation says.
    Unknown,
    /// Paid and booked, not delivered yet, while the box resends it by itself: its operation says when it arrived.
    Undelivered,
}

/// The kind of `open`, if the host may ask about it by itself. Never a record
/// whose check would POST (a direct payment repeats its request), whose money
/// may have moved past what was approved (over budget, payment evidence), that
/// a person must end (an admission to resume, a cleanup to finish), or that
/// holds nothing back (resumable). `call`: it may be a call's minute.
pub(crate) fn watched(open: &spend_journal::Pending) -> Option<(Watched, bool)> {
    if open.approval_op.is_some() {
        return Some((Watched::Payment, false));
    }
    if open.over_budget || open.evidence_reservation_msat.is_some() || open.direct.is_some()
        || open.resumable || open.admission_resume || open.unpaid_release.is_some() {
        return None;
    }
    open.operation_id.as_ref()?;
    // Only a record that says what it was is a message; anything else may be a call.
    let call = open.operation_record.as_ref().is_none_or(|r| r.kind != "message");
    match &open.undelivered {
        Some(u) if u.in_flight => Some((Watched::Unknown, call)),
        Some(_) if open.accounting_msat.is_some() => Some((Watched::Undelivered, call)),
        Some(_) => None,
        None if open.accounting_msat.is_some() => None,
        None => Some((Watched::Unknown, call)),
    }
}

/// This box's own open record the host may ask about now: its id and kind.
/// Read from the journal's snapshot, never by opening it: that takes the
/// journal's lock, which a send must find free. A call's record waits while
/// any call of this box may still be running.
fn own_open(state: &NodeState) -> Option<(String, Watched)> {
    let node = state.node_id.lock().unwrap().clone()?;
    let dir = app_files_dir(state)?.join("app-spend");
    // The slot's record, else the oldest parked one (the one a check asks about).
    let open = match spend_journal::read_pending(&dir).ok()? {
        Some(open) => open,
        None => spend_journal::read_parked(&dir, Some(&node)).ok().filter(|p| !p.hold_all)?.records.into_iter().next()?,
    };
    if open.node_id != node { return None; }
    let (kind, call) = watched(&open)?;
    if call && state.call_consents.lock().unwrap().pinned_count(&node) > 0 { return None; }
    Some((open.id, kind))
}

/// Every open record of this box: the slot's and the parked ones.
fn own_ids(state: &NodeState) -> Vec<String> {
    let Some(node) = state.node_id.lock().unwrap().clone() else { return Vec::new() };
    let Some(dir) = app_files_dir(state).map(|d| d.join("app-spend")) else { return Vec::new() };
    let slot = spend_journal::read_pending(&dir).ok().flatten().filter(|p| p.node_id == node).map(|p| p.id);
    let parked = spend_journal::read_parked(&dir, Some(&node)).map(|p| p.records).unwrap_or_default();
    slot.into_iter().chain(parked.into_iter().filter(|p| p.node_id == node).map(|p| p.id)).collect()
}

/// Whether this round has parked records of this box it has not asked about yet.
fn round_open(state: &NodeState) -> bool {
    let Some(node) = state.node_id.lock().unwrap().clone() else { return false };
    let Some(dir) = app_files_dir(state).map(|d| d.join("app-spend")) else { return false };
    if spend_journal::read_pending(&dir).ok().flatten().is_some() { return false; }
    let asked = state.pay_watch.asked.lock().unwrap().clone();
    let Ok(parked) = spend_journal::read_parked(&dir, Some(&node)) else { return false };
    !asked.is_empty() && !parked.hold_all && parked.records.iter().any(|p| !asked.contains(&p.id))
}

/// How long [`watch`] rests before it looks again. A box that is not ready is
/// looked at once per `look`, also when an ask is long due: never without a rest.
fn rest(open: bool, ready: bool, until_due: Option<std::time::Duration>, pace: Pace) -> std::time::Duration {
    match (open, until_due) {
        (false, due) => due.map_or(pace.idle, |d| d.min(pace.idle)),
        (true, Some(due)) if ready => due.min(pace.look),
        (true, _) => pace.look,
    }
}

/// Runs until the app quits. `told` hears every check of its own that ended
/// the open record or changed its kind, with that record's id: what a press
/// on Check would have answered.
pub(crate) async fn watch(state: &NodeState, pace: Pace, mut told: impl FnMut(Result<String, ActionError>, &str, &str)) {
    use tokio::time::Instant;
    let mut step = 0usize;
    // At the app's start: at once.
    let mut due = Some(Instant::now());
    let mut seen_ready = false;
    let mut seen_node: Option<String> = None;
    let mut clock = (std::time::Instant::now(), std::time::SystemTime::now());
    let wait = |kind: Watched, step: usize| if kind == Watched::Undelivered { pace.slow } else { (pace.next)(step) };
    loop {
        if state.quitting.load(Ordering::SeqCst) {
            return;
        }
        let now = Instant::now();
        let woke = clock.1.elapsed().unwrap_or_default() > clock.0.elapsed() + pace.wake;
        clock = (std::time::Instant::now(), std::time::SystemTime::now());
        let ready = *state.ready.lock().unwrap();
        let node = state.node_id.lock().unwrap().clone();
        if woke || (ready && !seen_ready) || node != seen_node {
            due = Some(now);
        }
        (seen_ready, seen_node) = (ready, node);
        if state.pay_watch.sent.swap(false, Ordering::SeqCst) {
            step = 0;
            due = Some(now + (pace.next)(0));
        }
        let open = own_open(state);
        match (&open, due) {
            (None, _) => {
                step = 0;
                due = None;
            }
            (Some((_, kind)), None) => due = Some(now + wait(*kind, step)),
            _ => {}
        }
        if let (Some((id, kind)), Some(at)) = (&open, due) {
            if at <= now && ready {
                if state.money.try_lock().is_err() {
                    // A send is under way: never beside it.
                    due = Some(now + pace.busy);
                } else {
                    // The box whose record this is, taken before the check: a box switched meanwhile never hears of it.
                    let of_box = seen_node.clone().unwrap_or_default();
                    let before = own_ids(state);
                    // Read only, by construction: nothing it tries can send (`reading_only`).
                    let said = reading_only(do_spend_reconcile(state)).await;
                    // A check asks each parked record in turn: one it ended may not be the oldest.
                    let after = own_ids(state);
                    let gone: Vec<&String> = before.iter().filter(|b| *b != id && !after.contains(b)).collect();
                    // Named only when this check alone can have ended it.
                    let ended = (gone.len() == 1).then(|| gone[0].clone());
                    match own_open(state) {
                        Some((now_id, _)) if now_id == *id && !gone.is_empty() => {
                            // Only the box's delivery is named: a Stop or send that got in between is not.
                            if let (Some(ended), Ok(text)) = (&ended, &said) {
                                if text == DELIVERED_BY_BOX { told(said.clone(), ended, &of_box); }
                            }
                            // The rest are asked again at once: one request at a time.
                            due = Some(Instant::now());
                        }
                        Some((now_id, now_kind)) if now_id == *id => {
                            // Known now as paid, not delivered: the page hears what it is.
                            if now_kind != *kind { told(said, id, &of_box); }
                            step += 1;
                            // A round of parked records goes on at once, one per check; then the pace.
                            due = Some(Instant::now() + if round_open(state) { std::time::Duration::ZERO } else { wait(now_kind, step) });
                        }
                        _ => {
                            // A press on Check that came first has told the page already.
                            if !matches!(&said, Ok(text) if text == NO_PENDING_SPEND) {
                                told(said, id, &of_box);
                            }
                            step = 0;
                            // One ended: another still open is asked at once, not a whole wait later.
                            due = own_open(state).map(|_| Instant::now());
                        }
                    }
                }
                continue;
            }
        }
        // No identity yet (a cold start): look again soon, so a record found once it is
        // known is asked about at once, not after a whole idle rest.
        tokio::select! {
            _ = tokio::time::sleep(rest(open.is_some() || seen_node.is_none(), ready, due.map(|at| at.saturating_duration_since(now)), pace)) => {}
            _ = state.pay_watch.nudge.notified() => {}
        }
    }
}

#[cfg(test)]
#[path = "pay_once_tests.rs"]
mod tests;
