//! Approve today's amount on this Mac with Touch ID.
//!
//! On a box this app set up on this Mac, with this Mac as its only owner
//! device, the node accepts a daily amount signed by this Mac's owner device
//! key (`owner_present_spend_grant_v1`). The node keeps every bound: its own
//! terms, the 24-hour ceiling, the per-payment limit, the cooldown after a key
//! change, one live amount at a time.
//!
//! The renderer supplies nothing: it asks "may I offer this?" and "approve".
//! The host reads the node's terms, checks the node's message field by field,
//! builds the Touch ID text from those fields, signs the node's exact bytes and
//! posts the signature. A changed message is refused before any prompt.
use super::*;
use serde_json::Value;

pub const CAPABILITY: &str = "owner_present_spend_grant_v1";
const DOMAIN: &str = "bitsov-owner-present-grant-v1";
/// A self grant lasts the day, as the console writes it.
pub const WINDOW_SECS: i64 = 86_400;

/// What the app may show about approving here. Public numbers only.
#[derive(Serialize, Debug, Clone, PartialEq, Eq, Default)]
pub struct Offer {
    /// This Mac approves on this box (the node offers it and this Mac is its
    /// owner device). When false, today's path is unchanged.
    pub offered: bool,
    /// One Touch ID approval would be accepted now.
    pub available: bool,
    /// Why not, as a plain code the renderer words: `no_touch_id`,
    /// `over_ceiling`, `cooldown`, `second_device`, `running`, `off`.
    pub reason: Option<String>,
    /// What the approval would allow today, msat.
    pub budget_msat: u64,
    /// At most per payment, msat.
    pub per_call_max_msat: u64,
    /// Until when a recent device change blocks it, unix ms.
    pub cooldown_until_ms: Option<u64>,
}

#[derive(Deserialize, Debug)]
struct Status {
    available: bool,
    #[serde(default)]
    reason: Option<String>,
    ceiling_msat: u64,
    per_payment_max_msat: u64,
    available_msat: u64,
    #[serde(default)]
    cooldown_until: Option<i64>,
}

/// The node's request view, as checked before any prompt.
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
struct View {
    op_id: String,
    node: String,
    client_id: String,
    key_id: String,
    epoch: u64,
    budget_msat: u64,
    per_call_max_msat: u64,
    window_secs: i64,
    nonce: String,
    expires_at: i64,
    approval_message: String,
    status: String,
}

impl View {
    /// The bytes the node must have sent for exactly these fields.
    fn expected_message(&self) -> String {
        format!(
            "{DOMAIN}\nkind:spend_grant\nmessage_version:1\nnode:{}\nclient:{}\ndevice:{}\nepoch:{}\nop:{}\nbudget_msat:{}\nper_call_max_msat:{}\nwindow_secs:{}\nrecipient:-\nexpires_at:{}\nnonce:{}",
            self.node, self.client_id, self.key_id, self.epoch, self.op_id,
            self.budget_msat, self.per_call_max_msat, self.window_secs, self.expires_at, self.nonce
        )
    }
}

/// The terms this app asks for: the owner's chosen daily amount, if any, but
/// never above the rest of today's room the node reported; at most the
/// per-payment limit; for the day.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Terms {
    pub budget_msat: u64,
    pub per_call_max_msat: u64,
    pub window_secs: i64,
}

fn terms(status: &Status, requested_msat: Option<u64>) -> Option<Terms> {
    let budget = status.available_msat.min(status.ceiling_msat).min(requested_msat.unwrap_or(u64::MAX));
    let per_call = status.per_payment_max_msat.min(budget);
    (budget > 0 && per_call > 0).then_some(Terms { budget_msat: budget, per_call_max_msat: per_call, window_secs: WINDOW_SECS })
}

/// The node's refusal code as a plain renderer code.
fn plain_reason(code: &str) -> &'static str {
    match code {
        "approval_over_ceiling" => "over_ceiling",
        "approval_key_cooldown" => "cooldown",
        "approval_not_single_owner" => "second_device",
        "approval_self_grant_live" => "running",
        _ => "off",
    }
}

