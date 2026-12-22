//! First contact, approved by the box's only owner device when the owner
//! presses Send (node capability `owner_device_approval_first_contact_self_v1`).
//!
//! The node marks a `first_contact` request from the pairing that holds the
//! box's only owner device key with `self_approval: true` and signs that as
//! its last line. This device then approves its own request, exactly as it
//! approves its own weekly budget (`weekly_budget::self_approve_with`): the
//! same key, the same checks before the signature, the same post. Pressing
//! Send is the owner's consent; there is no screen of its own.
//!
//! Only a Send press reaches it. A `SendPress` is made only by the
//! `first_contact_self_approve` command, after the main-window check. Sending,
//! Retry delivery, files, calls, the assistant and MCP never make one, so
//! they keep needing an approval that already exists.
//!
//! Nothing is widened: the node's first-contact caps (one contact, one use,
//! 120 seconds, at most 100 sats) and this app's own first-contact checks
//! (the live grant, the contact budget) are those of `do_first_contact_request`.
use super::*;
use serde_json::Value;

pub const SELF_CAPABILITY: &str = "owner_device_approval_first_contact_self_v1";

/// The node's cap on one first contact (`first contact must cover 1..=100000 msat`),
/// the same number `do_first_contact_request` holds the composer to.
const FIRST_CONTACT_MAX_MSAT: u64 = 100_000;

/// The owner pressed Send in the main window. Its field is private: only
/// `from_caller` (and this module's tests) can make one. It carries the press
/// generation it was made under: a withdrawal (`withdraw`) after it ends it.
pub(crate) struct SendPress(u64);

impl SendPress {
    /// The `first_contact_self_approve` command's caller. `label` is the Tauri
    /// window the call came from, never a name the renderer supplied. Taken
    /// first, before any lock or read.
    pub(crate) fn from_caller(state: &NodeState, label: &str) -> Option<Self> {
        window_may_run_privileged_command(label).then(|| SendPress(press_generation(state)))
    }

    #[cfg(test)]
    pub(crate) fn for_test(state: &NodeState) -> Self {
        SendPress(press_generation(state))
    }
}

fn press_generation(state: &NodeState) -> u64 {
    state.first_contact_self_press.load(Ordering::SeqCst)
}

/// The main window withdrew its press: the owner left the chat or changed the
/// draft while the approval was being made. A self approval still in progress
/// then posts nothing, so nothing is armed.
pub(crate) fn withdraw(state: &NodeState) {
    state.first_contact_self_press.fetch_add(1, Ordering::SeqCst);
}

fn withdrawn() -> ActionError {
    ActionError::new(
        "approval_withdrawn",
        "The message changed or you left it before it was approved. Nothing was approved or sent.",
    )
}

/// The "message only" mark is kept on disk too: the box's one-use authority outlives this app
/// (120 seconds), so a restart in between must not leave it unmarked for a file to spend.
const ARMED_FILE: &str = "first-contact-armed.json";

fn armed_path(state: &NodeState) -> Option<std::path::PathBuf> {
    state.app_dir.lock().unwrap().as_ref().map(|dir| dir.join(ARMED_FILE))
}

/// Set or clear the mark, in memory and on disk.
pub(crate) fn set_mark(state: &NodeState, armed: Option<owner_contact::Armed>) {
    let path = armed_path(state);
    *state.first_contact_armed.lock().unwrap() = armed.clone();
    let Some(path) = path else { return };
    match armed.and_then(|a| serde_json::to_vec(&a).ok()) {
        Some(bytes) => {
            let tmp = path.with_extension("json.tmp");
            if std::fs::write(&tmp, bytes).and_then(|()| std::fs::rename(&tmp, &path)).is_err() {
                let _ = std::fs::remove_file(&tmp);
            }
        }
        None => { let _ = std::fs::remove_file(&path); }
    }
}

