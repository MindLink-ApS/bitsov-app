//! Control center reads: typed node shapes, path building, and the `/ws` bridge.
//!
//! Everything here is READ or RECEIVE scope (a paired app holds `read + receive`;
//! rc7's `/auth/local` mints the same pair). Nothing here sends, pays, admits a
//! peer, or edits a room — that is slice B, behind owner elevation.
//!
//! Shapes follow BitSov-bitsov `v0.3.0-rc7` (`958e399`), `crates/konsensus-api`:
//! `handlers/peers.rs`, `rooms.rs`, `messages/query.rs`, `payments.rs`,
//! `pricing.rs`, `health.rs`, and `ws.rs`. Unknown fields are ignored so a newer
//! node does not break the app. What reaches the renderer is a projection: no
//! ciphertext, preimage, signature, nonce, token or key is ever forwarded.

use std::collections::HashMap;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tokio_tungstenite::tungstenite::Message as Frame;

/// `KIND_CHAT` (konsensus-core `kind.rs`): a plain text message.
pub const KIND_CHAT: u16 = 0;
/// The pricing category `KIND_CHAT` falls in.
pub const CATEGORY_COMMUNICATION: &str = "communication";
/// Default and ceiling for one history page (the node clamps to 1000).
pub const DEFAULT_PAGE: u32 = 50;
pub const MAX_PAGE: u32 = 200;

// ---- node shapes (deserialize) ---------------------------------------------

/// A compressed secp256k1 key as lowercase hex, or nothing.
pub fn ln_key(key: &str) -> Option<String> {
    let ok = key.len() == 66 && (key.starts_with("02") || key.starts_with("03")) && key.bytes().all(|b| b.is_ascii_hexdigit());
    ok.then(|| key.to_ascii_lowercase())
}

fn proven_key<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    let key = Option::<serde_json::Value>::deserialize(d)?;
    Ok(key.as_ref().and_then(serde_json::Value::as_str).and_then(ln_key))
}

/// `GET /peers` — `PeerResponse`.
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct Peer {
    /// Optional node-reported Lightning identity; older nodes omit the mapping.
    /// A key the contact claims: never used to name who an invoice pays.
    #[serde(default)]
    pub ln_pubkey: Option<String>,
    /// The contact's Lightning key as the box proved it: the contact's
    /// identity signed the key and the key signed the identity (node
    /// `proven_ln_key`). The only key an invoice's payee is named by. Absent
    /// on boxes that do not report it.
    #[serde(default, deserialize_with = "proven_key", skip_serializing_if = "Option::is_none")]
    pub proven_ln_pubkey: Option<String>,
    pub node_id: String,
    #[serde(default)]
    pub addr: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub connected: bool,
    #[serde(default)]
    pub fingerprint: Option<String>,
    /// The peer's federation-Hello capabilities as the node lists them (only
    /// while connected). Read here to derive `meetings` and `rooms`; never forwarded.
    #[serde(default, skip_serializing)]
    pub capabilities: Option<Vec<String>>,
    /// Their node takes mesh-meeting legs: connected now and advertising
    /// `call_meeting_v1`. Derived by [`with_meeting_support`], never read from the node.
    #[serde(default, skip_deserializing)]
    pub meetings: bool,
    /// Their node checks room bindings: connected now and advertising
    /// `room_binding_v1`. Derived by [`with_meeting_support`], never read from the node.
    #[serde(default, skip_deserializing)]
    pub rooms: bool,
    /// Our node has an E2EE session with them (`GET /sessions`). Derived by
    /// [`with_sessions`], never read from `/peers`.
    #[serde(default, skip_deserializing)]
    pub session: bool,
    /// Their node answers porch reads: connected now and advertising
    /// `porch_quote_v1` (or legacy `porch_read_v1`). Derived by [`with_porch_support`], never read from the node.
    #[serde(default, skip_deserializing)]
    pub porch: bool,
    /// Their node takes a free answer or declined hangup to its own ringing
    /// offer: connected now and advertising `call_reply_free_v1`. Derived by
    /// [`with_meeting_support`], never read from the node.
    #[serde(default, skip_deserializing)]
    pub free_replies: bool,
}

/// How a connected peer's node lists the meeting advert (genome
/// `Capability::Custom("call_meeting_v1")`, rendered with `{:?}`).
pub const PEER_MEETING_CAPABILITY: &str = r#"Custom("call_meeting_v1")"#;
/// How a connected peer's node lists the room advert (genome
/// `Capability::Custom("room_binding_v1")`).
pub const PEER_ROOM_CAPABILITY: &str = r#"Custom("room_binding_v1")"#;
/// How a connected peer's node lists the free call reply advert (genome
/// `Capability::Custom("call_reply_free_v1")`).
pub const PEER_FREE_REPLY_CAPABILITY: &str = r#"Custom("call_reply_free_v1")"#;

/// Mark each peer whose node is known to take meeting legs, and room chats.
/// A node without the advert (older, or not connected so we cannot tell)
/// would withdraw a paid meeting leg, or show a room chat as raw text, so it
/// is never offered one.
pub fn with_meeting_support(mut peers: Vec<Peer>) -> Vec<Peer> {
    for p in &mut peers {
        let lists = |cap: &str| p.connected && p.capabilities.as_ref().is_some_and(|c| c.iter().any(|x| x == cap));
        (p.meetings, p.rooms) = (lists(PEER_MEETING_CAPABILITY), lists(PEER_ROOM_CAPABILITY));
        p.free_replies = lists(PEER_FREE_REPLY_CAPABILITY);
    }
    peers
}

/// `GET /sessions` — `SessionStatusResponse`.
#[derive(Deserialize, Clone, Debug)]
pub struct Session {
    pub peer_id: String,
    #[serde(default)]
    pub active: bool,
}

/// Mark each peer our node holds an active E2EE session with. `None` (the
/// list could not be read) marks nobody: a room then skips them all.
pub fn with_sessions(mut peers: Vec<Peer>, sessions: Option<&[Session]>) -> Vec<Peer> {
    for p in &mut peers {
        p.session = sessions.is_some_and(|s| s.iter().any(|x| x.active && x.peer_id.eq_ignore_ascii_case(&p.node_id)));
    }
    peers
}

/// Mark each peer whose node is known to answer a porch read. A node without
/// the advert (older, or not connected so we cannot tell) would leave a paid
/// read unanswered, so it is never offered one.
pub fn with_porch_support(mut peers: Vec<Peer>) -> Vec<Peer> {
    for p in &mut peers {
        p.porch = p.connected
            && p.capabilities.as_ref().is_some_and(|c| c.iter().any(|x| x == crate::porch::PEER_QUOTE_CAPABILITY || x == crate::porch::PEER_CAPABILITY));
    }
    peers
}

/// `GET /rooms` — `RoomResponse`. `metadata` is not forwarded.
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct Room {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub created_by: Option<String>,
    /// ISO 8601, as the node sends it.
    #[serde(default)]
    pub created_at: Option<String>,
}

/// `GET /messages` — `MessageResponse`, minus ciphertext and payment hash.
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct Message {
    pub id: String,
    pub kind: u16,
    pub sender: String,
    /// Hex node id, room UUID, or `broadcast`.
    pub recipient: String,
    /// Unix milliseconds.
    pub timestamp: u64,
    #[serde(default)]
    pub plaintext: Option<String>,
    #[serde(default)]
    pub payment_amount_msat: Option<u64>,
    /// Room thread (`?room=`) only: our one room message is one entry, and
    /// this lists each member's copy. Empty everywhere else.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub copies: Vec<RoomCopy>,
    /// Host-only receive-time binding; never trust a value supplied by the node.
    #[serde(default, skip_deserializing)]
    pub admission_operation_id: Option<String>,
}

/// One member's copy of our own room message (genome `RoomCopy`).
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct RoomCopy {
    pub recipient: String,
    pub id: String,
    #[serde(default)]
    pub payment_amount_msat: Option<u64>,
}

/// `GET /payments/price/:kind` — `PriceResponse`.
#[derive(Deserialize, Clone, Debug)]
pub struct KindPrice {
    pub kind: u16,
    pub price_msat: u64,
}

/// `GET /pricing/peers` — `PeerPriceResponse`.
#[derive(Deserialize, Clone, Debug)]
pub struct PeerPrice {
    pub peer_id: String,
    #[serde(default)]
    pub prices: HashMap<String, u64>,
    #[serde(default)]
    pub age_secs: u64,
    #[serde(default)]
    pub stale: bool,
}

/// `GET /payments/channels` — `ChannelResponse`.
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct Channel {
    pub channel_id: String,
    pub peer_pubkey: String,
    pub capacity_msat: u64,
    pub local_balance_msat: u64,
    pub remote_balance_msat: u64,
    pub active: bool,
}

/// Offline-readiness v1, genome PR #107. Timestamps are Unix seconds.
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct ReadinessEvent {
    pub sequence: u64,
    pub timestamp: u64,
    pub state: String,
    pub money_ready: bool,
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct LightningReadiness {
    pub money_ready: bool,
    pub state: String,
    pub retry_attempt: u64,
    pub retry_after_secs: Option<u64>,
    pub events: Vec<ReadinessEvent>,
}

/// Chain source fields used by the public-service notice.
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct ChainView {
    #[serde(default)]
    pub explorer_default: bool,
    #[serde(default)]
    pub trust_level: String,
}

/// `GET /status` — `HealthResponse`. The subset the Node panel shows.
#[derive(Deserialize, Clone, Debug)]
pub struct NodeStatusResponse {
    #[serde(default)]
    pub chain_view: Option<ChainView>,
    /// Node-reported network also works for remote paired clients.
    #[serde(default)]
    pub network: Option<String>,
    #[serde(default)]
    pub money_ready: Option<bool>,
    #[serde(default)]
    pub readiness: Option<LightningReadiness>,
    pub status: String,
    pub node_id: String,
    #[serde(default)]
    pub connected_peers: u64,
    #[serde(default)]
    pub e2ee_sessions: u64,
    #[serde(default)]
    pub pending_deliveries: u64,
    #[serde(default)]
    pub lightning_available: bool,
    #[serde(default)]
    pub uptime_secs: u64,
    #[serde(default)]
    pub version: Option<u16>,
    #[serde(default)]
    pub lightning_backend: Option<String>,
    #[serde(default)]
    pub chain_backend: Option<String>,
    #[serde(default)]
    pub block_height: Option<u64>,
    /// What this node build can do (`energy_v1`, `membrane_v1`, …). Absent on rc7.
    #[serde(default)]
    pub api_capabilities: Vec<String>,
    /// UDP port of the node's own STUN responder (`[calls] stun_listen`); absent when off.
    #[serde(default)]
    pub stun_port: Option<u16>,
    /// `stun:host:port` for the own responder or the owner's configured server.
    #[serde(default)]
    pub stun_url: Option<String>,
    /// Owner-only `/status`: `own`, `configured`, or absent without a server.
    #[serde(default)]
    pub stun_source: Option<String>,
    /// Where the node's seed lives (node REMOTE-SIGNER.md §2); absent before it.
    #[serde(default)]
    pub custody_mode: Option<String>,
    /// `[calls] max_call_minutes`: the call limit a new outgoing call
    /// reserves against. Read-only; absent on older nodes.
    #[serde(default)]
    pub max_call_minutes: Option<u16>,
    /// Owner-only `/status`: this box's own Lightning node key.
    #[serde(default)]
    pub lightning_node_pubkey: Option<String>,
    /// Owner-only: the running binary's release, as `konsensus --version`
    /// prints it (`0.3.0-rc25`). `version` above is the protocol number.
    #[serde(default)]
    pub node_version: Option<String>,
}

// ---- organism reads (O1 v2: genome N1 + N2) ----------------------------------
//
// Local reads of this node's own ledger, read scope. A counterparty is a node id
// or room id this node already stores; each is re-validated here so nothing
// unshaped reaches the renderer. Payment hashes, preimages, ciphertext and
// signatures are not in these node shapes and are not accepted if they appear.

/// Capabilities the renderer may act on. Anything else the node lists is dropped.
/// `owner_device_approval_v1`: the node approves spend windows and first contact
/// from an enrolled owner device (node #303); the renderer only changes copy on it.
/// `call_continuity_v1`: an admitted call outlives its grant's expiry or
/// renewal (never a revoke). `call_reply_free_v1`: this node sends a free
/// answer or declined hangup to a caller that also advertises it.
/// `standing_allowance_v1`: read for readiness only; it proves no live
/// allowance and no funds by itself.
/// `call_hold_renew_v1`: the offer asks the host to renew an outgoing call's
/// hold near its end, within what the owner agreed before Ring.
/// `owner_device_approval_weekly_budget_v1` and `_self_v1`: the weekly budget
/// card, approved by another owner device or, on a box whose only owner device
/// this is, by this one.
/// `owner_device_approval_first_contact_self_v1`, `_local_self_v1`,
/// `_local_invites_v1`, `_pay_invoice_v1`: what the owner device of a box may
/// approve by itself; the page offers it only when the box lists it here.
/// Every name the page asks for must be in this list, or the feature stays off
/// in the real app (tests/host-forwards-capabilities.test.ts).
pub const KNOWN_CAPABILITIES: &[&str] = &["energy_v1", "membrane_v1", "call_meeting_v1", "room_binding_v1", "porch_read_v1", "porch_quote_v1", "front_door_v1", "owner_device_approval_v1", "owner_device_approval_breaker_reset_v1", "starter_channel_request_v1", "call_continuity_v1", "call_reply_free_v1", "standing_allowance_v1", "call_hold_renew_v1", "owner_device_approval_weekly_budget_v1", "owner_device_approval_weekly_budget_self_v1", "owner_device_approval_first_contact_self_v1", "owner_device_approval_local_self_v1", "owner_device_approval_local_invites_v1", "owner_device_approval_pay_invoice_v1", "relation_envelope_id_v1"];

pub fn known_capabilities(listed: &[String]) -> Vec<String> {
    KNOWN_CAPABILITIES
        .iter()
        .filter(|c| listed.iter().any(|l| l == *c))
        .map(|c| (*c).to_string())
        .collect()
}

/// A node id or a room UUID, lowercased; anything else is refused.
fn counterparty_id(value: &str) -> Option<String> {
    node_id(value).or_else(|_| room_id(value)).ok()
}

/// `?window=` for `GET /energy`.
pub fn energy_path(window: &str) -> Result<String, String> {
    match window {
        "1h" | "24h" | "7d" => Ok(format!("/energy?window={window}")),
        _ => Err("window must be 1h, 24h or 7d".into()),
    }
}

/// `GET /membrane?limit=` (the node caps at its ring size).
pub fn membrane_path(limit: Option<u32>) -> String {
    format!("/membrane?limit={}", limit.unwrap_or(50).clamp(1, 500))
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct EnergyBucket {
    pub start_ms: u64,
    #[serde(default)]
    pub in_msat: u64,
    #[serde(default)]
    pub out_msat: u64,
}

#[derive(Deserialize, Clone, Debug)]
struct NodeCounterpartyEnergy {
    counterparty: String,
    #[serde(default)]
    counterparty_kind: Option<String>,
    #[serde(default)]
    in_msat: u64,
    #[serde(default)]
    out_msat: u64,
    #[serde(default)]
    in_count: u64,
    #[serde(default)]
    out_count: u64,
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq, Default)]
pub struct EnergyTotals {
    #[serde(default)]
    pub in_msat: u64,
    #[serde(default)]
    pub out_msat: u64,
    #[serde(default)]
    pub in_count: u64,
    #[serde(default)]
    pub out_count: u64,
}

/// `GET /energy` as the node sends it.
#[derive(Deserialize, Clone, Debug)]
pub struct NodeEnergy {
    window: String,
    as_of_ms: u64,
    #[serde(default)]
    bucket_ms: u64,
    #[serde(default)]
    buckets: Vec<EnergyBucket>,
    #[serde(default)]
    counterparties: Vec<NodeCounterpartyEnergy>,
    #[serde(default)]
    totals: EnergyTotals,
    #[serde(default)]
    truncated: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct CounterpartyEnergy {
    /// `peer` or `room`, as the renderer keys tracks.
    pub kind: &'static str,
    pub id: String,
    pub in_msat: u64,
    pub out_msat: u64,
    pub in_count: u64,
    pub out_count: u64,
}

/// `energy_read`: the renderer's projection of `GET /energy`.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct EnergyRead {
    pub window: String,
    pub as_of_ms: u64,
    pub bucket_ms: u64,
    /// Oldest first; a bucket with nothing in it is absent (a gap, not a zero).
    pub buckets: Vec<EnergyBucket>,
    pub counterparties: Vec<CounterpartyEnergy>,
    pub totals: EnergyTotals,
    pub truncated: bool,
}

impl EnergyRead {
    pub fn from_node(node: NodeEnergy) -> Self {
        let counterparties = node
            .counterparties
            .into_iter()
            .filter_map(|c| {
                let id = counterparty_id(&c.counterparty)?;
                let kind = if c.counterparty_kind.as_deref() == Some("room") || id.contains('-') { "room" } else { "peer" };
                Some(CounterpartyEnergy { kind, id, in_msat: c.in_msat, out_msat: c.out_msat, in_count: c.in_count, out_count: c.out_count })
            })
            .collect();
        let mut buckets = node.buckets;
        buckets.sort_by_key(|b| b.start_ms);
        Self {
            window: node.window,
            as_of_ms: node.as_of_ms,
            bucket_ms: node.bucket_ms,
            buckets,
            counterparties,
            totals: node.totals,
            truncated: node.truncated,
        }
    }
}

/// One admission decision at the payment gate (`/ws` `membrane`, `GET /membrane`).
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct MembraneEvent {
    pub seq: u64,
    pub at: u64,
    /// `inbound` or `outbound`.
    pub direction: String,
    /// `admitted` or `refused`.
    pub verdict: String,
    pub code: String,
    #[serde(default)]
    pub kind: Option<u16>,
    /// Present only when the node verified the sender before deciding.
    #[serde(default)]
    pub counterparty: Option<String>,
    #[serde(default)]
    pub first_contact: bool,
    #[serde(default)]
    pub required_msat: Option<u64>,
    #[serde(default)]
    pub paid_msat: Option<u64>,
    #[serde(default)]
    pub cap_msat: Option<u64>,
}

impl MembraneEvent {
    /// Keep an event only if its enums are known and its counterparty is id-shaped.
    fn checked(mut self) -> Option<Self> {
        let token = |s: &str| !s.is_empty() && s.len() <= 40 && s.bytes().all(|b| b.is_ascii_lowercase() || b == b'_');
        if !matches!(self.direction.as_str(), "inbound" | "outbound")
            || !matches!(self.verdict.as_str(), "admitted" | "refused")
            || !token(&self.code)
        {
            return None;
        }
        self.counterparty = match self.counterparty.take() {
            Some(c) => Some(counterparty_id(&c)?),
            None => None,
        };
        Some(self)
    }
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq, Default)]
pub struct MembraneTotals {
    #[serde(default)]
    pub admitted: u64,
    #[serde(default)]
    pub first_contacts: u64,
    #[serde(default)]
    pub refused: u64,
    #[serde(default)]
    pub outbound_refused: u64,
}

