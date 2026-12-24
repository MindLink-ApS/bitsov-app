//! Weekly budget, approved once by an owner device (node capability
//! `owner_device_approval_weekly_budget_v1`, a `weekly_budget` kind of owner
//! approval v1).
//!
//! Three host steps, all over the paired API:
//! - the shared check of a node `weekly_budget` view: every field is read
//!   strictly and its `approval_message` must be exactly the bytes the node
//!   builds for those fields, before any prompt (`checked_view`);
//! - self approval (`owner_device_approval_weekly_budget_self_v1`): on a box
//!   with one owner device, that device approves its own request. The host
//!   re-reads the request right before the prompt, builds the Touch ID text
//!   from the node's fields, signs the node's exact bytes and posts them;
//! - opening spending under an approved budget: the pending console request is
//!   withdrawn and one window is asked for inside the budget, which the node
//!   opens by itself (`open`).
//!
//! The renderer never signs and never shapes the signed bytes.
use super::*;
use serde_json::Value;

pub const CAPABILITY: &str = "owner_device_approval_weekly_budget_v1";
pub const SELF_CAPABILITY: &str = "owner_device_approval_weekly_budget_self_v1";

/// The node's normalized terms: it writes every default before the request
/// is shown, so each one is present in a view the host accepts.
#[derive(Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Terms {
    pub weekly_msat: u64,
    pub daily_msat: u64,
    pub per_call_max_msat: u64,
    pub days: u32,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(tag = "kind", content = "terms", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    WeeklyBudget(Terms),
}

/// A node `weekly_budget` ApprovalView, read strictly.
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub(crate) struct View {
    pub op_id: String,
    pub node: String,
    pub client_id: String,
    pub client_pubkey: String,
    pub epoch: u64,
    pub grant_op: Option<String>,
    request: Request,
    pub nonce: String,
    pub expires_at: i64,
    #[serde(default)]
    pub self_approval: bool,
    pub approval_message: String,
    pub status: String,
    /// The node's words for the approver; read only so the view is strict.
    #[serde(default, rename = "owner_action")]
    _owner_action: Option<String>,
}

impl View {
    pub(crate) fn terms(&self) -> &Terms {
        let Request::WeeklyBudget(terms) = &self.request;
        terms
    }

    /// The bytes the node signs for exactly these fields (owner approval v1,
    /// `weekly_budget`): the base lines, then `daily_msat`, then
    /// `self_approval:true` on a self approval.
    pub(crate) fn expected_message(&self) -> String {
        let t = self.terms();
        format!(
            "bitsov-owner-approval-v1\nnode:{}\nkind:weekly_budget\nclient:{}\nclient_pubkey:{}\nepoch:{}\ngrant_op:{}\nrecipient:-\nmax_total_msat:{}\nbudget_msat:{}\nper_call_max_msat:{}\nwindow_secs:{}\nop_id:{}\nnonce:{}\nexpires_at:{}\ndaily_msat:{}{}",
            self.node,
            self.client_id,
            self.client_pubkey,
            self.epoch,
            self.grant_op.as_deref().unwrap_or("-"),
            t.weekly_msat,
            t.weekly_msat,
            t.per_call_max_msat,
            i64::from(t.days) * 86_400,
            self.op_id,
            self.nonce,
            self.expires_at,
            t.daily_msat,
            if self.self_approval { "\nself_approval:true" } else { "" },
        )
    }
}

fn changed() -> ActionError {
    ActionError::new(
        "approval_changed",
        "The request changed after it was shown. Nothing was signed.",
    )
}

/// The owner cancelled (or locked, paused or replaced) the spend request the
/// card was shown for while the host was still checking or signing.
pub(crate) fn withdrawn() -> ActionError {
    ActionError::new(
        "approval_changed",
        "The request was cancelled before it was approved. Nothing was approved.",
    )
}

/// What a self approval stands on: the owner's cancellation fence and the
/// spend request the weekly card waits on. Cancel, Lock, Pause all, or a
/// request asked in its place each change it.
fn shown_for(state: &NodeState) -> ((u64, u64), Option<String>) {
    let gate = state.spend.lock().unwrap();
    let autopay = state.autopay.lock().unwrap().generation();
    ((gate.generation(), autopay), gate.pending().map(|p| p.op_id.clone()))
}

