//! Invites on a Mac that runs its own box (node capability
//! `owner_device_approval_local_invites_v1`): creating, accepting and
//! cancelling an invite is one signed owner approval each, made by the box's
//! only owner device, this Mac, on the box's local API.
//!
//! Two steps, both from a press in the main window:
//! - `ask`: the box states the act as its own signed lines (`invite_address`,
//!   `invite_expiry_unix`, `invite`, and the other node as `recipient`). The
//!   host reads the view strictly, checks it is exactly what was asked, and
//!   returns those fields; the renderer shows only them. Asking changes
//!   nothing at the box.
//! - `approve`: on the next press the host reads the request again, checks it
//!   is unchanged and exactly what was shown, signs the box's bytes with
//!   Touch ID (the sheet names the act, the other person's code and the end) and posts
//!   them. Approving is what carries out the act.
//!
//! The renderer never shapes or signs the bytes. A box without the capability
//! keeps today's owner-only routes.
use super::*;
use serde_json::Value;

pub(crate) const CAPABILITY: &str = "owner_device_approval_local_invites_v1";

/// What the owner asked for, in the box's request terms.
#[derive(Deserialize, Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(tag = "kind", content = "terms", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Asked {
    InviteCreate { invitee_pubkey: String, addr: String, expiry_unix: u64 },
    InviteAccept { token: String },
    InviteCancel { invite_id: String },
}

impl Asked {
    fn kind(&self) -> &'static str {
        match self {
            Self::InviteCreate { .. } => "invite_create",
            Self::InviteAccept { .. } => "invite_accept",
            Self::InviteCancel { .. } => "invite_cancel",
        }
    }
    fn body(&self) -> Value {
        serde_json::to_value(self).expect("plain terms")
    }
}

/// The invite lines the box signs, supplied by the box.
#[derive(Deserialize, Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Terms {
    pub peer: String,
    pub address: String,
    pub expiry_unix: u64,
    pub invite: String,
}

/// A node invite ApprovalView, read strictly.
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
struct View {
    op_id: String,
    node: String,
    client_id: String,
    client_pubkey: String,
    epoch: u64,
    grant_op: Option<String>,
    invite: Terms,
    request: Asked,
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
    /// The bytes the box signs for exactly these fields (owner approval v1).
    fn expected_message(&self) -> String {
        format!(
            "bitsov-owner-approval-v1\nnode:{}\nkind:{}\nclient:{}\nclient_pubkey:{}\nepoch:{}\ngrant_op:-\nrecipient:{}\nmax_total_msat:0\nbudget_msat:-\nper_call_max_msat:-\nwindow_secs:-\nop_id:{}\nnonce:{}\nexpires_at:{}\ninvite_address:{}\ninvite_expiry_unix:{}\ninvite:{}{}",
            self.node,
            self.request.kind(),
            self.client_id,
            self.client_pubkey,
            self.epoch,
            self.invite.peer,
            self.op_id,
            self.nonce,
            self.expires_at,
            self.invite.address,
            self.invite.expiry_unix,
            self.invite.invite,
            if self.self_approval { "\nself_approval:true" } else { "" },
        )
    }
}

/// What the renderer shows before the second press: only the signed fields.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub(crate) struct Ask {
    pub op_id: String,
    pub approval_message: String,
    /// What was asked, passed back unchanged with the second press.
    pub asked: Asked,
    pub kind: String,
    pub peer: String,
    pub address: String,
    pub expiry_unix: u64,
}

/// What an approved invite act did.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum Done {
    InviteCreate { invite_id: String, invite_link: String, invitee: String, expires_at_ms: u64 },
    InviteAccept { inviter_pubkey: String, addr: String },
    InviteCancel { invite_id: String },
    /// A cancel whose answer was lost, where the box shows the invite was used just before:
    /// the person is a contact now, and the invite was not cancelled.
    InviteUsed { invite_id: String, invitee: String },
}

/// The box uses up the signed operation before it carries out the act: when
/// the act then fails, nothing was done and a new signature is needed. The
/// app never asks or signs again by itself; the next press asks anew.
pub(crate) fn not_done(asked: &Asked, cause: &ActionError) -> ActionError {
    let mut error = ActionError::new("invite_not_done", match asked {
        Asked::InviteCreate { .. } => "No invite was made. Press again to ask your box anew.",
        Asked::InviteAccept { .. } => "The invite was not accepted. Press again to ask your box anew.",
        Asked::InviteCancel { .. } => "The invite was not cancelled. Press again to ask your box anew.",
    });
    error.reason = Some(cause.code.to_string());
    error
}

/// The box refused to state the act. Two refusals have plain words: too many
/// questions open at once, and a second invite for someone who already has an
/// open one (both before Touch ID).
fn asked_refusal(asked: &Asked, e: ActionError) -> ActionError {
    if e.code == "approval_rate_limited" {
        return ActionError::new(
            "invite_wait",
            "Your box has too many open questions. Wait up to five minutes, then try again. Nothing was changed.",
        );
    }
    if matches!(asked, Asked::InviteCreate { .. }) && e.message.contains("pending invite already exists") {
        return ActionError::new(
            "invite_pending",
            "This person already has an open invite from you. Send them that link, or cancel it first. Nothing was asked.",
        );
    }
    e
}

fn changed() -> ActionError {
    ActionError::new("approval_changed", "The invite changed after it was shown. Nothing was signed.")
}