mod refusals;
use refusals::{NodePrePaymentRefusals, PrePaymentRefusals};

/// M6 A1: the node-routed call media bridge (frames, queues, the media socket).
#[cfg(feature = "call-seal")]
pub mod call_seal;
pub mod media;
/// Latency-critical system activity while a call is live (macOS).
pub mod call_activity;

#[derive(Deserialize, Clone, Debug)]
pub struct NodeMembrane {
    #[serde(default)]
    capacity: u64,
    #[serde(default)]
    totals: MembraneTotals,
    #[serde(default)]
    events: Vec<MembraneEvent>,
    #[serde(default)]
    pre_payment_refusals: Option<NodePrePaymentRefusals>,
}

/// `membrane_read`: the node's bounded ring, newest first.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct MembraneRead {
    pub capacity: u64,
    pub totals: MembraneTotals,
    pub events: Vec<MembraneEvent>,
    /// None means an older node or an unavailable aggregate, never zero.
    pub pre_payment_refusals: Option<PrePaymentRefusals>,
    /// Unix ms when the host read it.
    pub read_at: u64,
}

impl MembraneRead {
    pub fn from_node(node: NodeMembrane, read_at: u64) -> Self {
        Self {
            capacity: node.capacity,
            totals: node.totals,
            events: node.events.into_iter().filter_map(MembraneEvent::checked).collect(),
            pre_payment_refusals: node.pre_payment_refusals.and_then(|counts| counts.project()),
            read_at,
        }
    }
}

// ---- renderer shapes (serialize) -------------------------------------------

/// `price_quote`: what reaching one track costs, and where the figure came from.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct PriceQuote {
    /// Why ordinary conversation sends cannot promise an enforced all-in cap.
    pub send_unavailable: Option<String>,
    pub max_routing_fee_msat: u64,
    pub kind: u16,
    /// This node's own price for the kind.
    pub own_msat: u64,
    /// The peer's advertised price, if the node holds its pricing table.
    pub peer_msat: Option<u64>,
    pub peer_age_secs: Option<u64>,
    pub peer_stale: bool,
}

/// `first_contact_quote`: a stranger's own signed price before anything is
/// paid (genome `first_contact_grant_v1`). The admission is paid once; the
/// message price is for this first message; `total_msat` is the cap to confirm.
#[derive(Serialize, serde::Deserialize, Clone, Debug, PartialEq)]
pub struct FirstContactQuote {
    #[serde(default)]
    pub max_routing_fee_msat: u64,
    pub recipient: String,
    pub admission_msat: u64,
    pub message_msat: u64,
    pub total_msat: u64,
    /// Unix seconds. After it the node asks the stranger again when sending,
    /// still capped at the confirmed total.
    pub expires_at: u64,
}

/// `GET /payments/balance`. Unknown categories are omitted by the node and
/// become null at the host boundary; a reported zero remains a known zero.
#[derive(Serialize, Deserialize)]
pub struct Balance {
    pub balance_msat: u64,
    pub onchain_spendable_sats: Option<u64>,
    pub onchain_total_sats: Option<u64>,
    #[serde(alias = "onchain_unconfirmed_sats")]
    pub onchain_pending_sats: Option<u64>,
    pub anchor_reserve_sats: Option<u64>,
    pub lightning_spendable_sats: Option<u64>,
    pub closing_sats: Option<u64>,
    pub contested_sats: Option<u64>,
}

/// `payments_overview`.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct WalletOverview {
    /// Legacy node-reported aggregate, unchanged; not a spendable balance.
    pub balance_msat: u64,
    /// Sum of channel outbound capacity. Not a partition of `balance_msat`.
    pub lightning_outbound_msat: u64,
    /// Independent categories in sats, passed through without arithmetic.
    /// They overlap and cannot reconcile the legacy total.
    pub onchain_spendable_sats: Option<u64>,
    pub onchain_total_sats: Option<u64>,
    pub onchain_pending_sats: Option<u64>,
    pub anchor_reserve_sats: Option<u64>,
    pub lightning_spendable_sats: Option<u64>,
    pub closing_sats: Option<u64>,
    pub contested_sats: Option<u64>,
    pub channels: Vec<Channel>,
    /// Who the box says it may have a channel with ([`channel_partners`]). Left out when
    /// the box did not say (an older box has no such read): not known is never "nobody".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channel_partners: Option<ChannelPartners>,
}

/// `GET /payments/liquidity` as the box sends it: the Lightning keys it is set up to have a
/// channel with. A home box opens and takes channels with these and nobody else.
#[derive(Deserialize, Clone, Debug)]
pub struct NodeLiquidity {
    #[serde(default)]
    pub enabled: bool,
    pub providers: Vec<String>,
    #[serde(default)]
    pub selected_provider: Option<String>,
}

/// What the app keeps of it: how many the box names, and whether one of them is a hub it is
/// switched on for. No key is passed on.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct ChannelPartners {
    pub named: usize,
    pub hub: bool,
    /// The box is not held to the names: it already has a channel, or it says that it takes
    /// a channel with anyone. Naming nobody is then not "cannot send". Left out when false.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub beyond_names: bool,
}

/// A name counts only when it is a Lightning key (33 bytes, hex). A hub is the one the box
/// is switched on for, and only when it is among those it names.
pub fn channel_partners(said: &NodeLiquidity) -> ChannelPartners {
    let key = |name: &str| name.len() == 66 && (name.starts_with("02") || name.starts_with("03")) && name.bytes().all(|b| b.is_ascii_hexdigit());
    let named = said.providers.iter().filter(|name| key(name)).count();
    let hub = said.enabled && said.selected_provider.as_deref().is_some_and(|chosen| key(chosen) && said.providers.iter().any(|name| name == chosen));
    ChannelPartners { named, hub, beyond_names: false }
}

/// `node_overview`.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct NodeOverview {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chain_view: Option<ChainView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub money_ready: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub readiness: Option<LightningReadiness>,
    pub node_id: String,
    pub status: String,
    pub version: Option<String>,
    pub connected_peers: u64,
    pub e2ee_sessions: u64,
    pub pending_deliveries: u64,
    pub lightning_available: bool,
    pub block_height: Option<u64>,
    pub uptime_secs: u64,
    pub lightning_backend: Option<String>,
    pub chain_backend: Option<String>,
    /// Known capabilities only (see [`KNOWN_CAPABILITIES`]).
    pub capabilities: Vec<String>,
    /// UDP port of the node's own responder, if running. A configured server
    /// can use a different port or be available without an own responder.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stun_port: Option<u16>,
    /// Validated URL; only an own responder must name the reported port.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stun_url: Option<String>,
    /// Known source from owner-only `/status`; absent on older nodes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stun_source: Option<&'static str>,
    /// Node-reported Bitcoin network, normalized for invoice comparison.
    /// Older local LDK nodes fall back to their host configuration.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub network: Option<String>,
    /// Where the seed lives, as the badge shows it: see [`custody_mode`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custody_mode: Option<&'static str>,
    /// Allowlisted report before host provenance strengthens the display mode.
    /// Display context only; it does not prove local custody or grant authority.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reported_custody_mode: Option<&'static str>,
    /// The node's call limit in minutes (1-240), so the app knows before Ring
    /// what a call will hold. Display and pre-Ring checks only; the node's
    /// reservation stays the authority. Absent when unknown or out of range.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_call_minutes: Option<u16>,
    /// The most minutes one call may last in all, renewals included, from the
    /// settings this app started its own box with (the box does not report it),
    /// or the mainnet beta's own limit, which it holds every call to. Absent
    /// for any other box, and when the settings do not say.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_renewed_call_minutes: Option<u16>,
    /// This box's own Lightning node key, so a request from this very box is
    /// refused before its review. Absent when the box does not say.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lightning_node_pubkey: Option<String>,
    /// The starter hub's node id as this build configures it (`BITSOV_STARTER_HUB_NODE_ID`,
    /// the box's `starter.hub_node_id`). The app knows the hub in the list by this id only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub starter_hub_node_id: Option<&'static str>,
    /// The running box's own release (`node_release`); absent when the box
    /// does not say it or says something outside the shape.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node_version: Option<String>,
    /// Unix ms when the host read it, for the freshness line.
    pub read_at: u64,
}

/// A node release as the node prints it, `0.3.0` or `0.3.0-rc25`, and nothing else:
/// three plain numbers, then at most one short lower-case tag. Anything else is none.
pub fn node_release(reported: Option<&str>) -> Option<String> {
    let value = reported?;
    let (core, tag) = match value.split_once('-') {
        Some((core, tag)) => (core, Some(tag)),
        None => (value, None),
    };
    let numbers: Vec<&str> = core.split('.').collect();
    let number = |n: &&str, max: usize| !n.is_empty() && n.len() <= max && n.bytes().all(|b| b.is_ascii_digit());
    let core_ok = numbers.len() == 3 && number(&numbers[0], 4) && number(&numbers[1], 4) && number(&numbers[2], 6);
    let tag_ok = tag.is_none_or(|t| !t.is_empty() && t.len() <= 16
        && t.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.'));
    (core_ok && tag_ok).then(|| value.to_string())
}

/// The custody label for the node's reported `custody_mode` (node
/// REMOTE-SIGNER.md §2). Unknown values are dropped.
///
/// A loopback URL is not proof the node runs here (SSH forwards and proxies
/// look identical). Local seed labels require `verified_local_node`: the host
/// has bound this authenticated node to a process it supervises on this
/// machine. Otherwise the label is strengthened to `hosted_custody` —
/// including older nodes that report nothing over an unverified connection.
/// `remote_signer` / `money_signer` do not claim a local seed, so they pass
/// through. The label may get stronger here, never weaker.
pub fn custody_mode(reported: Option<&str>, verified_local_node: bool) -> Option<&'static str> {
    let known = match reported {
        Some("local_seed") => Some("local_seed"),
        Some("encrypted_seed") => Some("encrypted_seed"),
        Some("hosted_custody") => Some("hosted_custody"),
        Some("money_signer") => Some("money_signer"),
        Some("remote_signer") => Some("remote_signer"),
        _ => None,
    };
    match known {
        Some("remote_signer" | "money_signer" | "hosted_custody") => known,
        Some("local_seed" | "encrypted_seed") => {
            if verified_local_node {
                known
            } else {
                Some("hosted_custody")
            }
        }
        None => {
            if verified_local_node {
                None
            } else {
                Some("hosted_custody")
            }
        }
        // `known` is only built from the arms above.
        Some(_) => None,
    }
}

/// An LDK config's `network` as the app names networks; unknown names are none.
pub fn ldk_network_name(configured: &str) -> Option<&'static str> {
    match configured {
        "bitcoin" | "mainnet" => Some("mainnet"),
        "testnet" => Some("testnet"),
        "signet" => Some("signet"),
        "regtest" => Some("regtest"),
        _ => None,
    }
}

/// Owner status's plain `stun:host:port` (no TURN, credentials or query;
/// IPv6 in brackets). Only `own` must match the node's responder port.
pub fn node_stun_url(url: Option<&str>, port: Option<u16>, source: Option<&str>) -> Option<String> {
    let url = url?.trim();
    let (host, url_port) = url.strip_prefix("stun:")?.rsplit_once(':')?;
    let parsed_port = url_port.parse::<u16>().ok().filter(|p| *p != 0)?;
    match source? {
        "own" if Some(parsed_port) == port && url_port == port?.to_string() => {},
        "configured" => {},
        _ => return None,
    }
    let ok = match host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        Some(v6) => v6.parse::<std::net::Ipv6Addr>().is_ok(),
        None => {
            !host.is_empty()
                && host.len() <= 253
                && host.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
                && !host.starts_with(['.', '-'])
                && !host.ends_with(['.', '-'])
        }
    };
    ok.then(|| url.to_string())
}