/// The live mark: in memory, or after a restart the one kept on disk. An expired one is dropped.
pub(crate) fn mark(state: &NodeState) -> Option<owner_contact::Armed> {
    let now = now_ms();
    let kept = state.first_contact_armed.lock().unwrap().clone().or_else(|| {
        let bytes = std::fs::read(armed_path(state)?).ok()?;
        serde_json::from_slice::<owner_contact::Armed>(&bytes).ok()
    });
    match kept {
        Some(a) if a.expires_at_ms > now => {
            *state.first_contact_armed.lock().unwrap() = Some(a.clone());
            Some(a)
        }
        Some(_) => { set_mark(state, None); None }
        None => None,
    }
}

/// A file never spends an authority this device armed for a message's Send
/// press: it is refused before anything is paid, and the authority stays for
/// the message (also after a restart of the app, while it lasts).
pub(crate) fn refuse_file(state: &NodeState, recipient: &str) -> Result<(), ActionError> {
    let armed = mark(state).is_some_and(|a| a.recipient.eq_ignore_ascii_case(recipient));
    if armed {
        return Err(ActionError::new(
            "owner_only",
            "This first-contact approval is for your message. Send the message first, then the file. Nothing was sent.",
        ));
    }
    Ok(())
}

/// What the owner's Send asked for: the contact, the first message's cap, and
/// the contact budget the composer passed (as in `first_contact_request`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Asked {
    pub recipient: String,
    pub max_total_msat: u64,
    pub budget_msat: Option<u64>,
}

#[derive(Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Terms {
    recipient: String,
    max_total_msat: u64,
    #[serde(default)]
    budget_msat: Option<u64>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(tag = "kind", content = "terms", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    FirstContact(Terms),
}

/// A node `first_contact` ApprovalView, read strictly.
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub(crate) struct View {
    op_id: String,
    node: String,
    client_id: String,
    client_pubkey: String,
    epoch: u64,
    grant_op: Option<String>,
    request: Request,
    nonce: String,
    expires_at: i64,
    #[serde(default)]
    self_approval: bool,
    approval_message: String,
    status: String,
    #[serde(default, rename = "owner_action")]
    _owner_action: Option<String>,
}

impl View {
    fn terms(&self) -> &Terms {
        let Request::FirstContact(terms) = &self.request;
        terms
    }

    /// The bytes the node signs for exactly these fields (owner approval v1,
    /// `first_contact`), then `self_approval:true` on a self approval.
    pub(crate) fn expected_message(&self) -> String {
        let t = self.terms();
        format!(
            "bitsov-owner-approval-v1\nnode:{}\nkind:first_contact\nclient:{}\nclient_pubkey:{}\nepoch:{}\ngrant_op:{}\nrecipient:{}\nmax_total_msat:{}\nbudget_msat:{}\nper_call_max_msat:-\nwindow_secs:-\nop_id:{}\nnonce:{}\nexpires_at:{}{}",
            self.node,
            self.client_id,
            self.client_pubkey,
            self.epoch,
            self.grant_op.as_deref().unwrap_or("-"),
            t.recipient,
            t.max_total_msat,
            t.budget_msat.map_or_else(|| "-".into(), |n| n.to_string()),
            self.op_id,
            self.nonce,
            self.expires_at,
            if self.self_approval { "\nself_approval:true" } else { "" },
        )
    }
}

fn changed() -> ActionError {
    ActionError::new(
        "approval_changed",
        "The request changed after Send was pressed. Nothing was signed or sent.",
    )
}

/// Refused before anything is read or signed: only a Send press self-approves.
pub(crate) fn not_a_press() -> ActionError {
    ActionError::new(
        "approval_forbidden",
        "Only pressing Send approves a first message to a new contact. Nothing was approved or sent.",
    )
}

fn not_single() -> ActionError {
    ActionError::new(
        "approval_forbidden",
        "This device is not the box’s only owner device, so it cannot approve its own first contact.",
    )
}

