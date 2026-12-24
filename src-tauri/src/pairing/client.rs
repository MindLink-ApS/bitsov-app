//! HTTP calls for the #77 pairing ceremony, token issuance and bootstrap probe.
//!
//! Shapes: BitSov-bitsov `56c0ee0`, `konsensus-api/src/handlers/pairing_routes.rs`.
//! The node declares `deny_unknown_fields` on every body, so each body carries
//! exactly the documented fields.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use serde_json::json;

use super::{ClientKey, PairError};
use crate::box_http::{BoxHttp, BoxRequest, SendError, NOT_PROVEN};

/// Prefix of a node-issued token challenge. The client refuses to sign
/// anything else on the token path.
const TOKEN_CHALLENGE_PREFIX: &str = "bitsov-pair-token-v1:";

/// Challenge width (`CHALLENGE_LEN`).
const CHALLENGE_LEN: usize = 32;

/// Do not send the same `(client, node, timestamp)` twice within this window.
/// The node's pairing challenge accepts timestamps within ±30 s. Once it admits
/// a proof, anything older than that proof by more than 61 s is outside the
/// window and may be forgotten. Until admission, keep every reserved timestamp:
/// a failed or cancelled exchange has not shown that the node clock moved.
const TIMESTAMP_REUSE_WINDOW_SECS: u64 = 61;

/// Timestamps reserved on the local exchange path for one client+node pair.
///
/// Reservation happens before the request is sent. Forgetting an older proof
/// at that moment is unsafe: the new exchange can fail or be cancelled, and a
/// later clock rollback can make the older proof acceptable to the node again.
#[derive(Default)]
struct RecentLocalTimestamps {
    sent: HashSet<u64>,
}

impl RecentLocalTimestamps {
    /// Drop timestamps a node that just admitted `admitted_secs` can no longer
    /// accept. Called only from [`Self::admit`].
    fn prune_admitted(&mut self, admitted_secs: u64) {
        let cutoff = admitted_secs.saturating_sub(TIMESTAMP_REUSE_WINDOW_SECS);
        self.sent.retain(|t| *t > cutoff);
    }

    /// Returns `Some(timestamp)` when `now_secs` is free to use; `None` when it
    /// was already reserved (caller should wait and retry). Does not forget
    /// older timestamps; only [`Self::admit`] does that.
    fn try_acquire(&mut self, now_secs: u64) -> Option<u64> {
        if self.sent.contains(&now_secs) {
            return None;
        }
        self.sent.insert(now_secs);
        Some(now_secs)
    }

    /// The node accepted the proof for `timestamp`. That admission is what
    /// establishes which older timestamps have expired.
    fn admit(&mut self, timestamp: u64) {
        self.prune_admitted(timestamp);
        self.sent.insert(timestamp);
    }

    /// Same collision rules as the async local-exchange loop, with an injectable
    /// clock (`FnMut() -> Duration`). The closure is invoked again after each
    /// collision (production sleeps; unit tests advance simulated time).
    #[cfg(test)]
    fn next_timestamp_with_clock<C>(&mut self, mut clock: C) -> u64
    where
        C: FnMut() -> Duration,
    {
        loop {
            let now = clock();
            if let Some(timestamp) = self.try_acquire(now.as_secs()) {
                return timestamp;
            }
        }
    }
}

fn duration_since_epoch(clock: SystemTime) -> Result<Duration, PairError> {
    clock
        .duration_since(UNIX_EPOCH)
        .map_err(|_| PairError::Local("the device clock is before the Unix epoch".into()))
}

fn sleep_until_next_second(now: Duration) -> Duration {
    Duration::from_secs(1) - Duration::from_nanos(now.subsec_nanos() as u64)
}

/// Loopback client for the pairing routes.
#[derive(Clone)]
pub struct PairingClient {
    http: BoxHttp,
    base: String,
    challenge_dir: Option<PathBuf>,
    code_wait: Duration,
}

#[derive(Deserialize)]
pub(crate) struct RequestReply {
    pub pair_id: String,
    #[allow(dead_code)]
    pub expires_at: i64,
    pub challenge_path: String,
}

#[derive(Deserialize)]
pub(crate) struct ConfirmReply {
    pub client_id: String,
    pub scopes: Vec<String>,
}

#[derive(Deserialize)]
pub(crate) struct TokenReply {
    pub token: String,
    pub expires_at: i64,
    pub scopes: Vec<String>,
}

impl PairingClient {
    /// `base` is the loopback API root, e.g. the app's `API_BASE`.
    pub fn new(http: impl Into<BoxHttp>, base: impl Into<String>) -> Self {
        Self {
            http: http.into(),
            base: base.into(),
            challenge_dir: None,
            code_wait: Duration::from_secs(2),
        }
    }