/// A box that can, but was started without this Mac as its owner device.
pub(crate) fn needs_start() -> ActionError {
    ActionError::new(
        "owner_only",
        "Your box was started without this Mac as its owner device. Start your box again from this Mac to make or accept invites here.",
    )
}

/// A box without the capability: the words say what is true on this Mac.
pub(crate) fn needs_update() -> ActionError {
    ActionError::new("owner_only", "Your box needs an update before this Mac can make or accept invites.")
}

fn plain(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_graphic())
}

fn node_id(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// Every check on a node view before it is shown or signed: this pairing's
/// own pending self approval, bound to no grant, for exactly `asked`, its
/// invite lines exactly what was asked (the other node for an existing
/// invite as `expected_peer` says), and its bytes exactly its fields.
fn checked(value: &Value, client: &str, asked: &Asked, expected_peer: Option<&str>) -> Result<View, ActionError> {
    let view: View = serde_json::from_value(value.clone()).map_err(|_| changed())?;
    let t = &view.invite;
    let lines = match asked {
        Asked::InviteCreate { invitee_pubkey, addr, expiry_unix } => {
            t.peer == *invitee_pubkey && t.address == *addr && t.expiry_unix == *expiry_unix && t.invite == "-"
        }
        Asked::InviteAccept { token } => t.invite == blake3::hash(token.as_bytes()).to_hex().as_str(),
        Asked::InviteCancel { invite_id } => t.invite == *invite_id,
    };
    if !lines
        || view.request != *asked
        || !view.self_approval
        || view.client_id != client
        || view.status != "pending"
        || view.grant_op.is_some()
        || !node_id(&t.peer)
        || !plain(&t.address)
        || expected_peer.is_some_and(|p| !p.eq_ignore_ascii_case(&t.peer))
        || view.approval_message.as_bytes() != view.expected_message().as_bytes()
    {
        return Err(changed());
    }
    Ok(view)
}

/// The language of the Touch ID sheet. The page picks only which fixed
/// wording is used; every name, code and date in it comes from the box's
/// signed fields.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Lang { En, Da }

impl Lang {
    pub(crate) fn from_page(lang: Option<&str>) -> Lang {
        if lang == Some("da") { Lang::Da } else { Lang::En }
    }
}

const CODE_ALPHABET: &[u8; 32] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

/// The person code the app's screens compare aloud: the first 60 bits of a
/// 64-character id in an alphabet without 0, 1, I and O, as three groups of
/// four. None for anything that is no id. The same vectors pin the page's
/// copy (`tests/fixtures/person-code.json`).
pub(crate) fn person_code(id: &str) -> Option<String> {
    let hex = id.trim().to_ascii_lowercase();
    if !node_id(&hex) {
        return None;
    }
    let groups: Vec<String> = (0..3)
        .map(|g| {
            let bits = u32::from_str_radix(&hex[g * 5..g * 5 + 5], 16).unwrap_or_default();
            [15, 10, 5, 0].iter().map(|shift| CODE_ALPHABET[((bits >> shift) & 31) as usize] as char).collect()
        })
        .collect();
    Some(groups.join(" "))
}

fn end_text<Tz: chrono::TimeZone>(expiry_unix: u64, tz: &Tz, lang: Lang) -> String {
    use chrono::{Datelike, Timelike};
    let Some(at) = chrono::DateTime::from_timestamp(expiry_unix as i64, 0).map(|d| d.with_timezone(tz)) else {
        return "-".into();
    };
    let day = at.weekday().num_days_from_monday() as usize;
    let month = at.month0() as usize;
    match lang {
        Lang::En => {
            const DAYS: [&str; 7] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
            const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
            format!("{} {} {} {:02}:{:02}", DAYS[day], at.day(), MONTHS[month], at.hour(), at.minute())
        }
        Lang::Da => {
            const DAYS: [&str; 7] = ["man", "tir", "ons", "tor", "fre", "lør", "søn"];
            const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];
            format!("{} {}. {} {:02}:{:02}", DAYS[day], at.day(), MONTHS[month], at.hour(), at.minute())
        }
    }
}

/// The Touch ID text, built only from the box's signed fields: the act, the
/// other person's code from the signed id, and the end in this Mac's time.
pub(crate) fn prompt(kind: &str, t: &Terms, lang: Lang) -> String {
    prompt_in(kind, t, lang, &chrono::Local)
}

pub(crate) fn prompt_in<Tz: chrono::TimeZone>(kind: &str, t: &Terms, lang: Lang, tz: &Tz) -> String {
    // `checked` has already refused a view whose peer is no id.
    let code = person_code(&t.peer).unwrap_or_else(|| "-".into());
    let end = end_text(t.expiry_unix, tz, lang);
    match (kind, lang) {
        ("invite_create", Lang::En) => format!("Invite {code} to your box, until {end}"),
        ("invite_create", Lang::Da) => format!("Inviter {code} til din boks, indtil {end}"),
        ("invite_accept", Lang::En) => format!("Accept the invite from {code}, until {end}"),
        ("invite_accept", Lang::Da) => format!("Tag imod invitationen fra {code}, indtil {end}"),
        (_, Lang::En) => format!("Cancel the invite for {code}"),
        (_, Lang::Da) => format!("Annuller invitationen til {code}"),
    }
}