/// The Touch ID text, built only from the node's fields.
pub(crate) fn self_prompt(view: &View) -> String {
    let t = view.terms();
    let mut lines = vec![
        "Let this app message someone new".to_string(),
        format!("To: {}", owner_approval::short_key(&t.recipient)),
        format!("First message: up to {}", owner_approval::sats(t.max_total_msat)),
    ];
    if let Some(budget) = t.budget_msat {
        lines.push(format!("Contact budget: up to {}", owner_approval::sats(budget)));
    }
    format!("{} · On this Mac, the box’s only owner device", lines.join(" · "))
}

/// Every check before the signature: the node's view is this pairing's own
/// pending self-approval request under `grant_op`, for exactly what Send
/// asked (contact, cap, contact budget) within the node's first-contact cap,
/// its bytes exactly its fields and exactly the text the renderer was given.
pub(crate) fn checked_self(value: &Value, client: &str, displayed: &str, asked: &Asked, grant_op: &str) -> Result<View, ActionError> {
    let view: View = serde_json::from_value(value.clone()).map_err(|_| changed())?;
    let t = view.terms();
    if !view.self_approval
        || view.client_id.is_empty()
        || view.client_id != client
        || view.status != "pending"
        || view.grant_op.as_deref() != Some(grant_op)
        || t.recipient != asked.recipient
        || t.max_total_msat != asked.max_total_msat
        || t.budget_msat != asked.budget_msat
        || t.max_total_msat == 0
        || t.max_total_msat > FIRST_CONTACT_MAX_MSAT
        || view.approval_message.as_bytes() != view.expected_message().as_bytes()
        || view.approval_message.as_bytes() != displayed.as_bytes()
    {
        return Err(changed());
    }
    Ok(view)
}

/// This app's own first-contact checks, as `do_first_contact_request` makes
/// them: a live node grant that takes first contacts, this contact and cap
/// within it, and a contact budget that covers the message within the grant.
/// Returns the grant operation the approval must be for.
async fn within_caps(state: &NodeState, asked: &Asked) -> Result<String, ActionError> {
    let recipient = &asked.recipient;
    let max_msat = asked.max_total_msat;
    let contact_budget_msat = match asked.budget_msat {
        Some(chosen) => chosen,
        None => retry_contact_budget(state, recipient, max_msat).await?,
    };
    let (auth, _) = plan_message(state, recipient, false, max_msat, Some(contact_budget_msat))?;
    if state.node_grant.lock().unwrap().is_none() || !node_offers(state, grant::FIRST_CONTACT_CAPABILITY).await {
        return Err(owner_contact::unavailable());
    }
    let grant = read_grant(state).await?.ok_or_else(grant::ended)?;
    // As the node and `do_first_contact_request`: the send this approval
    // covers is capped by its total, at most 100 sats and the signed
    // per-payment limit, never by the messaging cap.
    grant.check_under(grant::PaymentCap::FirstContact(max_msat), max_msat, Some(recipient), now_ms())?;
    if contact_budget_msat < max_msat || contact_budget_msat > grant.budget_msat || max_msat > FIRST_CONTACT_MAX_MSAT {
        return Err(ActionError::invalid("The contact budget must cover this first message within the node's grant."));
    }
    check_auth(state, auth)?;
    Ok(grant.op_id)
}

/// Production entry: the owner's Send press, signed with this device's owner
/// key, exactly as `weekly_budget::self_approve` signs.
pub async fn self_approve(state: &NodeState, press: Option<&SendPress>, op_id: &str, displayed: &str, asked: Asked) -> Result<owner_contact::View, ActionError> {
    // Before any lock, read or key access.
    if press.is_none() {
        return Err(not_a_press());
    }
    let _connection = state.remote_recovery.lock().await;
    let _device = state.add_device.lock().await;
    let client = owner_approval::self_client(state).await?;
    let (blob, key_id) = owner_approval::registered_key(state)?;
    self_approve_with(state, press, &client, &key_id, op_id, displayed, asked, |message, reason| {
        device_sign(blob, message, reason)
    })
    .await
}