impl NodeOverview {
    pub fn from_status(status: NodeStatusResponse, read_at: u64) -> Self {
        let stun_source = match status.stun_source.as_deref() {
            Some("own") => Some("own"),
            Some("configured") => Some("configured"),
            _ => None,
        };
        Self {
            chain_view: status.chain_view.filter(|view| view.trust_level == "third_party"),
            money_ready: status.money_ready,
            readiness: status.readiness,
            node_id: status.node_id,
            status: status.status,
            version: status.version.map(|v| format!("api v{v}")),
            connected_peers: status.connected_peers,
            e2ee_sessions: status.e2ee_sessions,
            pending_deliveries: status.pending_deliveries,
            lightning_available: status.lightning_available,
            block_height: status.block_height,
            uptime_secs: status.uptime_secs,
            lightning_backend: status.lightning_backend,
            chain_backend: status.chain_backend,
            capabilities: known_capabilities(&status.api_capabilities),
            stun_url: node_stun_url(status.stun_url.as_deref(), status.stun_port, stun_source),
            stun_port: status.stun_port,
            stun_source,
            network: status.network.as_deref().and_then(ldk_network_name).map(str::to_string),
            // Provenance is applied by the caller (`verified_local_node`); raw
            // report only, so tests can project both sides.
            reported_custody_mode: custody_mode(status.custody_mode.as_deref(), true),
            custody_mode: match status.custody_mode.as_deref() {
                Some("local_seed") => Some("local_seed"),
                Some("encrypted_seed") => Some("encrypted_seed"),
                Some("hosted_custody") => Some("hosted_custody"),
                Some("money_signer") => Some("money_signer"),
                Some("remote_signer") => Some("remote_signer"),
                _ => None,
            },
            max_call_minutes: status.max_call_minutes.filter(|m| (1..=CALL_MAX_BLOCKS).contains(&u64::from(*m))),
            max_renewed_call_minutes: None,
            lightning_node_pubkey: status.lightning_node_pubkey.as_deref().and_then(ln_key),
            node_version: node_release(status.node_version.as_deref()),
            starter_hub_node_id: None,
            read_at,
        }
    }
}

pub fn wallet_overview(balance: Balance, channels: Vec<Channel>) -> WalletOverview {
    let lightning_outbound_msat = channels
        .iter()
        .filter(|c| c.active)
        .map(|c| c.local_balance_msat)
        .sum();
    WalletOverview {
        balance_msat: balance.balance_msat,
        lightning_outbound_msat,
        onchain_spendable_sats: balance.onchain_spendable_sats,
        onchain_total_sats: balance.onchain_total_sats,
        onchain_pending_sats: balance.onchain_pending_sats,
        anchor_reserve_sats: balance.anchor_reserve_sats,
        lightning_spendable_sats: balance.lightning_spendable_sats,
        closing_sats: balance.closing_sats,
        contested_sats: balance.contested_sats,
        channels,
        channel_partners: None,
    }
}

/// Combine this node's own kind price with the peer's cached table, if any.
pub fn price_quote(own: KindPrice, tables: &[PeerPrice], peer: Option<&str>) -> PriceQuote {
    let table = peer.and_then(|id| tables.iter().find(|t| t.peer_id.eq_ignore_ascii_case(id)));
    let peer_msat = table.and_then(|t| t.prices.get(CATEGORY_COMMUNICATION).copied());
    PriceQuote {
        send_unavailable: None,
        max_routing_fee_msat: crate::act::routing_fee(
            peer_msat.filter(|_| table.is_some_and(|t| !t.stale)).unwrap_or(own.price_msat).max(crate::act::MIN_PAYMENT_MSAT)),
        kind: own.kind,
        own_msat: own.price_msat,
        peer_msat,
        peer_age_secs: peer_msat.and(table.map(|t| t.age_secs)),
        peer_stale: peer_msat.is_some() && table.is_some_and(|t| t.stale),
    }
}

/// Classify the evidence from an attempted all-in quote probe. A failed read
/// is not evidence that the node lacks the contract.
pub fn conversation_ceiling_evidence(proven: bool, probe: Result<(), String>) -> Result<(), crate::act::ActionError> {
    probe.map_err(|reason| {
        if reason == "not_ready:chain_unavailable" {
            crate::act::ActionError::node(reason)
        } else if matches!(reason.as_str(), "peer_not_ready:chain_unavailable" | "peer_not_ready:not_synced") {
            crate::act::ActionError::new("peer_not_ready", reason)
        } else {
            crate::act::ActionError::new("price_quote_unavailable", format!("Quote unavailable: {reason}"))
        }
    })?;
    if proven { return Ok(()); }
    Err(crate::act::ActionError::new("price_cap_unavailable", "Upgrade the node to enforce an all-in message ceiling."))
}

/// `call_quote`: what calling this contact costs, before anything is paid.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct CallQuote {
    /// The offer: the callee's per-call admission. `None` when their node does
    /// not advertise calls (older genome) or its table is stale.
    pub offer_msat: Option<u64>,
    pub offer_max_routing_fee_msat: u64,
    /// Each answer, ICE and hangup: the callee's realtime signal price.
    pub signal_msat: u64,
    pub signal_max_routing_fee_msat: u64,
    /// Offer plus one hangup, all-in: what a call you place costs at most.
    pub call_total_msat: Option<u64>,
    /// M6: one paid 60-second block (one minute of call) at the callee's
    /// advertised kind-404 price. `None` when their node advertises none or
    /// its table is stale or missing: then no node-routed call is placed.
    pub block_msat: Option<u64>,
    /// The routing allowance per block the caller's node may reserve: the
    /// offer's routing ceiling, which the node applies to every block.
    pub block_max_routing_fee_msat: u64,
    /// The most the caller's node can hold for the call's minutes when it
    /// sends the offer: 240 blocks (the node's hard cap on `max_call_minutes`),
    /// each at `block_msat` plus its routing allowance. The node's own limit
    /// is only visible on its reservation once the offer is out, so this is
    /// the ceiling the owner agrees to before Ring; the host refuses to pay
    /// any minute of a reservation above it and hangs up.
    pub reservation_max_msat: Option<u64>,
    /// Whether the caller's node keeps a call reservation for this session
    /// (genome N3: only a paired app spending under a grant). Without one the
    /// host pays no minutes, so a node-routed call is not placed at all.
    pub minutes_payable: bool,
}

/// M6: a paid call runs in 60-second blocks, at most 240 (four hours).
pub const CALL_MAX_BLOCKS: u64 = 240;
/// The callee's per-kind block price in its advert, and the category it
/// falls back to when the block price equals the realtime tariff.
pub const CALL_BLOCK_PRICE_KEY: &str = "kind:404";
pub const CATEGORY_REALTIME: &str = "realtime_signaling";

/// Add the callee's per-minute block price (from its cached price advert,
/// never paid here) and the most the caller's node will reserve for it.
pub fn with_call_blocks(mut quote: CallQuote, table: Option<&PeerPrice>) -> CallQuote {
    let block = advert_block_msat(table).filter(|_| quote.offer_msat.is_some());
    let fee = quote.offer_max_routing_fee_msat;
    // A ceiling the renderer cannot hold exactly (a JS number) or that
    // overflows is no ceiling: such a quote places no node-routed call.
    let max = block.and_then(|price| price.checked_add(fee))
        .and_then(|per_block| per_block.checked_mul(CALL_MAX_BLOCKS))
        .filter(|max| *max <= MAX_SAFE_MSAT);
    quote.block_msat = block.filter(|_| max.is_some());
    quote.block_max_routing_fee_msat = if quote.block_msat.is_some() { fee } else { 0 };
    quote.reservation_max_msat = if quote.block_msat.is_some() { max } else { None };
    quote
}

/// The callee's per-minute block price from its cached advert (the
/// per-kind price, or the realtime tariff it equals). `None` when the advert
/// is stale or missing or names no payable price.
pub fn advert_block_msat(table: Option<&PeerPrice>) -> Option<u64> {
    table.filter(|t| !t.stale)
        .and_then(|t| t.prices.get(CALL_BLOCK_PRICE_KEY).or_else(|| t.prices.get(CATEGORY_REALTIME)).copied())
        .filter(|price| *price > 0)
        .map(|price| price.max(crate::act::MIN_PAYMENT_MSAT))
}

/// The largest amount the renderer holds exactly (`Number.MAX_SAFE_INTEGER`).
pub const MAX_SAFE_MSAT: u64 = (1 << 53) - 1;

/// M6: the paid minutes the owner agreed to before Ring, handed to the host
/// with the offer and kept there for the call. The node's reservation is
/// checked against it before any minute is paid; it never sets an amount.
#[derive(Deserialize, Serialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct MinutesConsent {
    /// The per-minute price shown (`block_msat`).
    pub block_msat: u64,
    /// The routing allowance per minute shown (`block_max_routing_fee_msat`).
    pub block_max_routing_fee_msat: u64,
    /// The most the node may hold for the minutes, as shown (`reservation_max_msat`).
    pub max_hold_msat: u64,
    /// `call_hold_renew_v1`: the owner agreed before Ring that the call goes on
    /// past this hold, renewed this many minutes at a time at the same
    /// per-minute price and routing allowance, while the node's limits allow.
    /// Absent: the call ends when the hold is used up.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub renew_minutes: Option<u16>,
}

impl MinutesConsent {
    /// Only a consent the quote could have shown: a payable per-minute price,
    /// and a total no larger than 240 minutes at that price plus allowance.
    pub fn validated(self) -> Result<Self, String> {
        let per_block = self.block_msat.checked_add(self.block_max_routing_fee_msat)
            .ok_or("the agreed per-minute price is out of range")?;
        let most = per_block.checked_mul(CALL_MAX_BLOCKS).ok_or("the agreed hold is out of range")?;
        if self.block_msat < crate::act::MIN_PAYMENT_MSAT || self.max_hold_msat < per_block
            || self.max_hold_msat > most || self.max_hold_msat > MAX_SAFE_MSAT {
            return Err("the agreed per-minute price or hold is out of range".into());
        }
        if self.renew_minutes.is_some_and(|m| m == 0 || u64::from(m) > CALL_MAX_BLOCKS) {
            return Err("the agreed renewal is out of range".into());
        }
        Ok(self)
    }

    /// The node's reservation is within what the owner agreed to: per-minute
    /// price, routing allowance and the total held.
    /// Renewals stay within it too: `max_hold_msat` is never raised.
    pub fn covers(&self, hold: &CallReservation) -> bool {
        hold.per_block_msat <= self.block_msat
            && hold.per_block_fee_msat <= self.block_max_routing_fee_msat
            && hold.reserved_msat <= self.max_hold_msat
    }
}

/// `GET /calls?peer=` (genome M6 N1/N3): one open call's paid interval and,
/// for an outgoing call under a paired grant, its spend reservation. Read-only
/// for the renderer's running cost and block schedule; never payment authority.
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq, Eq)]
pub struct CallStatus {
    pub id: String,
    /// `reserved`, `ringing`, `live` or `ended`, aged by the node at read time.
    pub state: String,
    /// `outgoing` (this node offered) or `incoming`.
    pub direction: String,
    /// End of the last settled 60-second block (Unix ms); null before block zero.
    #[serde(default)]
    pub paid_until_ms: Option<u64>,
    #[serde(default)]
    pub next_block_seq: u32,
    /// When the next block is due (Unix ms); null when ended or at the cap.
    #[serde(default)]
    pub next_block_due_ms: Option<u64>,
    #[serde(default)]
    pub reservation: Option<CallReservation>,
}

/// The node's call-sized hold (genome `CallSpendStatus`), all in msat.
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq, Eq)]
pub struct CallReservation {
    pub reserved_msat: u64,
    /// Settled block principal plus known routing fees.
    pub spent_msat: u64,
    /// Still held, including unresolved payments; released funds excluded.
    pub remaining_msat: u64,
    pub per_block_msat: u64,
    pub per_block_fee_msat: u64,
    /// The paid-duration cap the node pinned on this hold (`[calls]
    /// max_call_minutes`, 1-240). Required: a hold without it is not paid.
    pub max_call_minutes: u16,
    pub released_msat: u64,
    pub closed: bool,
}

/// `GET /pricing/peers/:id/call`: the callee's live answer (genome asks it).
#[derive(Deserialize, Debug, Clone)]
pub struct PeerCallPrice {
    pub offer_msat: u64,
    pub signal_msat: u64,
}

/// The call price the owner sees. `None` offer: their node did not answer
/// (older genome, offline, or not listed), or its price is out of range; the
/// signal price is then only this node's own tariff, and no signal is paid on
/// it. Principals are floored to the smallest payment the app makes, as every
/// other send is.
pub fn call_quote(live: Option<&PeerCallPrice>, own_signal_msat: u64) -> CallQuote {
    let floor = |m: u64| m.max(crate::act::MIN_PAYMENT_MSAT);
    let signal = floor(live.map_or(own_signal_msat, |p| p.signal_msat));
    let fee = crate::act::routing_fee;
    // An all-in amount that overflows, or that the renderer cannot hold exactly,
    // is no price: such a quote places, answers and hangs up nothing.
    let sum = |a: u64, b: u64| a.checked_add(b).filter(|total| *total <= MAX_SAFE_MSAT);
    let total = live.map(|p| floor(p.offer_msat)).and_then(|offer| sum(sum(offer, fee(offer))?, sum(signal, fee(signal))?));
    let offer = live.map(|p| floor(p.offer_msat)).filter(|_| total.is_some());
    CallQuote {
        offer_msat: offer,
        offer_max_routing_fee_msat: offer.map(fee).unwrap_or(0),
        signal_msat: signal,
        signal_max_routing_fee_msat: fee(signal),
        call_total_msat: total,
        block_msat: None,
        block_max_routing_fee_msat: 0,
        reservation_max_msat: None,
        minutes_payable: false,
    }
}

// ---- inputs -----------------------------------------------------------------

/// A 64-hex node id, lowercased.
pub fn node_id(value: &str) -> Result<String, String> {
    let v = value.trim();
    if v.len() == 64 && v.chars().all(|c| c.is_ascii_hexdigit()) {
        Ok(v.to_ascii_lowercase())
    } else {
        Err("expected a 64-character hex node id".into())
    }
}

/// A room UUID (8-4-4-4-12 hex), lowercased.
pub fn room_id(value: &str) -> Result<String, String> {
    let v = value.trim();
    let parts: Vec<&str> = v.split('-').collect();
    let ok = parts.len() == 5
        && parts
            .iter()
            .zip([8, 4, 4, 4, 12])
            .all(|(p, n)| p.len() == n && p.chars().all(|c| c.is_ascii_hexdigit()));
    if ok {
        Ok(v.to_ascii_lowercase())
    } else {
        Err("expected a room UUID".into())
    }
}

/// `/messages?peer=…&limit=…[&before=…]`. `peer` is a node id or a room UUID;
/// both are validated, so nothing user-shaped is spliced into the path.
pub fn messages_path(peer: &str, before: Option<u64>, limit: Option<u32>) -> Result<String, String> {
    let peer = if peer.contains('-') {
        room_id(peer)?
    } else {
        node_id(peer)?
    };
    let limit = limit.unwrap_or(DEFAULT_PAGE).clamp(1, MAX_PAGE);
    let mut path = format!("/messages?peer={peer}&limit={limit}");
    if let Some(before) = before {
        path.push_str(&format!("&before={before}"));
    }
    Ok(path)
}

/// `GET /messages?room=`: a bound room's thread (genome `room_binding_v1`),
/// both directions. The room id is 64 lowercase hex, never a peer: the two
/// are the same shape, so this is its own path. `before`/`limit` count whole
/// messages.
pub fn room_thread_path(room: &str, before: Option<u64>, limit: Option<u32>) -> Result<String, String> {
    let room = node_id(room).map_err(|_| "expected a 64-character hex room id".to_string())?;
    let limit = limit.unwrap_or(DEFAULT_PAGE).clamp(1, MAX_PAGE);
    let mut path = format!("/messages?room={room}&limit={limit}");
    if let Some(before) = before {
        path.push_str(&format!("&before={before}"));
    }
    Ok(path)
}

pub fn room_members_path(id: &str) -> Result<String, String> {
    Ok(format!("/rooms/{}/members", room_id(id)?))
}

pub fn price_path(kind: u16) -> String {
    format!("/payments/price/{kind}")
}

/// Oldest first, as the stream renders. The node pages newest first.
pub fn chronological(mut messages: Vec<Message>) -> Vec<Message> {
    messages.sort_by(|a, b| a.timestamp.cmp(&b.timestamp).then_with(|| a.id.cmp(&b.id)));
    messages
}

// ---- /ws ----------------------------------------------------------------------

/// What the host forwards to the main window as the `node-live` event.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LiveEvent {
    Message {
        message: Message,
        room_id: Option<String>,
    },
    Delivery {
        message_id: String,
        status: String,
        reason: Option<String>,
    },
    Onboarding {
        step: String,
    },
    Link {
        state: LinkState,
        detail: Option<String>,
    },
    Membrane {
        event: MembraneEvent,
    },
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LinkState {
    Connecting,
    Open,
    Closed,
}