/// The local pairing that holds the box's only owner key, on a box that
/// takes signed invites from it.
async fn own_client(state: &NodeState) -> Result<(String, DeviceSigningKey, String), ActionError> {
    if state.remote_mode.load(Ordering::SeqCst) || !node_offers(state, CAPABILITY).await {
        return Err(needs_update());
    }
    match owner_approval::local_self(state).await {
        owner_approval::LocalSelf::Ready => {}
        owner_approval::LocalSelf::NeedsUpdate => return Err(needs_update()),
        owner_approval::LocalSelf::NeedsStart => return Err(needs_start()),
    }
    let client = match &*state.auth.lock().unwrap() {
        AuthMode::Paired(session) => session.client_id.clone(),
        _ => return Err(needs_update()),
    };
    let (blob, key_id) = owner_approval::registered_key(state)?;
    weekly_budget::check_single_owner(state, &key_id, (now_ms() / 1000) as i64).await?;
    Ok((client, blob, key_id))
}

/// The other node of an existing invite of this box, from its own list.
async fn invitee_of(state: &NodeState, invite_id: &str) -> Result<String, ActionError> {
    let list: Vec<Value> = get_json(state, "/invites").await.map_err(ActionError::node)?;
    list.iter()
        .find(|i| listed_id(i) == Some(invite_id))
        .and_then(|i| i["invitee_pubkey"].as_str())
        .map(str::to_owned)
        .ok_or_else(|| ActionError::invalid("That invite is no longer listed. Nothing was changed."))
}

/// An invite's id in the box's list (`id`; `invite_id` in older answers).
fn listed_id(entry: &Value) -> Option<&str> {
    entry["id"].as_str().or_else(|| entry["invite_id"].as_str())
}

/// An act whose answer was lost: the box may have done it. Never "nothing was made" without proof.
pub(crate) fn unknown(asked: &Asked) -> ActionError {
    ActionError::new("invite_unknown", match asked {
        Asked::InviteCreate { .. } => "We do not know whether the invite was made. Check again before you make a new one.",
        Asked::InviteAccept { .. } => "We do not know whether the invite was accepted. Check again before you accept it anew.",
        Asked::InviteCancel { .. } => "We do not know whether the invite was cancelled. Check again.",
    })
}

/// The answer to a posted approval was lost or unreadable (no answer from the box, an unreadable
/// one, or a failure it did not say was before the act): the act may have happened.
fn answer_lost(e: &ActionError) -> bool {
    matches!(e.code.as_ref(), "node" | "approval_unsaved")
}

/// An invite act this app signed: what was asked, the lines the box stated, and whether the
/// inviter was a contact already (read by the host before the approval was posted).
#[derive(Clone, Debug)]
pub(crate) struct Signed {
    /// The operation the approval was posted for (the page's, or a statement asked for again).
    signed_op: String,
    asked: Asked,
    terms: Terms,
    known_before: bool,
}

/// The last few signed acts are kept; an older one settles as not known.
const SIGNED_KEPT: usize = 8;

/// Another box was chosen: the acts signed or stated on the box before are forgotten, so a later
/// Check never settles against the new box, and no statement of the old one is reused (as the
/// message-only mark goes then too). A Check of such an act says it is not known.
pub(crate) fn forget_box(state: &NodeState) {
    state.own_invite_signed.lock().unwrap().clear();
    state.own_invite_stated.lock().unwrap().clear();
}

fn remember(state: &NodeState, op_id: &str, signed: Signed) {
    let mut kept = state.own_invite_signed.lock().unwrap();
    kept.retain(|(id, _)| id != op_id);
    kept.push((op_id.to_owned(), signed));
    let over = kept.len().saturating_sub(SIGNED_KEPT);
    kept.drain(..over);
}

/// `settle` for the page: only an act this app signed under `op_id`, with the same request and
/// the same node, address and end the page names. Anything else, or nothing kept (another start
/// of the app, say), is not known: the page's word never names a person or a result.
pub(crate) async fn settle_signed(state: &NodeState, op_id: &str, asked: &Asked, page: &Terms) -> Result<Done, ActionError> {
    let kept = state.own_invite_signed.lock().unwrap().iter().find(|(id, _)| id == op_id).map(|(_, s)| s.clone());
    match kept {
        Some(s) if s.asked == *asked && s.terms.peer.eq_ignore_ascii_case(&page.peer)
            && s.terms.address == page.address && s.terms.expiry_unix == page.expiry_unix =>
            settle(state, &s.signed_op, &s.asked, &s.terms, s.known_before).await,
        _ => Err(unknown(asked)),
    }
}

/// The box never used this approval: it still waits for it, or it ran out unused. Only this
/// proves an act was not done. A used approval, or one that cannot be read (the box restarted,
/// say), proves nothing: the box uses the approval up before it carries out the act, which may
/// still be under way.
async fn approval_unused(state: &NodeState, op_id: &str) -> bool {
    owner_approval::status(state, op_id).await
        .is_ok_and(|v| v["op_id"].as_str() == Some(op_id) && matches!(v["status"].as_str(), Some("pending" | "expired")))
}

/// What the box does not show as done: "not done" only when the approval proves it, else not known.
async fn not_shown(state: &NodeState, op_id: &str, asked: &Asked, cause: &str) -> ActionError {
    if approval_unused(state, op_id).await { not_done(asked, &ActionError::node(cause)) } else { unknown(asked) }
}