/// Read a node view as a weekly budget whose message is exactly its fields.
/// Anything else is refused as changed: nothing is shown or signed from it.
pub(crate) fn checked_view(value: &Value) -> Result<View, ActionError> {
    let view: View = serde_json::from_value(value.clone()).map_err(|_| changed())?;
    let t = view.terms();
    if t.days == 0
        || t.weekly_msat == 0
        || t.daily_msat == 0
        || t.per_call_max_msat == 0
        || view.client_id.is_empty()
        || view.approval_message.as_bytes() != view.expected_message().as_bytes()
    {
        return Err(changed());
    }
    Ok(view)
}

/// The terms as lines, mirrored in ownerApproval.ts `termLines`.
pub(crate) fn lines(t: &Terms) -> Vec<String> {
    let sats = bitsov_app::format::grouped_amount;
    vec![
        "Let this app spend from a weekly budget".into(),
        format!("Each day: up to {}", sats(t.daily_msat)),
        format!("In all: up to {}", sats(t.weekly_msat)),
        format!("Each payment: up to {}", sats(t.per_call_max_msat)),
        // The node caps every non-call payment at 6 sats, whatever is signed.
        format!(
            "Messages: up to {} each",
            sats(t.per_call_max_msat.min(grant::MESSAGING_PER_CALL_MAX_MSAT))
        ),
        format!("For: {} {}", t.days, if t.days == 1 { "day" } else { "days" }),
    ]
}

/// The Touch ID text for a self approval, built only from the node's fields.
pub(crate) fn self_prompt(view: &View) -> String {
    format!("{} · On this Mac, the box’s only owner device", lines(view.terms()).join(" · "))
}

/// What this app asks for (ownerApproval.ts `WEEKLY_BUDGET_TERMS_STANDARD`),
/// the numbers its card states. A self approval signs nothing else. A payment
/// is at most 1,000 sats: the box holds a whole call as one, and an hour at 10
/// a minute with routing is 906 and the offer. That is also what a box lets go
/// in ten minutes.
pub(crate) const STANDARD: Terms = Terms {
    weekly_msat: 17_500_000,
    daily_msat: 2_500_000,
    per_call_max_msat: 1_000_000,
    days: 7,
};

/// What the node signs in a weekly budget today, compiled in so a test holds
/// every card to it: a daily cap of at most 2,500 sats, a per-payment cap of
/// at most the daily cap, at most seven days, and a week of at most the daily
/// cap times the days. Anything above is refused, not shrunk.
pub(crate) const NODE_WEEKLY_MAX_DAILY_MSAT: u64 = 2_500_000;
pub(crate) const NODE_WEEKLY_MAX_DAYS: u32 = 7;

/// With VITE_BETA_SPEND_LIMITS: the owner's beta figures (6,000 sats a
/// payment, 12,500 a day, 25,000 in a week). The card asks for these as far
/// as the box allows (`asked`), never more.
pub(crate) const BETA_FIGURES: Terms = Terms {
    weekly_msat: crate::budget::BETA_WEEK_MSAT,
    daily_msat: crate::budget::BETA_DAY_MSAT,
    per_call_max_msat: crate::budget::BETA_PER_PAYMENT_MSAT,
    days: NODE_WEEKLY_MAX_DAYS,
};

const fn least(a: u64, b: u64) -> u64 {
    if a < b { a } else { b }
}

/// What the card asks for on a box with these bounds (`spend_bounds_v1`, or
/// the defaults): this build's figures, each at most what the box allows, a
/// daily cap within the box's, a per-payment cap within the daily cap, and a
/// week within the daily cap times the days. Mirrored in ownerApproval.ts
/// `weeklyBudgetTerms`.
pub(crate) const fn asked(beta: bool, bounds: grant::SpendBounds) -> Terms {
    let want = if beta { BETA_FIGURES } else { STANDARD };
    let daily = least(want.daily_msat, bounds.daily_max_msat);
    Terms {
        weekly_msat: least(least(want.weekly_msat, bounds.weekly_max_msat), daily * want.days as u64),
        daily_msat: daily,
        per_call_max_msat: least(least(want.per_call_max_msat, bounds.per_payment_max_msat), daily),
        days: want.days,
    }
}