    /// Only read challenge files directly inside `dir` (the node's
    /// `<data_dir>/pairing`). The node names the path; this bounds it.
    pub fn expect_challenge_dir(mut self, dir: impl Into<PathBuf>) -> Self {
        self.challenge_dir = Some(dir.into());
        self
    }

    /// How long to wait for the node's printed short code.
    pub fn with_code_wait(mut self, wait: Duration) -> Self {
        self.code_wait = wait;
        self
    }

    pub(crate) fn code_wait(&self) -> Duration {
        self.code_wait
    }

    async fn send(
        &self,
        step: &'static str,
        request: BoxRequest,
    ) -> Result<(u16, String), PairError> {
        let response = request.send().await.map_err(|e| match e {
            SendError::NotProven => PairError::Local(NOT_PROVEN.into()),
            SendError::Http(e) => PairError::Transport { step, detail: e.to_string() },
        })?;
        let status = response.status().as_u16();
        let body = response.text().await.map_err(|e| PairError::Transport {
            step,
            detail: e.to_string(),
        })?;
        Ok((status, body))
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base)
    }

    /// `POST /pair/request`. `Ok(None)` means the node has no pairing routes
    /// (404 — an older `v0.3.0-rc7` node). Every other non-2xx is a refusal.
    pub(crate) async fn request(
        &self,
        key: &ClientKey,
        client_name: &str,
    ) -> Result<Option<RequestReply>, PairError> {
        const STEP: &str = "/pair/request";
        let body = json!({ "client_name": client_name, "client_pubkey": key.public_hex() });
        let (status, text) = self
            .send(STEP, self.http.post(self.url(STEP)).json(&body))
            .await?;
        if status == 404 {
            return Ok(None);
        }
        decode(STEP, status, &text).map(Some)
    }

    /// Read the `0600` challenge file the node named.
    pub(crate) fn read_challenge(&self, reply: &RequestReply) -> Result<Vec<u8>, PairError> {
        let path = Path::new(&reply.challenge_path);
        let expected_name = format!("challenge-{}", reply.pair_id);
        if path.file_name().and_then(|n| n.to_str()) != Some(expected_name.as_str()) {
            return Err(PairError::Local(
                "the node named an unexpected challenge file".into(),
            ));
        }
        if let Some(dir) = &self.challenge_dir {
            let parent = path.parent().and_then(|p| p.canonicalize().ok());
            if parent.is_none() || parent != dir.canonicalize().ok() {
                return Err(PairError::Local(
                    "the challenge file is not in this node's data directory".into(),
                ));
            }
        }
        super::key::check_owner_only(path, "challenge file")?;
        let bytes = std::fs::read(path)
            .map_err(|e| PairError::Local(format!("cannot read the challenge file: {e}")))?;
        if bytes.len() != CHALLENGE_LEN {
            return Err(PairError::Local("the challenge file has the wrong length".into()));
        }
        Ok(bytes)
    }

    /// `POST /pair/confirm` with a signature over `pair_id || client_pubkey || challenge`.
    pub(crate) async fn confirm(
        &self,
        key: &ClientKey,
        pair_id: &str,
        challenge: &[u8],
    ) -> Result<ConfirmReply, PairError> {
        const STEP: &str = "/pair/confirm";
        let mut message = Vec::with_capacity(pair_id.len() + 64 + challenge.len());
        message.extend_from_slice(pair_id.as_bytes());
        message.extend_from_slice(key.public_hex().as_bytes());
        message.extend_from_slice(challenge);
        let body = json!({ "pair_id": pair_id, "signature": key.sign_hex(&message) });
        let (status, text) = self
            .send(STEP, self.http.post(self.url(STEP)).json(&body))
            .await?;
        decode(STEP, status, &text)
    }

    /// `GET /pair/challenge` then `POST /pair/token`.
    pub(crate) async fn token(&self, key: &ClientKey, client_id: &str, local: bool) -> Result<TokenReply, PairError> {
        const CHALLENGE: &str = "/pair/challenge";
        const TOKEN: &str = "/pair/token";
        #[derive(Deserialize)]
        struct Challenge {
            challenge: String,
        }
        // Share across clones and reconstructed clients. Retain timestamps for
        // the process lifetime, even after an exchange fails or is cancelled.
        // Prune only after the node admits a proof. The per-node/client guard
        // stays held through POST /pair/token.
        type History = HashMap<(String, String), Arc<tokio::sync::Mutex<RecentLocalTimestamps>>>;
        static HISTORY: OnceLock<tokio::sync::Mutex<History>> = OnceLock::new();
        let mut local_exchange = if local {
            let state = {
                let mut history = HISTORY.get_or_init(Default::default).lock().await;
                history
                    .entry((self.base.clone(), client_id.to_owned()))
                    .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(RecentLocalTimestamps::default())))
                    .clone()
            };
            Some(state.lock_owned().await)
        } else {
            None
        };
        let mut request = self.http.get(self.url(CHALLENGE)).query(&[("client_id", client_id)]);
        let mut proof_timestamp = None;
        if let Some(recent) = local_exchange.as_mut() {
            // PR #379: Unix seconds, +/-30 s, Ed25519 over this exact UTF-8
            // domain + client id + timestamp. Reuse the paired client key.
            let timestamp = loop {
                let now = duration_since_epoch(SystemTime::now())?;
                if let Some(timestamp) = recent.try_acquire(now.as_secs()) {
                    break timestamp;
                }
                // Wait locally, without sending or retrying a request. Recheck
                // the wall clock after waking, including after a clock rollback.
                tokio::time::sleep(sleep_until_next_second(now)).await;
            };
            proof_timestamp = Some(timestamp);
            let message = format!("bitsov-pair-challenge-v1:{client_id}:{timestamp}");
            let mut authorization = reqwest::header::HeaderValue::from_str(
                &format!("PairChallenge {timestamp}:{}", key.sign_hex(message.as_bytes())),
            ).map_err(|_| PairError::Local("cannot encode pairing challenge authorization".into()))?;
            authorization.set_sensitive(true);
            request = request.header(reqwest::header::AUTHORIZATION, authorization);
        }
        let (status, text) = self.send(CHALLENGE, request).await?;
        if local && status == 401 {
            // Do not echo a response that could contain the authentication proof.
            // Leave the reserved timestamp and every older proof in history.
            return Err(PairError::Refused {
                step: CHALLENGE,
                status,
                reason: "paired client authentication failed; check the device clock and pairing with this node before reconnecting".into(),
            });
        }
        let Challenge { challenge } = decode(CHALLENGE, status, &text)?;
        if let Some(timestamp) = proof_timestamp {
            if let Some(recent) = local_exchange.as_mut() {
                recent.admit(timestamp);
            }
        }
        if !challenge.starts_with(TOKEN_CHALLENGE_PREFIX) {
            return Err(PairError::Malformed {
                step: CHALLENGE,
                detail: "not a pairing token challenge".into(),
            });
        }
        let body = json!({
            "client_id": client_id,
            "signature": key.sign_hex(challenge.as_bytes()),
            "challenge": challenge,
        });
        let (status, text) = self
            .send(TOKEN, self.http.post(self.url(TOKEN)).json(&body))
            .await?;
        decode(TOKEN, status, &text)
    }

    /// `POST /auth/local` — the unchanged rc7 path, used only when the node
    /// has no pairing routes.
    pub(crate) async fn auth_local(&self) -> Result<String, PairError> {
        const STEP: &str = "/auth/local";
        #[derive(Deserialize)]
        struct Local {
            token: String,
        }
        let (status, text) = self.send(STEP, self.http.post(self.url(STEP))).await?;
        decode::<Local>(STEP, status, &text).map(|l| l.token)
    }

    /// `GET /bootstrap/state`. `None` when the node is not in bootstrap mode
    /// (the live router does not route it).
    pub(crate) async fn bootstrap_state(&self) -> Result<Option<String>, PairError> {
        const STEP: &str = "/bootstrap/state";
        #[derive(Deserialize)]
        struct State {
            state: String,
        }
        let (status, text) = self.send(STEP, self.http.get(self.url(STEP))).await?;
        if status == 404 {
            return Ok(None);
        }
        decode::<State>(STEP, status, &text).map(|s| Some(s.state))
    }
}