/// Settle an act whose answer was lost by reading what the box lists (read only): its own
/// invites for a create or a cancel, its contacts for an accept. What a list shows done is done;
/// what it does not show is "not done" only if the approval was never used (`not_shown`).
/// `known_before`: the inviter was already a contact before the accept, so the contacts list cannot tell.
pub(crate) async fn settle(state: &NodeState, op_id: &str, asked: &Asked, signed: &Terms, known_before: bool) -> Result<Done, ActionError> {
    match asked {
        Asked::InviteCreate { invitee_pubkey, expiry_unix, .. } => {
            let list: Vec<Value> = get_json(state, "/invites").await.map_err(|_| unknown(asked))?;
            // This very invite: the invitee and the end that were signed, still open. The box
            // refuses a second open invite for one person, so no other can match.
            let made = list.iter().find(|i| i["invitee_pubkey"].as_str().is_some_and(|p| p.eq_ignore_ascii_case(invitee_pubkey))
                && i["expiry_unix"].as_u64() == Some(*expiry_unix) && i["state"] == "pending");
            match made {
                Some(i) => {
                    let id = listed_id(i).ok_or_else(|| unknown(asked))?.to_owned();
                    // Shown only as the invite that was signed: that person, address and end. A link
                    // that reads otherwise, or not at all, is not known (never "not done": one is listed).
                    let invite_link = listed_link(i).filter(|l| link_is(l, invitee_pubkey, &signed.address, *expiry_unix) == Link::Bound)
                        .ok_or_else(|| unknown(asked))?;
                    Ok(Done::InviteCreate { invite_id: id, invite_link, invitee: invitee_pubkey.clone(), expires_at_ms: expiry_unix * 1000 })
                }
                None => Err(not_shown(state, op_id, asked, "Your box lists no such invite.").await),
            }
        }
        Asked::InviteCancel { invite_id } => {
            let list: Vec<Value> = get_json(state, "/invites").await.map_err(|_| unknown(asked))?;
            let listed = list.iter().find(|i| listed_id(i) == Some(invite_id.as_str()));
            match listed.and_then(|i| i["state"].as_str()) {
                Some("revoked") => Ok(Done::InviteCancel { invite_id: invite_id.clone() }),
                // Used just before the cancel: the person is a contact now, and nothing was cancelled.
                Some("accepted" | "opening") => Ok(Done::InviteUsed {
                    invite_id: invite_id.clone(),
                    invitee: listed.and_then(|i| i["invitee_pubkey"].as_str()).unwrap_or(&signed.peer).to_ascii_lowercase(),
                }),
                Some("pending") => Err(not_shown(state, op_id, asked, "Your box still lists the invite as open.").await),
                // Not listed, or any other state: not known.
                _ => Err(unknown(asked)),
            }
        }
        Asked::InviteAccept { .. } => {
            if known_before { return Err(unknown(asked)); }
            let peers: Vec<Value> = get_json(state, "/peers").await.map_err(|_| unknown(asked))?;
            if peers.iter().any(|p| p["node_id"].as_str().is_some_and(|id| id.eq_ignore_ascii_case(&signed.peer))) {
                Ok(Done::InviteAccept { inviter_pubkey: signed.peer.to_ascii_lowercase(), addr: signed.address.clone() })
            } else {
                Err(not_shown(state, op_id, asked, "Your box does not list the inviter.").await)
            }
        }
    }
}

async fn listed_peer(state: &NodeState, peer: &str) -> Option<bool> {
    let peers: Vec<Value> = get_json(state, "/peers").await.ok()?;
    Some(peers.iter().any(|p| p["node_id"].as_str().is_some_and(|id| id.eq_ignore_ascii_case(peer))))
}

/// The create terms from the form, as the owner-only route takes them.
pub(crate) fn create_terms(invitee: &str, addr: &str, hours: u64) -> Result<Asked, ActionError> {
    let body = act::invite_body(invitee, addr, hours, now_ms() / 1000)?;
    Ok(Asked::InviteCreate {
        invitee_pubkey: body["invitee_pubkey"].as_str().unwrap_or_default().to_owned(),
        addr: body["addr"].as_str().unwrap_or_default().to_owned(),
        expiry_unix: body["expiry_unix"].as_u64().unwrap_or_default(),
    })
}

/// The accept terms from a pasted link or token.
pub(crate) fn accept_terms(invite: &str) -> Result<Asked, ActionError> {
    Ok(Asked::InviteAccept { token: act::invite_token(invite)? })
}

/// The box keeps a stated act for five minutes and at most three at a time for
/// one app; none can be withdrawn. So what was stated is remembered here, and
/// the same question is not asked twice while the box still holds the answer.
/// Memory only: nothing in it authorizes anything, and it is read again at the
/// box before it is shown or signed.
#[derive(Clone, Debug)]
pub(crate) struct Stated {
    client: String,
    asked: Asked,
    /// How long the owner chose for a new invite. The same choice a minute
    /// later is the same question, though its end would be a minute later.
    hours: Option<u64>,
    op_id: String,
}