/// The beta card on a box that reports no bounds (ownerApproval.ts
/// `WEEKLY_BUDGET_TERMS_BETA`): the defaults' own ceiling.
pub(crate) const BETA: Terms = asked(true, grant::SpendBounds::DEFAULT);

/// What this build's card asks for on a box that reports no bounds. A budget
/// already approved keeps its own numbers: a new card is a new approval.
pub(crate) const ASKED: Terms = asked(crate::budget::beta_spend_limits(), grant::SpendBounds::DEFAULT);

/// The box did not answer the read of its terms for this press: nothing was signed.
pub(crate) fn box_quiet() -> ActionError {
    ActionError::new("box_quiet", "Your box is not answering right now. Nothing was approved; try again once it answers.")
}

/// Every check before a self-approval prompt: the node's view is this
/// pairing's own self-approval request, pending, for exactly the terms this
/// app asked for, its bytes exactly its fields and exactly what the owner was
/// shown.
fn checked_self(value: &Value, client: &str, displayed: &str, asked: &Terms) -> Result<View, ActionError> {
    let view = checked_view(value)?;
    if !view.self_approval
        || view.client_id != client
        || view.status != "pending"
        || view.terms() != asked
        || view.approval_message.as_bytes() != displayed.as_bytes()
    {
        return Err(changed());
    }
    Ok(view)
}

/// A self approval needs this Mac's key to be the box's only owner device,
/// device approvals on and no key-change pause. Read before any prompt.
#[derive(Deserialize)]
struct DeviceKeys {
    device_approvals: String,
    owner_device_count: u64,
    device_keys: Vec<KeyRow>,
    #[serde(default)]
    owner_key_cooldown_until: Option<i64>,
}
#[derive(Deserialize)]
struct KeyRow {
    key_id: String,
}

fn not_single() -> ActionError {
    ActionError::new(
        "approval_forbidden",
        "This Mac is not the box’s only owner device, so it cannot approve its own weekly budget.",
    )
}

pub(crate) async fn check_single_owner(state: &NodeState, key_id: &str, now_s: i64) -> Result<(), ActionError> {
    check_single_owner_or(state, key_id, now_s, not_single).await
}

/// [`check_single_owner`], with the caller's own words for "not the only owner device".
pub(crate) async fn check_single_owner_or(state: &NodeState, key_id: &str, now_s: i64, not_single: fn() -> ActionError) -> Result<(), ActionError> {
    let keys: DeviceKeys = serde_json::from_value(owner_approval::device_keys(state).await?)
        .map_err(|_| ActionError::node("Your node returned an unreadable device list."))?;
    if keys.device_approvals != "enabled" {
        return Err(device::node_off_error(&keys.device_approvals));
    }
    if keys.owner_key_cooldown_until.is_some_and(|until| until > now_s) {
        return Err(cooldown());
    }
    if keys.owner_device_count != 1 || keys.device_keys.len() != 1 || keys.device_keys[0].key_id != key_id {
        return Err(not_single());
    }
    Ok(())
}

/// The renderer reads the end of the pause from `/pair/device-keys`; the
/// error says only that it runs.
pub(crate) fn cooldown() -> ActionError {
    let mut error = ActionError::new(
        "approval_key_cooldown",
        "Approvals from your devices are paused after a device change. Nothing was approved.",
    );
    error.reason = Some(owner_approval::KEY_COOLDOWN.into());
    error
}

/// Production entry: sign with this Mac's owner device key (Touch ID).
pub async fn self_approve(state: &NodeState, op_id: &str, displayed: &str) -> Result<Value, ActionError> {
    let _connection = state.remote_recovery.lock().await;
    let _device = state.add_device.lock().await;
    let client = owner_approval::self_client(state).await?;
    let (blob, key_id) = owner_approval::registered_key(state)?;
    self_approve_with(state, &client, &key_id, op_id, displayed, |message, reason| {
        device_sign(blob, message, reason)
    })
    .await
}