/// English host text for each plain code. The renderer has its own words in
/// both languages; this is the error message behind them.
fn refusal(reason: &str) -> ActionError {
    let message = match reason {
        "over_ceiling" => "This is above your limit for approving on this Mac. Approve it on the node’s computer.",
        "cooldown" => "You recently changed devices. Approve on the node’s computer until the waiting time ends.",
        "second_device" => "You now have two devices. Approve on the other one.",
        "running" => "Today’s amount is already approved. You can approve again when it ends.",
        "no_touch_id" => "This Mac has no Touch ID that BitSov can use, so it cannot approve here. Approve on the node’s computer.",
        "changed" => "The request changed after it was read. Nothing was signed.",
        _ => "Approving on this Mac is not available right now. Nothing was approved.",
    };
    let code = match reason {
        "changed" => "approval_changed",
        "over_ceiling" => "self_grant_over_ceiling",
        "cooldown" => "self_grant_cooldown",
        "second_device" => "self_grant_second_device",
        "running" => "self_grant_running",
        "no_touch_id" => "self_grant_no_touch_id",
        _ => "self_grant_unavailable",
    };
    let mut error = ActionError::new(code, message);
    error.reason = Some(reason.into());
    error
}

/// The app-run node on This Mac, with the owner setup on. Remote and external
/// nodes keep their own paths.
fn local_owner_node(state: &NodeState) -> bool {
    #[cfg(all(desktop, not(feature = "mobile")))]
    {
        state.owner.active.load(Ordering::SeqCst)
            && !state.remote_mode.load(Ordering::SeqCst)
            && state.external_node.lock().unwrap().is_none()
    }
    #[cfg(not(all(desktop, not(feature = "mobile"))))]
    {
        let _ = state;
        false
    }
}

/// This Mac can approve with Touch ID: set up with it, and it is usable now.
/// Tests never ask the system (`local_owner::touch_id_available`).
fn touch_id(state: &NodeState) -> bool {
    #[cfg(all(desktop, not(feature = "mobile")))]
    {
        !state.owner.no_touch_id.load(Ordering::SeqCst) && local_owner::touch_id_available(state)
    }
    #[cfg(not(all(desktop, not(feature = "mobile"))))]
    {
        let _ = state;
        false
    }
}

fn paired_client(state: &NodeState) -> Option<String> {
    match &*state.auth.lock().unwrap() {
        AuthMode::Paired(session) => Some(session.client_id.clone()),
        _ => None,
    }
}

/// The registered owner device key id of this Mac, from public metadata only.
fn registered_key_id(state: &NodeState) -> Option<String> {
    let store = device_store(state).ok()?;
    let record = device::load_record(&store)?;
    record.registered.then_some(record.key_id?)
}

async fn read_status(state: &NodeState) -> Result<Status, ActionError> {
    let (status, body) = call_api(state, reqwest::Method::GET, "/pair/self-grant", None).await.map_err(ActionError::node)?;
    if !status.is_success() {
        return Err(node_refusal(status.as_u16(), &body));
    }
    serde_json::from_str(&body).map_err(|_| ActionError::node("Your node returned an unreadable approval status."))
}

/// A node refusal as a plain code; the node body is never echoed.
fn node_refusal(status: u16, body: &str) -> ActionError {
    let value: Value = serde_json::from_str(body).unwrap_or_default();
    match value["reason"].as_str() {
        Some(reason) if device::NODE_OFF_REASONS.contains(&reason) => device::node_off_error(reason),
        Some("approval_signature") => ActionError::new("approval_forbidden", "Your node did not accept the Touch ID signature. Nothing was approved."),
        Some("approval_expired") => ActionError::new("approval_expired", "The request ran out before it was approved. Nothing was approved; try again."),
        Some(code) if code.starts_with("approval_") || code == "owner_present_unavailable" => refusal(plain_reason(code)),
        _ => ActionError::node(format!("Your node refused the approval ({status}).")),
    }
}