impl Stated {
    fn same(&self, client: &str, asked: &Asked, hours: Option<u64>) -> bool {
        self.client == client && self.hours == hours && match (&self.asked, asked) {
            (Asked::InviteCreate { invitee_pubkey, addr, .. }, Asked::InviteCreate { invitee_pubkey: i, addr: a, .. }) => invitee_pubkey == i && addr == a,
            (kept, asked) => kept == asked,
        }
    }
}

/// A statement with less than this left is asked for again before it is shown
/// or signed: reading a code aloud and Touch ID take time.
const LEFT_TO_SIGN_SECS: i64 = 60;

fn now_s() -> i64 {
    (now_ms() / 1000) as i64
}

fn forget(state: &NodeState, op_id: &str) {
    state.own_invite_stated.lock().unwrap().retain(|s| s.op_id != op_id);
}

/// Ask the box to state the act. Nothing is created, accepted or cancelled.
/// `hours`: the length chosen for a new invite.
pub(crate) async fn ask(state: &NodeState, asked: Asked, hours: Option<u64>) -> Result<Ask, ActionError> {
    let (client, _, _) = own_client(state).await?;
    ask_once(state, &client, asked, hours).await
}

/// `ask`, answered by what the box already stated for the same question while
/// that still has time left.
pub(crate) async fn ask_once(state: &NodeState, client: &str, asked: Asked, hours: Option<u64>) -> Result<Ask, ActionError> {
    let kept = state.own_invite_stated.lock().unwrap().iter().find(|s| s.same(client, &asked, hours)).cloned();
    if let Some(kept) = kept {
        // Read at the box, never taken from memory. Anything but the same open statement: ask anew.
        let open = match owner_approval::status(state, &kept.op_id).await {
            Ok(value) => checked(&value, client, &kept.asked, None).ok()
                .filter(|v| v.op_id == kept.op_id && v.expires_at - now_s() >= LEFT_TO_SIGN_SECS),
            Err(_) => None,
        };
        match open {
            Some(view) => return Ok(shown(view, kept.asked)),
            None => forget(state, &kept.op_id),
        }
    }
    let ask = ask_with(state, client, asked).await?;
    let mut stated = state.own_invite_stated.lock().unwrap();
    // More than the box ever holds open at once; the oldest is long gone there.
    if stated.len() >= 8 { stated.remove(0); }
    stated.push(Stated { client: client.to_owned(), asked: ask.asked.clone(), hours, op_id: ask.op_id.clone() });
    drop(stated);
    Ok(ask)
}

fn shown(view: View, asked: Asked) -> Ask {
    Ask {
        op_id: view.op_id,
        approval_message: view.approval_message,
        kind: asked.kind().into(),
        asked,
        peer: view.invite.peer,
        address: view.invite.address,
        expiry_unix: view.invite.expiry_unix,
    }
}

/// The signed lines that say what the act is: every one but the three that name
/// one statement of it (its id, its nonce and its five minutes).
fn act_lines(message: &str) -> Vec<&str> {
    message.split('\n').filter(|l| !["op_id:", "nonce:", "expires_at:"].iter().any(|one| l.starts_with(one))).collect()
}

/// The statement to sign for what the person was shown (`displayed`). Two people
/// comparing a code on the phone easily outlast the box's five minutes: an old
/// statement, or one about to run out, is asked for again here, and goes on
/// without a word when the act is the same in every line. Only a real
/// difference is a change.
async fn to_sign(state: &NodeState, client: &str, op_id: &str, displayed: &str, asked: &Asked, expected: Option<&str>) -> Result<View, ActionError> {
    let first = match owner_approval::status(state, op_id).await {
        Ok(value) => Some(value),
        // The box no longer knows it: it ran out, or the box started again.
        Err(e) if e.code == "approval_unknown" => None,
        Err(e) => return Err(e),
    };
    let ran_out = first.as_ref().is_none_or(|v| v["status"] == "expired");
    let old = if ran_out { None } else {
        let view = checked(first.as_ref().expect("read"), client, asked, expected)?;
        if view.op_id != op_id || view.approval_message.as_bytes() != displayed.as_bytes() {
            return Err(changed());
        }
        if view.expires_at - now_s() >= LEFT_TO_SIGN_SECS {
            return Ok(view);
        }
        Some(view)
    };
    let value = match owner_approval::create(state, asked.body()).await {
        Ok(value) => value,
        Err(e) => {
            let e = asked_refusal(asked, e);
            // No room for another question: the old one still has a little time.
            return match old {
                Some(view) if e.code == "invite_wait" && view.expires_at > now_s() => Ok(view),
                _ => Err(e),
            };
        }
    };
    let view = checked(&value, client, asked, expected)?;
    if act_lines(&view.approval_message) != act_lines(displayed) {
        return Err(changed());
    }
    let mut stated = state.own_invite_stated.lock().unwrap();
    for s in stated.iter_mut().filter(|s| s.op_id == op_id) {
        s.op_id = view.op_id.clone();
    }
    drop(stated);
    Ok(view)
}

/// An invite of this box that nobody has used yet, with the link to send again:
/// the box signs the same invite again when it lists it.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub(crate) struct OpenInvite {
    pub invite_id: String,
    pub invite_link: String,
    pub invitee: String,
    pub addr: String,
    pub expires_at_ms: u64,
}