/// The whole self approval with an injected signer: tests pass a software
/// key and never reach the Keychain or a biometric prompt.
pub(crate) async fn self_approve_with<F, Fut>(
    state: &NodeState,
    client: &str,
    key_id: &str,
    op_id: &str,
    displayed: &str,
    sign: F,
) -> Result<Value, ActionError>
where
    F: FnOnce(String, String) -> Fut,
    Fut: std::future::Future<Output = Result<String, ActionError>>,
{
    // Taken before any await: a Cancel while the host reads capabilities,
    // device keys or the request ends it before the prompt or the post.
    let card = shown_for(state);
    let live = || if shown_for(state) == card { Ok(()) } else { Err(withdrawn()) };
    let path = owner_approval::operation_path(op_id)?;
    // Only a node that says it takes a self approval is ever asked for one.
    let caps = get_json::<Value>(state, "/status").await;
    live()?;
    let offers = |c: &str| caps.as_ref().is_ok_and(|v| v["api_capabilities"].as_array().is_some_and(|a| a.iter().any(|x| x.as_str() == Some(c))));
    if !offers(SELF_CAPABILITY) {
        return Err(not_single());
    }
    let reports_bounds = offers(grant::SPEND_BOUNDS_CAPABILITY);
    let single = check_single_owner(state, key_id, (now_ms() / 1000) as i64).await;
    live()?;
    single?;
    // The terms this press signs are read from the box for this very press. A failed read is
    // no ground for an approval: an old report could lock in lower limits for the week.
    let read = read_box_grant_terms(state, reports_bounds).await;
    live()?;
    keep_box_terms(state, read);
    let BoxTermsRead::Read { bounds, .. } = read else { return Err(box_quiet()) };
    let bounds = bounds.unwrap_or(grant::SpendBounds::DEFAULT);
    let bounds = if state.mainnet_only { crate::mainnet_limits::narrow_bounds(bounds) } else { bounds };
    let asked = asked(crate::budget::beta_spend_limits(), bounds);
    // The requester's own read, then again right before the prompt: any
    // change in between, and nothing is shown or signed.
    let first = owner_approval::status(state, op_id).await;
    live()?;
    let first = first?;
    let view = checked_self(&first, client, displayed, &asked)?;
    if view.op_id != op_id {
        return Err(changed());
    }
    let fresh = owner_approval::status(state, op_id).await;
    live()?;
    let fresh = fresh?;
    let again = checked_self(&fresh, client, displayed, &asked)?;
    if again.approval_message.as_bytes() != view.approval_message.as_bytes() || again.op_id != op_id {
        return Err(changed());
    }
    live()?;
    let signature = sign(view.approval_message.clone(), self_prompt(&view)).await?;
    // The pairing may have been refreshed during the prompt: never submit
    // under a different one. The node binds client, epoch and key too.
    let now_client = match &*state.auth.lock().unwrap() {
        AuthMode::Paired(session) => Some(session.client_id.clone()),
        _ => None,
    };
    if now_client.as_deref() != Some(client) {
        return Err(changed());
    }
    // The box closes an open window with the budget it came from; the next one is asked for with
    // what this one has left (`post_elevation_request`). Read last: a message may have gone meanwhile.
    let open = if state.node_grant.lock().unwrap().is_some() { read_grant(state).await.ok().flatten() } else { None };
    // A Cancel during the prompt: the signature is dropped, never posted.
    live()?;
    let result = owner_approval::post_approve(state, &path, key_id, &signature).await?;
    *state.renewed_window.lock().unwrap() = open;
    Ok(result)
}

// ---- opening spending under an approved budget ------------------------------

/// `GET /pair/grant` → `allowance`: what the node opens windows from by itself.
pub(crate) async fn read_allowance(state: &NodeState) -> Result<Option<grant::Allowance>, ActionError> {
    let (status, body) = call_api(state, reqwest::Method::GET, "/pair/grant", None)
        .await
        .map_err(|_| grant::unreadable())?;
    if !status.is_success() {
        return Err(grant::unreadable());
    }
    grant::parse_allowance(&body)
}

/// A live weekly budget's total, or `None` without one (no allowance, a
/// console allowance, or one that has run out of days).
pub(crate) fn weekly_total(allowance: Option<&grant::Allowance>, now_s: i64) -> Option<u64> {
    allowance.filter(|a| a.weekly_live(now_s)).and_then(|a| a.weekly_msat)
}

/// Read only: this pairing's live weekly total, for Help. Writes nothing.
pub async fn weekly_figure(state: &NodeState) -> Result<Option<u64>, ActionError> {
    let allowance = read_allowance(state).await?;
    Ok(weekly_total(allowance.as_ref(), (now_ms() / 1000) as i64))
}