/// The whole self approval with an injected signer: tests pass a software
/// key and never reach the Keychain or a biometric prompt. On success the
/// node's single-use authority for this contact is armed for the send that
/// follows (as after an approval on another device), and its view returned.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn self_approve_with<F, Fut>(
    state: &NodeState,
    press: Option<&SendPress>,
    client: &str,
    key_id: &str,
    op_id: &str,
    displayed: &str,
    asked: Asked,
    sign: F,
) -> Result<owner_contact::View, ActionError>
where
    F: FnOnce(String, String) -> Fut,
    Fut: std::future::Future<Output = Result<String, ActionError>>,
{
    if press.is_none() {
        return Err(not_a_press());
    }
    let path = owner_approval::operation_path(op_id)?;
    let recipient = control::node_id(&asked.recipient).map_err(ActionError::invalid)?;
    let asked = Asked { recipient, ..asked };
    // Taken before any await: a Lock, Pause all or Cancel while the host reads
    // ends it before the signature or the post.
    let fence = approval_fence(state);
    let press_at = press.map(|p| p.0);
    // A withdrawn press (left or edited during the prompt) ends it the same way.
    let live = || {
        if Some(press_generation(state)) != press_at {
            Err(withdrawn())
        } else if approval_fence(state) == fence {
            Ok(())
        } else {
            Err(fence_broken())
        }
    };
    // Only a node that says it takes this self approval is ever asked for one.
    let offered = node_offers(state, SELF_CAPABILITY).await;
    live()?;
    if !offered {
        return Err(not_single());
    }
    let single = weekly_budget::check_single_owner(state, key_id, (now_ms() / 1000) as i64).await;
    live()?;
    single.map_err(|e| if e.code == "approval_forbidden" { not_single() } else { e })?;
    let grant_op = within_caps(state, &asked).await?;
    live()?;
    // The requester's own read, then again right before the signature: any
    // change in between, and nothing is signed.
    let first = owner_approval::status(state, op_id).await;
    live()?;
    let view = checked_self(&first?, client, displayed, &asked, &grant_op)?;
    if view.op_id != op_id {
        return Err(changed());
    }
    let fresh = owner_approval::status(state, op_id).await;
    live()?;
    let again = checked_self(&fresh?, client, displayed, &asked, &grant_op)?;
    if again.approval_message.as_bytes() != view.approval_message.as_bytes() || again.op_id != op_id {
        return Err(changed());
    }
    let signature = sign(view.approval_message.clone(), self_prompt(&view)).await?;
    // The pairing may have been refreshed while signing: never submit under a
    // different one. The node binds client, epoch and key too.
    let now_client = match &*state.auth.lock().unwrap() {
        AuthMode::Paired(session) => Some(session.client_id.clone()),
        _ => None,
    };
    if now_client.as_deref() != Some(client) {
        return Err(changed());
    }
    live()?;
    owner_approval::post_approve(state, &path, key_id, &signature).await?;
    // Arm the node's one-use authority for exactly this contact and cap, as
    // the wait after another device's approval does. The send that follows
    // still goes through `confirm_first_contact` and the node's own checks.
    let armed = do_first_contact_status_for(state, "", Some(&asked.recipient), Some(asked.max_total_msat)).await?;
    if !armed.ready {
        return Err(ActionError::new("owner_only", "Your node has not confirmed the approval yet. Nothing was sent."));
    }
    // Armed for this message: a file never spends it (`refuse_file`). If the
    // press was withdrawn after the post, it stays for the next Send of a
    // message to this contact with these limits; nothing sends by itself.
    set_mark(state, Some(owner_contact::Armed {
        grant_op_id: armed.request.grant_op_id.clone(), recipient: asked.recipient.clone(),
        max_total_msat: armed.request.max_total_msat, expires_at_ms: armed.expires_at_ms,
    }));
    Ok(armed)
}