/// `GET /invites`: the open ones, newest first. A read; nothing is asked or changed.
pub(crate) async fn open_invites(state: &NodeState) -> Result<Vec<OpenInvite>, ActionError> {
    let mut list: Vec<Value> = get_json(state, "/invites").await.map_err(ActionError::node)?;
    list.sort_by_key(|i| std::cmp::Reverse(i["created_at"].as_u64().unwrap_or(0)));
    let now = now_s() as u64;
    Ok(list.iter().filter_map(|i| {
        let expiry = i["expiry_unix"].as_u64().filter(|e| *e > now && i["state"] == "pending")?;
        let invitee = i["invitee_pubkey"].as_str().map(str::to_ascii_lowercase).filter(|id| node_id(id))?;
        let addr = i["addr"].as_str().unwrap_or_default().to_owned();
        // The link to send again is the invite listed: that person, address and end, or it is not offered.
        let invite_link = listed_link(i).filter(|l| link_is(l, &invitee, &addr, expiry) == Link::Bound)?;
        Some(OpenInvite { invite_id: listed_id(i)?.to_owned(), invite_link, invitee, addr, expires_at_ms: expiry.saturating_mul(1000) })
    }).collect())
}

pub(crate) async fn ask_with(state: &NodeState, client: &str, asked: Asked) -> Result<Ask, ActionError> {
    let expected = match &asked {
        Asked::InviteCancel { invite_id } => Some(invitee_of(state, invite_id).await?),
        _ => None,
    };
    let value = owner_approval::create(state, asked.body()).await.map_err(|e| asked_refusal(&asked, e))?;
    let view = checked(&value, client, &asked, expected.as_deref())?;
    Ok(shown(view, asked))
}

pub(crate) async fn approve(state: &NodeState, op_id: &str, displayed: &str, asked: Asked, lang: Lang) -> Result<Done, ActionError> {
    let (client, blob, key_id) = own_client(state).await?;
    approve_with(state, &client, &key_id, op_id, displayed, asked, lang, |message, reason| device_sign(blob, message, reason)).await
}

/// The approval with an injected signer: tests pass a software key.
pub(crate) async fn approve_with<F, Fut>(
    state: &NodeState,
    client: &str,
    key_id: &str,
    op_id: &str,
    displayed: &str,
    asked: Asked,
    lang: Lang,
    sign: F,
) -> Result<Done, ActionError>
where
    F: FnOnce(String, String) -> Fut,
    Fut: std::future::Future<Output = Result<String, ActionError>>,
{
    let expected = match &asked {
        Asked::InviteCancel { invite_id } => Some(invitee_of(state, invite_id).await?),
        _ => None,
    };
    let first = to_sign(state, client, op_id, displayed, &asked, expected.as_deref()).await?;
    let path = owner_approval::operation_path(&first.op_id)?;
    // Read twice: any change in between, and nothing is signed.
    let again = checked(&owner_approval::status(state, &first.op_id).await?, client, &asked, expected.as_deref())?;
    if again.op_id != first.op_id || again.approval_message != first.approval_message {
        return Err(changed());
    }
    let signature = sign(first.approval_message.clone(), prompt(asked.kind(), &first.invite, lang)).await?;
    let now_client = match &*state.auth.lock().unwrap() {
        AuthMode::Paired(session) => Some(session.client_id.clone()),
        _ => None,
    };
    if now_client.as_deref() != Some(client) {
        return Err(changed());
    }
    // For an accept, whether the inviter was a contact already: the contacts list settles a lost answer only if not.
    let known_before = match &asked {
        Asked::InviteAccept { .. } => listed_peer(state, &first.invite.peer).await.unwrap_or(true),
        _ => false,
    };
    // What is about to be approved, kept by the host under the operation the page knows (`op_id`)
    // with the one actually signed (`first.op_id`: a statement asked for again has a new one): a
    // lost answer is read back against it, never against what the page later says was signed.
    remember(state, op_id, Signed { signed_op: first.op_id.clone(), asked: asked.clone(), terms: first.invite.clone(), known_before });
    // From here the statement is used up, whatever the answer.
    forget(state, &first.op_id);
    let answer = match owner_approval::post_approve(state, &path, key_id, &signature).await {
        Ok(answer) => answer,
        // The box said it refused, or that the act failed after the approval: proof nothing was done.
        Err(e) if !answer_lost(&e) => return Err(not_done(&asked, &e)),
        // No readable answer: what happened is read, never assumed.
        Err(_) => return settle(state, &first.op_id, &asked, &first.invite, known_before).await,
    };
    match carried_out(&answer["result"], asked.clone(), &first.invite) {
        // The box answered that it did the act, but what it did cannot be read: read the lists.
        Err(e) if e.code == "invite_unreadable" => settle(state, &first.op_id, &asked, &first.invite, known_before).await,
        done => done,
    }
}

/// The person, address and end inside an invite link (`bitsov://invite/` and the box's
/// URL-safe base64 of the invite's JSON). None when the link cannot be read so.
fn link_terms(link: &str) -> Option<(String, String, u64)> {
    use base64::Engine;
    let token = link.strip_prefix("bitsov://invite/")?;
    if token.is_empty() || !token.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')) {
        return None;
    }
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(token).ok()?;
    let invite: Value = serde_json::from_slice(&bytes).ok()?;
    Some((invite["invitee_pubkey"].as_str()?.to_owned(), invite["addr"].as_str()?.to_owned(), invite["expiry_unix"].as_u64()?))
}