/// The elevation proposal for `amount_msat`, shaped to fit this pairing's
/// live weekly budget so the node opens it without the owner. `Ok(None)` (the
/// ordinary owner path) when the node has no such budget for this pairing, or
/// it cannot take this for another reason. `Err` when the budget's rolling day
/// or week is used ([`grant::weekly_short`]): no owner request is made then.
/// `unspent`: what is left of the live window this one replaces. The node
/// counts that window whole while it is open, and gives this back when it goes.
pub(crate) async fn proposal(state: &NodeState, amount_msat: u64, minimum: Option<u64>, hold: Option<u64>, unspent: u64) -> Result<Option<Value>, ActionError> {
    if !node_offers(state, CAPABILITY).await {
        return Ok(None);
    }
    let Some(mut allowance) = read_allowance(state).await.ok().flatten() else { return Ok(None) };
    allowance.remaining_msat = allowance.remaining_msat.saturating_add(unspent).min(allowance.daily_msat);
    allowance.weekly_remaining_msat = allowance.weekly_remaining_msat.map(|left| left.saturating_add(unspent));
    let now_s = (now_ms() / 1000) as i64;
    if let Some(short) = grant::weekly_short(amount_msat, minimum, hold, &allowance, now_s) {
        return Err(grant::weekly_short_error(short, &allowance));
    }
    Ok(grant::proposal_within(amount_msat, minimum, hold, &allowance, now_s))
}

/// After a weekly budget was approved: withdraw the console request this
/// pairing waits on and ask again inside the budget. The node opens the
/// window by itself; the next poll arms it, as for any granted request.
pub async fn open(state: &NodeState) -> Result<act::SpendView, ActionError> {
    // Taken before any await, with what this call acts on: a Lock, Pause or
    // Cancel while the budget is read or the console request is withdrawn
    // ends it with nothing asked for or opened.
    let fence = approval_fence(state);
    let pending = state.spend.lock().unwrap().pending().cloned();
    let allowance = read_allowance(state).await?;
    if approval_fence(state) != fence {
        return Err(fence_broken());
    }
    if !allowance.is_some_and(|a| a.weekly_live((now_ms() / 1000) as i64)) {
        return Err(ActionError::new(
            "weekly_budget_unknown",
            "Your node has no weekly budget for this app yet. Nothing was opened.",
        ));
    }
    // Only the request withdrawn here hands on what it had to cover. Read
    // as it is cleared: a call or budget folded into it while the budget
    // was read or the request withdrawn is carried over too.
    let (mut budget_want, mut need, mut hold, mut contact) = (None, None, None, None);
    if let Some(p) = &pending {
        withdraw_at_node(state, &act::elevation_status_path(&p.op_id)?).await?;
        // Checked and cleared under the lock, with no await until the new
        // request takes its own fence: nothing else may slip in between.
        let mut gate = state.spend.lock().unwrap();
        let autopay = state.autopay.lock().unwrap().generation();
        if (gate.generation(), autopay) != fence || gate.pending() != Some(p) {
            return Err(fence_broken());
        }
        let wants = state.wants.lock().unwrap().clone();
        (budget_want, need, hold, contact) = (wants.budget, wants.need, wants.hold, wants.contact);
        gate.clear_pending();
        // A window already open while the budget waited: a pairing without
        // `spend` cannot open one itself, so asking again would only put a new
        // approval prompt next to the answer that the budget was not added.
        let spend = matches!(&*state.auth.lock().unwrap(), AuthMode::Paired(s) if s.scopes.iter().any(|x| x == "spend"));
        if budget_want.is_some() && !spend && gate.view(now_ms()).state == act::SpendState::Open {
            *state.wants.lock().unwrap() = Wants::default();
            // Saved under the same lock as the clear: a restart never brings
            // the withdrawn request back. If that cannot be saved, fail
            // closed: the window is locked too, and nothing can be paid.
            if let Err(e) = save_withdrawn_gone(state) {
                // Both approvals: a budget armed before this call stops too,
                // so "nothing can be paid" holds. Spend lock, then autopay,
                // as everywhere else.
                stop_spending(state);
                state.autopay.lock().unwrap().lock();
                gate.lock();
                return Err(e);
            }
            return Err(budget_not_armed());
        }
    }
    // The new request carries the window, and the call minimum or explicit
    // budget the withdrawn one asked for; a budget approval it was waiting
    // for goes with it, but only on that very request.
    let (asked, opened) = match need {
        Some(need) => ask_covering(state, need, hold, contact).await?,
        None => {
            let advance = spend_advance_for(state, Some(Want::Window)).await?;
            (advance.view, advance.opened)
        }
    };
    if asked.state == act::SpendState::Open {
        // Opened at once over a live grant: no request is left to carry the
        // budget approval, so it is armed now, under that grant's terms, and
        // only if nothing changed since this very open: a Lock or Cancel in
        // between (the owner's stop) arms nothing.
        if let Some(ceiling) = budget_want {
            #[cfg(test)]
            if let Some(step) = BETWEEN_OPEN_AND_ARM.with(|h| h.borrow_mut().take()) { step(state) }
            arm_budget_after_open(state, opened.as_ref(), ceiling)?;
        }
        return Ok(asked);
    }
    {
        let gate = state.spend.lock().unwrap();
        let ours = asked.request_id.as_deref();
        if ours.is_none() || gate.pending().map(|p| p.op_id.as_str()) != ours {
            return Err(fence_broken());
        }
        if let Some(ceiling) = budget_want {
            state.wants.lock().unwrap().budget.get_or_insert(ceiling);
        }
    }
    // Name the replacement request, so a message that waited on the
    // withdrawn one continues with exactly this one and nothing else.
    let view = spend_advance(state, false).await?;
    Ok(act::SpendView { request_id: asked.request_id, ..view })
}

