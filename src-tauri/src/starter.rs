//! Receive-only starter response projection. No token, hub keys or routing data.
use serde::{Deserialize, Serialize};

pub const PATH: &str = "/onboarding/starter-channel";

#[derive(Debug, Deserialize, Serialize)]
pub struct Status {
    pub state: String,
    #[serde(default)]
    pub hub_configured: bool,
    pub hub_alias: Option<String>,
    pub request_id: Option<String>,
    pub detail: Option<String>,
    /// The hub's refusal code on a refused request (`already_served`, `network_mismatch`…).
    /// The card words only the codes it knows; any other stays "Request refused".
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub verified: bool,
    pub push_sats: Option<u64>,
    #[serde(default)]
    pub retry_allowed: bool,
    pub retry_after_unix: Option<i64>,
}

/// Prefix of the one request error the card words itself: the node refused before
/// sending anything, for a reason only setup (or a short wait) can change.
pub const NOT_READY_PREFIX: &str = "starter_not_ready:";

/// The node's request refusals the card may name. A fixed list, so the node's own
/// text never reaches the screen; anything else stays the generic request error.
const NOT_READY: [&str; 6] = [
    "starter_disabled", "network_not_allowed", "hub_not_configured",
    "trust_no_reserve_required", "hub_unsupported", "money_not_ready",
];

/// `Some(code)` when a request answer is the node's `not_dispatched` refusal for one of
/// [`NOT_READY`]; `None` for every other answer.
pub fn not_ready_reason(status: u16, body: &str) -> Option<&'static str> {
    if status != 400 { return None; }
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    if v["code"] != "not_dispatched" { return None; }
    let reason = v["reason"].as_str()?;
    NOT_READY.into_iter().find(|known| *known == reason)
}