/// Whether, and what, this Mac can approve right now. Never prompts.
pub async fn offer(state: &NodeState) -> Result<Offer, ActionError> {
    if !local_owner_node(state) || paired_client(state).is_none() {
        return Ok(Offer::default());
    }
    if !touch_id(state) {
        // Today's console path stays; the renderer says why in plain words.
        return Ok(Offer { reason: Some("no_touch_id".into()), ..Offer::default() });
    }
    if registered_key_id(state).is_none() || !node_offers(state, CAPABILITY).await {
        return Ok(Offer::default());
    }
    let status = read_status(state).await?;
    let mut offer = Offer {
        offered: true,
        cooldown_until_ms: status.cooldown_until.map(|s| (s.max(0) as u64).saturating_mul(1000)),
        ..Offer::default()
    };
    match (status.available, terms(&status, None)) {
        (true, Some(t)) => {
            offer.available = true;
            offer.budget_msat = t.budget_msat;
            offer.per_call_max_msat = t.per_call_max_msat;
        }
        (true, None) => offer.reason = Some("over_ceiling".into()),
        (false, _) => {
            let code = status.reason.as_deref().unwrap_or("off");
            offer.reason = Some(plain_reason(code).into());
            // Off for a reason that is not about this owner: say nothing new.
            if offer.reason.as_deref() == Some("off") {
                offer.offered = false;
            }
        }
    }
    Ok(offer)
}

/// The Touch ID text, built only from the node's fields.
pub fn prompt(budget_msat: u64, per_call_max_msat: u64) -> String {
    format!(
        "approve paying up to {} today, at most {} per payment",
        bitsov_app::format::grouped_amount(budget_msat),
        bitsov_app::format::grouped_amount(per_call_max_msat)
    )
}

/// Every check before a prompt: the node's view is for this pairing and key,
/// carries exactly the asked terms, is pending, and its message is exactly the
/// bytes for those fields.
fn checked(view: &View, client: &str, key_id: &str, asked: &Terms) -> Result<String, ActionError> {
    if view.client_id != client
        || view.key_id != key_id
        || view.budget_msat != asked.budget_msat
        || view.per_call_max_msat != asked.per_call_max_msat
        || view.window_secs != asked.window_secs
        || view.status != "pending"
        || view.approval_message.as_bytes() != view.expected_message().as_bytes()
    {
        return Err(refusal("changed"));
    }
    Ok(prompt(view.budget_msat, view.per_call_max_msat))
}

fn decode_view(body: &str) -> Result<View, ActionError> {
    serde_json::from_str(body).map_err(|_| refusal("changed"))
}

fn op_path(op_id: &str) -> Result<String, ActionError> {
    // A node-issued UUID only; never a route the node did not name.
    if op_id.len() != 36 || !op_id.bytes().enumerate().all(|(i, b)| if matches!(i, 8 | 13 | 18 | 23) { b == b'-' } else { b.is_ascii_hexdigit() }) {
        return Err(refusal("changed"));
    }
    Ok(format!("/pair/self-grant/{op_id}"))
}

/// Production entry: sign with this Mac's owner device key (Touch ID). The
/// renderer may name a smaller daily amount; the node's room bounds it and the
/// prompt shows only what the node stored.
pub async fn approve(state: &NodeState, requested_msat: Option<u64>) -> Result<act::SpendView, ActionError> {
    if !local_owner_node(state) {
        return Err(refusal("off"));
    }
    if !touch_id(state) {
        return Err(refusal("no_touch_id"));
    }
    let store = device_store(state)?;
    let Some((blob, record)) = local_key(state, &store)?.filter(|(_, r)| r.registered) else {
        return Err(refusal("off"));
    };
    let key_id = record.key_id.clone().ok_or_else(|| refusal("off"))?;
    approve_with(state, &key_id, requested_msat, |message, reason| async move {
        match device_sign(blob, message, reason).await {
            Ok(signature) => Ok(signature),
            Err(e) => {
                forget_invalid_signing_key(&store, &e);
                Err(e)
            }
        }
    })
    .await
}