/// Decode a 2xx body, or turn anything else into a refusal carrying the
/// node's own `{"error": ...}` text, bounded.
fn decode<T: for<'de> Deserialize<'de>>(
    step: &'static str,
    status: u16,
    body: &str,
) -> Result<T, PairError> {
    if !(200..300).contains(&status) {
        // These are process-local proxy states, not a refusal by the node.
        if status == 503 && serde_json::from_str::<serde_json::Value>(body).ok()
            .is_some_and(|v| matches!(v["code"].as_str(),
                Some("remote_handshake_unavailable" | "remote_proxy_busy" | "remote_proxy_auth_busy"))) {
            return Err(PairError::Transport { step, detail: "connecting to your node".into() });
        }
        // The listener at the loopback address turned the caller away before anything reached
        // a box. It may be another app's listener: never the box refusing this app's pairing.
        if status == 403 && serde_json::from_str::<serde_json::Value>(body).ok()
            .is_some_and(|v| v["code"] == "remote_proxy_unauthorized") {
            return Err(PairError::Transport { step, detail: "the link to your box on this computer".into() });
        }
        let reason = serde_json::from_str::<serde_json::Value>(body)
            .ok()
            .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(str::to_owned))
            .unwrap_or_else(|| body.trim().to_string());
        return Err(PairError::Refused {
            step,
            status,
            reason: reason.chars().take(160).collect(),
        });
    }
    serde_json::from_str(body).map_err(|e| PairError::Malformed {
        step,
        detail: e.to_string(),
    })
}