/// The `/ws` link as the socket last reported it.
///
/// Every live event the host forwards passes through [`LiveLink::publish`], so
/// the recorded state is whatever the socket session last said, never what a
/// renderer happened to hear. A renderer that subscribes late (the shell mounts
/// after the bridge has already opened) asks for [`LiveLink::replay`]; both run
/// under one lock, so a replay can never overtake a newer transition.
#[derive(Default)]
pub struct LiveLink {
    current: std::sync::Mutex<Option<LiveEvent>>,
}

impl LiveLink {
    /// Forward `event`, recording it first when it is a link transition.
    pub fn publish(&self, event: LiveEvent, emit: impl FnOnce(LiveEvent)) {
        let mut current = self.current.lock().unwrap();
        if matches!(event, LiveEvent::Link { .. }) {
            *current = Some(event.clone());
        }
        emit(event);
    }

    /// Re-send the current link state, if the bridge has reported one.
    pub fn replay(&self, emit: impl FnOnce(LiveEvent)) -> Option<LinkState> {
        let current = self.current.lock().unwrap();
        let event = current.clone()?;
        let state = match &event {
            LiveEvent::Link { state, .. } => *state,
            _ => unreachable!("only link events are recorded"),
        };
        emit(event);
        Some(state)
    }
}

/// `Recipient` is externally tagged in the envelope: `{"Node":hex}`,
/// `{"Room":uuid}`, or `"Broadcast"`.
#[derive(Deserialize)]
enum WsRecipient {
    Node(String),
    Room(String),
    Broadcast,
}

#[derive(Deserialize)]
struct WsProof {
    #[serde(default)]
    amount_msat: Option<u64>,
}

/// `WsMessage` = flattened `UkmEnvelope` + optional plaintext. Only these
/// fields are read; ciphertext, signature, nonce and the preimage are dropped.
#[derive(Deserialize)]
struct WsEnvelope {
    id: String,
    kind: u16,
    sender: String,
    recipient: WsRecipient,
    timestamp: u64,
    #[serde(default)]
    payment_proof: Option<WsProof>,
    #[serde(default)]
    plaintext: Option<String>,
}

/// One `/ws` text frame to a [`LiveEvent`]. Status frames carry a `type` tag;
/// message frames carry none. Pong, hosting and unknown frames yield `None`.
pub fn parse_ws_frame(text: &str) -> Option<LiveEvent> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    if let Some(kind) = value.get("type").and_then(|t| t.as_str()) {
        let field = |name: &str| value.get(name).and_then(|v| v.as_str()).map(str::to_owned);
        return match kind {
            "delivery_status" => Some(LiveEvent::Delivery {
                message_id: field("message_id")?,
                status: field("status")?,
                reason: field("reason"),
            }),
            "onboarding_progress" => Some(LiveEvent::Onboarding {
                step: field("status")?,
            }),
            "membrane" => Some(LiveEvent::Membrane {
                event: serde_json::from_value::<MembraneEvent>(value).ok()?.checked()?,
            }),
            _ => None,
        };
    }
    let env: WsEnvelope = serde_json::from_value(value).ok()?;
    let (recipient, room_id) = match env.recipient {
        WsRecipient::Node(id) => (id, None),
        WsRecipient::Room(id) => (id.clone(), Some(id)),
        WsRecipient::Broadcast => ("broadcast".to_string(), None),
    };
    Some(LiveEvent::Message {
        message: Message {
            id: env.id,
            kind: env.kind,
            sender: env.sender,
            recipient,
            timestamp: env.timestamp,
            plaintext: env.plaintext,
            payment_amount_msat: env.payment_proof.and_then(|p| p.amount_msat),
            copies: Vec::new(),
            admission_operation_id: None,
        },
        room_id,
    })
}

/// `ws://127.0.0.1:<port>/api/v1/ws?token=…` from the loopback API base.
///
/// Refuses anything but a plain-http loopback base: the socket carries decrypted
/// plaintext and the token, so it must never leave the machine (Gate G2).
pub fn ws_url(api_base: &str, token: &str) -> Result<String, String> {
    let rest = api_base
        .strip_prefix("http://")
        .ok_or_else(|| "live events need a plain loopback API base".to_string())?;
    let host = rest.split(['/', ':']).next().unwrap_or("");
    if host != "127.0.0.1" && host != "localhost" {
        return Err("live events are loopback-only".into());
    }
    if token.is_empty() || !token.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) {
        return Err("the node token is not URL-safe".into());
    }
    Ok(format!("ws://{}/ws?token={token}", rest.trim_end_matches('/')))
}

/// Exponential retry ceiling; equal jitter avoids synchronized reconnects.
pub fn backoff(attempt: u32) -> Duration {
    let ceiling_ms = ((1u64 << attempt.min(5)) * 1000).min(30_000);
    let mut entropy = [0u8; 8];
    let _ = getrandom::fill(&mut entropy);
    Duration::from_millis(ceiling_ms / 2 + u64::from_le_bytes(entropy) % (ceiling_ms / 2 + 1))
}

/// Own the subscription for the app lifetime. Rebuild credentials on every
/// attempt; a ready HTTP API does not imply a healthy event feed.
pub async fn run_live_feed<F, Fut>(
    mut prepare: F,
    emit: &(dyn Fn(LiveEvent) + Send + Sync),
    stopping: &(dyn Fn() -> bool + Send + Sync),
) where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<Option<(String, String)>, String>>,
{
    let reconnect = async {
        let mut attempt = 0u32;
        loop {
            let connection = prepare().await;
            let detail = match connection {
                Ok(None) => {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    continue;
                }
                Ok(Some((url, credential))) => {
                    emit(LiveEvent::Link { state: LinkState::Connecting, detail: None });
                    let opened = std::sync::atomic::AtomicBool::new(false);
                    let forward = |event| {
                        if matches!(event, LiveEvent::Link { state: LinkState::Open, .. }) {
                            opened.store(true, std::sync::atomic::Ordering::Relaxed);
                        }
                        emit(event);
                    };
                    let result = run_ws_session(&url, Some(&credential), &forward).await;
                    if opened.load(std::sync::atomic::Ordering::Relaxed) { attempt = 0; }
                    result.err()
                }
                Err(error) => Some(error),
            };
            emit(LiveEvent::Link { state: LinkState::Closed, detail });
            tokio::time::sleep(backoff(attempt)).await;
            attempt = attempt.saturating_add(1);
        }
    };
    tokio::select! {
        _ = reconnect => {},
        _ = async {
            while !stopping() { tokio::time::sleep(Duration::from_millis(250)).await; }
        } => {},
    }
}