/// An invite link checked against the invite it is said to be.
#[derive(Debug, PartialEq, Eq)]
enum Link {
    /// It is that person's invite, to that address, to that end.
    Bound,
    /// It reads as another invite.
    Other,
    /// It cannot be read.
    Unreadable,
}

/// The one check every invite link this app shows goes through: made (`carried_out`), found again
/// after a lost answer (`settle`) and listed to send again (`open_invites`).
fn link_is(link: &str, invitee: &str, addr: &str, expiry_unix: u64) -> Link {
    match link_terms(link) {
        None => Link::Unreadable,
        Some((to, at, ends)) if to.eq_ignore_ascii_case(invitee) && at == addr && ends == expiry_unix => Link::Bound,
        Some(_) => Link::Other,
    }
}

/// The link for a token the box lists.
fn listed_link(i: &Value) -> Option<String> {
    i["invite_token_b64"].as_str().map(|t| format!("bitsov://invite/{t}"))
}

/// What the box reports it did, checked against what was signed.
fn carried_out(result: &Value, asked: Asked, signed: &Terms) -> Result<Done, ActionError> {
    let kept = asked.clone();
    // The box answered that it did the act: an unreadable part is not proof it was not done.
    let text = |name: &str| result[name].as_str().map(str::to_owned)
        .ok_or_else(|| ActionError::new("invite_unreadable", "Your box returned an unreadable invite."));
    Ok(match asked {
        Asked::InviteCreate { invitee_pubkey, expiry_unix, .. } => {
            let invite_link = text("invite_link")?;
            // The link shown is the invite that was signed: for that person, to this address, to that end.
            let other = || ActionError::node("Your box made a different invite than the one shown.");
            if !invitee_pubkey.eq_ignore_ascii_case(&signed.peer) || expiry_unix != signed.expiry_unix {
                return Err(other());
            }
            match link_is(&invite_link, &invitee_pubkey, &signed.address, expiry_unix) {
                Link::Bound => {}
                Link::Unreadable => return Err(ActionError::new("invite_unreadable", "Your box returned an unreadable invite.")),
                Link::Other => return Err(other()),
            }
            Done::InviteCreate { invite_id: text("invite_id")?, invite_link, invitee: invitee_pubkey, expires_at_ms: expiry_unix * 1000 }
        }
        Asked::InviteAccept { .. } => {
            let inviter = text("inviter_pubkey")?;
            let addr = text("addr")?;
            // What was accepted is what was signed and shown.
            if !inviter.eq_ignore_ascii_case(&signed.peer) || addr != signed.address {
                return Err(ActionError::node("Your box accepted a different invite than the one shown."));
            }
            Done::InviteAccept { inviter_pubkey: inviter, addr }
        }
        Asked::InviteCancel { invite_id } => {
            if result["revoked"] != Value::Bool(true) {
                return Err(not_done(&kept, &ActionError::node("Your box did not cancel the invite.")));
            }
            Done::InviteCancel { invite_id }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A made invite is shown only when its link is the invite that was signed: that person,
    /// that address, that end. Another one is refused; an unreadable link is read from the lists.
    #[test]
    fn a_made_invite_link_is_bound_to_what_was_signed() {
        use base64::Engine;
        let peer = "c".repeat(64);
        let signed = terms(&peer);
        let asked = Asked::InviteCreate { invitee_pubkey: peer.clone(), addr: signed.address.clone(), expiry_unix: signed.expiry_unix };
        let link = |invitee: &str, addr: &str, expiry: u64| {
            let invite = serde_json::json!({"version": 1, "invitee_pubkey": invitee, "addr": addr, "expiry_unix": expiry});
            format!("bitsov://invite/{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(invite.to_string()))
        };
        let result = |l: String| serde_json::json!({"invite_id": "inv-1", "invite_link": l});
        let good = link(&peer.to_ascii_uppercase(), &signed.address, signed.expiry_unix);
        assert_eq!(carried_out(&result(good.clone()), asked.clone(), &signed).unwrap(),
            Done::InviteCreate { invite_id: "inv-1".into(), invite_link: good, invitee: peer.clone(), expires_at_ms: signed.expiry_unix * 1000 });
        for other in [link(&"d".repeat(64), &signed.address, signed.expiry_unix), link(&peer, "198.51.100.7:9735", signed.expiry_unix), link(&peer, &signed.address, signed.expiry_unix + 1)] {
            assert_eq!(carried_out(&result(other), asked.clone(), &signed).unwrap_err().code, "node");
        }
        for unreadable in ["bitsov://invite/tok".to_owned(), "https://example.com/x".to_owned(), link(&peer, &signed.address, signed.expiry_unix).replace("bitsov://", "other://")] {
            assert_eq!(carried_out(&result(unreadable), asked.clone(), &signed).unwrap_err().code, "invite_unreadable");
        }
    }

    /// Made, found again or listed: one check says whether a link is that invite.
    #[test]
    fn every_invite_link_goes_through_one_check() {
        use base64::Engine;
        let peer = "c".repeat(64);
        let link = |invitee: &str, addr: &str, expiry: u64| {
            let invite = serde_json::json!({"version": 1, "invitee_pubkey": invitee, "addr": addr, "expiry_unix": expiry});
            format!("bitsov://invite/{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(invite.to_string()))
        };
        let good = link(&peer, "203.0.113.5:9736", 1_900_000_000);
        assert_eq!(link_is(&good, &peer.to_ascii_uppercase(), "203.0.113.5:9736", 1_900_000_000), Link::Bound);
        assert_eq!(link_is(&good, &"d".repeat(64), "203.0.113.5:9736", 1_900_000_000), Link::Other);
        assert_eq!(link_is(&good, &peer, "198.51.100.7:9735", 1_900_000_000), Link::Other);
        assert_eq!(link_is(&good, &peer, "203.0.113.5:9736", 1_900_000_001), Link::Other);
        for bad in ["bitsov://invite/", "bitsov://invite/tok7", "bitsov://invite/a+b/c=", "other://invite/x"] {
            assert_eq!(link_is(bad, &peer, "203.0.113.5:9736", 1_900_000_000), Link::Unreadable, "{bad}");
        }
        let row = |token: &str| serde_json::json!({"invite_token_b64": token});
        assert_eq!(listed_link(&row(good.trim_start_matches("bitsov://invite/"))).as_deref(), Some(good.as_str()));
        assert_eq!(listed_link(&serde_json::json!({})), None);
    }

    /// The host's code is the page's code: both read the same vectors.
    #[test]
    fn person_code_matches_the_shared_vectors() {
        let raw: Value = serde_json::from_str(include_str!("../../tests/fixtures/person-code.json")).unwrap();
        let cases = raw["cases"].as_array().unwrap();
        assert!(cases.len() >= 10);
        for case in cases {
            let id = case["id"].as_str().unwrap();
            assert_eq!(person_code(id).as_deref(), case["code"].as_str(), "{id:?}");
        }
    }

    fn terms(peer: &str) -> Terms {
        // Fri 25 Dec 2026 12:00 UTC.
        Terms { peer: peer.into(), address: "203.0.113.5:9735".into(), expiry_unix: 1_798_200_000, invite: "-".into() }
    }

    /// The sheet names the act, the code from the signed id and the end in
    /// this Mac's time, in the app's language; never the raw id or address.
    #[test]
    fn the_sheet_names_the_act_and_the_person_code() {
        let peer = "5cc02a7826680f999d5aa7eaa44449eb56d740e4fb786e3b80b434687037052c";
        let utc = chrono::Utc;
        let t = terms(peer);
        assert_eq!(prompt_in("invite_create", &t, Lang::En, &utc), "Invite DM24 NY38 F29T to your box, until Fri 25 Dec 12:00");
        assert_eq!(prompt_in("invite_create", &t, Lang::Da, &utc), "Inviter DM24 NY38 F29T til din boks, indtil fre 25. dec 12:00");
        assert_eq!(prompt_in("invite_accept", &t, Lang::En, &utc), "Accept the invite from DM24 NY38 F29T, until Fri 25 Dec 12:00");
        assert_eq!(prompt_in("invite_accept", &t, Lang::Da, &utc), "Tag imod invitationen fra DM24 NY38 F29T, indtil fre 25. dec 12:00");
        assert_eq!(prompt_in("invite_cancel", &t, Lang::En, &utc), "Cancel the invite for DM24 NY38 F29T");
        assert_eq!(prompt_in("invite_cancel", &t, Lang::Da, &utc), "Annuller invitationen til DM24 NY38 F29T");
        // The end is shown in the Mac's own zone: 13 hours ahead it is Saturday.
        let east = chrono::FixedOffset::east_opt(13 * 3600).unwrap();
        assert_eq!(prompt_in("invite_create", &t, Lang::Da, &east), "Inviter DM24 NY38 F29T til din boks, indtil lør 26. dec 01:00");
        for lang in [Lang::En, Lang::Da] {
            let text = prompt_in("invite_create", &t, lang, &utc);
            assert!(!text.contains(peer) && !text.contains("5cc02a") && !text.contains("203.0.113.5"), "{text}");
            assert!(std::ffi::CString::new(text).is_ok(), "the sheet takes it");
        }
    }

    /// Only "da" picks the Danish wording; anything else from the page is English.
    #[test]
    fn the_page_only_picks_between_the_fixed_wordings() {
        assert_eq!(Lang::from_page(Some("da")), Lang::Da);
        for other in [None, Some("en"), Some("DA"), Some("da\n"), Some("Invite someone else")] {
            assert_eq!(Lang::from_page(other), Lang::En);
        }
    }
}

// Kept after the module's own tests: the host-text scan reads a file only up to its first test item.
/// Tests: one signed and one stated act kept, as after an approval on the box before.
#[cfg(test)]
pub(crate) fn keep_one_for_test(state: &NodeState) {
    let asked = Asked::InviteCancel { invite_id: "inv-1".into() };
    let terms = Terms { peer: "b".repeat(64), address: "203.0.113.5:9735".into(), expiry_unix: 1_900_000_000, invite: "inv-1".into() };
    remember(state, "op-inv", Signed { signed_op: "op-inv".into(), asked: asked.clone(), terms, known_before: true });
    state.own_invite_stated.lock().unwrap().push(Stated { client: "c1".into(), asked, hours: None, op_id: "op-inv".into() });
}

/// Tests: how many signed and stated acts are kept.
#[cfg(test)]
pub(crate) fn kept_for_test(state: &NodeState) -> (usize, usize) {
    (state.own_invite_signed.lock().unwrap().len(), state.own_invite_stated.lock().unwrap().len())
}