/// The whole approval with an injected signer: tests pass a software key and
/// never reach the Keychain or a biometric prompt.
pub(crate) async fn approve_with<F, Fut>(state: &NodeState, key_id: &str, requested_msat: Option<u64>, sign: F) -> Result<act::SpendView, ActionError>
where
    F: FnOnce(String, String) -> Fut,
    Fut: std::future::Future<Output = Result<String, ActionError>>,
{
    if budget_paused(state)? {
        return Err(ActionError::new("budget_paused", "Payments are paused. Resume them first."));
    }
    // Taken before the prompt: a Lock or Pause while the owner is at the
    // dialog, or while the node answers, opens nothing.
    let fence = approval_fence(state);
    let client = paired_client(state).ok_or_else(|| refusal("off"))?;
    let binding = device_binding(state).await?;
    if let Some(reason) = binding.device_approvals.as_deref().filter(|r| *r != "enabled") {
        return Err(device::node_off_error(reason));
    }
    if binding.client_id != client || !binding.device_keys.iter().any(|k| k.key_id == key_id) {
        return Err(refusal("off"));
    }
    let status = read_status(state).await?;
    if !status.available {
        return Err(refusal(plain_reason(status.reason.as_deref().unwrap_or("off"))));
    }
    let asked = terms(&status, requested_msat).ok_or_else(|| refusal("over_ceiling"))?;
    let (code, body) = call_api(state, reqwest::Method::POST, "/pair/self-grant-request", Some(serde_json::to_value(asked).unwrap())).await.map_err(ActionError::node)?;
    if !code.is_success() {
        return Err(node_refusal(code.as_u16(), &body));
    }
    let view = decode_view(&body)?;
    let reason = checked(&view, &client, key_id, &asked)?;
    // Re-read the stored request right before the prompt: any change, no prompt.
    let path = op_path(&view.op_id)?;
    let (code, body) = call_api(state, reqwest::Method::GET, &path, None).await.map_err(ActionError::node)?;
    if !code.is_success() {
        return Err(node_refusal(code.as_u16(), &body));
    }
    let fresh = decode_view(&body)?;
    if fresh.approval_message.as_bytes() != view.approval_message.as_bytes() {
        return Err(refusal("changed"));
    }
    checked(&fresh, &client, key_id, &asked)?;
    let signature = sign(view.approval_message.clone(), reason).await?;
    // The pairing may have been refreshed during the prompt: never submit
    // under a different one. The node binds client, epoch and key too.
    if paired_client(state).as_deref() != Some(client.as_str()) {
        return Err(refusal("changed"));
    }
    let (code, body) = call_api(
        state,
        reqwest::Method::POST,
        &format!("{path}/approve"),
        Some(serde_json::json!({"approver_key_id": key_id, "signature": signature})),
    )
    .await
    .map_err(ActionError::node)?;
    if !code.is_success() {
        // Never log the signature or the response body.
        eprintln!("path=/pair/self-grant/approve status={}", code.as_u16());
        return Err(node_refusal(code.as_u16(), &body));
    }
    // The grant reaches a token only on re-issue. Open over exactly this grant.
    refresh_paired(state).await.map_err(ActionError::node)?;
    let has_spend = matches!(&*state.auth.lock().unwrap(), AuthMode::Paired(s) if s.scopes.iter().any(|x| x == "spend"));
    let grant = read_grant(state).await?.filter(|g| {
        g.live(now_ms()) && !g.recipients_only && g.op_id == view.op_id && g.budget_msat == asked.budget_msat
    });
    let (true, Some(grant)) = (has_spend, grant) else {
        return Err(ActionError::new(
            "grant_unknown",
            "Your node accepted the approval, but the approved amount could not be confirmed. Nothing was opened; try again.",
        ));
    };
    open_window_and_budget(state, fence, &grant)?;
    save_spend_pending(state);
    Ok(state.spend.lock().unwrap().view(now_ms()))
}

#[cfg(test)]
#[path = "self_grant_tests.rs"]
mod tests;