/// Ask again for a window that covers `need`: what the withdrawn request had
/// to cover. A live grant this pairing already holds serves only when it
/// covers that; a smaller one is never reused. Otherwise a new request carries
/// the amount, inside the weekly budget when it fits there.
/// Save that no request is pending any more (the caller holds the spend lock).
fn save_withdrawn_gone(state: &NodeState) -> Result<(), ActionError> {
    let Some(path) = approvals_file(state) else { return Ok(()) };
    device::save_pending(&path, None).map_err(|e| {
        eprintln!("[spend] could not save the withdrawn approval: {e}");
        ActionError::new(
            "spend_not_saved",
            "Payments were locked: this app could not save that the request was withdrawn. Nothing was paid. Free up space on this device, then approve again.",
        )
    })
}

/// Also the window it opened at once, if it did.
async fn ask_covering(state: &NodeState, need: u64, hold: Option<u64>, contact: Option<(String, u64)>) -> Result<(act::SpendView, Option<Opened>), ActionError> {
    refuse_if_paused(state)?;
    let fence = approval_fence(state);
    let spend = matches!(&*state.auth.lock().unwrap(), AuthMode::Paired(s) if s.scopes.iter().any(|x| x == "spend"));
    if spend {
        let current = read_grant(state).await?;
        if approval_fence(state) != fence {
            return Err(fence_broken());
        }
        if current.is_some_and(|g| g.live(now_ms()) && g.remaining_msat >= need && hold.is_none_or(|h| g.per_call_max_msat >= h)
            && contact.as_ref().is_none_or(|(peer, need)| g.holds_call(peer, *need, now_ms()))) {
            let advance = spend_advance_for(state, Some(Want::Window)).await?;
            return Ok((advance.view, advance.opened));
        }
    }
    *state.wants.lock().unwrap() = Wants { window: true, budget: None, need: Some(need), hold, contact: contact.clone() };
    let request_id = post_elevation_request(state, Want::Window, None, Some(need), hold, contact.as_ref().map(|(peer, msat)| (peer.as_str(), *msat)), fence.0).await?;
    save_spend_pending(state);
    Ok((act::SpendView { request_id, ..state.spend.lock().unwrap().view(now_ms()) }, None))
}

// What the owner does in the instant between an at-once open and the budget
// arm that goes with it, in a test on this thread.
#[cfg(test)]
thread_local! {
    pub(crate) static BETWEEN_OPEN_AND_ARM: std::cell::RefCell<Option<Box<dyn FnOnce(&NodeState)>>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
#[path = "weekly_budget_tests.rs"]
pub(crate) mod tests;