#[cfg(test)]
mod local_timestamp_tests {
    use super::*;

    #[test]
    fn clock_rollback_does_not_stall_refresh() {
        let mut recent = RecentLocalTimestamps::default();
        let advanced = 1_700_000_300u64;
        assert_eq!(recent.try_acquire(advanced), Some(advanced));
        // Clock jumps back 300 s; must not wait for a timestamp strictly after `advanced`.
        let rolled_back = advanced - 300;
        let mut simulated = rolled_back;
        let timestamp = recent.next_timestamp_with_clock(|| {
            let now = Duration::from_secs(simulated);
            simulated += 1;
            now
        });
        assert_eq!(timestamp, rolled_back);
    }

    #[test]
    fn timestamp_never_reused_within_window() {
        let mut recent = RecentLocalTimestamps::default();
        let t = 1_700_000_000u64;
        assert_eq!(recent.try_acquire(t), Some(t));
        assert_eq!(recent.try_acquire(t), None);
        assert_eq!(recent.try_acquire(t + 1), Some(t + 1));
        assert_eq!(recent.try_acquire(t + 1), None);
    }

    #[test]
    fn window_entries_are_pruned() {
        let mut recent = RecentLocalTimestamps::default();
        let t = 1_700_000_000u64;
        assert_eq!(recent.try_acquire(t), Some(t));
        recent.admit(t);
        assert_eq!(recent.try_acquire(t), None);
        let after_window = t + TIMESTAMP_REUSE_WINDOW_SECS + 1;
        assert_eq!(recent.try_acquire(after_window), Some(after_window));
        recent.admit(after_window);
        assert_eq!(recent.try_acquire(t), Some(t));
    }

    /// Success at T, reserve T+62, then the exchange fails or is cancelled
    /// before the node admits it. A rollback to T must not send T again.
    #[test]
    fn failed_or_cancelled_exchange_preserves_admitted_timestamp_across_rollback() {
        let mut recent = RecentLocalTimestamps::default();
        let t = 1_700_000_000u64;
        assert_eq!(recent.try_acquire(t), Some(t));
        recent.admit(t);

        let later = t + 62;
        assert_eq!(later, t + TIMESTAMP_REUSE_WINDOW_SECS + 1);
        assert_eq!(recent.try_acquire(later), Some(later));
        // No `admit(later)`: delivery never completed.

        assert_eq!(recent.try_acquire(later), None, "the unfinished exchange still consumes T+62");
        let mut simulated = t;
        let timestamp = recent.next_timestamp_with_clock(|| {
            let now = Duration::from_secs(simulated);
            simulated += 1;
            now
        });
        assert_eq!(timestamp, t + 1, "rollback to T must not replay the admitted proof");
    }

    #[test]
    fn forward_clock_unchanged() {
        let mut recent = RecentLocalTimestamps::default();
        for secs in [1_700_000_000u64, 1_700_000_001, 1_700_000_002] {
            assert_eq!(recent.try_acquire(secs), Some(secs));
        }
    }
}

#[cfg(test)]
mod resilience_tests {
    use super::*;

    #[test]
    fn only_typed_proxy_unavailability_is_retryable_transport() {
        for code in ["remote_handshake_unavailable", "remote_proxy_busy"] {
            let body = serde_json::json!({ "code": code, "message": "connecting" }).to_string();
            assert!(matches!(decode::<serde_json::Value>("/pair/challenge", 503, &body), Err(PairError::Transport { .. })));
        }
        for status in [401, 403, 404, 503] {
            assert!(matches!(decode::<serde_json::Value>("/pair/challenge", status,
                r#"{"code":"pairing_refused","error":"no"}"#), Err(PairError::Refused { .. })));
        }
    }

    /// The listener at the loopback address turned the caller away before anything reached a
    /// box: it may be another app's. That is never the box refusing this app's pairing.
    #[test]
    fn the_loopback_listeners_own_refusal_is_not_the_box_refusing() {
        let body = r#"{"code":"remote_proxy_unauthorized","message":"remote proxy accepts authenticated app traffic only"}"#;
        for step in ["/pair/challenge", "/pair/token"] {
            assert!(matches!(decode::<serde_json::Value>(step, 403, body), Err(PairError::Transport { .. })), "{step}");
        }
        // The box's own refusal, relayed by this app's link, stays a refusal.
        assert!(matches!(decode::<serde_json::Value>("/pair/challenge", 403,
            r#"{"code":"remote_pairing_refused","message":"remote node refused pairing"}"#), Err(PairError::Refused { status: 403, .. })));
    }
}