/// Run one `/ws` session: connect, forward each parsed frame to `emit`, return
/// when the socket closes. Errors are phrased without the URL, which holds the
/// token.
pub async fn run_ws_session(
    url: &str,
    local_proxy_auth: Option<&str>,
    emit: &(dyn Fn(LiveEvent) + Send + Sync),
) -> Result<(), String> {
    let mut request = tokio_tungstenite::tungstenite::client::IntoClientRequest::into_client_request(url)
        .map_err(|_| "the live-event request could not be built".to_string())?;
    request
        .headers_mut()
        .insert("Sec-WebSocket-Protocol", "bitsov.v1".parse().expect("static header"));
    if let Some(local_proxy_auth) = local_proxy_auth {
        request.headers_mut().insert(
            crate::remote_access::LOCAL_AUTH_HEADER,
            local_proxy_auth
                .parse()
                .map_err(|_| "the local proxy credential is invalid".to_string())?,
        );
    }
    let (mut socket, _) = tokio::time::timeout(Duration::from_secs(10), tokio_tungstenite::connect_async(request))
        .await
        .map_err(|_| "the live-event handshake timed out".to_string())?
        .map_err(|e| match e {
            tokio_tungstenite::tungstenite::Error::Http(response) => {
                format!("the node refused live events ({})", response.status().as_u16())
            }
            _ => "the node's live-event socket is not reachable".to_string(),
        })?;
    emit(LiveEvent::Link {
        state: LinkState::Open,
        detail: None,
    });
    let heartbeat = Duration::from_secs(15);
    let mut deadline = tokio::time::Instant::now() + heartbeat;
    let mut awaiting_pong = false;
    loop {
        let frame = tokio::select! {
            frame = socket.next() => match frame { Some(frame) => frame, None => break },
            _ = tokio::time::sleep_until(deadline) => {
                if awaiting_pong { return Err("the live-event heartbeat timed out".into()); }
                tokio::time::timeout(Duration::from_secs(5), socket.send(Frame::Ping(b"bitsov-live".to_vec().into())))
                    .await.map_err(|_| "the live-event heartbeat timed out".to_string())?
                    .map_err(|_| "the live-event socket dropped".to_string())?;
                awaiting_pong = true;
                deadline = tokio::time::Instant::now() + heartbeat;
                continue;
            }
        };
        match frame {
            Ok(Frame::Text(text)) => {
                if let Some(event) = parse_ws_frame(text.as_str()) {
                    emit(event);
                }
            }
            Ok(Frame::Close(_)) => break,
            Ok(Frame::Pong(payload)) if payload.as_ref() == b"bitsov-live" => {
                awaiting_pong = false;
                deadline = tokio::time::Instant::now() + heartbeat;
            }
            Ok(Frame::Ping(_)) => {
                // Flush tungstenite's queued pong even on an otherwise idle feed.
                tokio::time::timeout(Duration::from_secs(5), socket.flush()).await
                    .map_err(|_| "the live-event heartbeat timed out".to_string())?
                    .map_err(|_| "the live-event socket dropped".to_string())?;
            }
            Ok(_) => {}
            Err(_) => return Err("the live-event socket dropped".into()),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn peer_lightning_mapping_is_preserved_when_reported_and_optional_on_old_nodes() {
        let node_id = "ab".repeat(32);
        let ln = format!("02{}", "cd".repeat(32));
        let peer: Peer = serde_json::from_value(serde_json::json!({"node_id": node_id, "ln_pubkey": ln})).unwrap();
        assert_eq!(serde_json::to_value(peer).unwrap()["ln_pubkey"], ln);
        let legacy: Peer = serde_json::from_value(serde_json::json!({"node_id": node_id})).unwrap();
        assert!(serde_json::to_value(legacy).unwrap()["ln_pubkey"].is_null());
    }

    #[test]
    fn chain_quote_probe_preserves_the_typed_refusal() {
        let error = conversation_ceiling_evidence(false, Err("not_ready:chain_unavailable".into())).unwrap_err();
        assert_eq!(error.code, "not_ready");
        assert_eq!(error.reason.as_deref(), Some("chain_unavailable"));
    }

    #[test]
    fn conversation_ceiling_evidence_distinguishes_missing_contract_from_failed_quote() {
        for reason in ["No route or channel yet", "Peer offline", "Quote unavailable", "Owner approval required"] {
            let err = conversation_ceiling_evidence(false, Err(reason.into())).unwrap_err();
            assert_eq!(err.code, "price_quote_unavailable");
            assert!(err.message.contains(reason));
            assert!(!err.message.contains("Upgrade"));
        }
        let legacy = conversation_ceiling_evidence(false, Ok(())).unwrap_err();
        assert_eq!(legacy.code, "price_cap_unavailable");
        assert!(legacy.message.contains("Upgrade"));
        assert!(conversation_ceiling_evidence(true, Ok(())).is_ok());
    }

    #[test]
    fn wallet_pending_fields_survive_host_projection() {
        for field in ["onchain_pending_sats", "onchain_unconfirmed_sats"] {
            for amount in [0, 188800] {
                let balance: Balance = serde_json::from_value(serde_json::json!({"balance_msat": 2004000, field: amount})).unwrap();
                let out = serde_json::to_value(wallet_overview(balance, vec![])).unwrap();
                assert_eq!(out["onchain_pending_sats"], amount);
                assert_eq!(out["balance_msat"], 2004000);
            }
        }
    }

    #[test]
    fn a_call_costs_the_callees_offer_price_then_realtime_signals() {
        let live = PeerCallPrice { offer_msat: 10_000, signal_msat: 50 };
        let q = call_quote(Some(&live), 50);
        assert_eq!(q.offer_msat, Some(10_000));
        assert_eq!(q.offer_max_routing_fee_msat, 5_000);
        assert_eq!((q.signal_msat, q.signal_max_routing_fee_msat), (1_000, 5_000));
        assert_eq!(q.call_total_msat, Some(21_000));
        // Their node did not answer: no offer, nothing to ring with.
        let none = call_quote(None, 2_000);
        assert_eq!((none.offer_msat, none.call_total_msat, none.signal_msat), (None, None, 2_000));
        let big = call_quote(Some(&PeerCallPrice { offer_msat: 2_000_000, signal_msat: 50 }), 50);
        assert_eq!(big.offer_max_routing_fee_msat, 10_000);
    }

    #[test]
    fn a_call_total_that_overflows_or_passes_the_renderers_range_is_no_price() {
        let quote = |offer_msat, signal_msat| call_quote(Some(&PeerCallPrice { offer_msat, signal_msat }), 50);
        for q in [quote(u64::MAX, 50), quote(u64::MAX - 5_000, 50), quote(50, u64::MAX), quote(50, u64::MAX - 5_000),
            quote(MAX_SAFE_MSAT, 50), quote(50, MAX_SAFE_MSAT)] {
            assert_eq!((q.offer_msat, q.call_total_msat), (None, None), "{q:?}");
        }
        // The last amount that fits: offer + its fee + signal + its fee, exactly.
        let exact = MAX_SAFE_MSAT - 10_000 - 6_000;
        assert_eq!(quote(exact, 50).call_total_msat, Some(MAX_SAFE_MSAT));
        assert_eq!(quote(exact + 1, 50).call_total_msat, None);
    }

    #[test]
    fn call_status_reads_the_node_reservation_fields_verbatim() {
        let calls: Vec<CallStatus> = serde_json::from_value(serde_json::json!([
            {"id": "0123456789abcdef0123456789abcdef", "state": "live", "direction": "outgoing", "unresolved_paid_admission": false,
             "created": null, "op_id": null, "paid_until_ms": 1_790_000_060_000u64, "next_block_seq": 1, "next_block_due_ms": 1_790_000_040_000u64,
             "reservation": {"max_call_minutes": 240, "reserved_msat": 6000, "spent_msat": 22, "remaining_msat": 5978, "per_block_msat": 20, "per_block_fee_msat": 5, "released_msat": 0, "closed": false}},
            {"id": "1123456789abcdef0123456789abcdef", "state": "ringing", "direction": "incoming", "unresolved_paid_admission": true,
             "created": null, "op_id": null, "paid_until_ms": null, "next_block_seq": 0, "next_block_due_ms": null},
        ])).unwrap();
        let hold = calls[0].reservation.as_ref().unwrap();
        assert_eq!((hold.reserved_msat, hold.spent_msat, hold.remaining_msat, hold.per_block_msat), (6000, 22, 5978, 20));
        assert_eq!((calls[0].next_block_seq, calls[0].paid_until_ms, hold.max_call_minutes), (1, Some(1_790_000_060_000), 240));
        assert_eq!((calls[1].reservation.as_ref(), calls[1].next_block_due_ms), (None, None));
        // A hold without its duration cap is not read as one: the host pays nothing for it.
        let capless = serde_json::json!([{"id": "0123456789abcdef0123456789abcdef", "state": "live", "direction": "outgoing", "next_block_seq": 0,
            "reservation": {"reserved_msat": 6000, "spent_msat": 0, "remaining_msat": 6000, "per_block_msat": 20, "per_block_fee_msat": 5, "released_msat": 0, "closed": false}}]);
        assert!(serde_json::from_value::<Vec<CallStatus>>(capless).is_err());
    }

    #[test]
    fn a_consent_holds_only_what_the_quote_showed_and_covers_only_holds_within_it() {
        let shown = MinutesConsent { block_msat: 10_000, block_max_routing_fee_msat: 5_000, max_hold_msat: 240 * 15_000, renew_minutes: None };
        assert_eq!(shown.validated(), Ok(shown));
        for renew in [1, 10, 240] {
            let renews = MinutesConsent { renew_minutes: Some(renew), ..shown };
            assert_eq!(renews.validated(), Ok(renews));
        }
        for bad in [
            MinutesConsent { max_hold_msat: 240 * 15_000 + 1, ..shown },
            MinutesConsent { max_hold_msat: 14_999, ..shown },
            MinutesConsent { block_msat: 999, ..shown },
            MinutesConsent { block_msat: u64::MAX, ..shown },
            MinutesConsent { block_msat: MAX_SAFE_MSAT, block_max_routing_fee_msat: 0, max_hold_msat: MAX_SAFE_MSAT + 1, renew_minutes: None },
            MinutesConsent { renew_minutes: Some(0), ..shown },
            MinutesConsent { renew_minutes: Some(241), ..shown },
            MinutesConsent { renew_minutes: Some(u16::MAX), ..shown },
        ] {
            assert!(bad.validated().is_err(), "{bad:?}");
        }
        let hold = |per_block: u64, fee: u64, minutes: u16| CallReservation {
            reserved_msat: (per_block + fee) * u64::from(minutes), spent_msat: 0, remaining_msat: (per_block + fee) * u64::from(minutes),
            per_block_msat: per_block, per_block_fee_msat: fee, max_call_minutes: minutes, released_msat: 0, closed: false,
        };
        assert!(shown.covers(&hold(10_000, 5_000, 240)));
        assert!(shown.covers(&hold(9_000, 2_000, 60)));
        assert!(!shown.covers(&hold(10_001, 5_000, 60)), "a higher per-minute price");
        assert!(!shown.covers(&hold(10_000, 5_001, 60)), "a wider routing allowance");
        let smaller = MinutesConsent { max_hold_msat: 60 * 15_000, ..shown };
        assert!(smaller.covers(&hold(10_000, 5_000, 60)));
        assert!(!smaller.covers(&hold(10_000, 5_000, 61)), "more held in total than agreed");
    }

    #[test]
    fn a_minute_costs_the_callees_advertised_block_price_and_the_reservation_is_bounded() {
        let live = PeerCallPrice { offer_msat: 10_000, signal_msat: 50 };
        let table = |prices: &[(&str, u64)], stale: bool| PeerPrice {
            peer_id: A.into(), prices: prices.iter().map(|(k, v)| (k.to_string(), *v)).collect(), age_secs: 1, stale,
        };
        let q = with_call_blocks(call_quote(Some(&live), 50), Some(&table(&[(CALL_BLOCK_PRICE_KEY, 10_000), (CATEGORY_REALTIME, 50)], false)));
        assert_eq!((q.block_msat, q.block_max_routing_fee_msat), (Some(10_000), 5_000));
        assert_eq!(q.reservation_max_msat, Some(240 * 15_000));
        // Equal to the realtime tariff: the advert omits the per-kind key.
        let realtime = with_call_blocks(call_quote(Some(&live), 50), Some(&table(&[(CATEGORY_REALTIME, 2_000)], false)));
        assert_eq!(realtime.block_msat, Some(2_000));
        // Stale or missing advert, or no offer price: no minute price, no call.
        for q in [
            with_call_blocks(call_quote(Some(&live), 50), Some(&table(&[(CALL_BLOCK_PRICE_KEY, 10_000)], true))),
            with_call_blocks(call_quote(Some(&live), 50), None),
            with_call_blocks(call_quote(None, 50), Some(&table(&[(CALL_BLOCK_PRICE_KEY, 10_000)], false))),
        ] {
            assert_eq!((q.block_msat, q.reservation_max_msat, q.block_max_routing_fee_msat), (None, None, 0));
        }
        // A maximum the renderer cannot hold exactly is no ceiling: no minute price, no call.
        let huge = with_call_blocks(call_quote(Some(&live), 50), Some(&table(&[(CALL_BLOCK_PRICE_KEY, MAX_SAFE_MSAT / 200)], false)));
        assert_eq!((huge.block_msat, huge.reservation_max_msat, huge.block_max_routing_fee_msat), (None, None, 0));
        let overflow = with_call_blocks(call_quote(Some(&live), 50), Some(&table(&[(CALL_BLOCK_PRICE_KEY, u64::MAX)], false)));
        assert_eq!((overflow.block_msat, overflow.reservation_max_msat), (None, None));
        assert!(!q.minutes_payable, "the host sets it from the session, never the quote");
    }

    const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const ROOM: &str = "0f8e2b7a-1c3d-4e5f-8a9b-0c1d2e3f4a5b";

    fn link(state: LinkState, detail: Option<&str>) -> LiveEvent {
        LiveEvent::Link { state, detail: detail.map(str::to_string) }
    }

    #[test]
    fn overview_projects_the_default_explorer_notice_without_endpoint_details() {
        for default in [true, false] {
            let status = serde_json::from_value(serde_json::json!({
                "status":"ok", "node_id":"x", "network":"signet",
                "chain_view":{"explorer_default":default, "trust_level":"third_party", "endpoint":"private-detail"}
            })).unwrap();
            let projected = serde_json::to_value(NodeOverview::from_status(status, 123)).unwrap();
            assert_eq!(projected["chain_view"]["explorer_default"], default);
            assert_eq!(projected["chain_view"]["trust_level"], "third_party");
            assert!(!projected.to_string().contains("private-detail"));
        }
        for view in [serde_json::Value::Null, serde_json::json!({"explorer_default":true,"trust_level":"unknown"})] {
            let status = serde_json::from_value(serde_json::json!({"status":"ok", "node_id":"x", "chain_view":view})).unwrap();
            let projected = serde_json::to_value(NodeOverview::from_status(status, 123)).unwrap();
            assert!(projected.get("chain_view").is_none());
        }
    }

    #[test]
    fn readiness_status_preserves_false_true_and_absent() {
        for ready in [Some(false), Some(true), None] {
            let mut wire = serde_json::json!({"status":"ok", "node_id":"x"});
            if let Some(ready) = ready {
                wire["money_ready"] = ready.into();
                wire["readiness"] = serde_json::json!({"money_ready":ready,"state":"offline",
                    "retry_attempt":3,"retry_after_secs":10,
                    "events":[{"sequence":1,"timestamp":1725000000,"state":"offline","money_ready":false}]});
            }
            let projected = serde_json::to_value(NodeOverview::from_status(serde_json::from_value(wire).unwrap(), 123)).unwrap();
            assert_eq!(projected.get("money_ready").and_then(|v| v.as_bool()), ready);
            if ready.is_some() {
                assert_eq!(projected["readiness"]["retry_attempt"], 3);
                assert_eq!(projected["readiness"]["events"][0]["timestamp"], 1725000000u64);
            }
        }
    }

    #[test]
    fn overview_allowlists_reported_networks() {
        for (reported, want) in [("bitcoin", Some("mainnet")), ("mainnet", Some("mainnet")),
            ("testnet", Some("testnet")), ("signet", Some("signet")), ("regtest", Some("regtest")),
            ("future-network", None), ("", None), ("Bitcoin", None), ("SIGNET", None),
            (" signet", None), ("signet ", None), ("\tsignet\n", None), ("signet\u{00a0}", None)] {
            let status = serde_json::from_value(serde_json::json!({
                "status":"ok", "node_id":"remote", "network":reported
            })).unwrap();
            assert_eq!(NodeOverview::from_status(status, 1).network.as_deref(), want);
        }
    }

    /// The node's owner `/status` as it answers (konsensus-api `HealthResponse`, rc25): the
    /// protocol number is `version`, the release is `node_version`.
    #[test]
    fn overview_carries_the_running_box_release_from_its_own_status() {
        let status: NodeStatusResponse = serde_json::from_value(serde_json::json!({
            "status": "ok",
            "node_id": "ab".repeat(32),
            "connected_peers": 2,
            "connected_peer_ids": ["cd".repeat(32), "ef".repeat(32)],
            "e2ee_sessions": 1,
            "pending_deliveries": 0,
            "lightning_available": true,
            "lightning_payment_capable": true,
            "lightning_balance_msat": 1_000_000,
            "uptime_secs": 61,
            "version": 2,
            "node_version": "0.3.0-rc25",
            "lightning_backend": "ldk",
            "chain_backend": "esplora",
            "chain_view": {"trust_level": "third_party", "explorer_default": true},
            "chain_sync": null,
            "block_height": 230_000,
            "max_call_minutes": 10,
            "network": "signet",
            "api_capabilities": ["energy_v1"]
        })).unwrap();
        let overview = NodeOverview::from_status(status, 1);
        assert_eq!(overview.node_version.as_deref(), Some("0.3.0-rc25"));
        assert_eq!(overview.version.as_deref(), Some("api v2"));
        let json = serde_json::to_value(&overview).unwrap();
        assert_eq!(json["node_version"], "0.3.0-rc25");
    }

    #[test]
    fn a_box_release_passes_only_in_its_own_shape() {
        for good in ["0.3.0", "0.3.0-rc25", "1.0.0-beta.2", "12.34.567890"] {
            assert_eq!(node_release(Some(good)).as_deref(), Some(good), "{good}");
        }
        for bad in ["", "v0.3.0", "0.3", "0.3.0.1", "0.3.0-", "0.3.0-RC25", "0.3.0-rc25 ", " 0.3.0", "0.3.0-rc25-x",
                    "0.3.0+abc", "0.3.0-a/b", "12345.0.0", "0.3.0-aaaaaaaaaaaaaaaaa", "api v2", "0.3.0-é"] {
            assert_eq!(node_release(Some(bad)), None, "{bad:?}");
        }
        assert_eq!(node_release(None), None);
        // An older box that does not say its release: none, never a guess.
        let status: NodeStatusResponse = serde_json::from_value(serde_json::json!({"status": "ok", "node_id": "x", "version": 2})).unwrap();
        assert_eq!(NodeOverview::from_status(status, 1).node_version, None);
        let json = serde_json::to_value(NodeOverview::from_status(serde_json::from_value(serde_json::json!({"status": "ok", "node_id": "x"})).unwrap(), 1)).unwrap();
        assert!(json.get("node_version").is_none());
    }

    #[test]
    fn overview_normalizes_node_bitcoin_network_for_invoice_comparison() {
        let status: NodeStatusResponse = serde_json::from_value(serde_json::json!({
            "status": "ok", "node_id": "remote", "network": "bitcoin"
        })).unwrap();
        assert_eq!(NodeOverview::from_status(status, 1).network.as_deref(), Some("mainnet"));
    }

    #[test]
    fn overview_preserves_starter_capability_and_remote_network() {
        let status: NodeStatusResponse = serde_json::from_value(serde_json::json!({
            "status": "ok", "node_id": "remote", "network": "signet",
            "api_capabilities": ["starter_channel_request_v1", "unknown"]
        })).unwrap();
        let view = NodeOverview::from_status(status, 1);
        assert_eq!(view.network.as_deref(), Some("signet"));
        assert_eq!(view.capabilities, ["starter_channel_request_v1"]);
    }

    #[test]
    fn overview_preserves_advertised_front_door_and_filters_unknown_capabilities() {
        let status = serde_json::from_value(serde_json::json!({
            "status": "ok", "node_id": "x",
            "api_capabilities": ["unknown_future_v1", "front_door_v1", "front_door_v1", "porch_quote_v1"]
        })).unwrap();
        let projected = serde_json::to_value(NodeOverview::from_status(status, 123)).unwrap();
        assert_eq!(projected["capabilities"], serde_json::json!(["porch_quote_v1", "front_door_v1"]));

        let status = serde_json::from_value(serde_json::json!({
            "status": "ok", "node_id": "x", "api_capabilities": ["unknown_future_v1"]
        })).unwrap();
        let projected = serde_json::to_value(NodeOverview::from_status(status, 123)).unwrap();
        assert_eq!(projected["capabilities"], serde_json::json!([]));
    }

    #[test]
    fn overview_passes_on_what_the_owner_device_of_the_box_may_approve_itself() {
        let own = ["owner_device_approval_first_contact_self_v1", "owner_device_approval_local_self_v1",
            "owner_device_approval_local_invites_v1", "owner_device_approval_pay_invoice_v1"];
        let status = serde_json::from_value(serde_json::json!({ "status": "ok", "node_id": "x", "api_capabilities": own })).unwrap();
        assert_eq!(NodeOverview::from_status(status, 123).capabilities, own);
    }

    #[test]
    fn overview_only_offers_breaker_reset_for_the_exact_advertised_capability() {
        for (caps, expected) in [
            (serde_json::json!(["owner_device_approval_breaker_reset_v1", "owner_device_approval_breaker_reset_v1"]),
             serde_json::json!(["owner_device_approval_breaker_reset_v1"])),
            (serde_json::json!(["owner_device_approval_v1", "owner_device_approval_breaker_reset_v2"]),
             serde_json::json!(["owner_device_approval_v1"])),
            (serde_json::json!([]), serde_json::json!([])),
        ] {
            let status = serde_json::from_value(serde_json::json!({
                "status": "ok", "node_id": "x", "api_capabilities": caps
            })).unwrap();
            let projected = serde_json::to_value(NodeOverview::from_status(status, 123)).unwrap();
            assert_eq!(projected["capabilities"], expected);
        }
    }

    #[test]
    fn overview_preserves_owner_device_approval_and_still_filters_unknown() {
        let status = serde_json::from_value(serde_json::json!({
            "status": "ok", "node_id": "x",
            "api_capabilities": ["owner_device_approval_v2", "owner_device_approval_v1", "unknown_future_v1", "<script>", "owner_device_approval_v1"]
        })).unwrap();
        let projected = serde_json::to_value(NodeOverview::from_status(status, 123)).unwrap();
        assert_eq!(projected["capabilities"], serde_json::json!(["owner_device_approval_v1"]));

        let status = serde_json::from_value(serde_json::json!({
            "status": "ok", "node_id": "x", "api_capabilities": ["owner_device_approval"]
        })).unwrap();
        let projected = serde_json::to_value(NodeOverview::from_status(status, 123)).unwrap();
        assert_eq!(projected["capabilities"], serde_json::json!([]), "only the exact string passes");
    }

    #[test]
    fn live_link_replays_the_state_the_socket_last_reported() {
        let live = LiveLink::default();
        let mut sent = Vec::new();
        assert_eq!(live.replay(|e| sent.push(e)), None, "nothing to replay before the bridge runs");
        assert!(sent.is_empty());

        live.publish(link(LinkState::Connecting, None), |e| sent.push(e));
        live.publish(link(LinkState::Open, None), |e| sent.push(e));
        // Traffic after the open does not change the link state.
        live.publish(LiveEvent::Onboarding { step: "funding-seen".into() }, |e| sent.push(e));
        assert_eq!(sent.len(), 3);

        let mut replayed = Vec::new();
        assert_eq!(live.replay(|e| replayed.push(e)), Some(LinkState::Open));
        assert_eq!(replayed, [link(LinkState::Open, None)]);

        live.publish(link(LinkState::Closed, Some("the live-event socket dropped")), |_| {});
        let mut replayed = Vec::new();
        assert_eq!(live.replay(|e| replayed.push(e)), Some(LinkState::Closed));
        assert_eq!(replayed, [link(LinkState::Closed, Some("the live-event socket dropped"))]);
    }

    #[test]
    fn peer_and_room_ids_are_validated_before_they_reach_a_path() {
        assert_eq!(node_id(&A.to_uppercase()).unwrap(), A);
        assert!(node_id("../payments/pay").is_err());
        assert!(node_id(&A[..63]).is_err());
        assert_eq!(room_id(ROOM).unwrap(), ROOM);
        assert!(room_id("0f8e2b7a-1c3d-4e5f-8a9b-0c1d2e3f4a5b/../../x").is_err());
        assert!(room_members_path("x").is_err());
        assert_eq!(room_members_path(ROOM).unwrap(), format!("/rooms/{ROOM}/members"));
    }

    #[test]
    fn messages_path_clamps_the_page_and_carries_the_cursor() {
        assert_eq!(messages_path(A, None, None).unwrap(), format!("/messages?peer={A}&limit=50"));
        assert_eq!(
            messages_path(ROOM, Some(1_725_000_000_000), Some(5000)).unwrap(),
            format!("/messages?peer={ROOM}&limit=200&before=1725000000000")
        );
        assert!(messages_path(A, None, Some(0)).unwrap().contains("limit=1"));
        assert!(messages_path("zz&limit=1000", None, None).is_err());
    }

    #[test]
    fn a_room_thread_is_its_own_path_and_keeps_each_copy() {
        let room = "AB".repeat(32);
        assert_eq!(room_thread_path(&room, None, None).unwrap(), format!("/messages?room={}&limit=50", "ab".repeat(32)));
        assert_eq!(room_thread_path(&room, Some(7), Some(5000)).unwrap(), format!("/messages?room={}&limit=200&before=7", "ab".repeat(32)));
        assert!(room_thread_path(ROOM, None, None).is_err(), "a UUID room is not a bound room");
        assert!(room_thread_path(&format!("{}&peer=x", "ab".repeat(32)), None, None).is_err());
        let body = serde_json::json!([{
            "id": "c2", "kind": 0, "sender": A, "recipient": "ab".repeat(32), "timestamp": 9,
            "ciphertext": "deadbeef", "payment_amount_msat": 5000, "payment_hash": "ff", "plaintext": "{}",
            "room": {"id": "ab".repeat(32), "roster": [], "salt": "00"}, "room_msg": "11",
            "copies": [{"recipient": "bb", "id": "c1", "payment_amount_msat": 2000}, {"recipient": "cc", "id": "c2", "payment_amount_msat": 3000}]
        }, {"id": "x", "kind": 0, "sender": A, "recipient": "bb", "timestamp": 1}]);
        let messages: Vec<Message> = serde_json::from_value(body).unwrap();
        let out = serde_json::to_value(&messages).unwrap();
        assert_eq!(out[0]["copies"][1], serde_json::json!({"recipient": "cc", "id": "c2", "payment_amount_msat": 3000}));
        assert!(out[1].get("copies").is_none(), "no copies outside a room thread");
        let text = out.to_string();
        assert!(!text.contains("deadbeef") && !text.contains("payment_hash"), "{text}");
    }

    #[test]
    fn rest_shapes_decode_and_drop_what_the_renderer_must_not_see() {
        let body = serde_json::json!([{
            "id": "ab", "kind": 0, "sender": A, "recipient": "11", "timestamp": 5,
            "ciphertext": "deadbeef", "payment_amount_msat": 4242, "payment_hash": "ff",
            "plaintext": "hi", "references": ["x"]
        }]);
        let messages: Vec<Message> = serde_json::from_value(body).unwrap();
        let out = serde_json::to_string(&messages).unwrap();
        assert!(out.contains("\"plaintext\":\"hi\""));
        assert!(!out.contains("deadbeef") && !out.contains("payment_hash"));

        let peers: Vec<Peer> = serde_json::from_value(serde_json::json!([{
            "node_id": A, "addr": "127.0.0.1:9735", "label": null, "connected": true,
            "auto_connect": true, "fingerprint": "aaaaaaaa", "safety_number": "1 2", "tier": "T1"
        }]))
        .unwrap();
        assert_eq!(peers[0].label, None);
        assert!(!serde_json::to_string(&peers).unwrap().contains("safety_number"));

        let rooms: Vec<Room> = serde_json::from_value(serde_json::json!([{
            "id": ROOM, "name": "Mexico", "created_by": A, "created_at": "2026-09-27T10:00:00Z",
            "metadata": {"secret": "x"}
        }]))
        .unwrap();
        assert!(!serde_json::to_string(&rooms).unwrap().contains("secret"));
    }

    /// What the app keeps of the box's answer about its channel partners: a count of the
    /// Lightning keys it names, and a hub only when the box is switched on for one of them.
    #[test]
    fn channel_partners_counts_named_keys_and_knows_a_hub_only_when_switched_on() {
        let key = format!("02{}", "ab".repeat(32));
        let other = format!("03{}", "cd".repeat(32));
        let said = |v: serde_json::Value| channel_partners(&serde_json::from_value::<NodeLiquidity>(v).unwrap());
        // A fresh box: nobody.
        assert_eq!(said(serde_json::json!({"enabled": false, "providers": [], "selected_provider": null})), ChannelPartners { named: 0, hub: false, beyond_names: false });
        // Two people with one channel between them: the other is named and not switched on.
        assert_eq!(said(serde_json::json!({"enabled": false, "providers": [key]})), ChannelPartners { named: 1, hub: false, beyond_names: false });
        // A box set up with a starter hub.
        assert_eq!(said(serde_json::json!({"enabled": true, "providers": [key], "selected_provider": key})), ChannelPartners { named: 1, hub: true, beyond_names: false });
        // Switched on for somebody it does not name, or chosen but switched off: no hub.
        assert_eq!(said(serde_json::json!({"enabled": true, "providers": [key], "selected_provider": other})), ChannelPartners { named: 1, hub: false, beyond_names: false });
        assert_eq!(said(serde_json::json!({"enabled": false, "providers": [key, other], "selected_provider": key})), ChannelPartners { named: 2, hub: false, beyond_names: false });
        // A name that is no key is nobody.
        assert_eq!(said(serde_json::json!({"enabled": true, "providers": ["", "hub", "02abc"], "selected_provider": "hub"})), ChannelPartners { named: 0, hub: false, beyond_names: false });
        // An answer without the list is not an answer: never read as "nobody".
        assert!(serde_json::from_value::<NodeLiquidity>(serde_json::json!({"enabled": true})).is_err());
        // "Not held to the names" is passed on only where it is so.
        assert_eq!(serde_json::to_value(ChannelPartners { named: 0, hub: false, beyond_names: true }).unwrap(), serde_json::json!({"named": 0, "hub": false, "beyond_names": true}));
        assert_eq!(serde_json::to_value(ChannelPartners { named: 1, hub: true, beyond_names: false }).unwrap(), serde_json::json!({"named": 1, "hub": true}));
        // Left out of the wallet read until the box has said it.
        let wallet = wallet_overview(serde_json::from_value(serde_json::json!({"balance_msat": 1})).unwrap(), vec![]);
        assert!(serde_json::to_value(&wallet).unwrap().get("channel_partners").is_none());
    }

    #[test]
    fn wallet_breakdown_preserves_present_absent_zero_and_partial_categories() {
        let fields = [
            "onchain_spendable_sats", "onchain_total_sats", "anchor_reserve_sats",
            "lightning_spendable_sats", "closing_sats", "contested_sats",
        ];
        for body in [
            serde_json::json!({"balance_msat": 480_000_000}),
            serde_json::json!({"balance_msat": 480_000_000,
                "onchain_spendable_sats": 90_000, "onchain_total_sats": 130_000,
                "anchor_reserve_sats": 25_000, "lightning_spendable_sats": 210_000,
                "closing_sats": 80_000, "contested_sats": 7_000}),
            serde_json::json!({"balance_msat": 480_000_000,
                "onchain_spendable_sats": 0, "onchain_total_sats": 0,
                "anchor_reserve_sats": 0, "lightning_spendable_sats": 0,
                "closing_sats": 0, "contested_sats": 0}),
            serde_json::json!({"balance_msat": 480_000_000, "closing_sats": 42}),
        ] {
            let balance = serde_json::from_value(body.clone()).unwrap();
            let out = serde_json::to_value(wallet_overview(balance, vec![])).unwrap();
            assert_eq!(out["balance_msat"], 480_000_000);
            for field in fields {
                assert_eq!(out.get(field), Some(&body[field]), "{field}: {body}");
            }
        }
    }

    #[test]
    fn wallet_outbound_counts_active_channels_only() {
        let ch = |local, active| Channel {
            channel_id: "c".into(),
            peer_pubkey: "02".into(),
            capacity_msat: local + 1,
            local_balance_msat: local,
            remote_balance_msat: 1,
            active,
        };
        let balance = serde_json::from_value(serde_json::json!({"balance_msat": 52_500_000})).unwrap();
        let w = wallet_overview(balance, vec![ch(500_000, true), ch(80_000, false)]);
        assert_eq!(w.balance_msat, 52_500_000);
        assert_eq!(w.lightning_outbound_msat, 500_000);
        assert_eq!(w.channels.len(), 2);
    }

    #[test]
    fn price_quote_uses_the_peer_table_only_when_cached() {
        let own = || KindPrice { kind: 0, price_msat: 1_000 };
        let tables = vec![PeerPrice {
            peer_id: A.to_uppercase(),
            prices: HashMap::from([(CATEGORY_COMMUNICATION.to_string(), 2_000)]),
            age_secs: 240,
            stale: true,
        }];
        let q = price_quote(own(), &tables, Some(A));
        assert_eq!((q.own_msat, q.peer_msat, q.peer_age_secs, q.peer_stale), (1_000, Some(2_000), Some(240), true));
        let q = price_quote(own(), &tables, Some(&"b".repeat(64)));
        assert_eq!((q.peer_msat, q.peer_age_secs, q.peer_stale), (None, None, false));
        assert_eq!(price_quote(own(), &[], None).peer_msat, None);
    }

    #[test]
    fn ws_message_frames_become_projected_messages() {
        let frame = serde_json::json!({
            "id": "0a", "kind": 0, "sender": A, "recipient": {"Room": ROOM},
            "timestamp": 1_725_000_000_000u64, "ciphertext": [1, 2, 3],
            "payment_proof": {"payment_hash": "ff", "preimage": "PREIMAGE", "amount_msat": 1000},
            "signature": "SIG", "nonce": "NONCE", "references": [], "plaintext": "gm"
        });
        let event = parse_ws_frame(&frame.to_string()).expect("message");
        match &event {
            LiveEvent::Message { message, room_id } => {
                assert_eq!(room_id.as_deref(), Some(ROOM));
                assert_eq!(message.recipient, ROOM);
                assert_eq!(message.payment_amount_msat, Some(1000));
                assert_eq!(message.plaintext.as_deref(), Some("gm"));
            }
            other => panic!("{other:?}"),
        }
        let out = serde_json::to_string(&event).unwrap();
        for secret in ["PREIMAGE", "SIG", "NONCE", "ciphertext"] {
            assert!(!out.contains(secret), "{secret} leaked to the renderer");
        }
        assert!(out.contains("\"type\":\"message\""));

        let direct = serde_json::json!({
            "id": "0b", "kind": 0, "sender": A, "recipient": {"Node": "11"}, "timestamp": 1
        });
        match parse_ws_frame(&direct.to_string()) {
            Some(LiveEvent::Message { message, room_id: None }) => {
                assert_eq!(message.recipient, "11");
                assert_eq!(message.payment_amount_msat, None);
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn ws_status_frames_are_tagged_and_noise_is_dropped() {
        assert_eq!(
            parse_ws_frame(r#"{"type":"delivery_status","message_id":"0a","status":"rejected","reason":"price"}"#),
            Some(LiveEvent::Delivery {
                message_id: "0a".into(),
                status: "rejected".into(),
                reason: Some("price".into())
            })
        );
        assert_eq!(
            parse_ws_frame(r#"{"type":"onboarding_progress","message_id":"onboarding","status":"funding-seen"}"#),
            Some(LiveEvent::Onboarding { step: "funding-seen".into() })
        );
        assert_eq!(parse_ws_frame(r#"{"type":"pong"}"#), None);
        assert_eq!(parse_ws_frame(r#"{"type":"operator_hosting_overdue","message_id":"x","status":"y"}"#), None);
        assert_eq!(parse_ws_frame("not json"), None);
        assert_eq!(parse_ws_frame(r#"{"id":"x"}"#), None);
    }

    #[test]
    fn ws_membrane_frames_are_projected_and_checked() {
        let a = "ab".repeat(32);
        let frame = format!(
            r#"{{"type":"membrane","seq":7,"at":1000,"direction":"inbound","verdict":"admitted","code":"settled","kind":0,"counterparty":"{}","first_contact":true,"paid_msat":20000,"payment_hash":"ff","preimage":"ee"}}"#,
            a.to_uppercase()
        );
        let Some(LiveEvent::Membrane { event }) = parse_ws_frame(&frame) else { panic!("membrane frame dropped") };
        assert_eq!(event.counterparty.as_deref(), Some(a.as_str()), "lowercased id");
        assert!(event.first_contact);
        let json = serde_json::to_string(&LiveEvent::Membrane { event }).unwrap();
        assert!(!json.contains("payment_hash") && !json.contains("preimage"), "{json}");

        // A counterparty that is not id-shaped, or an unknown verdict, drops the frame.
        assert_eq!(parse_ws_frame(r#"{"type":"membrane","seq":1,"at":1,"direction":"inbound","verdict":"admitted","code":"settled","counterparty":"../x"}"#), None);
        assert_eq!(parse_ws_frame(r#"{"type":"membrane","seq":1,"at":1,"direction":"inbound","verdict":"maybe","code":"settled"}"#), None);
        assert_eq!(parse_ws_frame(r#"{"type":"membrane","seq":1,"at":1,"direction":"inbound","verdict":"refused","code":"<b>"}"#), None);
        // A refusal without a verified sender stays anonymous.
        let Some(LiveEvent::Membrane { event }) = parse_ws_frame(
            r#"{"type":"membrane","seq":2,"at":2,"direction":"inbound","verdict":"refused","code":"unpaid","required_msat":20000,"paid_msat":0}"#,
        ) else { panic!() };
        assert_eq!((event.counterparty, event.required_msat), (None, Some(20000)));
    }

    #[test]
    fn a_peer_takes_meetings_only_when_connected_with_the_exact_advert() {
        let peers: Vec<Peer> = serde_json::from_str(r#"[
            {"node_id":"a","connected":true,"capabilities":["X3dh","Custom(\"call_meeting_v1\")"]},
            {"node_id":"b","connected":true,"capabilities":["X3dh"]},
            {"node_id":"c","connected":false,"capabilities":["Custom(\"call_meeting_v1\")"]},
            {"node_id":"d","connected":true},
            {"node_id":"e","connected":true,"capabilities":["Custom(\"call_meeting_v1x\")","call_meeting_v1"]},
            {"node_id":"f","connected":true,"meetings":true}
        ]"#).unwrap();
        let peers = with_meeting_support(peers);
        assert_eq!(peers.iter().map(|p| p.meetings).collect::<Vec<_>>(), [true, false, false, false, false, false]);
        // The renderer sees the derived flag, never the raw capability list.
        let out = serde_json::to_value(&peers[0]).unwrap();
        assert_eq!(out["meetings"], true);
        assert!(out.get("capabilities").is_none(), "{out}");
    }

    /// The renderer's shell tests read the node overview from this same
    /// fixture, so a capability the overview drops here is one the renderer
    /// never sees (`call_hold_renew_v1` stayed off until it was listed).
    #[test]
    fn overview_from_the_shared_fixture_keeps_hold_renewal_and_weekly_budget() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!("../../tests/fixtures/node-status-overview.json")).unwrap();
        let status: NodeStatusResponse = serde_json::from_value(fixture["status"].clone()).unwrap();
        let read_at = fixture["read_at"].as_u64().unwrap();
        let projected = serde_json::to_value(NodeOverview::from_status(status, read_at)).unwrap();
        assert_eq!(projected, fixture["overview"]);
        for cap in ["call_hold_renew_v1", "owner_device_approval_weekly_budget_v1", "owner_device_approval_weekly_budget_self_v1"] {
            assert!(projected["capabilities"].as_array().unwrap().iter().any(|c| c == cap), "{cap} dropped: {projected}");
        }
    }

    #[test]
    fn overview_keeps_the_call_capabilities_by_their_exact_names_only() {
        let status = serde_json::from_value(serde_json::json!({
            "status": "ok", "node_id": "x",
            "api_capabilities": ["call_continuity_v1", "call_reply_free_v1", "standing_allowance_v1",
                "call_continuity_v2", "call_reply_free", "Custom(\"call_reply_free_v1\")", "standing_allowance_v1x"]
        })).unwrap();
        let projected = serde_json::to_value(NodeOverview::from_status(status, 123)).unwrap();
        assert_eq!(projected["capabilities"], serde_json::json!(["call_continuity_v1", "call_reply_free_v1", "standing_allowance_v1"]));
        for one in ["call_continuity_v1", "call_reply_free_v1", "standing_allowance_v1"] {
            let status = serde_json::from_value(serde_json::json!({"status": "ok", "node_id": "x", "api_capabilities": [one]})).unwrap();
            assert_eq!(serde_json::to_value(NodeOverview::from_status(status, 1)).unwrap()["capabilities"], serde_json::json!([one]));
        }
        let legacy = serde_json::from_value(serde_json::json!({"status": "ok", "node_id": "x"})).unwrap();
        assert_eq!(serde_json::to_value(NodeOverview::from_status(legacy, 1)).unwrap()["capabilities"], serde_json::json!([]));
    }

    #[test]
    fn a_peer_takes_free_call_replies_only_when_connected_with_the_exact_advert() {
        let peers: Vec<Peer> = serde_json::from_str(r#"[
            {"node_id":"a","connected":true,"capabilities":["X3dh","Custom(\"call_reply_free_v1\")"]},
            {"node_id":"b","connected":false,"capabilities":["Custom(\"call_reply_free_v1\")"]},
            {"node_id":"c","connected":true,"capabilities":["call_reply_free_v1","Custom(\"call_reply_free_v1x\")"]},
            {"node_id":"d","connected":true},
            {"node_id":"e","connected":true,"free_replies":true},
            {"node_id":"f","connected":true,"capabilities":["Custom(\"call_meeting_v1\")"]}
        ]"#).unwrap();
        let peers = with_meeting_support(peers);
        assert_eq!(peers.iter().map(|p| p.free_replies).collect::<Vec<_>>(), [true, false, false, false, false, false]);
        assert_eq!(peers.iter().map(|p| p.meetings).collect::<Vec<_>>(), [false, false, false, false, false, true]);
        let out = serde_json::to_value(&peers[0]).unwrap();
        assert_eq!(out["free_replies"], true);
        assert!(out.get("capabilities").is_none(), "{out}");
    }

    #[test]
    fn a_peer_takes_rooms_only_when_connected_with_the_exact_advert_and_sessions_come_from_the_node() {
        let peers: Vec<Peer> = serde_json::from_str(r#"[
            {"node_id":"AA","connected":true,"capabilities":["Custom(\"room_binding_v1\")"]},
            {"node_id":"bb","connected":false,"capabilities":["Custom(\"room_binding_v1\")"]},
            {"node_id":"cc","connected":true,"capabilities":["room_binding_v1","Custom(\"call_meeting_v1\")"]},
            {"node_id":"dd","connected":true,"rooms":true,"session":true}
        ]"#).unwrap();
        let peers = with_meeting_support(peers);
        assert_eq!(peers.iter().map(|p| (p.rooms, p.meetings)).collect::<Vec<_>>(), [(true, false), (false, false), (false, true), (false, false)]);
        let sessions: Vec<Session> = serde_json::from_str(r#"[{"peer_id":"aa","active":true},{"peer_id":"cc","active":false}]"#).unwrap();
        let with = with_sessions(peers.clone(), Some(&sessions));
        assert_eq!(with.iter().map(|p| p.session).collect::<Vec<_>>(), [true, false, false, false]);
        assert!(with_sessions(peers, None).iter().all(|p| !p.session), "unreadable sessions: nobody");
        assert_eq!(serde_json::to_value(&with[0]).unwrap()["rooms"], true);
    }

    #[test]
    fn a_peer_is_offered_porch_reads_only_when_connected_with_the_exact_advert() {
        let peers: Vec<Peer> = serde_json::from_str(r#"[
            {"node_id":"a","connected":true,"capabilities":["X3dh","Custom(\"porch_read_v1\")"]},
            {"node_id":"b","connected":true,"capabilities":["X3dh","Custom(\"call_meeting_v1\")"]},
            {"node_id":"c","connected":false,"capabilities":["Custom(\"porch_read_v1\")"]},
            {"node_id":"d","connected":true,"capabilities":["porch_read_v1","Custom(\"porch_read_v1x\")"]},
            {"node_id":"e","connected":true,"porch":true},
            {"node_id":"f","connected":true,"capabilities":["Custom(\"porch_quote_v1\")"]},
            {"node_id":"g","connected":false,"capabilities":["Custom(\"porch_quote_v1\")"]},
            {"node_id":"h","connected":true,"capabilities":["porch_quote_v1","Custom(\"porch_quote_v1x\")"]}
        ]"#).unwrap();
        let peers = with_porch_support(with_meeting_support(peers));
        assert_eq!(peers.iter().map(|p| p.porch).collect::<Vec<_>>(), [true, false, false, false, false, true, false, false]);
        assert_eq!(peers.iter().map(|p| p.meetings).collect::<Vec<_>>(), [false, true, false, false, false, false, false, false]);
        assert_eq!(serde_json::to_value(&peers[0]).unwrap()["porch"], true);
    }

    #[test]
    fn organism_reads_are_projected_and_capabilities_filtered() {
        assert_eq!(energy_path("24h").unwrap(), "/energy?window=24h");
        assert!(energy_path("30d").is_err());
        assert!(energy_path("24h&x=1").is_err());
        assert_eq!(membrane_path(None), "/membrane?limit=50");
        assert_eq!(membrane_path(Some(9999)), "/membrane?limit=500");

        let a = "cd".repeat(32);
        let node: NodeEnergy = serde_json::from_str(&format!(
            r#"{{"window":"24h","as_of_ms":5,"since_ms":0,"bucket_ms":3600000,
               "buckets":[{{"start_ms":7200000,"in_msat":1,"out_msat":0}},{{"start_ms":0,"in_msat":2,"out_msat":3}}],
               "counterparties":[{{"counterparty":"{a}","counterparty_kind":"node","in_msat":4,"out_msat":5,"in_count":1,"out_count":1}},
                                  {{"counterparty":"0f8e2b7a-1c3d-4e5f-8a9b-0c1d2e3f4a5b","counterparty_kind":"room","in_msat":1,"out_msat":0,"in_count":1,"out_count":0}},
                                  {{"counterparty":"not an id","in_msat":9}}],
               "totals":{{"in_msat":5,"out_msat":5,"in_count":2,"out_count":1}},"truncated":false,"source":"x"}}"#
        ))
        .unwrap();
        let read = EnergyRead::from_node(node);
        assert_eq!(read.buckets.iter().map(|b| b.start_ms).collect::<Vec<_>>(), [0, 7_200_000], "oldest first");
        assert_eq!(read.counterparties.len(), 2, "a non-id counterparty is dropped");
        assert_eq!((read.counterparties[0].kind, read.counterparties[1].kind), ("peer", "room"));

        let status: NodeStatusResponse = serde_json::from_str(
            r#"{"status":"ok","node_id":"x","api_capabilities":["paid_send_caps_v1","membrane_v1","energy_v1","<script>"]}"#,
        )
        .unwrap();
        assert_eq!(NodeOverview::from_status(status, 1).capabilities, ["energy_v1", "membrane_v1"]);
        let rc7: NodeStatusResponse = serde_json::from_str(r#"{"status":"ok","node_id":"x"}"#).unwrap();
        assert!(NodeOverview::from_status(rc7, 1).capabilities.is_empty(), "rc7 advertises nothing: v1 sources");
    }

    /// Only a well-formed compressed key passes: the box's own Lightning key
    /// and a contact's proven key. A claimed key is kept apart from a proven one.
    #[test]
    fn lightning_keys_are_well_formed_or_absent() {
        let key = format!("02{}", "5A".repeat(32));
        let read = |extra: &str| {
            let s: NodeStatusResponse = serde_json::from_str(&format!(r#"{{"status":"ok","node_id":"x"{extra}}}"#)).unwrap();
            serde_json::to_value(NodeOverview::from_status(s, 1)).unwrap()
        };
        assert_eq!(read(&format!(r#","lightning_node_pubkey":"{key}""#))["lightning_node_pubkey"], key.to_lowercase());
        for bad in ["", "02", "045a", "zz", "<b>"] {
            assert!(read(&format!(r#","lightning_node_pubkey":"{bad}""#)).get("lightning_node_pubkey").is_none(), "{bad}");
        }
        assert!(read("").get("lightning_node_pubkey").is_none());
        let peer = |extra: &str| serde_json::from_str::<Peer>(&format!(r#"{{"node_id":"a","addr":null,"label":null,"connected":true,"fingerprint":null{extra}}}"#)).unwrap();
        assert_eq!(peer(&format!(r#","proven_ln_pubkey":"{key}""#)).proven_ln_pubkey, Some(key.to_lowercase()));
        for bad in [r#","proven_ln_pubkey":"045a""#, r#","proven_ln_pubkey":7"#, r#","proven_ln_pubkey":null"#, ""] {
            assert_eq!(peer(bad).proven_ln_pubkey, None, "{bad}");
        }
        let claimed = peer(&format!(r#","ln_pubkey":"{key}""#));
        assert_eq!((claimed.ln_pubkey.is_some(), claimed.proven_ln_pubkey), (true, None));
        assert!(serde_json::to_value(peer("")).unwrap().get("proven_ln_pubkey").is_none(), "older shape unchanged");
    }

    #[test]
    fn custody_mode_is_projected_and_only_ever_strengthened() {
        let read = |extra: &str| {
            let s: NodeStatusResponse = serde_json::from_str(&format!(r#"{{"status":"ok","node_id":"x"{extra}}}"#)).unwrap();
            serde_json::to_value(NodeOverview::from_status(s, 1)).unwrap()
        };
        assert!(read("").get("custody_mode").is_none(), "an older node reports nothing raw");
        for mode in ["local_seed", "encrypted_seed", "hosted_custody", "money_signer", "remote_signer"] {
            assert_eq!(read(&format!(r#","custody_mode":"{mode}""#))["custody_mode"], mode);
        }
        assert!(read(r#","custody_mode":"<b>trust me</b>""#).get("custody_mode").is_none(), "unknown values are dropped");
        // Verified local: report passes through; older nodes stay silent.
        for mode in ["local_seed", "encrypted_seed", "hosted_custody", "money_signer", "remote_signer"] {
            assert_eq!(custody_mode(Some(mode), true), Some(mode));
        }
        assert_eq!(custody_mode(None, true), None);
        // Unverified (SSH forward, proxy, external attach): local seed claims
        // become hosted; signer modes and explicit hosted pass through.
        for reported in [None, Some("local_seed"), Some("encrypted_seed"), Some("hosted_custody"), Some("bogus")] {
            assert_eq!(custody_mode(reported, false), Some("hosted_custody"), "{reported:?}");
        }
        assert_eq!(custody_mode(Some("remote_signer"), false), Some("remote_signer"));
        assert_eq!(custody_mode(Some("money_signer"), false), Some("money_signer"));
    }

    #[test]
    fn custody_report_survives_host_projection_without_proving_local_custody() {
        for reported in [None, Some("local_seed"), Some("encrypted_seed"), Some("hosted_custody"), Some("money_signer"), Some("remote_signer"), Some("unknown")] {
            let status: NodeStatusResponse = serde_json::from_value(serde_json::json!({
                "status": "ok", "node_id": "x", "custody_mode": reported,
            })).unwrap();
            let mut overview = NodeOverview::from_status(status, 1);
            overview.custody_mode = custody_mode(overview.custody_mode, false);
            let serialized = serde_json::to_value(overview).unwrap();
            let known = reported.filter(|m| *m != "unknown");
            assert_eq!(serialized.get("reported_custody_mode").and_then(|v| v.as_str()), known);
            assert_eq!(serialized["custody_mode"], match reported {
                Some("money_signer") => "money_signer",
                Some("remote_signer") => "remote_signer",
                _ => "hosted_custody",
            });
        }
        let old: NodeStatusResponse = serde_json::from_str(r#"{"status":"ok","node_id":"x"}"#).unwrap();
        assert!(serde_json::to_value(NodeOverview::from_status(old, 1)).unwrap().get("reported_custody_mode").is_none());
    }

    #[test]
    fn call_limit_is_projected_only_within_the_node_range() {
        let read = |extra: &str| {
            let s: NodeStatusResponse = serde_json::from_str(&format!(r#"{{"status":"ok","node_id":"x"{extra}}}"#)).unwrap();
            serde_json::to_value(NodeOverview::from_status(s, 1)).unwrap()
        };
        assert!(read("").get("max_call_minutes").is_none(), "an older node reports none");
        assert_eq!(read(r#","max_call_minutes":60"#)["max_call_minutes"], 60);
        assert_eq!(read(r#","max_call_minutes":1"#)["max_call_minutes"], 1);
        assert_eq!(read(r#","max_call_minutes":240"#)["max_call_minutes"], 240);
        for out in ["0", "241"] {
            assert!(read(&format!(r#","max_call_minutes":{out}"#)).get("max_call_minutes").is_none(), "{out}");
        }
    }

    #[test]
    fn own_stun_is_projected_only_when_well_formed() {
        let read = |extra: &str| {
            let s: NodeStatusResponse = serde_json::from_str(&format!(r#"{{"status":"ok","node_id":"x","stun_source":"own"{extra}}}"#)).unwrap();
            serde_json::to_value(NodeOverview::from_status(s, 1)).unwrap()
        };
        let off = read("");
        assert!(off.get("stun_port").is_none() && off.get("stun_url").is_none(), "no responder, nothing offered");
        let port_only = read(r#","stun_port":3478"#);
        assert_eq!(port_only["stun_port"], 3478);
        assert!(port_only.get("stun_url").is_none());
        assert_eq!(read(r#","stun_port":3478,"stun_url":"stun:node.example.org:3478""#)["stun_url"], "stun:node.example.org:3478");
        assert_eq!(read(r#","stun_port":3478,"stun_url":"stun:node.example.org:3478""#)["stun_source"], "own");
        assert_eq!(read(r#","stun_port":3478,"stun_url":"stun:[2001:db8::1]:3478""#)["stun_url"], "stun:[2001:db8::1]:3478");
        for bad in ["turn:node.example.org:3478", "stun:node.example.org:9999", "stun:u:p@h:3478", "stun:h:3478?transport=tcp",
            "stun:-h:3478", "stun::3478", "stun:[not-v6]:3478", "stun:node.example.org"] {
            assert!(read(&format!(r#","stun_port":3478,"stun_url":"{bad}""#)).get("stun_url").is_none(), "{bad}");
        }
        assert!(read(r#","stun_url":"stun:node.example.org:3478""#).get("stun_url").is_none(), "URL without a port is ignored");
    }

    #[test]
    fn configured_stun_keeps_its_address_and_port_without_an_own_responder() {
        for port in [None, Some(3478), Some(5349)] {
            for url in ["stun:chosen.example.org:5349", "stun:[2001:db8::1]:5349"] {
                let status = serde_json::from_value(serde_json::json!({
                    "status": "ok", "node_id": "x", "stun_source": "configured", "stun_url": url, "stun_port": port,
                })).unwrap();
                let view = serde_json::to_value(NodeOverview::from_status(status, 1)).unwrap();
                assert_eq!(view["stun_url"], url);
                assert_eq!(view["stun_source"], "configured");
            }
        }
    }

    #[test]
    fn missing_null_or_unknown_stun_source_offers_no_stun() {
        for source in [None, Some(serde_json::Value::Null), Some(serde_json::json!("unknown"))] {
            let mut wire = serde_json::json!({
                "status": "ok", "node_id": "x", "stun_port": 3478, "stun_url": "stun:node.example.org:3478",
            });
            if let Some(source) = source { wire["stun_source"] = source; }
            let status = serde_json::from_value(wire).unwrap();
            let view = serde_json::to_value(NodeOverview::from_status(status, 1)).unwrap();
            assert!(view.get("stun_url").is_none());
            assert!(view.get("stun_source").is_none());
        }
    }

    #[test]
    fn configured_stun_rejects_malformed_urls() {
        for url in ["turn:chosen.example.org:5349", "stun:u:p@h:5349", "stun:h:5349?transport=tcp",
            "stun:-h:5349", "stun::5349", "stun:[not-v6]:5349", "stun:chosen.example.org", "stun:h:0", "stun:h:65536"] {
            let status = serde_json::from_value(serde_json::json!({
                "status": "ok", "node_id": "x", "stun_source": "configured", "stun_url": url,
            })).unwrap();
            let view = serde_json::to_value(NodeOverview::from_status(status, 1)).unwrap();
            assert!(view.get("stun_url").is_none(), "{url}");
        }
    }

    #[test]
    fn ws_url_is_loopback_only() {
        assert_eq!(
            ws_url("http://127.0.0.1:3141/api/v1", "a.b-c_d").unwrap(),
            "ws://127.0.0.1:3141/api/v1/ws?token=a.b-c_d"
        );
        assert!(ws_url("http://localhost:3141/api/v1", "t").is_ok());
        assert!(ws_url("https://127.0.0.1:3141/api/v1", "t").is_err());
        // Hostile bases are assembled at runtime: the G2 source gate forbids a
        // non-loopback control-plane URL literal anywhere in the tree, tests included.
        let base = |host: &str| format!("http://{host}:3141/api{}", "/v1");
        assert!(ws_url(&base("10.0.0.2"), "t").is_err());
        assert!(ws_url(&base("127.0.0.1.evil.example"), "t").is_err());
        assert!(ws_url(&base("localhost"), "t").is_ok());
        assert!(ws_url("http://127.0.0.1:3141/api/v1", "t&x=1").is_err());
        assert!(ws_url("http://127.0.0.1:3141/api/v1", "").is_err());
    }

    #[test]
    fn backoff_grows_and_caps() {
        for (attempt, low, high) in [(0, 500, 1000), (3, 4000, 8000), (40, 15_000, 30_000)] {
            for _ in 0..64 {
                assert!((Duration::from_millis(low)..=Duration::from_millis(high)).contains(&backoff(attempt)));
            }
        }
        assert!((0..32).map(|_| backoff(3)).collect::<std::collections::HashSet<_>>().len() > 1);
    }

    #[tokio::test]
    async fn silent_handshake_is_bounded() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}/api/v1/ws?token=SECRET", listener.local_addr().unwrap());
        let client = tokio::spawn(async move { run_ws_session(&url, None, &|_| {}).await });
        let (_held, _) = listener.accept().await.unwrap();
        tokio::time::pause();
        tokio::time::advance(Duration::from_secs(11)).await;
        for _ in 0..20 { tokio::task::yield_now().await; }
        assert!(client.is_finished(), "a silent handshake must release the retry loop");
        assert!(!client.await.unwrap().unwrap_err().contains("SECRET"));
    }

    async fn accept_feed(listener: &tokio::net::TcpListener) -> tokio_tungstenite::WebSocketStream<tokio::net::TcpStream> {
        let (stream, _) = listener.accept().await.unwrap();
        tokio_tungstenite::accept_hdr_async(stream, |_: &tokio_tungstenite::tungstenite::handshake::server::Request, mut response: tokio_tungstenite::tungstenite::handshake::server::Response| {
            response.headers_mut().insert("Sec-WebSocket-Protocol", "bitsov.v1".parse().unwrap());
            Ok(response)
        }).await.unwrap()
    }

    #[tokio::test]
    async fn feed_reconnects_after_node_restart_and_silent_network_drop() {
        use std::sync::{Arc, atomic::{AtomicBool, Ordering}};
        for silent_drop in [false, true] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            let url = format!("ws://{address}/api/v1/ws?token=tok");
            let stop = Arc::new(AtomicBool::new(false));
            let stopping = stop.clone();
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
            let client = tokio::spawn(async move {
                run_live_feed(|| std::future::ready(Ok(Some((url.clone(), "local-secret".into())))),
                    &|e| { let _ = tx.send(e); }, &|| stopping.load(Ordering::SeqCst)).await;
            });
            let socket = accept_feed(&listener).await;
            while !matches!(rx.recv().await.unwrap(), LiveEvent::Link { state: LinkState::Open, .. }) {}
            let held = if silent_drop { Some(socket) } else { drop(socket); None };
            drop(listener); // Same node endpoint will return after the gap.
            if silent_drop {
                tokio::time::pause();
                tokio::time::advance(Duration::from_secs(16)).await;
                for _ in 0..50 { tokio::task::yield_now().await; }
                tokio::time::advance(Duration::from_secs(16)).await;
                for _ in 0..50 { tokio::task::yield_now().await; }
                tokio::time::resume();
            }
            tokio::time::timeout(Duration::from_secs(2), async {
                while !matches!(rx.recv().await.unwrap(), LiveEvent::Link { state: LinkState::Closed, .. }) {}
            }).await.expect("drop must become visibly disconnected");
            drop(held);
            let listener = tokio::net::TcpListener::bind(address).await.unwrap();
            let mut recovered = tokio::time::timeout(Duration::from_secs(3), accept_feed(&listener)).await.expect("feed must resubscribe");
            recovered.send(Frame::text(r#"{"type":"delivery_status","message_id":"after-restart","status":"delivered"}"#)).await.unwrap();
            tokio::time::timeout(Duration::from_secs(2), async {
                while !matches!(rx.recv().await.unwrap(), LiveEvent::Delivery { message_id, .. } if message_id == "after-restart") {}
            }).await.expect("reconnected feed must deliver events");
            stop.store(true, Ordering::SeqCst);
            tokio::time::timeout(Duration::from_secs(1), client).await.unwrap().unwrap();
        }
    }

    #[tokio::test]
    async fn feed_keeps_retrying_beyond_four_failed_connections() {
        use std::sync::{Arc, atomic::{AtomicBool, Ordering}};
        use tokio::io::AsyncWriteExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}/api/v1/ws?token=tok", listener.local_addr().unwrap());
        let stop = Arc::new(AtomicBool::new(false));
        let stopping = stop.clone();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let client = tokio::spawn(async move {
            run_live_feed(|| std::future::ready(Ok(Some((url.clone(), "local-secret".into())))),
                &|e| { let _ = tx.send(e); }, &|| stopping.load(Ordering::SeqCst)).await;
        });
        tokio::time::timeout(Duration::from_secs(40), async {
            for _ in 0..5 {
                let (mut stream, _) = listener.accept().await.unwrap();
                stream.write_all(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n").await.unwrap();
            }
            let _socket = accept_feed(&listener).await;
            while !matches!(rx.recv().await.unwrap(), LiveEvent::Link { state: LinkState::Open, .. }) {}
        }).await.expect("retry budget must not be exhausted");
        stop.store(true, Ordering::SeqCst);
        tokio::time::timeout(Duration::from_secs(1), client).await.unwrap().unwrap();
    }

    /// A real socket on an ephemeral loopback port: the session presents the
    /// token as a query, offers `bitsov.v1`, forwards parsed frames in order,
    /// and never reports the URL in an error.
    #[tokio::test]
    async fn ws_session_forwards_frames_from_a_loopback_socket() {
        use futures_util::SinkExt;
        use std::sync::{Arc, Mutex};
        use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        assert_ne!(port, 3141);
        let seen = Arc::new(Mutex::new(None::<(String, String, String)>));
        let seen_srv = seen.clone();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_hdr_async(stream, |req: &Request, mut res: Response| {
                let proto = req
                    .headers()
                    .get("Sec-WebSocket-Protocol")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .to_string();
                let local_auth = req
                    .headers()
                    .get(crate::remote_access::LOCAL_AUTH_HEADER)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .to_string();
                *seen_srv.lock().unwrap() = Some((req.uri().to_string(), proto, local_auth));
                res.headers_mut()
                    .insert("Sec-WebSocket-Protocol", "bitsov.v1".parse().unwrap());
                Ok(res)
            })
            .await
            .unwrap();
            let msg = serde_json::json!({
                "id": "0a", "kind": 0, "sender": A, "recipient": {"Node": "11"},
                "timestamp": 7, "payment_proof": {"amount_msat": 1000}, "plaintext": "gm"
            });
            ws.send(Frame::text(r#"{"type":"pong"}"#)).await.unwrap();
            ws.send(Frame::text(msg.to_string())).await.unwrap();
            ws.send(Frame::text(r#"{"type":"delivery_status","message_id":"0a","status":"delivered"}"#))
                .await
                .unwrap();
            ws.close(None).await.unwrap();
        });

        let url = ws_url(&format!("http://127.0.0.1:{port}/api/v1"), "tok").unwrap();
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        run_ws_session(&url, Some("local-secret"), &move |e| sink.lock().unwrap().push(e))
            .await
            .unwrap();
        server.await.unwrap();

        let (uri, proto, local_auth) = seen.lock().unwrap().clone().unwrap();
        assert_eq!(uri, "/api/v1/ws?token=tok");
        assert_eq!(proto, "bitsov.v1");
        assert_eq!(local_auth, "local-secret");
        {
            let events = events.lock().unwrap();
            assert_eq!(events.len(), 3, "{events:?}");
            assert!(matches!(events[0], LiveEvent::Link { state: LinkState::Open, .. }));
            assert!(matches!(&events[1], LiveEvent::Message { message, .. } if message.plaintext.as_deref() == Some("gm")));
            assert!(matches!(&events[2], LiveEvent::Delivery { status, .. } if status == "delivered"));
        }

        // Nothing listening: the error names no URL, so the token cannot leak into it.
        let url = ws_url(crate::remote_access::test_ports::DEAD_API_BASE, "SECRET").unwrap();
        let err = run_ws_session(&url, None, &|_| {}).await.unwrap_err();
        assert!(!err.contains("SECRET") && !err.contains("ws://"), "{err}");
    }
}

#[cfg(test)]
mod pre_payment_refusal_tests {
    use super::*;
    use serde_json::{json, Value};
    const HOUR: u64 = 3_600_000;
    const NOW: u64 = 100 * HOUR + 123_000;

    fn project(field: Option<Value>) -> Value {
        let mut wire = json!({"capacity":500,"totals":{"refused":9},"events":[]});
        if let Some(field) = field { wire["pre_payment_refusals"] = field; }
        let node = serde_json::from_value(wire).unwrap();
        serde_json::to_value(MembraneRead::from_node(node, NOW)).unwrap()
    }
    fn counts(buckets: Value) -> Value {
        json!({"bucket_ms":HOUR,"capacity":24,"effective_hour_start_ms":100*HOUR,"buckets":buckets})
    }

    #[test]
    fn refusal_counts_present_sum_only_the_reported_hours_and_known_reasons() {
        let read = project(Some(counts(json!([
            {"start_ms":76*HOUR,"counts":{"session_before_payment":100}},
            {"start_ms":77*HOUR,"counts":{"session_before_payment":3}},
            {"start_ms":99*HOUR,"counts":{"session_before_payment":5}},
            {"start_ms":100*HOUR,"counts":{"session_before_payment":2,"admission_required":1,"arbitrary_sender":42}}
        ]))));
        let rows = read["pre_payment_refusals"]["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 8);
        assert_eq!(rows[0], json!({"reason":"session_before_payment","hour":{"count":"2","at_least":false},"day":{"count":"10","at_least":false}}));
        assert_eq!(rows[7]["day"]["count"], "1");
        assert_eq!(rows[1]["hour"]["count"], "0");
        assert!(!read.to_string().contains("arbitrary_sender"));
        assert_eq!(read["totals"]["refused"], 9);
        assert_eq!(read["read_at"], NOW);
    }

    #[test]
    fn refusal_counts_absent_are_unavailable_but_present_empty_means_zero() {
        assert!(project(None)["pre_payment_refusals"].is_null());
        let read = project(Some(counts(json!([]))));
        let rows = read["pre_payment_refusals"]["rows"].as_array().unwrap();
        assert!(rows.iter().all(|r| r["hour"]["count"] == "0" && r["day"]["count"] == "0"));
    }

    #[test]
    fn refusal_counts_saturated_are_exact_lower_bounds_and_sum_without_overflow() {
        let read = project(Some(counts(json!([
            {"start_ms":99*HOUR,"counts":{"session_before_payment":u64::MAX,"price_before_payment":9007199254740993_u64}},
            {"start_ms":100*HOUR,"counts":{"session_before_payment":u64::MAX,"price_before_payment":1}}
        ]))));
        let rows = &read["pre_payment_refusals"]["rows"];
        assert_eq!(rows[0]["hour"], json!({"count":"18446744073709551615","at_least":true}));
        assert_eq!(rows[0]["day"], json!({"count":"36893488147419103230","at_least":true}));
        assert_eq!(rows[2]["day"], json!({"count":"9007199254740994","at_least":false}));
    }

    #[test]
    fn refusal_counts_rollback_keeps_the_nodes_most_recent_hour() {
        let mut field = counts(json!([
            {"start_ms":101*HOUR,"counts":{"admission_required":4}}
        ]));
        field["effective_hour_start_ms"] = json!(101*HOUR);
        let read = project(Some(field));
        assert_eq!(read["pre_payment_refusals"]["hour_start_ms"], 101*HOUR);
        assert_eq!(read["pre_payment_refusals"]["rows"][7]["hour"]["count"], "4");
    }

    #[test]
    fn refusal_counts_quiet_hour_before_rollback_uses_authoritative_anchor() {
        // Record at hour 100, quiet node read at 101, then read at hour 99.
        let wire = json!({"capacity":500,"totals":{},"events":[],"pre_payment_refusals":{
            "bucket_ms":HOUR,"capacity":24,"effective_hour_start_ms":101*HOUR,
            "buckets":[{"start_ms":100*HOUR,"counts":{"session_before_payment":1}}]
        }});
        let node = serde_json::from_value(wire).unwrap();
        let read = serde_json::to_value(MembraneRead::from_node(node, 99*HOUR)).unwrap();
        let counts = &read["pre_payment_refusals"];
        assert_eq!(counts["hour_start_ms"], 101*HOUR);
        assert_eq!(counts["rows"][0]["hour"]["count"], "0");
        assert_eq!(counts["rows"][0]["day"]["count"], "1");
    }

    #[test]
    fn refusal_counts_older_node_keeps_day_but_hour_is_unavailable() {
        for anchor in [None, Some(Value::Null)] {
            let mut field = counts(json!([
                {"start_ms":100*HOUR,"counts":{"session_before_payment":1}},
                {"start_ms":101*HOUR,"counts":{"admission_required":4}}
            ]));
            field.as_object_mut().unwrap().remove("effective_hour_start_ms");
            if let Some(anchor) = anchor { field["effective_hour_start_ms"] = anchor; }
            let read = project(Some(field));
            let counts = &read["pre_payment_refusals"];
            assert!(counts["hour_start_ms"].is_null());
            assert!(counts["rows"].as_array().unwrap().iter().all(|r| r["hour"].is_null()));
            assert_eq!(counts["rows"][0]["day"]["count"], "1");
            assert_eq!(counts["rows"][7]["day"]["count"], "4");
        }
    }

    #[test]
    fn refusal_counts_invalid_bucket_shape_is_unavailable() {
        for field in [
            json!({"bucket_ms":1,"capacity":24,"buckets":[]}),
            json!({"bucket_ms":HOUR,"capacity":25,"buckets":[]}),
            json!({"bucket_ms":HOUR,"capacity":24,"effective_hour_start_ms":NOW,"buckets":[]}),
            counts(json!([{"start_ms":101*HOUR,"counts":{}}])),
            counts(json!([{"start_ms":NOW,"counts":{}}])),
            counts(json!([{"start_ms":100*HOUR,"counts":{}},{"start_ms":100*HOUR,"counts":{}}])),
            counts(json!(vec![json!({"start_ms":0,"counts":{}});25])),
        ] {
            assert!(project(Some(field))["pre_payment_refusals"].is_null());
        }
    }
}
